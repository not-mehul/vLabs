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
