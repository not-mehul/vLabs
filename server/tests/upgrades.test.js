/**
 * Dependency upgrades (1.20.0): behaviour each major-version bump could have
 * changed, pinned so a later bump that breaks it fails here first.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('dotenv: loading the config prints nothing (dotenv 17+ logs unless quiet)', () => {
  const r = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "await import('./src/config.js');"],
    { cwd: serverDir, encoding: 'utf8', env: { ...process.env, LOG_LEVEL: 'silent' } },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /dotenv/i);
  assert.doesNotMatch(r.stderr, /dotenv/i);
});

test('bcryptjs 3: a $2a$ hash written by bcryptjs 2.4.3 still verifies', async () => {
  // The same default import the app uses (routes/auth.js, db/seed.js).
  const { default: bcrypt } = await import('bcryptjs');
  // Generated with bcryptjs 2.4.3: hashSync('correct horse battery', 10).
  const legacy = '$2a$10$y1XCWjvXa/R/1ky4vbCaBu2ISwD/6Jx.YR/DuT.bwuXK3C3zuRo6O';
  assert.equal(await bcrypt.compare('correct horse battery', legacy), true);
  assert.equal(await bcrypt.compare('wrong horse battery', legacy), false);
  assert.equal(bcrypt.compareSync('correct horse battery', legacy), true);
  // New hashes (bcryptjs 3 writes $2b$) verify too.
  const fresh = await bcrypt.hash('another password', 4);
  assert.match(fresh, /^\$2[ab]\$04\$/);
  assert.equal(await bcrypt.compare('another password', fresh), true);
});

/* ------------------------------------------------------------------------ */
/*  Express 5                                                                */
/* ------------------------------------------------------------------------ */

let base;
let token;
let cleanup = () => {};
after(() => cleanup());

test('express 5: routes, empty bodies and errors', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const stamp = `${process.pid}-${Date.now()}`;
  process.env.DB_PATH = path.join(os.tmpdir(), `vlabs-upgrades-${stamp}.sqlite`);
  process.env.JWT_INSTRUCTOR_SECRET = 'test-instructor-secret-0123456789abcdef';
  process.env.JWT_PARTICIPANT_SECRET = 'test-participant-secret-0123456789abcdef';
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'vlabs-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>spa</title>');

  const { createApp } = await import('../src/app.js');
  const { ensureSeed } = await import('../src/db/seed.js');
  const { default: db } = await import('../src/db/index.js');
  ensureSeed();
  const server = await new Promise((resolve) => {
    const s = createApp({ clientDist: dist }).listen(0, () => resolve(s));
  });
  cleanup = () => {
    server.close();
    db.close();
    for (const f of [
      process.env.DB_PATH,
      `${process.env.DB_PATH}-wal`,
      `${process.env.DB_PATH}-shm`,
    ]) {
      fs.rmSync(f, { force: true });
    }
    fs.rmSync(dist, { recursive: true, force: true });
  };
  base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, { method = 'GET', body, token, raw, type } = {}) => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (type) headers['content-type'] = type;
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(base + p, {
      method,
      headers,
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, data, headers: res.headers };
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'instructor', password: 'labmanual123' },
  });
  assert.equal(login.status, 200);
  token = login.data.token;

  // Optional path segment (Express 5 '{/:name}'): image by id with and without its name.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const up = await call('/api/images?name=dot.png', {
    method: 'POST',
    token,
    raw: png,
    type: 'image/png',
  });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  assert.equal((await fetch(`${base}/api/images/${up.data.id}/dot.png`)).status, 200);
  assert.equal((await fetch(`${base}/api/images/${up.data.id}`)).status, 200);
  const refs = await call(`/api/images/${up.data.id}/references`, { token });
  assert.equal(refs.status, 200);
  // An upload with no body is a 400, not a crash (Express 5 leaves req.body unset).
  const empty = await call('/api/images?name=none.png', { method: 'POST', token });
  assert.equal(empty.status, 400);

  // Requests with no body at all (req.body undefined in Express 5).
  const templates = await call('/api/templates', { token });
  const lab = templates.data.find((x) => x.kind === 'lab');
  const noBodyPut = await call(`/api/templates/${lab.id}`, { method: 'PUT', token });
  assert.equal(noBodyPut.status, 400);
  const session = await call('/api/sessions', {
    method: 'POST',
    token,
    body: { template_id: lab.id },
  });
  assert.equal(session.status, 201, JSON.stringify(session.data));
  const extend = await call(`/api/sessions/${session.data.id}/extend`, { method: 'POST', token });
  assert.equal(extend.status, 200, JSON.stringify(extend.data));
  const end = await call(`/api/sessions/${session.data.id}/terminate`, { method: 'POST', token });
  assert.equal(end.status, 200, JSON.stringify(end.data));

  // Malformed JSON reaches the error handler as a 400 with the friendly message.
  const bad = await call('/api/auth/login', {
    method: 'POST',
    raw: '{nope',
    type: 'application/json',
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Request body is not valid JSON');
});

test('express 5: the SPA catch-all (a named wildcard) serves index.html, never for /api', async () => {
  for (const p of ['/', '/instructor', '/instructor/sessions/12', '/lab']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /<title>spa<\/title>/, p);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
  }
  const api = await fetch(`${base}/api/no-such-route`);
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'Not found' });
});

test("CSP: frame-ancestors 'none' (nothing frames vLabs since the editor is native)", async () => {
  const res = await fetch(`${base}/api/health`);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /frame-ancestors 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});
