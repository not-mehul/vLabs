/**
 * Shared set-up for the HTTP test files added in 1.20.0: boots the real app
 * on an ephemeral port against a temp database, signs in the seeded
 * instructor, and offers small helpers. (Not a test file itself: node --test
 * only runs *.test.js.)
 *
 * Call startServer() from a before() hook; environment variables are set
 * before the app is imported, so `extraEnv` applies to config.js.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function startServer(extraEnv = {}) {
  const tmpDb = path.join(
    os.tmpdir(),
    `vlabs-${path.basename(process.argv[1] || 'test')}-${process.pid}-${Date.now()}.sqlite`,
  );
  Object.assign(process.env, {
    DB_PATH: tmpDb,
    JWT_INSTRUCTOR_SECRET: 'test-instructor-secret-0123456789abcdef',
    JWT_PARTICIPANT_SECRET: 'test-participant-secret-0123456789abcdef',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    ...extraEnv,
  });
  const { createApp } = await import('../src/app.js');
  const { ensureSeed } = await import('../src/db/seed.js');
  const { default: db } = await import('../src/db/index.js');
  ensureSeed();
  const server = await new Promise((resolve) => {
    const s = createApp().listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(p, { method = 'GET', body, token, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (token) h.authorization = `Bearer ${token}`;
    const res = await fetch(base + p, {
      method,
      headers: h,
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
    return { status: res.status, data, headers: res.headers };
  }

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'instructor', password: 'labmanual123' },
  });
  assert.equal(login.status, 200);
  const token = login.data.token;

  async function createTemplate(body, t = token) {
    const res = await call('/api/templates', { method: 'POST', token: t, body });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data;
  }

  async function launch(templateId, extra = {}, t = token) {
    const s = await call('/api/sessions', {
      method: 'POST',
      token: t,
      body: { template_id: templateId, ...extra },
    });
    assert.equal(s.status, 201, JSON.stringify(s.data));
    return s.data;
  }

  async function join(roomCode, first = 'Sam', last = 'Seat', extra = {}) {
    const j = await call('/api/participant/join', {
      method: 'POST',
      body: { room_code: roomCode, first_name: first, last_name: last, ...extra },
    });
    assert.equal(j.status, 200, JSON.stringify(j.data));
    return j.data;
  }

  /** The participant id of a seat, from the monitor. */
  async function participantId(sessionId, seat) {
    const d = await call(`/api/sessions/${sessionId}`, { token });
    return d.data.participants.find((p) => p.seat_number === seat).id;
  }

  function close() {
    server.close();
    try {
      db.close();
    } catch {
      /* ignore */
    }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(tmpDb + suffix, { force: true });
  }

  return { base, call, token, db, createTemplate, launch, join, participantId, close };
}
