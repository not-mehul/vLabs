/**
 * Correcting a participant's name after they joined (item 14):
 * PUT /api/sessions/:id/participants/:pid/name.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let colleague;
before(async () => {
  h = await startServer();
  const made = await h.call('/api/auth/instructors', {
    method: 'POST',
    token: h.token,
    body: { username: 'colleague', password: 'colleague-password' },
  });
  assert.equal(made.status, 201);
  colleague = (
    await h.call('/api/auth/login', {
      method: 'POST',
      body: { username: 'colleague', password: 'colleague-password' },
    })
  ).data.token;
});
after(() => h?.close());

const rename = (sid, pid, first, last, token = h.token) =>
  h.call(`/api/sessions/${sid}/participants/${pid}/name`, {
    method: 'PUT',
    token,
    body: { first_name: first, last_name: last },
  });

test('lab: rename keeps the seat and progress, re-resolves formulas, and is logged', async () => {
  const t = await h.createTemplate({
    title: 'Rename lab',
    variables: [{ name: 'USERNAME', expression: "lower(first_name) + '.' + lower(last_name)" }],
    content: [
      {
        title: 'Sign in',
        steps: [
          {
            type: 'computer',
            title: 'Account',
            body: 'Sign in as {{ USERNAME }} ({{ FULL_NAME }}).',
            hints: [{ label: 'Where?', text: 'Top right.' }],
            checkpoint: { prompt: 'Your user name', answer: '{{ USERNAME }}' },
          },
        ],
      },
    ],
  });
  const s = await h.launch(t.id);
  const seat = await h.join(s.room_code, 'Jon', 'Smiht');
  const other = await h.join(s.room_code, 'Ada', 'Lovelace');
  const pid = await h.participantId(s.id, seat.seat_number);
  await h.call('/api/participant/hint', {
    method: 'POST',
    token: seat.token,
    body: { section_index: 0, step_index: 0, hint_index: 0 },
  });
  const body = async (token) =>
    (await h.call('/api/participant/content', { token })).data.sections[0].steps[0].body;
  assert.match(await body(seat.token), /jon\.smiht/);

  const res = await rename(s.id, pid, '  Jon ', 'Smith');
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.name, 'Jon Smith');
  assert.equal(res.data.seat_number, seat.seat_number);

  // The participant's page learns of it from /status and reloads.
  const status = await h.call('/api/participant/status', { token: seat.token });
  assert.equal(status.data.first_name, 'Jon');
  assert.equal(status.data.last_name, 'Smith');
  assert.match(await body(seat.token), /Sign in as jon\.smith \(Jon Smith\)/);
  // …and the checkpoint now expects the new value.
  const cp = await h.call('/api/participant/checkpoint', {
    method: 'POST',
    token: seat.token,
    body: { section_index: 0, step_index: 0, answer: 'jon.smith' },
  });
  assert.equal(cp.data.correct, true);

  // Seat and progress unchanged; the change is logged and exported.
  const detail = await h.call(`/api/sessions/${s.id}/participants/${pid}`, { token: h.token });
  assert.equal(detail.data.seat_number, seat.seat_number);
  assert.equal(detail.data.hints.length, 1);
  assert.equal(detail.data.name_changes.length, 1);
  const change = detail.data.name_changes[0];
  assert.deepEqual(change.from, { first_name: 'Jon', last_name: 'Smiht' });
  assert.deepEqual(change.to, { first_name: 'Jon', last_name: 'Smith' });
  assert.equal(change.by, 'instructor');
  assert.ok(change.at);
  const exp = await h.call(`/api/sessions/${s.id}/export`, { token: h.token });
  const row = exp.data.participants.find((p) => p.number === seat.seat_number);
  assert.equal(row.name, 'Jon Smith');
  assert.equal(row.name_changes.length, 1);

  // Rejoin works with the new name (same seat), not the old one (a new seat).
  const back = await h.join(s.room_code, 'jon', 'SMITH');
  assert.equal(back.resumed, true);
  assert.equal(back.seat_number, seat.seat_number);
  const old = await h.join(s.room_code, 'Jon', 'Smiht');
  assert.equal(old.resumed, false);
  assert.notEqual(old.seat_number, seat.seat_number);

  // A name another seat has is refused; a change of case only is fine.
  const clash = await rename(s.id, pid, 'ada', 'LOVELACE');
  assert.equal(clash.status, 409);
  assert.equal(clash.data.code, 'NAME_IN_USE');
  assert.equal((await rename(s.id, pid, 'JON', 'smith')).status, 200);
  assert.equal((await rename(s.id, pid, '', 'Smith')).status, 400);
  assert.ok(other.seat_number);

  // Only the session's owner; also once the session has ended.
  const notOwner = await rename(s.id, pid, 'Jo', 'Smith', colleague);
  assert.equal(notOwner.status, 403);
  await h.call(`/api/sessions/${s.id}/terminate`, { method: 'POST', token: h.token });
  assert.equal((await rename(s.id, pid, 'Jonathan', 'Smith')).status, 200);
});

test('exam: rename keeps the device binding', async () => {
  const t = await h.createTemplate({
    kind: 'exam',
    title: 'Rename exam',
    content: [{ title: 'One', items: [{ type: 'short', prompt: 'Name?' }] }],
  });
  const s = await h.launch(t.id);
  const seat = await h.join(s.room_code, 'Grace', 'Hoper');
  const pid = await h.participantId(s.id, seat.seat_number);
  assert.equal((await rename(s.id, pid, 'Grace', 'Hopper')).status, 200);
  // Another device with the new name is still refused…
  const elsewhere = await h.call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.room_code, first_name: 'Grace', last_name: 'Hopper' },
  });
  assert.equal(elsewhere.status, 409);
  assert.equal(elsewhere.data.code, 'SEAT_TAKEN');
  // …while the device that holds the seat's key resumes it under the new name.
  const resumed = await h.join(s.room_code, 'Grace', 'Hopper', { resume_key: seat.resume_key });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.seat_number, seat.seat_number);
  const view = await h.call('/api/participant/exam', { token: resumed.token });
  assert.equal(view.data.last_name, 'Hopper');
});
