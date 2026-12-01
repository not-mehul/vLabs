/**
 * exam_answer_events stays small (lib/answerHistory.js): one row per key per
 * 30 s while typing, caught up on leaving a section and on hand-in.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let examId;
before(async () => {
  h = await startServer();
  examId = (
    await h.createTemplate({
      kind: 'exam',
      title: 'History exam',
      content: [
        { title: 'One', items: [{ type: 'long', prompt: 'Essay' }] },
        { title: 'Two', items: [{ type: 'short', prompt: 'Port?', accepted: ['443'] }] },
      ],
    })
  ).id;
});
after(() => h?.close());

const eventsOf = (pid, key) =>
  h.db
    .prepare(
      'SELECT response, at FROM exam_answer_events WHERE participant_id = ? AND question_key = ? ORDER BY id',
    )
    .all(pid, key);

async function seat(first) {
  const s = await h.launch(examId);
  const j = await h.join(s.room_code, first, 'Writer');
  return { session: s, token: j.token, pid: await h.participantId(s.id, j.seat_number) };
}

const save = (token, key, value) =>
  h.call('/api/participant/exam/answer', { method: 'PUT', token, body: { key, value } });

test('200 saves of one key within 30 s write at most 2 rows; the hand-in is the last row', async () => {
  const { token, pid } = await seat('Many');
  for (let i = 1; i <= 200; i += 1) {
    const r = await save(token, '0.0', `draft ${'x'.repeat(i)}`);
    assert.equal(r.status, 200);
  }
  const final = `draft ${'x'.repeat(200)}`;
  const answers = JSON.parse(
    h.db.prepare('SELECT answers FROM participants WHERE id = ?').get(pid).answers,
  );
  assert.equal(answers['0.0'], final, 'the current answer is always saved');
  assert.equal(eventsOf(pid, '0.0').length, 1, 'only the first save is logged while typing');

  const sub = await h.call('/api/participant/exam/submit', { method: 'POST', token });
  assert.equal(sub.status, 200);
  const rows = eventsOf(pid, '0.0');
  assert.ok(rows.length <= 2, `${rows.length} rows`);
  assert.equal(rows.at(-1).response, final, 'the last row is the value handed in');
});

test('leaving a section catches its history up; an automatic hand-in does too', async () => {
  const { session, token, pid } = await seat('Mover');
  await save(token, '0.0', 'first');
  await save(token, '0.0', 'second');
  assert.equal(eventsOf(pid, '0.0').length, 1);
  const moved = await h.call('/api/participant/exam/progress', {
    method: 'POST',
    token,
    body: { section_index: 1 },
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual(
    eventsOf(pid, '0.0').map((r) => r.response),
    ['first', 'second'],
  );

  await save(token, '1.0', '44');
  await save(token, '1.0', '443');
  assert.deepEqual(
    eventsOf(pid, '1.0').map((r) => r.response),
    ['44'],
  );
  // Ending the session hands the exam in automatically, history included.
  const end = await h.call(`/api/sessions/${session.id}/terminate`, {
    method: 'POST',
    token: h.token,
  });
  assert.equal(end.status, 200);
  assert.deepEqual(
    eventsOf(pid, '1.0').map((r) => r.response),
    ['44', '443'],
  );
});

test('recordAnswerChange: a row per key at most every 30 s, none for an unchanged value', async () => {
  const { recordAnswerChange, ANSWER_EVENT_MIN_GAP_MS } =
    await import('../src/lib/answerHistory.js');
  const { pid } = await seat('Clock');
  const t0 = Date.parse('2026-11-17T10:00:00.000Z');
  const at = (ms) => new Date(t0 + ms).toISOString();
  assert.equal(recordAnswerChange(pid, '0.0', 'a', at(0)), true);
  assert.equal(recordAnswerChange(pid, '0.0', 'b', at(ANSWER_EVENT_MIN_GAP_MS - 1)), false);
  assert.equal(recordAnswerChange(pid, '0.0', 'c', at(ANSWER_EVENT_MIN_GAP_MS)), true);
  assert.equal(recordAnswerChange(pid, '0.0', 'c', at(5 * ANSWER_EVENT_MIN_GAP_MS)), false);
  assert.equal(recordAnswerChange(pid, '1.0', 'other key', at(1)), true);
  assert.deepEqual(
    eventsOf(pid, '0.0').map((r) => r.response),
    ['a', 'c'],
  );
});
