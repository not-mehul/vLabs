import config from './config.js';
import db, { schema } from './db/index.js';
import { log } from './lib/logger.js';
import { closeAllStreams } from './lib/liveEvents.js';

const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

function fatal(lines) {
  console.error(`\n  ${RED}FATAL: ${lines[0]}${RESET}`);
  for (const l of lines.slice(1)) console.error(`  ${l}`);
  console.error('');
  process.exit(1);
}

const isProd = config.env === 'production';

// A database written by a newer vLabs (an update rolled back without
// restoring its backup) must not be run by this code: it would read and
// write a schema it does not know. Any environment.
if (schema.ahead) {
  fatal([
    `the database is at schema version ${schema.version}; this vLabs understands up to ${schema.latest}.`,
    `It was migrated by a newer release: ${config.dbPath}`,
    'Restore the backup taken before that update (on the Pi: /var/lib/vlabs/backups),',
    'or start the newer release again.',
  ]);
}

// Loaded only now: the route modules prepare their SQL when imported, which
// would fail with a bare SQLite error on a schema from a newer release.
const { createApp } = await import('./app.js');
const { ensureSeed, needsBootstrapInstructor, accountsOnDefaultPassword } =
  await import('./db/seed.js');
const { sweepExpiredSessions } = await import('./lib/sessionLifecycle.js');
const { checkClockJump } = await import('./lib/clock.js');
const { startEventLoopLog } = await import('./lib/eventLoop.js');

for (const { name, value, fallback } of config.invalidSettings) {
  log.warn('config.invalid', {
    msg: `${name}=${JSON.stringify(value)} is not valid; using ${fallback}`,
  });
}

/* ---------------------------------------------------------------------- */
/*  Production guard rails — fail fast instead of running insecurely.      */
/* ---------------------------------------------------------------------- */

// Weak / placeholder JWT secrets would let anyone forge instructor or
// participant tokens. Judged by strength, not by comparing against one dev
// string, so .env placeholders like "change-me-instructor" also fail.
if (isProd && config.weakSecrets) {
  fatal([
    'refusing to start in production with weak or placeholder JWT secrets.',
    'Set JWT_INSTRUCTOR_SECRET and JWT_PARTICIPANT_SECRET to distinct random values',
    'of at least 32 characters (e.g. `openssl rand -hex 32`) before deploying.',
  ]);
}
if (isProd && config.sameSecrets) {
  fatal([
    'JWT_INSTRUCTOR_SECRET and JWT_PARTICIPANT_SECRET must differ.',
    'Using one secret for both audiences lets a participant token be replayed as an instructor token.',
  ]);
}

// The bootstrap instructor password is public in this repo. Refuse to CREATE
// that account in production; an existing deployment whose instructor already
// changed their password in the UI is unaffected (the env var is then unused).
if (isProd && config.seedPasswordIsDefault && needsBootstrapInstructor()) {
  fatal([
    'refusing to create the bootstrap instructor with the default password in production.',
    'Set SEED_INSTRUCTOR_PASSWORD to a strong value for the first start, then change it',
    'from the portal (Admin → Your password).',
  ]);
}

if (isProd && config.plainHttp) {
  log.warn('plain_http.enabled', {
    msg:
      'SERVE_PLAIN_HTTP is on: HSTS and upgrade-insecure-requests are disabled. ' +
      'Acceptable for an isolated LAN pilot only; put TLS in front before exposing this to the internet.',
  });
}

if (isProd && !config.trustProxyConfigured) {
  log.warn('trust_proxy.unset', {
    msg:
      'TRUST_PROXY is not set. Per-IP rate limits will key on the immediate peer. ' +
      'Set TRUST_PROXY=1 when running behind a single reverse proxy.',
  });
}

/* ---------------------------------------------------------------------- */

