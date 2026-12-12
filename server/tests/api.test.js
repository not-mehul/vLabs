/**
 * HTTP integration tests for the security-critical API surface.
 *
 * Dependency-free: boots the real Express app on an ephemeral port against an
 * isolated temp database and drives it with fetch. Covers auth gating,
 * progressive content delivery, checkpoint validation, step-level solution
 * gating, the live-session kill-switch, audit-log immutability, template
 * archive/restore/delete, session snapshots + push, and password rotation.
 *
 * Tests in this file are ORDER-DEPENDENT (node:test runs them serially in
 * declaration order); each builds on the state left by the previous one.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate the DB and pin secrets BEFORE importing anything that opens the DB.
// (Dynamic imports below run after these assignments; static imports would be
// hoisted and evaluate first.)
const tmpDb = path.join(os.tmpdir(), `vlabs-test-${process.pid}-${Date.now()}.sqlite`);
process.env.DB_PATH = tmpDb;
process.env.JWT_INSTRUCTOR_SECRET = 'test-instructor-secret-0123456789abcdef';
process.env.JWT_PARTICIPANT_SECRET = 'test-participant-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
const tmpAddresses = path.join(os.tmpdir(), `vlabs-addresses-${process.pid}-${Date.now()}.json`);
process.env.VLABS_ADDRESSES_FILE = tmpAddresses;

let server;
let base;
let db;
let instructorToken;
let templateId;
let roomCode;
let participantToken;
let sessionId;

async function call(p, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data };
}

/**
 * Launch a session from a template, join it as one participant and return
 * what that seat is sent; the session is deleted again afterwards.
 */
async function renderedForSeat(templateId) {
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  const j = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.data.room_code, first_name: 'Render', last_name: 'Check' },
  });
  const content = await call('/api/participant/content', { token: j.data.token });
  assert.equal(content.status, 200, JSON.stringify(content.data));
  await call(`/api/sessions/${s.data.id}`, { method: 'DELETE', token: instructorToken });
  return { seat: j.data.seat_number, content: content.data };
}

/** A minimal valid template payload for creating throwaway templates. */
function tinyTemplate(title, opts = {}) {
  return {
    title,
    description: 'test',
    variables: [{ name: 'HOST_IP', expression: "'10.0.0.' + (100 + seat)" }],
    content: [
      {
        title: opts.sectionTitle || 'Only section',
        steps: [
          {
            type: 'computer',
            title: 'Step',
            body: 'Your IP is {{ HOST_IP }}',
            checkpoint: { prompt: 'Enter it', answer: '{{ HOST_IP }}' },
          },
        ],
      },
    ],
  };
}

before(async () => {
  const { createApp } = await import('../src/app.js');
  const { ensureSeed } = await import('../src/db/seed.js');
  ({ default: db } = await import('../src/db/index.js'));
  ensureSeed();

  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;

  // Log in as the seeded instructor and create a live session.
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'instructor', password: 'labmanual123' },
  });
  instructorToken = login.data.token;
  const templates = await call('/api/templates', { token: instructorToken });
  templateId = templates.data.find((t) => t.kind === 'lab').id;
  const session = await call('/api/sessions', {
    method: 'POST',
    body: { template_id: templateId, duration_minutes: 60 },
    token: instructorToken,
  });
  roomCode = session.data.room_code;
  sessionId = session.data.id;

  // Register the first participant (seat 1).
  const join = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: roomCode, first_name: 'Ada', last_name: 'Lovelace' },
  });
  participantToken = join.data.token;
});

after(() => {
  server?.close();
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(tmpDb + suffix);
    } catch {
      /* ignore */
    }
  }
});

/* ------------------------------------------------------------------------ */
/*  Baseline gating                                                          */
/* ------------------------------------------------------------------------ */

test('health check is open and touches the database', async () => {
  const { status, data } = await call('/api/health');
  assert.equal(status, 200);
  assert.equal(data.status, 'ok');
});

test('instructor routes reject missing/invalid credentials', async () => {
  const noToken = await call('/api/templates');
  assert.equal(noToken.status, 401);

  const badLogin = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'instructor', password: 'wrong' },
  });
  assert.equal(badLogin.status, 401);

  // A participant token must not open instructor routes (audience check).
  const wrongAudience = await call('/api/templates', { token: participantToken });
  assert.equal(wrongAudience.status, 401);

  assert.ok(instructorToken, 'valid login returned a token');
});

test('join rejects an invalid room code but accepts the real one', async () => {
  const bad = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: '000000', first_name: 'Eve', last_name: 'Nobody' },
  });
  assert.equal(bad.status, 401);
  assert.ok(participantToken, 'valid join returned a token');
});

test('rejoining with the same name (any case) resumes the same seat', async () => {
  const again = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: roomCode, first_name: 'ADA', last_name: 'lovelace' },
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.resumed, true);
  assert.equal(again.data.seat_number, 1);
  assert.ok(again.data.session.template_version >= 1);
});

test('participant content requires a token', async () => {
  const anon = await call('/api/participant/content');
  assert.equal(anon.status, 401);
});

test('content is progressively delivered and never leaks answers', async () => {
  const { status, data } = await call('/api/participant/content', {
    token: participantToken,
  });
  assert.equal(status, 200);
  // Sample has 3 sections; section 0 ends with a PATTERN checkpoint (serial
  // number), so only section 0 is delivered until it is cleared.
  assert.equal(data.total_sections, 3);
  assert.equal(data.unlocked_section, 0);
  assert.equal(data.sections.length, 1, 'locked sections are not delivered');
  const steps = data.sections[0].steps;
  assert.equal(steps.length, 4, 'every step up to the first open checkpoint is visible');
  // Info step: context only, personalised with the registered first name.
  assert.equal(steps[0].type, 'info');
  assert.match(steps[0].body, /Welcome, \*\*Ada\*\*/);
  assert.equal(steps[0].checkpoint, undefined);
  assert.deepEqual(steps[0].hints, []);
  // The pad() helper rendered in a hint.
  assert.match(steps[2].hints[0].text, /S01/);
  // The pattern checkpoint ships its mode but never the mask.
  const cpStep = steps[3];
  assert.equal(cpStep.checkpoint.mode, 'pattern');
  assert.equal(cpStep.checkpoint.pattern, undefined);
  assert.equal(cpStep.checkpoint.answer, undefined);
  assert.equal(cpStep.checkpoint.answers, undefined);
});

