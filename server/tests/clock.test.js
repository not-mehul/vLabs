/**
 * Clock safety (lib/clock.js): no launches on an unsynchronised clock unless
 * confirmed, and a clock jump shifts running sessions' timers.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let clock;
before(async () => {
  h = await startServer();
  clock = await import('../src/lib/clock.js');
});
after(() => {
  clock?.setClockStatusProvider();
  clock?.setClocks();
  h?.close();
});

const lab = {
  title: 'Clock lab',
  content: [
    { title: 'One', steps: [{ type: 'desk', title: 'A', body: 'a' }] },
    {
      title: 'Two',
      // A checkpoint, so reaching this section does not complete the lab.
      steps: [{ type: 'desk', title: 'B', body: 'b', checkpoint: { prompt: 'p', answer: 'x' } }],
    },
  ],
};

test('an unsynchronised clock refuses a launch (409 CLOCK_UNSYNCED) unless confirmed', async () => {
  const t = await h.createTemplate(lab);
  clock.setClockStatusProvider(() => ({ synced: false, source: 'test' }));
  const status = await h.call('/api/server/clock', { token: h.token });
  assert.equal(status.status, 200);
  assert.equal(status.data.synced, false);

  const refused = await h.call('/api/sessions', {
    method: 'POST',
    token: h.token,
    body: { template_id: t.id },
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'CLOCK_UNSYNCED');
  const allowed = await h.call('/api/sessions', {
    method: 'POST',
    token: h.token,
    body: { template_id: t.id, allow_unsynced_clock: true },
  });
  assert.equal(allowed.status, 201);

  // Unknown (cannot be told) refuses nothing; synchronised refuses nothing.
  for (const synced of [null, true]) {
    clock.setClockStatusProvider(() => ({ synced, source: 'test' }));
    const ok = await h.call('/api/sessions', {
      method: 'POST',
      token: h.token,
      body: { template_id: t.id },
    });
    assert.equal(ok.status, 201, `synced: ${synced}`);
  }
  clock.setClockStatusProvider();
});

test('a clock jump over 60 s shifts active sessions, open breaks and open visits', async () => {
  const t = await h.createTemplate({ ...lab, title: 'Jump lab' });
  const s = await h.launch(t.id);
  const ended = await h.launch(t.id);
  await h.call(`/api/sessions/${ended.id}/terminate`, { method: 'POST', token: h.token });
  const seat = await h.join(s.room_code, 'Jump', 'Er');
  await h.call('/api/participant/progress', {
    method: 'POST',
    token: seat.token,
    body: { section_index: 1 },
  });
  const brk = await h.call(`/api/sessions/${s.id}/break`, {
    method: 'POST',
    token: h.token,
    body: { on: true },
  });
  assert.equal(brk.status, 200, JSON.stringify(brk.data));

  const read = () => ({
    session: h.db.prepare('SELECT expires_at, breaks FROM sessions WHERE id = ?').get(s.id),
    ended: h.db.prepare('SELECT expires_at FROM sessions WHERE id = ?').get(ended.id),
    seat: h.db
      .prepare('SELECT section_entered_at FROM participants WHERE session_id = ?')
      .get(s.id),
  });
  const before = read();

  // Injectable clocks: the wall clock and the monotonic clock, in ms.
  let wall = Date.now();
  let mono = 1_000_000;
  clock.setClocks({ wall: () => wall, mono: () => mono });
  assert.equal(clock.checkClockJump(), 0, 'first check sets the baseline');

  // 10 s pass on both clocks, plus 30 s of wall-clock drift: not a jump.
  wall += 40_000;
  mono += 10_000;
  assert.equal(clock.checkClockJump(), 0);
  assert.deepEqual(read(), before);

  // NTP corrects the clock by +2 h while 10 s pass.
  const jump = 2 * 3600_000;
  wall += 10_000 + jump;
  mono += 10_000;
  assert.equal(clock.checkClockJump(), jump);
  const shifted = read();
  const plus = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
  assert.equal(shifted.session.expires_at, plus(before.session.expires_at, jump));
  assert.equal(
    JSON.parse(shifted.session.breaks).at(-1).start,
    plus(JSON.parse(before.session.breaks).at(-1).start, jump),
  );
  assert.equal(shifted.seat.section_entered_at, plus(before.seat.section_entered_at, jump));
  assert.deepEqual(shifted.ended, before.ended, 'ended sessions are left alone');

  // And back: a jump of -2 h restores them.
  wall -= jump;
  mono += 1_000;
  assert.ok(clock.checkClockJump() < -60_000);
  const back = read();
  // 1 s of real time passed on both clocks: within a second of the original.
  assert.ok(
    Math.abs(Date.parse(back.session.expires_at) - Date.parse(before.session.expires_at)) <= 1000,
  );
  clock.setClocks();
});
