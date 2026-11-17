/**
 * The template editor and the server hold the same rules: the editor's
 * modules import them from shared/ (no copies, no eval), and a template the
 * editor saves is stored as the editor shows it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTemplatePayload } from '../../shared/validate-template.js';
import { validateExamPayload } from '../../shared/validate-exam.js';
import { auditDoc, makeDoc, sampleDoc, savePayload } from '../src/components/studio/editorState.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const studioDir = path.join(here, '../src/components/studio');
const editorFiles = [
  ...fs.readdirSync(studioDir).map((f) => path.join(studioDir, f)),
  path.join(here, '../src/pages/TemplateEditor.jsx'),
];
const read = (f) => fs.readFileSync(f, 'utf8');

test('the editor evaluates formulas with the shared evaluator, never eval', () => {
  for (const f of editorFiles) {
    assert.doesNotMatch(read(f), /new Function\s*\(|\beval\s*\(/, f);
  }
});

test("the editor's rules are vLabs' own shared modules, not a copy", () => {
  const all = editorFiles.map(read).join('\n');
  for (const mod of [
    'exam-schema',
    'exam-format',
    'template-schema',
    'templating',
    'template-format',
    'validate-template',
    'validate-exam',
  ]) {
    assert.match(all, new RegExp(`shared/${mod}\\.js`), mod);
  }
  // None of the rule functions is defined again here.
  for (const fn of [
    'compileMask',
    'matchMask',
    'evaluateExpression',
    'resolveVariables',
    'normaliseTemplate',
    'normaliseExam',
    'validateTemplatePayload',
    'validateExamPayload',
    'parseMarkdownTemplate',
    'parseExamMarkdown',
  ]) {
    assert.doesNotMatch(all, new RegExp(`function\\s+${fn}\\b`), fn);
  }
});

test('the editor no longer needs a frame, a message bridge or a handler interpreter', () => {
  const src = path.join(here, '../src');
  const walk = (d) =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(src).filter((f) => /\.(js|jsx)$/.test(f))) {
    const code = read(f);
    assert.doesNotMatch(code, /addEventListener\(\s*['"]message['"]/, f);
    assert.doesNotMatch(code, /\.postMessage\(/, f);
    assert.doesNotMatch(code, /<iframe/, f);
  }
  assert.equal(fs.existsSync(path.join(here, '../studio')), false, 'client/studio is gone');
});

test('what the editor saves is what the server stores (labs and exams)', () => {
  for (const kind of ['lab', 'exam']) {
    const doc = sampleDoc(kind);
    assert.deepEqual(auditDoc(doc, []).errors, [], kind);
    const payload = savePayload(doc);
    const stored =
      kind === 'exam' ? validateExamPayload(payload) : validateTemplatePayload(payload);
    // The server adds ids; otherwise the editor's document is what is stored.
    const strip = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'id' ? undefined : x)));
    assert.deepEqual(strip(makeDoc(kind, stored).template), strip(doc.template), kind);
    // Reopened, the stored template is the same document (ids included).
    const reopened = makeDoc(kind, { ...stored, kind });
    assert.deepEqual(makeDoc(kind, reopened.template), reopened, kind);
  }
});