test('a pattern checkpoint accepts the format, captures the canonical value for later steps', async () => {
  const wrong = await call('/api/participant/checkpoint', {
    method: 'POST',
    body: { section_index: 0, step_index: 3, answer: 'ABCD.1234' },
    token: participantToken,
  });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.data.correct, false);

  // Lower-case, no separators: accepted and normalised to the mask.
  const right = await call('/api/participant/checkpoint', {
    method: 'POST',
    body: { section_index: 0, step_index: 3, answer: 'abcd1234wxyz' },
    token: participantToken,
  });
  assert.equal(right.status, 200);
  assert.equal(right.data.correct, true);
  assert.equal(right.data.section_cleared, true);
  assert.equal(right.data.unlocked_section, 1);

  const after = await call('/api/participant/content', { token: participantToken });
  assert.equal(after.data.sections.length, 2, 'section 2 now delivered');
  assert.equal(after.data.sections[0].steps[3].checkpoint.completed, true);
  // Section 2 / step 1 (Verify Connectivity) solution mentions nothing of the
  // serial, but section 3 / Wrap Up does — checked once unlocked below. The
  // exact checkpoint in section 2 is still hidden-answer.
  const cpStep = after.data.sections[1].steps.find((s) => s.checkpoint);
  assert.ok(cpStep, 'exact checkpoint step is present');
  assert.equal(cpStep.checkpoint.mode, 'exact');
  assert.equal(cpStep.checkpoint.answer, undefined);
  assert.equal(cpStep.solution, undefined, 'solution not shipped before reveal');

  // Instructors see the captured value on the monitor and in the export.
  const detail = await call(`/api/sessions/${sessionId}`, { token: instructorToken });
  assert.deepEqual(detail.data.capture_names, ['SERIAL']);
  assert.equal(detail.data.participants[0].captured.SERIAL, 'ABCD.1234.WXYZ');
  const exported = await call(`/api/sessions/${sessionId}/export`, { token: instructorToken });
  assert.deepEqual(exported.data.participants[0].captured, { SERIAL: 'ABCD.1234.WXYZ' });
});

test('hints and progress on locked sections are refused (same gate as checkpoints)', async () => {
  const hint = await call('/api/participant/hint', {
    method: 'POST',
    body: { section_index: 2, step_index: 0, hint_index: 0 },
    token: participantToken,
  });
  assert.equal(hint.status, 403);

  const progress = await call('/api/participant/progress', {
    method: 'POST',
    body: { section_index: 2 },
    token: participantToken,
  });
  assert.equal(progress.status, 403);

  const bogus = await call('/api/participant/hint', {
    method: 'POST',
    body: { section_index: 1, step_index: 1, hint_index: 9 },
    token: participantToken,
  });
  assert.equal(bogus.status, 400);
});

test('a step-level solution is gated behind opening every hint', async () => {
  // section 1 / step 1 (Verify Connectivity) has one hint + a solution.
  const early = await call('/api/participant/solution', {
    method: 'POST',
    body: { section_index: 1, step_index: 1 },
    token: participantToken,
  });
  assert.equal(early.status, 403, 'solution locked until all hints opened');

  const hint = await call('/api/participant/hint', {
    method: 'POST',
    body: { section_index: 1, step_index: 1, hint_index: 0 },
    token: participantToken,
  });
  assert.equal(hint.status, 200);

  const revealed = await call('/api/participant/solution', {
    method: 'POST',
    body: { section_index: 1, step_index: 1 },
    token: participantToken,
  });
  assert.equal(revealed.status, 200);
  assert.match(revealed.data.solution, /Host octet/);
});

test('checkpoint validates server-side (incl. alternatives) and unlocks the next section', async () => {
  const wrong = await call('/api/participant/checkpoint', {
    method: 'POST',
    body: { section_index: 1, step_index: 1, answer: '1.2.3.4' },
    token: participantToken,
  });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.data.correct, false);

  const notAString = await call('/api/participant/checkpoint', {
    method: 'POST',
    body: { section_index: 1, step_index: 1, answer: { $ne: '' } },
    token: participantToken,
  });
  assert.equal(notAString.status, 400);

  // Seat 1 -> HOST_IP = '10.0.0.' + (100 + 1). The CIDR form is an authored
  // alternative answer; whitespace/case are forgiven.
  const right = await call('/api/participant/checkpoint', {
    method: 'POST',
    body: { section_index: 1, step_index: 1, answer: '  10.0.0.101/24 ' },
    token: participantToken,
  });
  assert.equal(right.status, 200);
  assert.equal(right.data.correct, true);

  const after = await call('/api/participant/content', { token: participantToken });
  assert.equal(after.data.unlocked_section, 2, 'clearing the checkpoint unlocks section 3');
  assert.equal(after.data.sections.length, 3);
  // The captured serial and the built-in names are injected into later steps.
  const wrapUp = after.data.sections[2].steps[0].body;
  assert.match(wrapUp, /Ada Lovelace/);
  assert.match(wrapUp, /ABCD\.1234\.WXYZ/);
});

