/**
 * Live updates (1.22.0): Server-Sent Events that tell monitors and
 * participant devices "something in this session changed", so they refetch
 * at once instead of waiting for their next poll.
 *
 * Design notes:
 * - One process, so an in-memory EventEmitter is the whole message bus (no
 *   broker). Events carry no data beyond a timestamp: clients refetch
 *   through the normal, fully authorised endpoints, so a stream can never
 *   leak more than its owner could already read.
 * - Changes are published by app.js for every successful write under
 *   /api/sessions/:id and /api/participant (plus joins, which have no seat
 *   yet), on channels: `session:<id>` (monitors: everything), `class:<id>`
 *   (every participant device: the instructor changed the session — a
 *   break, a pushed version, the end) and `seat:<pid>` (one device: the
 *   instructor changed that seat). A participant's own writes reach only the
 *   monitors, so 100 seats autosaving never wake each other's devices.
 *   Bursts (exam autosaves) are coalesced per channel.
 * - The kill switch still holds: each stream re-runs its access check on
 *   every change and every CHECK_MS, and ends with an `end` event carrying
 *   the same code the REST API would return (SESSION_ENDED, SEAT_REMOVED…).
 * - Tokens travel in the Authorization header (clients read the stream with
 *   fetch, not EventSource), so they never appear in URLs or access logs.
 * - `Cache-Control: no-transform` keeps `compression` from buffering the
 *   stream; Caddy flushes text/event-stream responses immediately.
 */
import { EventEmitter } from 'node:events';
import { log } from './logger.js';

const bus = new EventEmitter();
bus.setMaxListeners(0);

/** Coalescing window for bursts of writes in one session. */
const COALESCE_MS = 400;
/** Comment line every 25 s keeps proxies and NATs from idling the stream out. */
const HEARTBEAT_MS = 25_000;
/** Access re-check while idle (session expiry has no write to trigger it). */
const CHECK_MS = 10_000;
/** Open streams allowed per identity (a seat or an instructor) and in all. */
const MAX_PER_KEY = 4;
const MAX_TOTAL = 1000;

const pending = new Map(); // channel -> timer
const streams = new Set(); // { end(), key }
const perKey = new Map(); // key -> count

function publish(channel) {
  if (pending.has(channel)) return;
  const t = setTimeout(() => {
    pending.delete(channel);
    bus.emit(channel);
  }, COALESCE_MS);
  t.unref?.();
  pending.set(channel, t);
}

const validId = (n) => Number.isInteger(Number(n)) && Number(n) > 0;

/**
 * Something changed in session `sessionId`. `scope`: 'monitors' (a
 * participant acted), 'class' (the instructor changed the session for
 * everyone) or { seat: participantId } (the instructor changed one seat).
 * Listeners hear each channel at most once per coalescing window.
 */
export function publishSessionChange(sessionId, scope = 'monitors') {
  if (!validId(sessionId)) return;
  const id = Number(sessionId);
  publish(`session:${id}`);
  if (scope === 'class') publish(`class:${id}`);
  else if (scope && typeof scope === 'object' && validId(scope.seat)) {
    publish(`seat:${Number(scope.seat)}`);
  }
}

/** Number of open streams (tests, diagnostics). */
export function openStreamCount() {
  return streams.size;
}

/**
 * Serve a live stream on `channels` (e.g. ['session:4'] for a monitor,
 * ['class:4', 'seat:17'] for a participant device).
 *
 * `key` identifies the caller for the per-identity cap (e.g. `seat:12`).
 * `check()` returns null while access is allowed, or `{ code, error }` to end
 * the stream (it runs on open, on every change and every CHECK_MS).
 */
export function openStream(req, res, { sessionId, channels, key, check }) {
  const denied = check();
  if (denied) {
    res.status(denied.status || 403).json({ error: denied.error, code: denied.code });
    return;
  }
  if (streams.size >= MAX_TOTAL || (perKey.get(key) || 0) >= MAX_PER_KEY) {
    res.status(429).json({ error: 'Too many live connections', code: 'TOO_MANY_STREAMS' });
    return;
  }

  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  let open = true;
  const write = (chunk) => {
    if (open) res.write(chunk);
  };
  const send = (event, data = {}) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const entry = { key, end: () => finish(null) };
  streams.add(entry);
  perKey.set(key, (perKey.get(key) || 0) + 1);

  function finish(reason) {
    if (!open) return;
    if (reason) send('end', reason);
    open = false;
    for (const c of channels) bus.off(c, onChange);
    clearInterval(heartbeat);
    clearInterval(recheck);
    streams.delete(entry);
    const n = (perKey.get(key) || 1) - 1;
    if (n > 0) perKey.set(key, n);
    else perKey.delete(key);
    res.end();
  }

  function stillAllowed() {
    let denied = null;
    try {
      denied = check();
    } catch (err) {
      log.error('live.check.failed', { err });
      denied = { code: 'SERVER_ERROR', error: 'Live updates stopped' };
    }
    if (denied) finish({ code: denied.code, error: denied.error });
    return !denied;
  }

  function onChange() {
    if (stillAllowed()) send('change', { at: new Date().toISOString() });
  }

  for (const c of channels) bus.on(c, onChange);
  const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
  const recheck = setInterval(stillAllowed, CHECK_MS);
  heartbeat.unref?.();
  recheck.unref?.();
  req.on('close', () => finish(null));

  // Clients reconnect after 5 s if the connection drops.
  write('retry: 5000\n\n');
  send('ready', { session: Number(sessionId) });
}

/** Graceful shutdown: end every stream so server.close() can complete. */
export function closeAllStreams() {
  for (const s of [...streams]) s.end();
  for (const t of pending.values()) clearTimeout(t);
  pending.clear();
}
