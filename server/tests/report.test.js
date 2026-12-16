// Reports across classes (1.22.0): GET /api/templates/:id/report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let labId;
let examId;
before(async () => {
  h = await startServer();
  const tpls = (await h.call('/api/templates', { token: h.token })).data;
  const list = tpls.templates || tpls;
  labId = list.find((t) => t.kind === 'lab').id;
  examId = list.find((t) => t.kind === 'exam').id;
});
after(() => h.close());

test('report: two classes of one lab add up, by stable step id', async () => {
  const empty = await h.call(`/api/templates/${labId}/report`, { token: h.token });
  assert.equal(empty.status, 200);
  assert.equal(empty.data.totals.sessions, 0);
  assert.equal(empty.data.totals.completion_rate, null);

  const tpl = (await h.call(`/api/templates/${labId}`, { token: h.token })).data;
  for (const [title, seats] of [
    ['Monday', ['Ann', 'Bob']],
    ['Tuesday', ['Cat']],
  ]) {
    const s = await h.launch(labId, { title });
    for (const first of seats) {
      const j = await h.join(s.room_code, first, 'Report');
      // Everyone opens the first hint they can see; Ann also answers wrong.
      const c = (await h.call('/api/participant/content', { token: j.token })).data;
      const withHint = c.sections[0].steps.find((st) => (st.hints || []).length);
      if (withHint) {
        const r = await h.call('/api/participant/hint', {
          method: 'POST',
          token: j.token,
          body: { section_index: 0, step_index: withHint.index, hint_index: 0 },
        });
        assert.equal(r.status, 200, JSON.stringify(r.data));
      }
      if (first === 'Ann') {
        const cp = c.sections[0].steps.find((st) => st.checkpoint);
        const r = await h.call('/api/participant/checkpoint', {
          method: 'POST',
          token: j.token,
          body: { section_index: 0, step_index: cp.index, answer: 'definitely wrong' },
        });
        assert.equal(r.data.correct, false);
      }
    }
  }

  const rep = await h.call(`/api/templates/${labId}/report`, { token: h.token });
  assert.equal(rep.status, 200);
  const r = rep.data;
  assert.equal(r.template.id, labId);
  assert.equal(r.totals.sessions, 2);
  assert.equal(r.totals.participants, 3);
  assert.deepEqual(
    r.sessions.map((s) => [s.title, s.participants]),
    [
      ['Monday', 2],
      ['Tuesday', 1],
    ],
  );
  // Sections and checkpoints come back in template order, keyed by the
  // template's own ids.
  const sectionIds = tpl.content.map((s) => s.id);
  assert.deepEqual(
    r.sections.map((s) => s.id),
    sectionIds,
  );
  assert.ok(r.sections.every((s) => !s.removed));
  const first = r.checkpoints[0];
  assert.equal(first.id, tpl.content[0].steps.find((st) => st.checkpoint).id);
  assert.equal(first.reached, 3);
  assert.equal(first.cleared, 0);
  assert.equal(first.stuck, 3);
  assert.equal(first.wrong, 1);
  assert.equal(first.with_wrong, 1);
  assert.equal(first.attempts, 1);
  // Hints: one opened per seat on the same step.
  assert.equal(r.help[0].hints, 3);
  // Aggregates only: no names or typed answers anywhere in the report.
  const text = JSON.stringify(r);
  for (const leak of ['Ann', 'Bob', 'Cat', 'definitely wrong']) {
    assert.equal(text.includes(leak), false, `report leaks "${leak}"`);
  }
});

test('report: exams are refused for now; unknown templates 404; sign-in required', async () => {
  const ex = await h.call(`/api/templates/${examId}/report`, { token: h.token });
  assert.equal(ex.status, 409);
  assert.equal(ex.data.code, 'REPORT_LAB_ONLY');
  const none = await h.call('/api/templates/99999/report', { token: h.token });
  assert.equal(none.status, 404);
  const anon = await h.call(`/api/templates/${labId}/report`);
  assert.equal(anon.status, 401);
});