test('a wrap-up section is not required or counted; detail shows attempts + timings', async () => {
  // Section 3 ("Wrap Up") is a wrap-up section: it is excluded from progress,
  // so clearing Section 2's checkpoint already completed the lab.
  const before = await call(`/api/sessions/${sessionId}`, { token: instructorToken });
  const rowBefore = before.data.participants[0];
  assert.equal(rowBefore.complete, true, 'complete before opening the wrap-up');
  assert.equal(rowBefore.counting_sections, 2);
  assert.equal(rowBefore.completed_sections, 2);
  assert.equal(before.data.section_distribution[2].optional, true);

  const progress = await call('/api/participant/progress', {
    method: 'POST',
    body: { section_index: 2 },
    token: participantToken,
  });
  assert.equal(progress.status, 200);
  assert.equal(progress.data.completed, true);

  const detail = await call(`/api/sessions/${sessionId}`, { token: instructorToken });
  const row = detail.data.participants[0];
  assert.equal(row.complete, true, 'complete without pressing Finish');
  assert.equal(row.status, 'finished');
  assert.ok(row.completed_at, 'completed_at recorded');
  assert.equal(row.finished, false, 'Finish not pressed');
  assert.equal(row.progress_pct, 100);
  assert.equal(row.seconds_on_current_section, 0, 'clock stopped');
  assert.equal(detail.data.complete_count, 1);
  // Section flow counts the complete seat under "complete", not "here".
  assert.equal(detail.data.section_distribution[2].seats_here, 0);
  assert.equal(detail.data.section_distribution[0].seats_past, 1);

  // Reviewing an earlier section afterwards keeps them complete and frozen,
  // keeps them placed at their furthest section, and reports the exact
  // location separately.
  await call('/api/participant/progress', {
    method: 'POST',
    body: { section_index: 0 },
    token: participantToken,
  });
  const again = await call(`/api/sessions/${sessionId}`, { token: instructorToken });
  assert.equal(again.data.participants[0].complete, true);
  assert.equal(again.data.participants[0].total_seconds, row.total_seconds);
  assert.equal(again.data.participants[0].furthest_section, 2);
  assert.equal(again.data.participants[0].current_section, 0);
  assert.deepEqual(again.data.participants[0].sections_done, [true, true, true]);

  // Per-participant detail: wrong attempts were logged with what was typed.
  const pd = await call(`/api/sessions/${sessionId}/participants/${row.id}`, {
    token: instructorToken,
  });
  assert.equal(pd.status, 200);
  assert.equal(pd.data.checkpoints.length, 2);
  const serial = pd.data.checkpoints.find((c) => c.key === '0.3');
  assert.equal(serial.mode, 'pattern');
  assert.equal(serial.cleared, true);
  assert.equal(serial.accepted_answer, 'abcd1234wxyz', 'shown as typed');
  assert.deepEqual(
    serial.wrong_attempts.map((a) => a.answer),
    ['ABCD.1234'],
  );
  const ip = pd.data.checkpoints.find((c) => c.key === '1.1');
  assert.equal(ip.accepted_answer, '10.0.0.101/24');
  assert.deepEqual(
    ip.wrong_attempts.map((a) => a.answer),
    ['1.2.3.4'],
  );
  assert.equal(pd.data.wrong_attempts, 2);
  assert.equal(pd.data.hints.length, 1);
  assert.equal(pd.data.hints[0].label, 'How do I read my IP?');
  assert.equal(pd.data.solutions.length, 1);
  assert.equal(pd.data.section_times.length, 3);
  assert.ok(pd.data.section_times.every((t) => typeof t.seconds === 'number'));
  assert.equal(pd.data.captured.SERIAL, 'ABCD.1234.WXYZ');
  // Unknown participant / wrong session → 404.
  const nope = await call(`/api/sessions/${sessionId}/participants/999999`, {
    token: instructorToken,
  });
  assert.equal(nope.status, 404);

  // Export carries the full detail: section index, checkpoint index, per
  // participant times/answers/attempts/hints, and a flat chronological log.
  const exported = await call(`/api/sessions/${sessionId}/export`, { token: instructorToken });
  const doc = exported.data;
  assert.deepEqual(
    doc.sections.map((x) => x.number),
    [1, 2, 3],
  );
  assert.deepEqual(
    doc.checkpoints.map((c) => [c.key, c.mode, c.capture]),
    [
      ['0.3', 'pattern', 'SERIAL'],
      ['1.1', 'exact', null],
    ],
  );
  const ex = doc.participants[0];
  assert.equal(ex.complete, true);
  assert.equal(ex.wrong_attempts, 2);
  assert.equal(ex.section_seconds.length, 3);
  assert.deepEqual(
    ex.section_times.map((t) => [t.number, t.title, typeof t.seconds]),
    [
      [1, 'Section 1 · Bench Preparation', 'number'],
      [2, 'Section 2 · Network Configuration', 'number'],
      [3, 'Section 3 · Wrap Up', 'number'],
    ],
  );
  const exSerial = ex.checkpoints.find((c) => c.key === '0.3');
  assert.equal(exSerial.cleared, true);
  assert.equal(exSerial.accepted_answer, 'abcd1234wxyz');
  assert.deepEqual(
    exSerial.wrong_attempts.map((a) => a.answer),
    ['ABCD.1234'],
  );
  assert.ok(exSerial.wrong_attempts[0].at, 'attempt timestamps');
  assert.equal(ex.hints_opened.length, 1);
  assert.equal(ex.hints_opened[0].label, 'How do I read my IP?');
  assert.equal(ex.solutions_revealed_list.length, 1);
  // Flat log: 2 wrong + 2 correct, chronological, correct flag set.
  assert.equal(doc.attempts.length, 4);
  assert.deepEqual(
    doc.attempts.map((a) => [a.checkpoint, a.correct]),
    [
      ['0.3', false],
      ['0.3', true],
      ['1.1', false],
      ['1.1', true],
    ],
  );
  for (let i = 1; i < doc.attempts.length; i += 1) {
    assert.ok(doc.attempts[i - 1].at <= doc.attempts[i].at, 'sorted by time');
  }
});

test('status poll reports liveness + template version without shipping the manual', async () => {
  const { status, data } = await call('/api/participant/status', {
    token: participantToken,
  });
  assert.equal(status, 200);
  assert.equal(data.session_active, true);
  assert.ok(data.expires_at, 'exposes expiry for the countdown');
  assert.equal(data.finished, false);
  assert.equal(data.template_version, 1);
  assert.equal(data.sections, undefined, 'never includes rendered content');
});

