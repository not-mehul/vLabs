import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser } from '../src/lib/sse.js';

test('sse: events split across chunks, comments and retry ignored', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('retry: 5000\n\nevent: rea'), []);
  assert.deepEqual(p.push('dy\ndata: {"session":4}\n\n: ping\n\nevent: change\n'), [
    { event: 'ready', data: { session: 4 } },
  ]);
  assert.deepEqual(p.push('data: {"at":"x"}\n\n'), [{ event: 'change', data: { at: 'x' } }]);
});

test('sse: CRLF line endings and an end event with a code', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('event: end\r\ndata: {"code":"SESSION_ENDED"}\r\n\r\n'), [
    { event: 'end', data: { code: 'SESSION_ENDED' } },
  ]);
});
