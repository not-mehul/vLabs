/**
 * Upgrades from a real 1.18.1 database (schema 12): every migration since
 * (13 onwards) runs on it, the data survives, and the app works on the
 * result. The fixture (fixtures/schema-12.sqlite) was written by 1.18.1
 * itself: the sample lab and exam, a lab session with two seats (a hint, a
 * running break, a name with accents) and an exam
 * session with one seat's answers. Add an assertion here for each new
 * migration.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'schema-12.sqlite',
);
const dbFile = path.join(os.tmpdir(), `vlabs-upgrade-${process.pid}-${Date.now()}.sqlite`);

let h;
let db;
before(async () => {
  fs.copyFileSync(fixture, dbFile);
  const { startServer } = await import('./harness.js');
  // The harness boots the app on DB_PATH: point it at the copied 1.18.1 file.
  h = await startServer({ DB_PATH: dbFile });
  db = h.db;
});
after(() => h?.close());

const columns = (table) =>
  db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);

test('a schema-12 (1.18.1) database migrates to the latest schema intact', async () => {
  const { LATEST_SCHEMA } = await import('../src/db/index.js');
  assert.equal(db.pragma('user_version', { simple: true }), LATEST_SCHEMA);
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);

  // 13: stored admin flag, NFC name keys, answer_log dropped.
  assert.ok(columns('instructors').includes('is_admin'));
  assert.equal(
    db.prepare('SELECT is_admin FROM instructors WHERE username = ?').get('instructor').is_admin,
    1,
  );
  assert.ok(!columns('participants').includes('answer_log'));
  const jose = db.prepare("SELECT name_key FROM participants WHERE first_name LIKE 'Jos%'").get();
  assert.equal(jose.name_key, jose.name_key.normalize('NFC'));
  // 15: name corrections.
  assert.ok(columns('participants').includes('name_log'));
  // 14: exam autosave order.
  assert.ok(columns('participants').includes('answer_meta'));
  assert.deepEqual(db.prepare('SELECT DISTINCT answer_meta FROM participants').all(), [
    { answer_meta: '{}' },
  ]);
  // 16: Call instructor requests (none open after an upgrade).
  assert.ok(columns('participants').includes('help_requested_at'));
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM participants WHERE help_requested_at IS NOT NULL').get()
      .n,
    0,
  );

  // The data written by 1.18.1 is all there.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM participants').get().n, 3);
  const exam = db.prepare("SELECT answers FROM participants WHERE first_name = 'Grace'").get();
  assert.equal(Object.keys(JSON.parse(exam.answers)).length, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM exam_answer_events').get().n, 3);
  const ada = db
    .prepare("SELECT hints_taken, checkpoint_log FROM participants WHERE first_name = 'Ada'")
    .get();
  assert.equal(JSON.parse(ada.hints_taken).length, 1);
  assert.ok(Array.isArray(JSON.parse(ada.checkpoint_log)));
});

test('the upgraded database works: sign in, monitors, an exam seat saves', async () => {
  // The fixture's sessions were live when it was written; keep them live now.
  const later = new Date(Date.now() + 3600_000).toISOString();
  db.prepare('UPDATE sessions SET expires_at = ?, is_active = 1, ended_at = NULL').run(later);
  const sessions = await h.call('/api/sessions', { token: h.token });
  assert.equal(sessions.status, 200);
  assert.equal(sessions.data.length, 2);
  for (const s of sessions.data) {
    const detail = await h.call(`/api/sessions/${s.id}`, { token: h.token });
    assert.equal(detail.status, 200, JSON.stringify(detail.data));
  }
  const exam = sessions.data.find((s) => s.kind === 'exam');
  const seat = await h.join(exam.room_code, 'New', 'Seat');
  const saved = await h.call('/api/participant/exam/answer', {
    method: 'PUT',
    token: seat.token,
    body: { key: '0.0', value: 1, seq: 1, client_at: Date.now(), device: 'test-device' },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
});