/* ------------------------------------------------------------------------ */
/*  Templates: validation, archive, restore, permanent delete                */
/* ------------------------------------------------------------------------ */

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function upload(
  name,
  bytes,
  { token = instructorToken, replace = false, type = 'image/png' } = {},
) {
  const res = await fetch(
    `${base}/api/images?name=${encodeURIComponent(name)}${replace ? '&replace=1' : ''}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': type },
      body: bytes,
    },
  );
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('image library: upload is sniffed, served publicly by id, replace/delete rules, render rewrite', async () => {
  // Instructor-only upload.
  const anon = await upload('rack.png', PNG_1X1, { token: participantToken });
  assert.equal(anon.status, 401);
  // Not an image (even if labelled as one) → 415.
  const html = await upload('evil.png', Buffer.from('<html><script>1</script></html>'));
  assert.equal(html.status, 415);
  // Happy path.
  const up = await upload('images/Rack Diagram.png', PNG_1X1);
  assert.equal(up.status, 201);
  assert.equal(up.data.name, 'Rack-Diagram.png', 'base name, sanitised');
  assert.equal(up.data.mime, 'image/png');
  assert.equal(up.data.width, 1);
  assert.match(up.data.url, /^\/api\/images\/[A-Za-z0-9_-]{22}\/Rack-Diagram\.png$/);
  // Same name again → 409 with the existing record; replace=1 issues a new id.
  const dup = await upload('rack-diagram.png', PNG_1X1);
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'IMAGE_EXISTS');
  const rep = await upload('rack-diagram.png', PNG_1X1, { replace: true });
  assert.equal(rep.status, 200);
  assert.equal(rep.data.replaced, true);
  assert.notEqual(rep.data.id, up.data.id);
  assert.equal(rep.data.name, 'Rack-Diagram.png', 'original casing kept on replace');
  // Served without a token; old id is gone.
  const served = await fetch(`${base}${rep.data.url}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.equal((await served.arrayBuffer()).byteLength, PNG_1X1.length);
  assert.equal((await fetch(`${base}${up.data.url}`)).status, 404);
  // Listing.
  const list = await call('/api/images', { token: instructorToken });
  assert.ok(list.data.images.some((i) => i.id === rep.data.id));

  // A template may only reference images that exist.
  const missing = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: {
      ...tinyTemplate('Img missing'),
      content: [{ title: 'S', steps: [{ type: 'desk', title: 't', body: 'see ![r](nope.png)' }] }],
    },
  });
  assert.equal(missing.status, 400);
  assert.match(
    missing.data.details.join(';'),
    /Image "nope\.png" referenced in Section 1 · step 1 body/,
  );
  const withImg = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: {
      ...tinyTemplate('Img ok'),
      content: [
        {
          title: 'S',
          steps: [
            {
              type: 'desk',
              title: 't',
              body: 'see ![rack](RACK-DIAGRAM.png "The rack") and ![d](bench-{{ SEAT_ID }}.png)',
            },
          ],
        },
      ],
    },
  });
  assert.equal(withImg.status, 201, JSON.stringify(withImg.data));
  // Rendering for a seat rewrites the reference to the served URL; the
  // dynamic one has no library match and is left as written.
  const rendered = await renderedForSeat(withImg.data.id);
  const body = rendered.content.sections[0].steps[0].body;
  assert.ok(body.includes(`![rack](${rep.data.url} "The rack")`), body);
  assert.ok(body.includes(`![d](bench-${rendered.seat}.png)`), body);
  // References + delete refusal while a template uses it.
  const refs = await call(`/api/images/${rep.data.id}/references`, { token: instructorToken });
  assert.ok(refs.data.templates.some((t) => t.id === withImg.data.id));
  // Uploading the same name again says which templates a replace would change.
  const clash = await upload('Rack-Diagram.png', PNG_1X1);
  assert.equal(clash.status, 409);
  assert.equal(clash.data.existing.id, rep.data.id);
  assert.deepEqual(
    clash.data.existing.templates.map((t) => t.title),
    ['Img ok'],
  );
  const del = await call(`/api/images/${rep.data.id}`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(del.status, 409);
  // An archived template still counts (restoring it must find its images)…
  await call(`/api/templates/${withImg.data.id}`, { method: 'DELETE', token: instructorToken });
  const whileArchived = await call(`/api/images/${rep.data.id}`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(whileArchived.status, 409);
  assert.match(whileArchived.data.error, /archived template "Img ok"/);
  // …until it is deleted for good.
  await call(`/api/templates/${withImg.data.id}?permanent=1`, {
    method: 'DELETE',
    token: instructorToken,
  });
  const del2 = await call(`/api/images/${rep.data.id}`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(del2.status, 204);
  assert.equal((await fetch(`${base}${rep.data.url}`)).status, 404);

  // References match whole file names: a template showing rack-a.png does not
  // use a.png.
  const a = await upload('a.png', PNG_1X1);
  await upload('rack-a.png', PNG_1X1);
  const other = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: {
      ...tinyTemplate('Uses rack-a'),
      content: [{ title: 'S', steps: [{ type: 'desk', title: 't', body: '![r](rack-a.png)' }] }],
    },
  });
  assert.equal(other.status, 201, JSON.stringify(other.data));
  const aRefs = await call(`/api/images/${a.data.id}/references`, { token: instructorToken });
  assert.deepEqual(aRefs.data.templates, []);
  const delA = await call(`/api/images/${a.data.id}`, { method: 'DELETE', token: instructorToken });
  assert.equal(delA.status, 204);
});

test('template validation rejects unknown placeholders and bad formulas with details', async () => {
  const bad = tinyTemplate('Broken');
  bad.content[0].steps[0].checkpoint.answer = '{{ HOST_IPP }}';
  bad.variables.push({ name: 'X', expression: 'seat + nope' });
  const res = await call('/api/templates', { method: 'POST', body: bad, token: instructorToken });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /Unknown placeholder \{\{ HOST_IPP \}\}/);
  assert.match(res.data.error, /Unknown variable "nope"/);
  assert.ok(Array.isArray(res.data.details) && res.data.details.length >= 2);
});

