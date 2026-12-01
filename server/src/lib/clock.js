import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import db from '../db/index.js';
import config from '../config.js';
import { log } from './logger.js';
import { jsonArray } from './json.js';
import { parseUtc } from './time.js';

/**
 * Clock safety for a Raspberry Pi, which has no real-time clock: after a
 * power cut it boots with the time it last saved and only corrects it once
 * NTP answers. A session launched before then gets a wrong expiry, and when
 * the clock does jump every running timer is off by the jump.
 *
 * 1. clockStatus(): is the system clock synchronised? POST /sessions refuses
 *    to launch while it is not (409 CLOCK_UNSYNCED, unless the instructor
 *    confirms), and the dashboard shows a banner.
 * 2. checkClockJump(): compares how far the wall clock moved with how far the
 *    monotonic clock moved. A difference over 60 s is a clock jump: every
 *    active session's expiry, open break and open section visits are shifted
 *    by it, so remaining time and time-on-section are what they were.
 *    Run every 10 s (index.js) and before every request (app.js), so nothing
 *    acts on a jumped clock for long.
 */

/* ------------------------------------------------------------------------ */
/*  1. Synchronised?                                                         */
/* ------------------------------------------------------------------------ */

const CACHE_MS = 30_000;
let cached = null; // { synced, source, checkedAt }

/**
 * The real check. Linux: `timedatectl show -p NTPSynchronized --value`
 * ("yes" / "no"); where timedatectl is missing, systemd-timesyncd's
 * /run/systemd/timesync/synchronized flag; if neither answers, unknown.
 * Elsewhere (a Mac running the dev server) the clock is assumed synchronised.
 */
function systemClockStatus() {
  if (!config.clockSyncCheck) return { synced: true, source: 'not checked' };
  if (process.platform !== 'linux') return { synced: true, source: 'assumed' };
  try {
    const out = execFileSync('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out === 'yes') return { synced: true, source: 'timedatectl' };
    if (out === 'no') return { synced: false, source: 'timedatectl' };
  } catch {
    /* fall through */
  }
  try {
    fs.accessSync('/run/systemd/timesync/synchronized');
    return { synced: true, source: 'timesyncd' };
  } catch {
    /* not there */
  }
  return { synced: null, source: 'unknown' };
}

let provider = systemClockStatus;

/**
 * { synced: true | false | null, source, checked_at } — null when it cannot
 * be told (then nothing is refused). Cached for 30 s.
 */
export function clockStatus() {
  const now = Date.now();
  if (!cached || now - cached.checkedAt > CACHE_MS || now < cached.checkedAt) {
    let s;
    try {
      s = provider();
    } catch {
      s = { synced: null, source: 'unknown' };
    }
    cached = { synced: s.synced, source: s.source, checkedAt: now };
  }
  return {
    synced: cached.synced,
    source: cached.source,
    checked_at: new Date(cached.checkedAt).toISOString(),
  };
}

/** Tests: replace the check (pass nothing to restore it). Clears the cache. */
export function setClockStatusProvider(fn) {
  provider = fn || systemClockStatus;
  cached = null;
}

/* ------------------------------------------------------------------------ */
/*  2. Jumps                                                                 */
/* ------------------------------------------------------------------------ */

export const JUMP_THRESHOLD_MS = 60_000;

const q = {
  active: db.prepare('SELECT id, expires_at, breaks FROM sessions WHERE is_active = 1'),
  setExpiry: db.prepare('UPDATE sessions SET expires_at = ?, breaks = ? WHERE id = ?'),
  shiftVisits: db.prepare(
    `UPDATE participants SET section_entered_at = ?
      WHERE id = ?`,
  ),
  openVisits: db.prepare(
    `SELECT id, section_entered_at FROM participants
      WHERE session_id = ? AND section_entered_at IS NOT NULL
        AND completed_at IS NULL AND submitted_at IS NULL`,
  ),
};

const shiftIso = (iso, ms) => {
  const t = parseUtc(iso);
  return Number.isNaN(t) ? iso : new Date(t + ms).toISOString();
};

/**
 * Move every active session's timers by `ms` (the jump): its expiry, the
 * start of a break still running, and the start of each open section visit.
 * Closed breaks and stored section times are history and stay as they are.
 *
 * @returns {number} sessions shifted
 */
export const shiftActiveSessions = db.transaction((ms) => {
  const sessions = q.active.all();
  for (const s of sessions) {
    const breaks = jsonArray(s.breaks).map((b) =>
      b && b.start && !b.end ? { ...b, start: shiftIso(b.start, ms) } : b,
    );
    q.setExpiry.run(shiftIso(s.expires_at, ms), JSON.stringify(breaks), s.id);
    for (const p of q.openVisits.all(s.id)) {
      q.shiftVisits.run(shiftIso(p.section_entered_at, ms), p.id);
    }
  }
  return sessions.length;
});

let clocks = { wall: () => Date.now(), mono: () => performance.now() };
let last = null; // { wall, mono }

/**
 * Compare the two clocks since the last check; on a jump over 60 s, shift
 * the active sessions and log it. Cheap (two clock reads) unless it jumped.
 *
 * @returns {number} the jump in ms (0 when none)
 */
export function checkClockJump() {
  const now = { wall: clocks.wall(), mono: clocks.mono() };
  const prev = last;
  last = now;
  if (!prev) return 0;
  const jump = now.wall - prev.wall - (now.mono - prev.mono);
  if (Math.abs(jump) <= JUMP_THRESHOLD_MS) return 0;
  let shifted = 0;
  try {
    shifted = shiftActiveSessions(jump);
  } catch (err) {
    log.error('clock.jump.shift_failed', { err, jump_ms: Math.round(jump) });
  }
  // A jump usually means NTP just corrected the clock: re-check soon.
  cached = null;
  log.warn('clock.jump', {
    jump_ms: Math.round(jump),
    sessions_shifted: shifted,
    from: new Date(prev.wall + (now.mono - prev.mono)).toISOString(),
    to: new Date(now.wall).toISOString(),
  });
  return jump;
}

/** Tests: use these clocks (functions returning ms); pass nothing to restore. */
export function setClocks(next) {
  clocks = next || { wall: () => Date.now(), mono: () => performance.now() };
  last = null;
}
