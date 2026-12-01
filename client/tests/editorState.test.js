/**
 * The template editor's state (client/src/components/studio/editorState.js):
 * load, edit (with undo/redo), validate, save, conflict and revert, plus
 * import/export. node:test, no DOM.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  auditDoc,
  blankDoc,
  docKey,
  editorInit,
  editorReducer,
  exportJson,
  exportMarkdown,
  imageRefs,
  makeDoc,
  missingImages,
  parseImport,
  sampleDoc,
  savePayload,
  seatValues,
} from '../src/components/studio/editorState.js';

const stored = {
  id: 7,
  kind: 'lab',
  version: 3,
  title: 'Stored lab',
  description: '',
  variables: [{ name: 'HOST', expression: "'10.0.0.' + seat" }],
  content: [
    {
      id: 'sec00001',
      title: 'One',
      steps: [{ id: 'stp00001', type: 'desk', title: 'Cable', body: 'Use {{ HOST }}' }],
    },
  ],
};

test('load: a stored template becomes a clean document, ids kept, nothing dirty', () => {
  const doc = makeDoc(stored.kind, stored);
  assert.equal(doc.kind, 'lab');
  assert.equal(doc.template.content[0].id, 'sec00001');
  assert.equal(doc.template.content[0].steps[0].id, 'stp00001');
  assert.equal('version' in doc.template, false, 'storage fields are not template fields');
  assert.equal(docKey(doc), docKey(makeDoc('lab', structuredClone(stored))));
});

test('edit: set, insert, move, duplicate, remove; typing in one field is one undo step', () => {
  let s = editorInit(makeDoc('lab', stored));
  const base = docKey(s.doc);
  for (const v of ['C', 'Ca', 'Cab']) {
    s = editorReducer(s, { type: 'set', path: ['content', 0, 'steps', 0, 'title'], value: v });
  }
  assert.equal(s.doc.template.content[0].steps[0].title, 'Cab');
  assert.equal(s.past.length, 1, 'one undo step for the typing');
  assert.notEqual(docKey(s.doc), base, 'dirty');

  s = editorReducer(s, {
    type: 'insert',
    path: ['content', 0, 'steps'],
    value: { type: 'info', title: 'Read', body: 'x' },
  });
  s = editorReducer(s, { type: 'move', path: ['content', 0, 'steps'], from: 1, to: 0 });
  assert.equal(s.doc.template.content[0].steps[0].title, 'Read');
  s = editorReducer(s, { type: 'duplicate', path: ['content'], index: 0 });
  assert.equal(s.doc.template.content.length, 2);
  assert.equal(s.doc.template.content[1].id, undefined, 'a copy gets a new id on save');
  assert.equal(s.doc.template.content[1].steps[1].id, undefined);
  s = editorReducer(s, { type: 'remove', path: ['content'], index: 1 });
  assert.equal(s.doc.template.content.length, 1);

  // Undo all the way back to what was loaded, then redo.
  while (s.past.length) s = editorReducer(s, { type: 'undo' });
  assert.equal(docKey(s.doc), base);
  s = editorReducer(s, { type: 'redo' });
  assert.equal(s.doc.template.content[0].steps[0].title, 'Cab');
});

test('validate: the audit runs the server validators and lists placeholders and images', () => {
  const doc = makeDoc('lab', stored);
  assert.deepEqual(auditDoc(doc, []).errors, []);

  const broken = editorReducer(editorInit(doc), {
    type: 'set',
    path: ['content', 0, 'steps', 0, 'body'],
    value: 'Use {{ HOSTT }} ![rack](rack.png)',
  }).doc;
  const a = auditDoc(broken, []);
  assert.ok(
    a.errors.some((e) => /HOSTT/.test(e)),
    a.errors.join('\n'),
  );
  assert.ok(
    a.errors.some((e) => /rack\.png/.test(e)),
    a.errors.join('\n'),
  );
  assert.deepEqual(
    auditDoc(broken, ['rack.png']).errors.filter((e) => /rack/.test(e)),
    [],
  );
  assert.deepEqual(imageRefs(broken.template), [{ name: 'rack.png', dynamic: false }]);
  assert.equal(missingImages(broken.template, ['RACK.png']).length, 0);

  const badVar = makeDoc('lab', {
    ...stored,
    variables: [{ name: 'V', expression: '10 / (seat - 2)' }],
  });
  assert.match(auditDoc(badVar, []).variables[0].message, /seat 2/);
});

test('save: the payload is the canonical template with kind and expected_version', () => {
  const doc = makeDoc('lab', stored);
  const p = savePayload(doc, 3);
  assert.equal(p.kind, 'lab');
  assert.equal(p.expected_version, 3);
  assert.equal(p.title, 'Stored lab');
  assert.equal('id' in p, false);
  const exam = savePayload(blankDoc('exam'));
  assert.equal(exam.kind, 'exam');
  assert.equal(exam.content.at(-1).type, 'submit', 'every exam ends with its submit section');
  assert.equal('expected_version' in exam, false);
});

test('conflict and revert: loading another version keeps undo, and is dirty against the saved one', () => {
  const saved = makeDoc('lab', stored);
  let s = editorInit(saved);
  s = editorReducer(s, { type: 'set', path: ['title'], value: 'Mine' });
  // Revert (or "load theirs" after a VERSION_CONFLICT) to an older snapshot.
  const older = makeDoc('lab', { ...stored, title: 'Older' });
  s = editorReducer(s, { type: 'load', doc: older, keepHistory: true });
  assert.equal(s.doc.template.title, 'Older');
  assert.notEqual(docKey(s.doc), docKey(saved), 'a revert is unsaved until saved');
  s = editorReducer(s, { type: 'undo' });
  assert.equal(s.doc.template.title, 'Mine', 'and can be undone');
  // A plain load (opening another template) starts a fresh history.
  s = editorReducer(s, { type: 'load', doc: saved });
  assert.equal(s.past.length, 0);
});

test('import: JSON, lab Markdown and exam Markdown; the other kind is refused when locked', () => {
  const lab = sampleDoc('lab');
  const exam = sampleDoc('exam');
  assert.equal(parseImport(exportJson(lab)).kind, 'lab');
  assert.equal(parseImport(exportMarkdown(lab)).template.title, lab.template.title);
  assert.equal(parseImport(exportMarkdown(exam)).kind, 'exam');
  assert.equal(parseImport(exportJson(exam)).kind, 'exam');
  assert.equal(parseImport(JSON.stringify({ kind: 'exam', template: exam.template })).kind, 'exam');
  assert.throws(() => parseImport(exportMarkdown(exam), { kindLocked: 'lab' }), /an exam/);
  assert.throws(() => parseImport('   '), /empty/);
  assert.throws(() => parseImport('{nope'), /could not be read/);
  // Round trip keeps the content.
  assert.equal(docKey(parseImport(exportJson(lab))), docKey(lab));
  assert.deepEqual(auditDoc(lab, []).errors, []);
  assert.deepEqual(auditDoc(exam, []).errors, []);
});

test('per-seat values come from the shared formula evaluator', () => {
  const doc = makeDoc('lab', {
    ...stored,
    variables: [
      { name: 'HOST', expression: "'10.0.0.' + seat" },
      { name: 'USER', expression: "lower(first_name) + '.' + lower(last_name)" },
      { name: 'BAD', expression: '1 / (seat - 4)' },
    ],
  });
  const { values, errors } = seatValues(doc, 4, { firstName: 'Ada', lastName: 'Lovelace' });
  assert.equal(values.HOST, '10.0.0.4');
  assert.equal(values.USER, 'ada.lovelace');
  assert.equal(values.SEAT_ID, 4);
  assert.match(errors.BAD, /Division by zero/);
});