test('template formulas may use whitelisted helpers and alternative answers round-trip', async () => {
  const body = tinyTemplate('Helpers');
  body.variables.push({ name: 'TAG', expression: "'S' + pad(seat, 3)" });
  body.content[0].steps[0].body += ' tag {{ TAG }}';
  body.content[0].steps[0].checkpoint.answers = ['{{ HOST_IP }}/24', '{{ HOST_IP }}/24', ''];
  const res = await call('/api/templates', { method: 'POST', body, token: instructorToken });
  assert.equal(res.status, 201);
  assert.deepEqual(res.data.content[0].steps[0].checkpoint.answers, ['{{ HOST_IP }}/24']);

  const { seat, content } = await renderedForSeat(res.data.id);
  const step = content.sections[0].steps[0];
  assert.ok(step.body.includes(`tag S${String(seat).padStart(3, '0')}`), step.body);
  assert.equal(step.checkpoint.answer, undefined);

  // Clean up (permanently — no sessions reference it).
  const del = await call(`/api/templates/${res.data.id}?permanent=1`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(del.status, 204);
});

let archivedTemplateId;

test('DELETE archives by default; archived templates are hidden and cannot be launched', async () => {
  const created = await call('/api/templates', {
    method: 'POST',
    body: tinyTemplate('To archive'),
    token: instructorToken,
  });
  assert.equal(created.status, 201);
  archivedTemplateId = created.data.id;

  const del = await call(`/api/templates/${archivedTemplateId}`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(del.status, 204);

  const visible = await call('/api/templates', { token: instructorToken });
  assert.ok(!visible.data.some((t) => t.id === archivedTemplateId), 'hidden from default list');

  const all = await call('/api/templates?include_archived=1', { token: instructorToken });
  const row = all.data.find((t) => t.id === archivedTemplateId);
  assert.ok(row && row.archived_at, 'listed with archived_at when requested');

  const launch = await call('/api/sessions', {
    method: 'POST',
    body: { template_id: archivedTemplateId },
    token: instructorToken,
  });
  assert.equal(launch.status, 409);

  const still = await call(`/api/templates/${archivedTemplateId}`, { token: instructorToken });
  assert.equal(still.status, 200, 'archived template is still readable/editable');
});

test('archived templates can be restored', async () => {
  const restored = await call(`/api/templates/${archivedTemplateId}/restore`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.archived_at, null);

  const audit = await call(`/api/templates/${archivedTemplateId}/audit`, {
    token: instructorToken,
  });
  assert.deepEqual(
    audit.data.map((a) => a.action),
    ['restored', 'archived', 'created'],
  );
});

test('a template can be duplicated: same kind and content, new title, its own history', async () => {
  const src = await call(`/api/templates/${archivedTemplateId}`, { token: instructorToken });
  const dup = await call(`/api/templates/${archivedTemplateId}/duplicate`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(dup.status, 201);
  assert.notEqual(dup.data.id, archivedTemplateId);
  assert.equal(dup.data.title, `${src.data.title} (copy)`);
  assert.equal(dup.data.kind, src.data.kind);
  assert.equal(dup.data.version, 1);
  assert.deepEqual(dup.data.content, src.data.content);
  assert.deepEqual(dup.data.variables, src.data.variables);
  const audit = await call(`/api/templates/${dup.data.id}/audit`, { token: instructorToken });
  assert.deepEqual(
    audit.data.map((a) => a.action),
    ['created'],
  );

  const named = await call(`/api/templates/${archivedTemplateId}/duplicate`, {
    method: 'POST',
    token: instructorToken,
    body: { title: '  Next term  ' },
  });
  assert.equal(named.data.title, 'Next term');
  assert.equal(
    (await call('/api/templates/999999/duplicate', { method: 'POST', token: instructorToken }))
      .status,
    404,
  );
  for (const id of [dup.data.id, named.data.id]) {
    await call(`/api/templates/${id}`, { method: 'DELETE', token: instructorToken });
    await call(`/api/templates/${id}?permanent=1`, { method: 'DELETE', token: instructorToken });
  }
});

test('permanent deletion is refused with active sessions and otherwise detaches sessions intact', async () => {
  const launch = await call('/api/sessions', {
    method: 'POST',
    body: { template_id: archivedTemplateId, duration_minutes: 10 },
    token: instructorToken,
  });
  assert.equal(launch.status, 201);
  const sid = launch.data.id;

  const refused = await call(`/api/templates/${archivedTemplateId}?permanent=1`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(refused.status, 409);

  await call(`/api/sessions/${sid}/terminate`, { method: 'POST', token: instructorToken });

  const del = await call(`/api/templates/${archivedTemplateId}?permanent=1`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(del.status, 204);

  const gone = await call(`/api/templates/${archivedTemplateId}`, { token: instructorToken });
  assert.equal(gone.status, 404);

  // The ended session and its export survive, rendered from the session copy.
  const detail = await call(`/api/sessions/${sid}`, { token: instructorToken });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.template_id, null);
  assert.equal(detail.data.template_exists, false);
  assert.equal(detail.data.template_title, 'To archive');
  assert.equal(detail.data.section_count, 1);

  const exported = await call(`/api/sessions/${sid}/export`, { token: instructorToken });
  assert.equal(exported.status, 200);
  assert.equal(exported.data.session.template_title, 'To archive');

  const audit = await call(`/api/templates/${archivedTemplateId}/audit`, {
    token: instructorToken,
  });
  assert.equal(audit.data[0].action, 'deleted', 'audit history survives deletion');
  assert.deepEqual(audit.data[0].changes, ['Template deleted']);
  // The list says what changed but carries no snapshots; one is fetched on demand.
  assert.ok(audit.data.every((a) => !('snapshot' in a)));
  assert.ok(audit.data[0].has_snapshot, 'deletion keeps a final snapshot');
  const created = audit.data.at(-1);
  assert.deepEqual(created.changes, ['Initial version']);
  const entry = await call(`/api/templates/${archivedTemplateId}/audit/${audit.data[0].id}`, {
    token: instructorToken,
  });
  assert.equal(entry.status, 200);
  assert.equal(entry.data.snapshot.title, 'To archive');
  const elsewhere = await call(`/api/templates/${templateId}/audit/${audit.data[0].id}`, {
    token: instructorToken,
  });
  assert.equal(elsewhere.status, 404, "an entry is only read through its own template's id");
});

/* ------------------------------------------------------------------------ */
/*  Sessions: frozen snapshot + explicit push                                */
/* ------------------------------------------------------------------------ */

test('editing a template does not change a live session until the instructor pushes it', async () => {
  const current = await call(`/api/templates/${templateId}`, { token: instructorToken });
  const edited = { ...current.data, content: structuredClone(current.data.content) };
  edited.content[0].title = 'Section 1 · RENAMED';
  const saved = await call(`/api/templates/${templateId}`, {
    method: 'PUT',
    body: edited,
    token: instructorToken,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.version, 2);

  // Participant still sees v1.
  const before = await call('/api/participant/content', { token: participantToken });
  assert.equal(before.data.template_version, 1);
  assert.equal(before.data.sections[0].title, 'Section 1 · Bench Preparation');

  // Monitor shows the update is available.
  const detail = await call(`/api/sessions/${sessionId}`, { token: instructorToken });
  assert.equal(detail.data.template_version, 1);
  assert.equal(detail.data.latest_template_version, 2);
  assert.equal(detail.data.update_available, true);

  // Push, then participant sees v2 (status poll advertises it first).
  const push = await call(`/api/sessions/${sessionId}/push-template`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(push.status, 200);
  assert.equal(push.data.template_version, 2);

  const status = await call('/api/participant/status', { token: participantToken });
  assert.equal(status.data.template_version, 2);

  const after = await call('/api/participant/content', { token: participantToken });
  assert.equal(after.data.template_version, 2);
  assert.equal(after.data.sections[0].title, 'Section 1 · RENAMED');
  assert.equal(
    after.data.unlocked_section,
    2,
    'progress keys still apply to an unchanged structure',
  );
});

test('a push that keeps under half the ids asks first (409 LOW_ID_OVERLAP)', async () => {
  const launch = await call('/api/sessions', {
    method: 'POST',
    body: { template_id: templateId, title: 'Overlap' },
    token: instructorToken,
  });
  assert.equal(launch.status, 201);
  const sid = launch.data.id;
  // The template rebuilt without its ids (a Markdown file without `> id:`
  // lines): saving gives every section and step a new id.
  const current = await call(`/api/templates/${templateId}`, { token: instructorToken });
  const stripped = structuredClone(current.data);
  for (const sec of stripped.content) {
    delete sec.id;
    for (const st of sec.steps) delete st.id;
  }
  const saved = await call(`/api/templates/${templateId}`, {
    method: 'PUT',
    body: stripped,
    token: instructorToken,
  });
  assert.equal(saved.status, 200);

  const refused = await call(`/api/sessions/${sid}/push-template`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'LOW_ID_OVERLAP');
  assert.equal(refused.data.overlap.matched, 0);
  assert.ok(refused.data.overlap.total > 0);
  assert.equal(refused.data.overlap.ratio, 0);
  const still = await call(`/api/sessions/${sid}`, { token: instructorToken });
  assert.equal(still.data.template_version, saved.data.version - 1, 'nothing was pushed');

  const allowed = await call(`/api/sessions/${sid}/push-template`, {
    method: 'POST',
    body: { allow_positional: true },
    token: instructorToken,
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.template_version, saved.data.version);

  // An ordinary edit keeps every id: no question asked.
  const edited = structuredClone(saved.data);
  edited.content[0].title = 'Section 1 · Renamed again';
  const again = await call(`/api/templates/${templateId}`, {
    method: 'PUT',
    body: edited,
    token: instructorToken,
  });
  assert.equal(again.status, 200);
  const ok = await call(`/api/sessions/${sid}/push-template`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(ok.status, 200);
  await call(`/api/sessions/${sid}`, { method: 'DELETE', token: instructorToken });
});

test('a session refuses the 101st participant', async () => {
  const launch = await call('/api/sessions', {
    method: 'POST',
    body: { template_id: templateId, duration_minutes: 10, title: 'Full house' },
    token: instructorToken,
  });
  const code = launch.data.room_code;
  for (let i = 1; i <= 100; i += 1) {
    const r = await call('/api/participant/join', {
      method: 'POST',
      body: { room_code: code, first_name: 'Seat', last_name: String(i) },
    });
    assert.equal(r.status, 200, `join #${i}`);
    assert.equal(r.data.seat_number, i);
  }
  const overflow = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: code, first_name: 'One', last_name: 'TooMany' },
  });
  assert.equal(overflow.status, 409);
  await call(`/api/sessions/${launch.data.id}`, { method: 'DELETE', token: instructorToken });
});

/* ------------------------------------------------------------------------ */
/*  Instructor password rotation                                             */
/* ------------------------------------------------------------------------ */

test('changing the password revokes older instructor tokens and issues a fresh one', async () => {
  const weak = await call('/api/auth/password', {
    method: 'PUT',
    body: { current_password: 'labmanual123', new_password: 'short' },
    token: instructorToken,
  });
  assert.equal(weak.status, 400);

  const wrongCurrent = await call('/api/auth/password', {
    method: 'PUT',
    body: { current_password: 'nope-nope-nope', new_password: 'a-much-better-passphrase' },
    token: instructorToken,
  });
  assert.equal(wrongCurrent.status, 401);

  const oldToken = instructorToken;
  const changed = await call('/api/auth/password', {
    method: 'PUT',
    body: { current_password: 'labmanual123', new_password: 'a-much-better-passphrase' },
    token: instructorToken,
  });
  assert.equal(changed.status, 200);
  assert.ok(changed.data.token);
  instructorToken = changed.data.token;

  const revoked = await call('/api/auth/me', { token: oldToken });
  assert.equal(revoked.status, 401);
  assert.equal(revoked.data.code, 'TOKEN_REVOKED');

  const fresh = await call('/api/auth/me', { token: instructorToken });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.instructor.must_change_password, false);

  const relogin = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'instructor', password: 'a-much-better-passphrase' },
  });
  assert.equal(relogin.status, 200);
});

/* ------------------------------------------------------------------------ */
/*  Kill switch + audit immutability                                         */
/* ------------------------------------------------------------------------ */

test('terminating a session immediately revokes participant access', async () => {
  const term = await call(`/api/sessions/${sessionId}/terminate`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(term.status, 200);

  const blocked = await call('/api/participant/content', { token: participantToken });
  assert.equal(blocked.status, 403, 'a still-valid JWT is rejected once the session ends');
  assert.equal(blocked.data.code, 'SESSION_ENDED');

  const push = await call(`/api/sessions/${sessionId}/push-template`, {
    method: 'POST',
    token: instructorToken,
  });
  assert.equal(push.status, 409, 'cannot push into an ended session');
});

test('template audit log is append-only (immutability triggers)', () => {
  assert.throws(
    () => db.prepare("UPDATE template_audit SET action = 'x' WHERE id = 1").run(),
    /append-only/,
  );
  assert.throws(() => db.prepare('DELETE FROM template_audit WHERE id = 1').run(), /append-only/);
});

test('database schema version is recorded (migration 16: help requests)', () => {
  assert.equal(db.pragma('user_version', { simple: true }), 16);
  const sessionCols = db
    .prepare('PRAGMA table_info(sessions)')
    .all()
    .map((c) => c.name);
  assert.ok(sessionCols.includes('seat_source_session_id'));
  const cols = db
    .prepare('PRAGMA table_info(participants)')
    .all()
    .map((c) => c.name);
  for (const c of [
    'captured_values',
    'checkpoint_log',
    'section_times',
    'completed_at',
    'auto_submitted',
  ]) {
    assert.ok(cols.includes(c), c);
  }
  assert.ok(!cols.includes('answer_log'), 'dropped by migration 13');
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='images'").get());
  assert.deepEqual(
    db.prepare('SELECT username FROM instructors WHERE is_admin = 1').all(),
    [{ username: 'instructor' }],
    'the bootstrap account is the stored admin',
  );
});

test('template saves refuse to overwrite a newer version (optimistic concurrency)', async () => {
  const created = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: tinyTemplate('Concurrency'),
  });
  const id = created.data.id;
  const ok = await call(`/api/templates/${id}`, {
    method: 'PUT',
    token: instructorToken,
    body: { ...tinyTemplate('Concurrency (A)'), expected_version: 1 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 2);
  const stale = await call(`/api/templates/${id}`, {
    method: 'PUT',
    token: instructorToken,
    body: { ...tinyTemplate('Concurrency (B)'), expected_version: 1 },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'VERSION_CONFLICT');
  const current = await call(`/api/templates/${id}`, { token: instructorToken });
  assert.equal(current.data.title, 'Concurrency (A)', 'the newer save survived');
});

test('sections may allocate minutes; invalid allocations are rejected with a reason', async () => {
  const withMinutes = tinyTemplate('Timed');
  withMinutes.content[0].minutes = 20;
  const ok = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: withMinutes,
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.content[0].minutes, 20);
  const none = await call('/api/templates', {
    method: 'POST',
    token: instructorToken,
    body: tinyTemplate('Untimed'),
  });
  assert.equal('minutes' in none.data.content[0], false, 'storage omits unset minutes');
  for (const bad of [0, 601, 'abc', 2.5]) {
    const t = tinyTemplate('Bad time');
    t.content[0].minutes = bad;
    const res = await call('/api/templates', { method: 'POST', token: instructorToken, body: t });
    assert.equal(res.status, 400, `minutes ${bad}`);
    assert.match(res.data.details.join(' '), /time allocated/);
  }
});

test('time on a section is judged against its allocation and excludes class breaks', async () => {
  // Fresh session of the seeded lab (Section 1 allocates 10 min, Section 2 15).
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  const j = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.data.room_code, first_name: 'Tim', last_name: 'Er' },
  });
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  db.prepare('UPDATE participants SET section_entered_at = ?, joined_at = ? WHERE id = ?').run(
    ago(30),
    ago(30),
    (await call(`/api/sessions/${s.data.id}`, { token: instructorToken })).data.participants[0].id,
  );

  let d = (await call(`/api/sessions/${s.data.id}`, { token: instructorToken })).data;
  let p = d.participants[0];
  assert.equal(p.allocated_seconds, 600);
  assert.ok(Math.abs(p.seconds_on_furthest_section - 1800) < 5);
  assert.equal(p.time_status, 'over');
  assert.equal(d.section_distribution[0].minutes, 10);

  // A 25-minute break inside that window leaves 5 minutes: under 80 % of 10.
  db.prepare('UPDATE sessions SET breaks = ? WHERE id = ?').run(
    JSON.stringify([{ start: ago(28), end: ago(3) }]),
    s.data.id,
  );
  p = (await call(`/api/sessions/${s.data.id}`, { token: instructorToken })).data.participants[0];
  assert.ok(Math.abs(p.seconds_on_furthest_section - 300) < 5, 'break time excluded');
  assert.equal(p.time_status, 'ok');
  assert.ok(Math.abs(p.total_seconds - 300) < 5);

  // Toggle a break from the monitor: participants are told, timers pause.
  const on = await call(`/api/sessions/${s.data.id}/break`, {
    method: 'POST',
    token: instructorToken,
    body: { on: true },
  });
  assert.equal(on.data.on_break, true);
  assert.equal(
    (await call('/api/participant/status', { token: j.data.token })).data.on_break,
    true,
  );
  const off = await call(`/api/sessions/${s.data.id}/break`, {
    method: 'POST',
    token: instructorToken,
    body: { on: false },
  });
  assert.equal(off.data.on_break, false);
  assert.ok(off.data.break_total_seconds >= 25 * 60);

  // Finishing Section 1 records the (break-free) time and the class average.
  await call('/api/participant/checkpoint', {
    method: 'POST',
    token: j.data.token,
    body: { section_index: 0, step_index: 3, answer: 'abcd1234wxyz' },
  });
  await call('/api/participant/progress', {
    method: 'POST',
    token: j.data.token,
    body: { section_index: 1 },
  });
  d = (await call(`/api/sessions/${s.data.id}`, { token: instructorToken })).data;
  const s1 = d.section_distribution[0];
  assert.equal(s1.completed_count, 1);
  assert.ok(Math.abs(s1.avg_seconds - 300) < 5);
  assert.equal(s1.final, true, 'everyone has moved on');
  assert.equal(d.section_distribution[1].avg_seconds, null, 'nobody has finished Section 2');
  const exp = (await call(`/api/sessions/${s.data.id}/export`, { token: instructorToken })).data;
  assert.equal(exp.sections[0].minutes, 10);
  assert.ok(Math.abs(exp.sections[0].avg_seconds - 300) < 5);
});

