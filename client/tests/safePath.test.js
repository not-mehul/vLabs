/** The app's redirect guard (client/src/lib/safePath.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeInternalPath } from '../src/lib/safePath.js';

test('portal paths pass the redirect guard', () => {
  for (const p of [
    '/instructor',
    '/instructor/',
    '/instructor/sessions/12',
    '/instructor/templates/new-lab',
  ]) {
    assert.equal(safeInternalPath(p, '/instructor'), p);
  }
});

test('a navigate() target with a backslash or an absolute URL is refused', () => {
  for (const p of [
    'https://evil.example/instructor',
    'javascript:alert(1)',
    '//evil.example/instructor',
    '/\\evil.example',
    '\\\\evil.example',
    '/instructor\\..\\..\\evil',
    '/instructor/%5c%5cevil.example',
    '/instructor/%2F%2Fevil.example',
    '/instructor/../../evil',
    '/instructor/%2e%2e/admin',
    '/https://evil.example',
    '/instructor/x?next=//evil',
    '/instructor#//evil',
    '/instructor/\nset-cookie',
    '/instructorevil',
    '/lab',
    '',
    null,
    undefined,
    { pathname: '/instructor' },
  ]) {
    assert.equal(safeInternalPath(p, '/instructor'), null, String(p));
  }
});
