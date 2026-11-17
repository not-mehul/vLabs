/**
 * Dependency upgrades (1.20.0): behaviour each major-version bump could have
 * changed, pinned so a later bump that breaks it fails here first.
 */
import test from 'node:test';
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