test('section drawer: who is on a section, who completed it, timing and per-step activity', async () => {
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  const join = (first) =>
    call('/api/participant/join', {
      method: 'POST',
      body: { room_code: s.data.room_code, first_name: first, last_name: 'Section' },
    });
  const a = (await join('Ada')).data.token;
  await join('Bo');
  const post = (path, body) => call(path, { method: 'POST', token: a, body });
  await post('/api/participant/hint', { section_index: 0, step_index: 1, hint_index: 0 });
  await post('/api/participant/checkpoint', { section_index: 0, step_index: 3, answer: 'nope' });
  await post('/api/participant/checkpoint', {
    section_index: 0,
    step_index: 3,
    answer: 'abcd1234wxyz',
  });
  await post('/api/participant/progress', { section_index: 1 });

  const d = (await call(`/api/sessions/${s.data.id}/sections/0`, { token: instructorToken })).data;
  assert.equal(d.kind, 'lab');
  assert.equal(d.minutes, 10);
  assert.equal(d.participant_count, 2);
  assert.equal(d.here_count, 1);
  assert.equal(d.here[0].name, 'Bo Section');
  assert.equal(d.completed_count, 1);
  assert.equal(d.completed[0].name, 'Ada Section');
  assert.equal(d.timing.timed_count, 1);
  assert.equal(d.steps.length, 4);
  assert.equal(d.steps[1].hint_opens, 1);
  assert.equal(d.steps[1].hint_participants, 1);
  const cp = d.steps[3].checkpoint;
  assert.equal(cp.cleared_count, 1);
  assert.equal(cp.wrong_attempts, 1);
  assert.deepEqual(cp.common_wrong, [{ answer: 'nope', count: 1 }]);
  assert.equal(d.steps[0].checkpoint, null);

  const s2 = (await call(`/api/sessions/${s.data.id}/sections/1`, { token: instructorToken })).data;
  assert.equal(s2.here_count, 1);
  assert.equal(s2.not_reached_count, 1);
  assert.equal(s2.timing.avg_seconds, null);

  assert.equal(
    (await call(`/api/sessions/${s.data.id}/sections/9`, { token: instructorToken })).status,
    404,
  );
});

