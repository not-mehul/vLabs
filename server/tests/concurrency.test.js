/**
 * Per-seat state is changed atomically (lib/participantUpdate.js): many
 * near-simultaneous requests from ONE seat never overwrite each other.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
before(async () => {
  h = await startServer();
});
after(() => h?.close());

test('50 concurrent hint, checkpoint and answer requests for one seat lose nothing', async () => {
  // Lab: three steps with 20 + 20 + 10 hints, then a checkpoint step.
  const hints = (n) => Array.from({ length: n }, (_, i) => ({ label: `H${i}`, text: `t${i}` }));
  const lab = await h.createTemplate({
    title: 'Concurrency lab',
    content: [
      {
        title: 'Only',
        steps: [
          { type: 'desk', title: 'A', body: 'a', hints: hints(20) },
          { type: 'desk', title: 'B', body: 'b', hints: hints(20) },
          { type: 'desk', title: 'C', body: 'c', hints: hints(10) },
          {
            type: 'computer',
            title: 'Check',
            body: 'c',
            checkpoint: { prompt: 'Type yes', answer: 'yes' },
          },
        ],
      },
    ],
  });
  const ls = await h.launch(lab.id);
  const seat = await h.join(ls.room_code, 'Con', 'Current');
  const hintCalls = [];
  for (const [sti, n] of [
    [0, 20],
    [1, 20],
    [2, 10],
  ]) {
    for (let hi = 0; hi < n; hi += 1) {
      hintCalls.push(
        h.call('/api/participant/hint', {
          method: 'POST',
          token: seat.token,
          body: { section_index: 0, step_index: sti, hint_index: hi },
        }),
      );
    }
  }
  // Wrong checkpoint attempts racing the hints: every one must be logged.
  const wrong = Array.from({ length: 20 }, (_, i) =>
    h.call('/api/participant/checkpoint', {
      method: 'POST',
      token: seat.token,
      body: { section_index: 0, step_index: 3, answer: `no ${i}` },
    }),
  );
  const results = await Promise.all([...hintCalls, ...wrong]);
  assert.ok(
    results.every((r) => r.status === 200),
    JSON.stringify(results.map((r) => r.status)),
  );
  const pid = await h.participantId(ls.id, seat.seat_number);
  const row = h.db.prepare('SELECT * FROM participants WHERE id = ?').get(pid);
  assert.equal(JSON.parse(row.hints_taken).length, 50, 'every hint recorded');
  assert.equal(JSON.parse(row.checkpoint_log).length, 20, 'every attempt logged');

  // Exam: 50 short questions answered all at once.
  const exam = await h.createTemplate({
    kind: 'exam',
    title: 'Concurrency exam',
    content: [
      {
        title: 'Part',
        items: Array.from({ length: 50 }, (_, i) => ({ type: 'short', prompt: `Q${i}` })),
      },
    ],
  });
  const es = await h.launch(exam.id);
  const examSeat = await h.join(es.room_code, 'Exam', 'Racer');
  const saves = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      h.call('/api/participant/exam/answer', {
        method: 'PUT',
        token: examSeat.token,
        body: { key: `0.${i}`, value: `answer ${i}` },
      }),
    ),
  );
  assert.ok(
    saves.every((r) => r.status === 200),
    JSON.stringify(saves.map((r) => r.status)),
  );
  const epid = await h.participantId(es.id, examSeat.seat_number);
  const answers = JSON.parse(
    h.db.prepare('SELECT answers FROM participants WHERE id = ?').get(epid).answers,
  );
  assert.equal(Object.keys(answers).length, 50, 'every answer saved');
  for (let i = 0; i < 50; i += 1) assert.equal(answers[`0.${i}`], `answer ${i}`);
});

test('updateParticipant refuses an async update and unknown columns, writing nothing', async () => {
  const { updateParticipant } = await import('../src/lib/participantUpdate.js');
  const any = h.db.prepare('SELECT id, hints_taken FROM participants LIMIT 1').get();
  assert.throws(
    () => updateParticipant(any.id, async () => ({ hints_taken: [] })),
    /must be synchronous/,
  );
  assert.throws(() => updateParticipant(any.id, () => ({ seat_number: 9 })), /cannot set/);
  const after = h.db.prepare('SELECT hints_taken FROM participants WHERE id = ?').get(any.id);
  assert.equal(after.hints_taken, any.hints_taken);
  assert.deepEqual(
    updateParticipant(-1, () => ({})),
    { row: null, changed: false },
  );
});