// Ensure a bootstrap instructor + sample template exist on first run.
ensureSeed();
const onDefaultPassword = accountsOnDefaultPassword();
// Dev: the seeder only creates the bootstrap account on an empty database, so
// once its password has been changed the documented default stops working.
const seedName = config.seedInstructor.username;
const seedPasswordChanged =
  config.env !== 'production' &&
  config.seedPasswordIsDefault &&
  !onDefaultPassword.includes(seedName) &&
  Boolean(db.prepare('SELECT 1 FROM instructors WHERE username = ?').get(seedName));
sweepExpiredSessions();

const app = createApp();

// Express 5 hands a listen error (port in use, address not available) to this
// callback instead of throwing it: stop, as Express 4 did.
const server = app.listen(config.port, config.host, (err) => {
  if (err) {
    log.error('server.listen.failed', { err, host: config.host, port: config.port });
    console.error(`  Cannot listen on ${config.host}:${config.port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`\n  vLabs API listening on http://${config.host}:${config.port}`);
  console.log(`  Environment: ${config.env}`);
  if (config.env !== 'production') {
    console.log('  Dev mode: open the Vite URL (http://localhost:5173), not this one.');
  }
  if (config.weakSecrets) {
    // Non-production only (production hard-fails above).
    console.warn(
      `  ${YELLOW}Note: development JWT secrets in use. Set JWT_INSTRUCTOR_SECRET and\n` +
        `  JWT_PARTICIPANT_SECRET to strong random values before deploying.${RESET}`,
    );
  }
  if (onDefaultPassword.length) {
    console.warn(
      `  ${YELLOW}Note: ${onDefaultPassword.join(', ')} still use${onDefaultPassword.length === 1 ? 's' : ''} the default password.\n` +
        `  Change it from the portal (Admin → Your password).${RESET}`,
    );
  }
  if (seedPasswordChanged) {
    console.warn(
      `  ${YELLOW}Note: "${seedName}" no longer uses the default password (${config.devSeedPassword}) in\n` +
        `  ${config.dbPath}.\n` +
        `  Reset it with: node server/scripts/instructors.js reset-password ${seedName} ${config.devSeedPassword}${RESET}`,
    );
  }
  console.log('');
  log.info('server.started', { port: config.port, env: config.env });
});

// Keep-alive sockets can otherwise hold the process open past systemd's
// TimeoutStopSec; close idle ones immediately and give in-flight requests a
// bounded window before forcing exit.
server.keepAliveTimeout = 5_000;
server.headersTimeout = 10_000;

// Periodic housekeeping: end sessions that expired past the grace window so
// their room codes recycle even if no instructor opens the dashboard.
const sweepTimer = setInterval(() => {
  try {
    sweepExpiredSessions();
  } catch (err) {
    log.error('sessions.sweep.failed', { err });
  }
}, 10 * 60_000);
sweepTimer.unref();

// Clock jumps (NTP correcting a Pi that booted with a stale time): checked
// every 10 s as well as before each request (lib/clock.js).
checkClockJump();
const clockTimer = setInterval(checkClockJump, 10_000);
clockTimer.unref();

// LOG_EVENT_LOOP=1: event-loop delay every 10 s, for load tests (load/README.md).
if (config.logEventLoop) startEventLoopLog();

/* ---------------------------------------------------------------------- */
/*  Graceful shutdown (systemd stop / Ctrl-C).                             */
/* ---------------------------------------------------------------------- */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('server.shutdown', { signal });
  clearInterval(sweepTimer);
  clearInterval(clockTimer);

  const force = setTimeout(() => {
    log.warn('server.shutdown.forced');
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(1);
  }, 8_000);
  force.unref();

  // Live-update streams never finish on their own; end them so close() can.
  closeAllStreams();
  server.close(() => {
    try {
      db.close(); // checkpoints the WAL so the data file is self-contained
    } catch (err) {
      log.error('db.close.failed', { err });
    }
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => shutdown(sig));
}

process.on('unhandledRejection', (reason) => {
  log.error('unhandledRejection', {
    err: reason instanceof Error ? reason : new Error(String(reason)),
  });
});
