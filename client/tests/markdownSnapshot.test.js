/**
 * marked upgrades: the sample lab and exam render to the same HTML as the
 * snapshot taken before the upgrade. A difference fails here; if it is an
 * intended change, delete the snapshot file and run the tests again to
 * rewrite it (then review the diff).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdownToHtml } from '../src/lib/markdown-html.js';
import { SAMPLE_LAB_CONTENT } from '../../shared/sample-lab.js';
import { parseExamMarkdown, SAMPLE_EXAM_MARKDOWN } from '../../shared/exam-format.js';

const snapshotFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'snapshots',
  'markdown.json',
);

const MARKDOWN_KEYS = new Set(['body', 'text', 'solution', 'prompt', 'explanation']);

/** Every Markdown field of a content tree, labelled by where it sits. */
function markdownFields(node, where, out) {
  if (Array.isArray(node)) {
    node.forEach((v, i) => markdownFields(v, `${where}[${i}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string' && MARKDOWN_KEYS.has(k) && v.trim()) out[`${where}.${k}`] = v;
      else markdownFields(v, `${where}.${k}`, out);
    }
  }
  return out;
}

test('sample lab and exam Markdown render as in the snapshot', () => {
  const fields = {
    ...markdownFields(SAMPLE_LAB_CONTENT, 'lab', {}),
    ...markdownFields(parseExamMarkdown(SAMPLE_EXAM_MARKDOWN).content, 'exam', {}),
  };
  assert.ok(Object.keys(fields).length > 10, 'the samples have Markdown to render');
  const rendered = Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, markdownToHtml(v)]),
  );
  if (!fs.existsSync(snapshotFile)) {
    fs.mkdirSync(path.dirname(snapshotFile), { recursive: true });
    fs.writeFileSync(snapshotFile, JSON.stringify(rendered, null, 2) + '\n');
  }
  const expected = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  assert.deepEqual(rendered, expected);
});
