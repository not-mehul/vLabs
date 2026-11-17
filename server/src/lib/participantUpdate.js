import db from '../db/index.js';

/**
 * The ONE way to change a participant row's per-seat state.
 *
 * Several columns hold JSON that handlers read, change and write back
 * (PARTICIPANT_JSON_COLUMNS). Two requests from one seat arriving together —
 * a double-tapped hint, autosaves racing a checkpoint — must never overwrite
 * each other's change. updateParticipant re-reads the row and writes the
 * patch inside one IMMEDIATE transaction, and refuses an async update
 * function, so nothing can run between the read and the write.
 *
 * ESLint enforces it: SQL that writes one of these columns anywhere else in
 * server/src is an error (eslint.config.js, no-restricted-syntax).
 *
 *   const { row, result } = updateParticipant(id, (p) => {
 *     const taken = new Set(jsonArray(p.hints_taken));
 *     taken.add(key);
 *     return { hints_taken: [...taken], last_seen_at: now };   // or null: no change
 *   });
 */

export const PARTICIPANT_JSON_COLUMNS = Object.freeze([
  'completed_checkpoints',
  'captured_values',
  'checkpoint_log',
  'section_times',
  'hints_taken',
  'revealed_solutions',
  'answers',
  'answer_meta',
  'grades',
  'name_log',
]);

const JSON_COLUMNS = new Set(PARTICIPANT_JSON_COLUMNS);

/** Plain columns a patch may set alongside the JSON ones. */
const WRITABLE = new Set([
  ...PARTICIPANT_JSON_COLUMNS,
  'current_section',
  'max_section',
  'section_entered_at',
  'last_seen_at',
  'completed_at',
  'finished_at',
  'submitted_at',
  'auto_submitted',
  // A name corrected by the instructor (routes/sessions.js).
  'first_name',
  'last_name',
  'name_key',
]);

const byId = db.prepare('SELECT * FROM participants WHERE id = ?');

/** One prepared UPDATE per distinct set of columns (there are only a few). */
const statements = new Map();
function updateFor(columns) {
  const key = columns.join(',');
  let stmt = statements.get(key);
  if (!stmt) {
    stmt = db.prepare(
      `UPDATE participants SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
    );
    statements.set(key, stmt);
  }
  return stmt;
}

const run = db.transaction((id, fn) => {
  const row = byId.get(id);
  if (!row) return { row: null, changed: false };
  const patch = fn(row);
  if (patch && typeof patch.then === 'function') {
    throw new TypeError('updateParticipant: the update function must be synchronous');
  }
  if (!patch) return { row, changed: false };
  const columns = Object.keys(patch)
    .filter((c) => patch[c] !== undefined)
    .sort();
  for (const c of columns) {
    if (!WRITABLE.has(c)) throw new TypeError(`updateParticipant: cannot set "${c}"`);
  }
  if (!columns.length) return { row, changed: false };
  const values = columns.map((c) =>
    JSON_COLUMNS.has(c) && typeof patch[c] !== 'string' ? JSON.stringify(patch[c]) : patch[c],
  );
  updateFor(columns).run(...values, id);
  const next = { ...row };
  columns.forEach((c, i) => {
    next[c] = values[i];
  });
  return { row: next, changed: true };
});

/**
 * Read participant `id`, let `fn(row)` return the columns to change (or
 * null/undefined for none), and write them — atomically. JSON columns may be
 * given as objects/arrays (they are stringified). `fn` may throw (e.g. an
 * httpError) to abort with nothing written. It must be synchronous.
 *
 * @returns {{ row: object|null, changed: boolean }} the row as it now is
 *          (null when there is no such participant)
 */
export function updateParticipant(id, fn) {
  return run.immediate(id, fn);
}
