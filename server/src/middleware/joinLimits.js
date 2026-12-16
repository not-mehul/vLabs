import { rateLimit } from 'express-rate-limit';
import db from '../db/index.js';
import { ipKey, limiterDefaults } from './rateLimit.js';

/**
 * Rate limits on POST /api/participant/join, built for a whole class joining
 * at once from ONE address (a school NAT) while still capping code guessing:
 *
 * - joinFloodLimiter: every join from an address, 300 a minute. A 100-seat
 *   class joining within a minute, typos and all, is well inside it.
 * - joinRoomLimiter: FAILED joins to a real room, per address + room code,
 *   20 per 5 minutes. A failure for one room (a mistyped name, a seat taken
 *   on another device) never locks the same network out of another room.
 *   The room's monitor lists these failures and its owner can reset them
 *   (POST /sessions/:id/reset-join-limits).
 * - joinScanLimiter: failed joins with a code that is NOT a live room, per
 *   address, 50 per 5 minutes: guessing codes stays capped per IP. A request
 *   with a live room's code is never counted or refused by it, so typos
 *   from the class cannot lock out the classmates typing the right code.
 *
 * Failures responses carry `attempts_left` (routes/participant.js) so the join
 * page can warn when someone is close to a limit.
 */

export const JOIN_LIMITS = Object.freeze({
  flood: 300,
  floodWindowMs: 60_000,
  room: 20,
  roomWindowMs: 5 * 60_000,
  scan: 50,
  scanWindowMs: 5 * 60_000,
});

const liveRoom = db.prepare('SELECT id FROM sessions WHERE room_code = ? AND is_active = 1');

const codeOf = (req) => String(req.body?.room_code ?? '').trim();

/** The live session the request names (looked up once per request), or null. */
function roomOf(req) {
  if (req.joinRoom === undefined) {
    const code = codeOf(req);
    req.joinRoom = /^\d{6}$/.test(code) ? liveRoom.get(code) || null : null;
  }
  return req.joinRoom;
}

const roomKey = (req, sessionId = roomOf(req)?.id) => `${ipKey(req)}|room:${sessionId}`;

const refused = (error) => ({ error, code: 'JOIN_LIMIT', attempts_left: 0 });

export const joinFloodLimiter = rateLimit({
  ...limiterDefaults,
  keyGenerator: ipKey,
  windowMs: JOIN_LIMITS.floodWindowMs,
  limit: JOIN_LIMITS.flood,
  message: refused('Too many join requests from this network. Try again in a minute.'),
});

export const joinRoomLimiter = rateLimit({
  ...limiterDefaults,
  keyGenerator: (req) => roomKey(req),
  skip: (req) => !roomOf(req),
  windowMs: JOIN_LIMITS.roomWindowMs,
  limit: JOIN_LIMITS.room,
  skipSuccessfulRequests: true,
  requestPropertyName: 'joinRoomLimit',
  // Ask your instructor: they can reset it from the session monitor.
  message: refused(
    'Too many failed attempts to join this session from this network. Ask your instructor to reset them, or wait a few minutes.',
  ),
});

export const joinScanLimiter = rateLimit({
  ...limiterDefaults,
  keyGenerator: (req) => `scan:${ipKey(req)}`,
  skip: (req) => Boolean(roomOf(req)),
  windowMs: JOIN_LIMITS.scanWindowMs,
  limit: JOIN_LIMITS.scan,
  skipSuccessfulRequests: true,
  requestPropertyName: 'joinScanLimit',
  message: refused('Too many join attempts with room codes that do not exist. Wait a few minutes.'),
});

/** Attempts left before the limit that applies to this (failed) request. */
export function attemptsLeft(req) {
  const info = req.joinRoomLimit || req.joinScanLimit;
  return info ? Math.max(0, info.limit - info.used) : null;
}

/* ------------------------------------------------------------------------ */
/*  Per-room view for the monitor                                            */
/* ------------------------------------------------------------------------ */

/** sessionId → Map(ipKey → { ip, times: number[] }) of failed joins (in memory). */
const failures = new Map();

function prune(entry, now) {
  entry.times = entry.times.filter((t) => now - t < JOIN_LIMITS.roomWindowMs);
}

/**
 * Remember failed joins to live rooms, for the monitor. Mounted before the
 * limiters so a join refused by them (429) is recorded too.
 */
export function trackJoinFailures(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode < 400) return;
    const room = roomOf(req);
    if (!room) return;
    const now = Date.now();
    let byIp = failures.get(room.id);
    if (!byIp) failures.set(room.id, (byIp = new Map()));
    const key = ipKey(req);
    const entry = byIp.get(key) || { ip: req.ip || 'unknown', times: [] };
    prune(entry, now);
    entry.times.push(now);
    entry.times = entry.times.slice(-JOIN_LIMITS.room * 2);
    byIp.set(key, entry);
  });
  next();
}

/**
 * Failed joins to one session over the last 5 minutes, per network:
 * { window_minutes, limit, total, networks: [{ ip, failed, locked, last_at }] }.
 */
export function joinFailures(sessionId) {
  const now = Date.now();
  const networks = [];
  for (const entry of failures.get(sessionId)?.values() || []) {
    prune(entry, now);
    if (!entry.times.length) continue;
    networks.push({
      ip: entry.ip,
      failed: entry.times.length,
      locked: entry.times.length >= JOIN_LIMITS.room,
      last_at: new Date(entry.times[entry.times.length - 1]).toISOString(),
    });
  }
  networks.sort((a, b) => b.failed - a.failed);
  return {
    window_minutes: JOIN_LIMITS.roomWindowMs / 60_000,
    limit: JOIN_LIMITS.room,
    total: networks.reduce((n, x) => n + x.failed, 0),
    networks,
  };
}

/**
 * Forget this session's failed joins and lift its per-room lockouts.
 *
 * @returns {Promise<number>} networks reset
 */
export async function resetJoinLimits(sessionId) {
  const byIp = failures.get(sessionId);
  failures.delete(sessionId);
  let n = 0;
  for (const key of byIp?.keys() || []) {
    await joinRoomLimiter.resetKey(`${key}|room:${sessionId}`);
    n += 1;
  }
  return n;
}
