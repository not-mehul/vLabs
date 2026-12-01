/**
 * Join limits for a class behind one NAT (middleware/joinLimits.js): a join
 * storm with typos goes through; failures for one room do not lock out
 * another; code scanning is still capped per address; the owner can reset a
 * room's lockouts. Each test joins from its own address (X-Forwarded-For,
 * with TRUST_PROXY=1 as behind Caddy).
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let labId;
before(async () => {
  h = await startServer({ TRUST_PROXY: '1' });
  labId = (
    await h.createTemplate({
      title: 'Join lab',
      content: [{ title: 'Only', steps: [{ type: 'desk', title: 'A', body: 'a' }] }],
    })
  ).id;
});
after(() => h?.close());

const joinFrom = (ip, room, first, last) =>
  h.call('/api/participant/join', {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: { room_code: room, first_name: first, last_name: last },
  });

function typoOf(code) {
  const d = (Number(code[5]) + 1) % 10;
  return code.slice(0, 5) + d;
}

test('100 joins in a minute from one address, 20% mistyping the code first: 100 seats, no 429', async () => {
  const s = await h.launch(labId);
  const ip = '203.0.113.10';
  const results = await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      if (i % 5 === 0) {
        const wrong = await joinFrom(ip, typoOf(s.room_code), 'Storm', `Seat ${i}`);
        assert.equal(wrong.status, 401, JSON.stringify(wrong.data));
        assert.equal(typeof wrong.data.attempts_left, 'number');
      }
      return joinFrom(ip, s.room_code, 'Storm', `Seat ${i}`);
    }),
  );
  assert.deepEqual(
    results.filter((r) => r.status !== 200).map((r) => r.status),
    [],
  );
  const seats = new Set(results.map((r) => r.data.seat_number));
  assert.equal(seats.size, 100);
});

test('failed joins to one room lock that room only; the owner can reset them', async () => {
  const roomA = await h.launch(labId);
  const roomB = await h.launch(labId);
  const ip = '203.0.113.20';
  // Failures for a live room: e.g. an empty first name.
  let last;
  for (let i = 0; i < 20; i += 1) {
    last = await joinFrom(ip, roomA.room_code, '', 'Nobody');
    assert.equal(last.status, 400);
  }
  assert.equal(last.data.attempts_left, 0);
  const locked = await joinFrom(ip, roomA.room_code, 'Real', 'Person');
  assert.equal(locked.status, 429);
  assert.equal(locked.data.code, 'JOIN_LIMIT');
  // Another room from the same network, and room A from another network.
  assert.equal((await joinFrom(ip, roomB.room_code, 'Real', 'Person')).status, 200);
  assert.equal((await joinFrom('203.0.113.21', roomA.room_code, 'Other', 'Net')).status, 200);

  // The monitor shows the failures per network.
  const detail = await h.call(`/api/sessions/${roomA.id}`, { token: h.token });
  const jf = detail.data.join_failures;
  assert.equal(jf.limit, 20);
  const net = jf.networks.find((n) => n.ip === ip);
  assert.ok(net.failed >= 20);
  assert.equal(net.locked, true);

  // Only the owner resets.
  const made = await h.call('/api/auth/instructors', {
    method: 'POST',
    token: h.token,
    body: { username: 'colleague', password: 'colleague-password' },
  });
  assert.equal(made.status, 201);
  const colleague = await h.call('/api/auth/login', {
    method: 'POST',
    body: { username: 'colleague', password: 'colleague-password' },
  });
  const notOwner = await h.call(`/api/sessions/${roomA.id}/reset-join-limits`, {
    method: 'POST',
    token: colleague.data.token,
  });
  assert.equal(notOwner.status, 403);
  const reset = await h.call(`/api/sessions/${roomA.id}/reset-join-limits`, {
    method: 'POST',
    token: h.token,
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.networks_reset, 1);
  assert.equal(reset.data.join_failures.total, 0);
  assert.equal((await joinFrom(ip, roomA.room_code, 'Real', 'Person')).status, 200);
});

test('guessing codes is still capped per address; the right code still joins', async () => {
  const s = await h.launch(labId);
  const ip = '203.0.113.30';
  let n = 0;
  let res;
  // Codes that are not live rooms.
  for (let code = 100000; n < 50; code += 1) {
    const c = String(code);
    if (h.db.prepare('SELECT 1 FROM sessions WHERE room_code = ? AND is_active = 1').get(c))
      continue;
    res = await joinFrom(ip, c, 'Guess', 'Er');
    assert.equal(res.status, 401);
    n += 1;
  }
  assert.equal(res.data.attempts_left, 0);
  const blocked = await joinFrom(ip, '099999', 'Guess', 'Er');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.code, 'JOIN_LIMIT');
  // The classmates typing the live code are not affected.
  assert.equal((await joinFrom(ip, s.room_code, 'Right', 'Code')).status, 200);
});