test('the portal is told the current join addresses (follows the Pi across networks)', async () => {
  assert.equal((await call('/api/server/addresses')).status, 401);
  fs.rmSync(tmpAddresses, { force: true });
  let r = await call('/api/server/addresses', { token: instructorToken });
  assert.deepEqual(r.data, { urls: [], updated_at: null }, 'no file: nothing to show');

  fs.writeFileSync(
    tmpAddresses,
    JSON.stringify({
      updated_at: '2026-10-16T10:00:00Z',
      urls: ['https://vlabs.local', 'https://10.0.0.23', 'javascript:alert(1)', 42],
    }),
  );
  r = await call('/api/server/addresses', { token: instructorToken });
  assert.deepEqual(r.data.urls, ['https://vlabs.local', 'https://10.0.0.23']);
  assert.equal(r.data.updated_at, '2026-10-16T10:00:00Z');

  // The Pi moved: render-caddy.sh rewrote the file; the next read follows it.
  fs.writeFileSync(
    tmpAddresses,
    JSON.stringify({ urls: ['https://vlabs.local', 'https://172.16.4.9'] }),
  );
  r = await call('/api/server/addresses', { token: instructorToken });
  assert.deepEqual(r.data.urls, ['https://vlabs.local', 'https://172.16.4.9']);
  fs.rmSync(tmpAddresses, { force: true });
});

