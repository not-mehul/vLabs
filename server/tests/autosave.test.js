/**
 * Exam autosave order and durability settings (item 12): a save replayed
 * from a device's offline queue never overwrites a newer answer, and
 * DB_SYNCHRONOUS chooses SQLite's durability.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './harness.js';

let h;
before(async () => {
  h = await startServer();
});
after(() => h?.close());

test('a replayed save older than the stored one is ignored', async () => {
  const t = await h.createTemplate({
    kind: 'exam',
    title: 'Autosave exam',
    content: [{ title: 'One', items: [{ type: 'long', prompt: 'Essay' }] }],
  });
  const s = await h.launch(t.id);
  const seat = await h.join(s.room_code, 'Auto', 'Saver');
  const pid = await h.participantId(s.id, seat.seat_number);
  const t0 = Date.now();
  const save = (value, stamp) =>
    h.call('/api/participant/exam/answer', {
      method: 'PUT',
      token: seat.token,
      body: { key: '0.0', value, ...stamp },
    });
  const stored = () =>
    JSON.parse(h.db.prepare('SELECT answers FROM participants WHERE id = ?').get(pid).answers)[
      '0.0'
    ];

  assert.equal((await save('v3', { seq: 3, client_at: t0 + 3, device: 'ipad' })).status, 200);
  // The offline queue replays seq 2 late: ignored.
  const late = await save('v2', { seq: 2, client_at: t0 + 2, device: 'ipad' });
  assert.equal(late.status, 200);
  assert.equal(late.data.ignored, true);
  assert.equal(stored(), 'v3');
  // Same seq again (a keepalive and a retry both landing): ignored too.
  assert.equal(
    (await save('v3-dup', { seq: 3, client_at: t0 + 3, device: 'ipad' })).data.ignored,
    true,
  );
  // Newer from the same device: applied.
  assert.equal(
    (await save('v4', { seq: 4, client_at: t0 + 4, device: 'ipad' })).data.ignored,
    undefined,
  );
  assert.equal(stored(), 'v4');
  // Another device (seat moved): judged by client time.
  assert.equal(
    (await save('old laptop', { seq: 9, client_at: t0 + 1, device: 'laptop' })).data.ignored,
    true,
  );
  assert.equal(
    (await save('new laptop', { seq: 1, client_at: t0 + 10, device: 'laptop' })).status,
    200,
  );
  assert.equal(stored(), 'new laptop');
  // A client without stamps (older page) always saves.
  assert.equal((await save('no stamp')).status, 200);
  assert.equal(stored(), 'no stamp');
});

test('DB_SYNCHRONOUS chooses FULL (default) or NORMAL; anything else falls back to FULL', () => {
  const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const run = (value) => {
    const file = path.join(os.tmpdir(), `vlabs-sync-${process.pid}-${Date.now()}-${value}.sqlite`);
    const r = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "const { default: db } = await import('./src/db/index.js'); console.log(`SYNC=${db.pragma('synchronous', { simple: true })}`);",
      ],
      {
        cwd: serverDir,
        encoding: 'utf8',
        // Not a test-runner child: NODE_TEST_CONTEXT (set by node --test)
        // would make the child report through the runner, not plain stdout.
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'),
          ),
          DB_PATH: file,
          LOG_LEVEL: 'silent',
          DB_SYNCHRONOUS: value,
        },
      },
    );
    for (const s of ['', '-wal', '-shm']) fs.rmSync(file + s, { force: true });
    assert.equal(r.status, 0, r.stderr);
    const m = /SYNC=(\d+)/.exec(r.stdout);
    assert.ok(m, `no SYNC= line in stdout: ${JSON.stringify(r.stdout)} stderr: ${r.stderr}`);
    return Number(m[1]);
  };
  assert.equal(run(''), 2);
  assert.equal(run('normal'), 1);
  assert.equal(run('FULL'), 2);
  assert.equal(run('OFF'), 2);
});
