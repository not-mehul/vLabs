/**
 * Time on optional sections (item 13): kept out of progress, but counted and
 * shown everywhere time is — per participant, the section drawer's
 * statistics, total time and the exports — for labs and exams.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
before(async () => {
  h = await startServer();
});
after(() => h?.close());

/** Pretend the seat has been on its current section for `seconds` (and joined then, `joined`). */
function backdateVisit(pid, seconds, { joined = false } = {}) {
  const at = new Date(Date.now() - seconds * 1000).toISOString();
  h.db.prepare('UPDATE participants SET section_entered_at = ? WHERE id = ?').run(at, pid);
  if (joined) {
    const j = new Date(Date.now() - (joined === true ? seconds : joined) * 1000).toISOString();
    h.db.prepare('UPDATE participants SET joined_at = ? WHERE id = ?').run(j, pid);
  }
}

const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= 3, `${label}: ${actual} ≈ ${expected}`);

test('lab: an optional section opened after completing the lab has its time counted', async () => {
  const t = await h.createTemplate({
    title: 'Optional lab',
    content: [
      {
        title: 'Core',
        steps: [
          { type: 'desk', title: 'A', body: 'a', checkpoint: { prompt: 'p', answer: 'core' } },
        ],
      },
      {
        title: 'Bonus',
        optional: true,
        steps: [
          { type: 'desk', title: 'B', body: 'b', checkpoint: { prompt: 'p', answer: 'bonus' } },
        ],
      },
    ],
  });
  const s = await h.launch(t.id);
  const seat = await h.join(s.room_code, 'Opt', 'Ional');
  const pid = await h.participantId(s.id, seat.seat_number);
  const post = (p, body) => h.call(p, { method: 'POST', token: seat.token, body });

  backdateVisit(pid, 300, { joined: true });
  const core = await post('/api/participant/checkpoint', {
    section_index: 0,
    step_index: 0,
    answer: 'core',
  });
  assert.equal(core.data.completed, true, 'the lab is complete without the optional section');
  // Opens the optional section, works in it for 2 minutes and clears it.
  assert.equal((await post('/api/participant/progress', { section_index: 1 })).status, 200);
  backdateVisit(pid, 120);
  const bonus = await post('/api/participant/checkpoint', {
    section_index: 1,
    step_index: 0,
    answer: 'bonus',
  });
  assert.equal(bonus.data.correct, true);

  // Live (still on it): monitor row, drawer, section drawer.
  const detail = await h.call(`/api/sessions/${s.id}`, { token: h.token });
  const row = detail.data.participants[0];
  near(row.section_seconds[0], 300, 'core seconds');
  near(row.section_seconds[1], 120, 'optional seconds (live)');
  near(row.total_seconds, 420, 'total includes the optional section');
  assert.equal(row.progress_pct, 100, 'progress leaves the optional section out');

  // Leaves it: the visit is stored.
  assert.equal((await post('/api/participant/progress', { section_index: 0 })).status, 200);
  const stored = JSON.parse(
    h.db.prepare('SELECT section_times FROM participants WHERE id = ?').get(pid).section_times,
  );
  near(stored['1'], 120, 'stored optional seconds');

  const drawer = await h.call(`/api/sessions/${s.id}/participants/${pid}`, { token: h.token });
  const opt = drawer.data.section_times[1];
  assert.equal(opt.optional, true);
  near(opt.seconds, 120, 'participant drawer');

  const section = await h.call(`/api/sessions/${s.id}/sections/1`, { token: h.token });
  assert.equal(section.data.optional, true);
  near(section.data.timing.avg_seconds, 120, 'section average');
  near(section.data.timing.median_seconds, 120, 'section median');
  near(section.data.timing.fastest_seconds, 120, 'fastest');
  near(section.data.timing.slowest_seconds, 120, 'slowest');

  const exp = await h.call(`/api/sessions/${s.id}/export`, { token: h.token });
  assert.equal(exp.data.sections[1].optional, true);
  near(exp.data.sections[1].avg_seconds, 120, 'export section average');
  const p = exp.data.participants[0];
  near(p.section_seconds[1], 120, 'export per participant');
  near(p.total_seconds, 420, 'export total');
});

test('exam: time in an optional section is counted and labelled', async () => {
  const t = await h.createTemplate({
    kind: 'exam',
    title: 'Optional exam',
    content: [
      { title: 'Core', items: [{ type: 'short', prompt: 'Port?', accepted: ['443'] }] },
      { title: 'Extra credit', optional: true, items: [{ type: 'long', prompt: 'Essay' }] },
    ],
  });
  const s = await h.launch(t.id);
  const seat = await h.join(s.room_code, 'Exam', 'Optional');
  const pid = await h.participantId(s.id, seat.seat_number);
  const call = (p, method, body) => h.call(p, { method, token: seat.token, body });

  // Joined 290 s ago: 200 s on the core section, then 90 s on the optional one.
  backdateVisit(pid, 200, { joined: 290 });
  await call('/api/participant/exam/answer', 'PUT', { key: '0.0', value: '443' });
  assert.equal(
    (await call('/api/participant/exam/progress', 'POST', { section_index: 1 })).status,
    200,
  );
  backdateVisit(pid, 90);
  await call('/api/participant/exam/answer', 'PUT', { key: '1.0', value: 'An essay.' });
  assert.equal((await call('/api/participant/exam/submit', 'POST')).status, 200);

  const detail = await h.call(`/api/sessions/${s.id}`, { token: h.token });
  const row = detail.data.participants[0];
  near(row.section_seconds[1], 90, 'optional seconds');
  near(row.total_seconds, 290, 'total');

  const drawer = await h.call(`/api/sessions/${s.id}/participants/${pid}`, { token: h.token });
  const opt = drawer.data.section_times[1];
  assert.equal(opt.optional, true);
  near(opt.seconds, 90, 'participant drawer');

  const section = await h.call(`/api/sessions/${s.id}/sections/1`, { token: h.token });
  assert.equal(section.data.optional, true);
  near(section.data.timing.avg_seconds, 90, 'section average');
  near(section.data.timing.slowest_seconds, 90, 'slowest');

  const exp = await h.call(`/api/sessions/${s.id}/export`, { token: h.token });
  const sec = exp.data.sections[1];
  assert.equal(sec.optional, true);
  near(exp.data.participants[0].section_seconds[1], 90, 'export per participant');
});