test('an instructor can unlock a stuck checkpoint; a skipped optional section is not completed', async () => {
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  const sid = s.data.id;
  const joined = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.data.room_code, first_name: 'Sam', last_name: 'Stuck' },
  });
  const t = joined.data.token;
  const pid = (await call(`/api/sessions/${sid}`, { token: instructorToken })).data.participants[0]
    .id;
  const unlock = (key, body, token = instructorToken) =>
    call(`/api/sessions/${sid}/participants/${pid}/checkpoints/${key}/unlock`, {
      method: 'POST',
      token,
      body,
    });

  // Instructor side only: a participant token is not an instructor token.
  assert.equal((await unlock('0.3', { value: 'abcd1234wxyz' }, t)).status, 401);
  // Only the checkpoint the participant has reached.
  assert.equal((await unlock('1.1', {})).status, 409);
  assert.equal((await unlock('9.9', {})).status, 404);
  // A pattern checkpoint that saves the answer needs a value in its format.
  const missing = await unlock('0.3', {});
  assert.equal(missing.status, 400);
  assert.equal(missing.data.code, 'VALUE_REQUIRED');

  const st0 = await call('/api/participant/status', { token: t });
  assert.equal(st0.data.checkpoints_cleared, 0);
  assert.equal((await unlock('0.3', { value: 'abcd1234wxyz' })).status, 200);
  const st1 = await call('/api/participant/status', { token: t });
  assert.equal(st1.data.checkpoints_cleared, 1, 'the participant page sees the change');

  const pd = await call(`/api/sessions/${sid}/participants/${pid}`, { token: instructorToken });
  const serial = pd.data.checkpoints.find((c) => c.key === '0.3');
  assert.equal(serial.cleared, true);
  assert.equal(serial.cleared_by, 'instructor');
  assert.equal(pd.data.captured.SERIAL, 'ABCD.1234.WXYZ');
  // Section 2 is open now, so its checkpoint is the next one to unlock.
  assert.equal(pd.data.checkpoints.find((c) => c.key === '1.1').can_unlock, true);

  const moved = await call('/api/participant/progress', {
    method: 'POST',
    token: t,
    body: { section_index: 1 },
  });
  assert.equal(moved.status, 200);
  assert.equal((await unlock('1.1', {})).status, 200);
  assert.equal((await unlock('1.1', {})).data.already, true);

  // Finishing the lab does not complete the wrap-up section they never opened.
  const d = await call(`/api/sessions/${sid}`, { token: instructorToken });
  const row = d.data.participants[0];
  assert.equal(row.complete, true);
  assert.deepEqual(row.sections_done, [true, true, false]);
  assert.equal(d.data.section_distribution[2].seats_past, 0);
  const wrap = await call(`/api/sessions/${sid}/sections/2`, { token: instructorToken });
  assert.equal(wrap.data.completed_count, 0);
  assert.equal(wrap.data.not_reached_count, 1);

  // Opening it (it has no checkpoints) completes it.
  await call('/api/participant/progress', { method: 'POST', token: t, body: { section_index: 2 } });
  const d2 = await call(`/api/sessions/${sid}`, { token: instructorToken });
  assert.deepEqual(d2.data.participants[0].sections_done, [true, true, true]);
  assert.equal(d2.data.section_distribution[2].seats_past, 1);
});

test('break message: shown to participants, editable during the break, kept for the next one', async () => {
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  const j = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.data.room_code, first_name: 'Break', last_name: 'Time' },
  });
  const brk = (body) =>
    call(`/api/sessions/${s.data.id}/break`, { method: 'POST', token: instructorToken, body });
  const status = async () => (await call('/api/participant/status', { token: j.data.token })).data;

  const on = await brk({ on: true, message: '  Lunch. Back at 13:00.  ' });
  assert.equal(on.data.break_message, 'Lunch. Back at 13:00.');
  let st = await status();
  assert.equal(st.on_break, true);
  assert.equal(st.break_message, 'Lunch. Back at 13:00.');
  assert.equal(st.break_started_at, on.data.break_started_at);

  // Editing keeps the same break (participants' timers are not touched).
  const edited = await brk({ on: true, message: 'Lunch. Back at 13:15.' });
  assert.equal(edited.data.break_message, 'Lunch. Back at 13:15.');
  assert.equal(edited.data.break_started_at, on.data.break_started_at);
  assert.equal((await brk({ on: true, message: 42 })).status, 400);
  assert.equal((await brk({ on: true, message: 'x'.repeat(500) })).data.break_message.length, 280);

  const off = await brk({ on: false });
  assert.equal(off.data.on_break, false);
  assert.equal(off.data.break_message, '');
  assert.equal(off.data.last_break_message, 'x'.repeat(280), 'prefills the next break');
  st = await status();
  assert.equal(st.on_break, false);
  assert.equal(st.break_message, '');
});

test('call instructor: a participant asks for help, the monitor shows it, the instructor answers', async () => {
  const s = await call('/api/sessions', {
    method: 'POST',
    token: instructorToken,
    body: { template_id: templateId },
  });
  const j = await call('/api/participant/join', {
    method: 'POST',
    body: { room_code: s.data.room_code, first_name: 'Help', last_name: 'Me' },
  });
  const ask = (on) =>
    call('/api/participant/help', { method: 'POST', token: j.data.token, body: { on } });
  const monitor = async () =>
    (await call(`/api/sessions/${s.data.id}`, { token: instructorToken })).data.participants[0];
  const status = async () => (await call('/api/participant/status', { token: j.data.token })).data;

  assert.equal((await ask('yes')).status, 400);
  const first = await ask(true);
  assert.equal(first.status, 200);
  assert.ok(first.data.help_requested_at);
  // Asking again keeps the original time: the queue is first come, first served.
  assert.equal((await ask(true)).data.help_requested_at, first.data.help_requested_at);
  assert.equal((await status()).help_requested_at, first.data.help_requested_at);

  const p = await monitor();
  assert.equal(p.help_requested_at, first.data.help_requested_at);
  assert.ok(p.help_waiting_seconds >= 0);

  const answered = await call(`/api/sessions/${s.data.id}/participants/${p.id}/help`, {
    method: 'DELETE',
    token: instructorToken,
  });
  assert.equal(answered.status, 200);
  assert.equal((await monitor()).help_requested_at, null);
  assert.equal((await status()).help_requested_at, null);

  // The participant can cancel their own request.
  await ask(true);
  assert.equal((await ask(false)).data.help_requested_at, null);
  assert.equal((await monitor()).help_requested_at, null);
});
