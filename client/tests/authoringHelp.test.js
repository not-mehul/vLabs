import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_PLACEHOLDERS, BUILTIN_IDENTIFIERS } from '../../shared/template-schema.js';
import { FUNCTION_NAMES, resolveVariables } from '../../shared/templating.js';
import { PLACEHOLDER_HELP, IDENTIFIER_HELP, FUNCTION_HELP } from '../src/lib/authoringHelp.js';

test('editor help: every built-in placeholder, identifier and function is described', () => {
  for (const n of BUILTIN_PLACEHOLDERS) assert.ok(PLACEHOLDER_HELP[n], `placeholder ${n}`);
  for (const n of BUILTIN_IDENTIFIERS) assert.ok(IDENTIFIER_HELP[n], `identifier ${n}`);
  for (const n of FUNCTION_NAMES) assert.ok(FUNCTION_HELP[n]?.[0], `function ${n}`);
  for (const n of Object.keys(FUNCTION_HELP)) assert.ok(FUNCTION_NAMES.includes(n), `stale ${n}`);
});

test('editor help: the worked examples evaluate as the help says (seat 7, Ada Lovelace)', () => {
  const run = (expression) =>
    resolveVariables([{ name: 'X', expression }], 7, { firstName: 'Ada', lastName: 'Lovelace' }).X;
  assert.equal(String(run('pad(seat, 2)')), '07');
  assert.equal(String(run("pad(seat, 3, 'x')")), 'xx7');
  assert.equal(String(run('hex(seat + 9)')), '10');
  assert.equal(String(run("str(seat) + '0'")), '70');
  assert.equal(String(run('slug(first_name + last_name)')), 'adalovelace');
  assert.equal(String(run("initials(first_name + ' ' + last_name)")), 'AL');
  assert.equal(String(run("'10.0.' + seat + '.10'")), '10.0.7.10');
  assert.equal(String(run("lower(initials(first_name + ' ' + last_name)) + pad(seat, 2)")), 'al07');
});

test('editor help: the format examples accept what the help says', async () => {
  const { matchMask } = await import('../../shared/template-schema.js');
  assert.equal(matchMask('XXXX.XXXX.XXXX', 'abcd1234wxyz'), 'ABCD.1234.WXYZ');
  assert.equal(matchMask('XX:XX:XX:XX:XX:XX', '001a2b3c4d5e'), '00:1A:2B:3C:4D:5E');
});
