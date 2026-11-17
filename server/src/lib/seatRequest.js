import db from '../db/index.js';
import { nowIso } from './time.js';

/**
 * Helpers shared by the participant routes (labs, routes/participant.js;
 * exams, routes/exam.js).
 */

const q = {
  // Presence heartbeat, written at most every TOUCH_EVERY_MS per seat: with
  // synchronous=FULL every write is an fsync, and status polls would otherwise
  // add a write per seat every 15 s for no information gain.
  touch: db.prepare('UPDATE participants SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?'),
};

const TOUCH_EVERY_MS = 10_000;

/** Record presence (throttled; see q.touch). */
export function touchSeat(id, now = nowIso()) {
  q.touch.run(now, id, new Date(Date.parse(now) - TOUCH_EVERY_MS).toISOString());
}

/** No-store headers so rendered content is never cached to disk. */
export function noStore(res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
}
