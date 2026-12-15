import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import config from './config.js';
import db from './db/index.js';
import { requestLogger } from './lib/logger.js';
import { publishSessionChange } from './lib/liveEvents.js';
import { checkClockJump } from './lib/clock.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.js';
import templateRoutes from './routes/templates.js';
import sessionRoutes from './routes/sessions.js';
import participantRoutes from './routes/participant.js';
import examRoutes from './routes/exam.js';
import imageRoutes, { publicImageRoutes } from './routes/images.js';
import serverRoutes from './routes/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const healthCheck = db.prepare('SELECT 1 AS ok');

/**
 * @param {{ clientDist?: string }} [opts] clientDist: the built SPA to serve
 *   (tests point it at a fixture).
 */
export function createApp({
  clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist'),
} = {}) {
  const app = express();

  // Which proxy hops to trust for X-Forwarded-For. Comes from TRUST_PROXY so
  // it matches the real topology: a hard-coded `1` let clients spoof their IP
  // (and dodge the per-IP limiters) whenever the app was exposed directly.
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  // gzip responses (JSON analytics payloads, the SPA bundle) to cut bandwidth.
  app.use(compression());

  // Security headers. The SPA is fully self-contained, so we can run a strict
  // Content-Security-Policy. No 'unsafe-inline' for styles: React applies the
  // `style` prop via the CSSOM (allowed under CSP), the font CSS is a linked
  // stylesheet, and DOMPurify strips style attributes from authored Markdown.
  //
  // SERVE_PLAIN_HTTP (LAN pilots only) drops `upgrade-insecure-requests` and
  // HSTS; with them, a page loaded from http://192.168.x.x has all its /api
  // requests upgraded to https:// by the browser and the app cannot load.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          fontSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          // Nothing frames vLabs any more (the template editor is native since
          // 1.20.0; it used to frame the Studio): no clickjacking surface at all.
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: config.plainHttp ? null : [],
        },
      },
      ...(config.plainHttp ? { strictTransportSecurity: false } : {}),
      // Older browsers' equivalent of frame-ancestors 'none'.
      xFrameOptions: { action: 'deny' },
      // Content is delivered as JSON to the DOM only; discourage embedding.
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );

  app.use(
    cors({
      origin(origin, cb) {
        // Same-origin / curl (no Origin header) always allowed.
        if (!origin) return cb(null, true);
        if (config.corsOrigins.includes('*')) return cb(null, true);
        return cb(null, config.corsOrigins.includes(origin));
      },
    }),
  );

  // 1 MB comfortably exceeds the validator's own template size cap
  // (LIMITS.serialisedBytes) so authors hit the readable error, not a 413.
  app.use(express.json({ limit: '1mb' }));

  app.use(requestLogger());

  // Live updates (lib/liveEvents.js): every successful write that concerns a
  // session wakes the streams that care. A participant's own writes (on
  // req.session via requireParticipant; joins on res.locals) reach the
  // monitors only; instructor writes under /api/sessions/:id reach every
  // device in the session, or one seat for /participants/:pid/….
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      const m = /^\/api\/sessions\/(\d+)(?:\/participants\/(\d+))?(?:[/?]|$)/.exec(req.originalUrl);
      if (m) publishSessionChange(Number(m[1]), m[2] ? { seat: Number(m[2]) } : 'class');
      else {
        const id = req.session?.id ?? res.locals.liveSessionId;
        if (id) publishSessionChange(id, 'monitors');
      }
    });
    next();
  });

  // Before anything reads the time: if the clock jumped since the last check,
  // active sessions are shifted first (lib/clock.js), so no request sees a
  // session as expired (or extended) by the jump.
  app.use((req, res, next) => {
    checkClockJump();
    next();
  });

  // Health check (unauthenticated, unlimited) for systemd/Caddy/monitoring.
  // Touches the database so a wedged/locked SQLite file is reported as down.
  app.get('/api/health', (req, res) => {
    try {
      healthCheck.get();
      res.json({ status: 'ok', time: new Date().toISOString() });
    } catch (err) {
      res.status(503).json({ status: 'degraded', error: 'database unavailable' });
    }
  });

  // Library images are fetched by <img> tags without a token: they have their
  // own per-IP limit (routes/images.js) instead of the API-wide one.
  app.use('/api/images', publicImageRoutes);

  // Broad rate limit across the whole API surface.
  app.use('/api', apiLimiter);

  app.use('/api/auth', authRoutes);
  app.use('/api/templates', templateRoutes);
  app.use('/api/sessions', sessionRoutes);
  // Exam routes first: the lab participant router refuses exam sessions.
  app.use('/api/participant/exam', examRoutes);
  app.use('/api/participant', participantRoutes);
  app.use('/api/images', imageRoutes);
  app.use('/api/server', serverRoutes);

  // In production, serve the built SPA and fall back to index.html for client
  // routing. In development the Vite dev server handles the frontend instead.
  if (fs.existsSync(clientDist)) {
    app.use(
      express.static(clientDist, {
        index: false,
        setHeaders(res, filePath) {
          // Vite emits content-hashed filenames under /assets, so those can be
          // cached aggressively and immutably. index.html must always be
          // revalidated, and the un-hashed root files (favicon, manifest,
          // touch icons) get a short TTL so a replaced icon shows up same-day.
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      }),
    );
    // Express 5 path syntax: a named wildcard ('/{*splat}' also matches '/').
    app.get('/{*splat}', (req, res, next) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use('/api', notFound);
  app.use(errorHandler);

  return app;
}
