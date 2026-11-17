import db from '../db/index.js';
import { describeResponse, listQuestions, listTasks } from '../../../shared/exam-schema.js';
import { jsonObject } from './json.js';
import { parseUtc } from './time.js';

/**
 * Exam answer history (exam_answer_events), kept small.
 *
 * The current answer always lives in participants.answers. The history is
 * for the instructor ("how did this answer change?") and used to get a row
 * for every autosave: a participant typing a long answer wrote one row every
 * couple of seconds, 100 seats × 40 minutes of that. Now a key gets a row
 * only when its value changed since the key's last row AND
 *
 *   - at least ANSWER_EVENT_MIN_GAP_MS have passed since that row (or there
 *     is none yet), or
 *   - the participant moves to another section (keys of the section left), or
 *   - the exam is handed in, by the participant or automatically at the end
 *     of the session (every key),
 *
 * so the last row of every key is always the value that was handed in.
 * Everything here runs inside the caller's updateParticipant transaction.
 */

export const ANSWER_EVENT_MIN_GAP_MS = 30_000;

/** History rows kept per question per seat (oldest dropped beyond this). */
const MAX_EVENTS_PER_QUESTION = 200;

const q = {
  last: db.prepare(
    `SELECT response, at FROM exam_answer_events
      WHERE participant_id = ? AND question_key = ? ORDER BY id DESC LIMIT 1`,
  ),
  insert: db.prepare(
    'INSERT INTO exam_answer_events (participant_id, question_key, response, at) VALUES (?, ?, ?, ?)',
  ),
  count: db.prepare(
    'SELECT COUNT(*) AS n FROM exam_answer_events WHERE participant_id = ? AND question_key = ?',
  ),
  trim: db.prepare(
    `DELETE FROM exam_answer_events
      WHERE participant_id = ? AND question_key = ? AND id NOT IN (
        SELECT id FROM exam_answer_events WHERE participant_id = ? AND question_key = ?
         ORDER BY id DESC LIMIT ${MAX_EVENTS_PER_QUESTION})`,
  ),
};

/** How a key's value is written in the history: the response as text, or Ticked/Unticked. */
export function loggedResponse(entry, value) {
  if (!entry.q) return value ? 'Ticked' : 'Unticked';
  return describeResponse(entry.q, value).slice(0, 500);
}

function insert(pid, key, response, now) {
  q.insert.run(pid, key, response, now);
  if (q.count.get(pid, key).n > MAX_EVENTS_PER_QUESTION) q.trim.run(pid, key, pid, key);
}

/**
 * An autosave changed `key` to `response`: write a row unless the key's last
 * row is less than ANSWER_EVENT_MIN_GAP_MS old (a flush catches it up later).
 *
 * @returns {boolean} true when a row was written
 */
export function recordAnswerChange(pid, key, response, now) {
  const last = q.last.get(pid, key);
  if (last && last.response === response) return false;
  if (last && parseUtc(now) - parseUtc(last.at) < ANSWER_EVENT_MIN_GAP_MS) return false;
  insert(pid, key, response, now);
  return true;
}

/**
 * Bring the history of these keys up to date with the seat's answers: a row
 * for every key whose current value differs from its last row. `onlySection`
 * limits it to the keys of one section (the one being left).
 *
 * @returns {number} rows written
 */
export function flushAnswerHistory(seat, content, now, { onlySection = null } = {}) {
  const answers = jsonObject(seat.answers);
  let n = 0;
  for (const entry of [...listQuestions(content), ...listTasks(content)]) {
    if (onlySection !== null && entry.si !== onlySection) continue;
    const value = answers[entry.key] ?? null;
    const response = loggedResponse(entry, value);
    const last = q.last.get(seat.id, entry.key);
    // Never answered and nothing logged: nothing to record.
    if (!last && value === null) continue;
    if (last && last.response === response) continue;
    insert(seat.id, entry.key, response, now);
    n += 1;
  }
  return n;
}
