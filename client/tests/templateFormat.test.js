/**
 * Unit tests for the lab template import/export format
 * (shared/template-format.js). Runs under `node --test` with no browser or
 * bundler: the module is dependency-free.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMarkdownTemplate,
  templateToMarkdown,
  templateToJson,
} from '../../shared/template-format.js';
import {
  normaliseTemplate,
  findUnknownPlaceholders,
  assignItemIds,
} from '../../shared/template-schema.js';
import { SAMPLE_MARKDOWN } from './fixtures.js';

/** JSON import as the Studio does it: parse, then the shared normaliser. */
const fromJson = (text) => normaliseTemplate(JSON.parse(text));

const FULL = normaliseTemplate({
  title: 'Round trip',
  description: 'desc',
  variables: [
    { name: 'HOST_IP', expression: "'10.0.0.' + (100 + seat)" },
    { name: 'TAG', expression: "'S' + pad(seat, 2)" },
  ],
  content: [
    {
      title: 'Section 1 · Setup',
      steps: [
        {
          type: 'desk',
          title: 'Cable',
          body: 'Plug in.\n\n> A quote in the body stays in the body.\n\n```\n# not a heading\n## not a step\n> hint: not a hint\n```\n\nDone.',
          hints: [
            { label: 'Where?', text: 'Line one\nLine two\n\nLine four after blank' },
            { label: 'Ratio 1::2', text: 'Uses :: inside' },
          ],
          solution: 'Step one\n- bullet\n\nParagraph two',
          checkpoint: null,
        },
        {
          type: 'computer',
          title: 'IP',
          body: 'Set {{ HOST_IP }}',
          hints: [],
          solution: '',
          checkpoint: {
            prompt: 'Enter host :: address',
            placeholder: 'e.g. 10.0.0.1XX',
            answer: '{{ HOST_IP }}',
            answers: ['{{ HOST_IP }}/24', 'a|b'],
          },
        },
      ],
    },
    {
      title: 'Section 2',
      steps: [
        {
          type: 'desk',
          title: 'Wrap',
          body: 'Bye {{ TAG }}',
          hints: [],
          solution: '',
          checkpoint: null,
        },
      ],
    },
  ],
});

/** FULL as saved: every section and step carries a stable id. */
const SAVED = normaliseTemplate({
  ...FULL,
  content: assignItemIds(structuredClone(FULL.content), (sec) => sec.steps),
});

test('markdown export → import is lossless, stable ids included', () => {
  assert.deepEqual(parseMarkdownTemplate(templateToMarkdown(FULL)), FULL);
  const md = templateToMarkdown(SAVED);
  assert.match(md, /^# Section 1 · Setup\n> id: [a-z0-9]{10}\n/m);
  assert.match(md, /^## \[desk\] Cable\n> id: [a-z0-9]{10}\n/m);
  const back = parseMarkdownTemplate(md);
  assert.deepEqual(back, SAVED);
  assert.equal(back.content[0].steps[1].id, SAVED.content[0].steps[1].id);
});

test('json export → import is lossless, stable ids included', () => {
  assert.deepEqual(fromJson(templateToJson(FULL)), FULL);
  assert.deepEqual(fromJson(templateToJson(SAVED)), SAVED);
});

test('`> id:` lines: kept under headings, invalid ones dropped, elsewhere body text', () => {
  const md = [
    '# One',
    '> minutes: 10',
    '> id: sec00001',
    '',
    '## [desk] First',
    '> id: step0001',
    '',
    'Body text.',
    '> id: notanid1',
    '',
    '## [info] Second',
    '> id: bad id with spaces',
    'More.',
  ].join('\n');
  const t = parseMarkdownTemplate(md);
  assert.equal(t.content[0].id, 'sec00001');
  assert.equal(t.content[0].minutes, 10);
  assert.equal(t.content[0].steps[0].id, 'step0001');
  // Not directly under the heading: an ordinary quoted line of the body.
  assert.match(t.content[0].steps[0].body, /> id: notanid1/);
  assert.equal(t.content[0].steps[1].id, undefined);
});

test('fenced code blocks are not interpreted as headings or directives', () => {
  const md = `# S\n\n## [computer] Step\n\n\`\`\`bash\n# comment\n## another\n> hint: nope :: nope\n\`\`\`\n\n> hint: real :: yes\n`;
  const t = parseMarkdownTemplate(md);
  assert.equal(t.content.length, 1);
  assert.equal(t.content[0].steps.length, 1);
  const step = t.content[0].steps[0];
  assert.match(step.body, /```bash\n# comment\n## another\n> hint: nope :: nope\n```/);
  assert.deepEqual(step.hints, [{ label: 'real', text: 'yes' }]);
});

test('unterminated code fences are reported', () => {
  assert.throws(() => parseMarkdownTemplate('# S\n\n## Step\n```\nstill open\n'), /Unterminated/);
});

test('multi-line hints, escaped separators and alternative answers parse', () => {
  const md = [
    '# S',
    '## Step',
    'Body',
    '',
    '> hint: A \\:: B :: first',
    '> second',
    '>',
    '> fourth',
    '',
    '> checkpoint: Prompt :: one | two \\| three | {{ SEAT_ID }}',
    '> placeholder: hint text',
    '',
  ].join('\n');
  const t = parseMarkdownTemplate(md);
  const step = t.content[0].steps[0];
  assert.deepEqual(step.hints, [{ label: 'A :: B', text: 'first\nsecond\n\nfourth' }]);
  assert.deepEqual(step.checkpoint, {
    prompt: 'Prompt',
    placeholder: 'hint text',
    mode: 'exact',
    answer: 'one',
    answers: ['two | three', '{{ SEAT_ID }}'],
    pattern: '',
    capture: '',
  });
});

test('a checkpoint lists its accepted answers on `> accept:`, as an exam short answer does', () => {
  const md = [
    '# S',
    '## Step',
    'Body',
    '',
    '> checkpoint: Which port :: of the two?',
    '> accept: 443 | https \\| tls',
    '> capture: PORT',
    '',
  ].join('\n');
  const cp = parseMarkdownTemplate(md).content[0].steps[0].checkpoint;
  assert.equal(cp.prompt, 'Which port');
  assert.equal(cp.mode, 'exact');
  assert.equal(cp.answer, '443');
  assert.deepEqual(cp.answers, ['https | tls']);
  assert.equal(cp.capture, 'PORT');

  // Exports write the same form, and the one-line form before 1.18.0 reads the same.
  const out = templateToMarkdown(parseMarkdownTemplate(md));
  assert.match(out, /^> checkpoint: Which port$/m);
  assert.match(out, /^> accept: 443 \| https \\\| tls$/m);
  assert.doesNotMatch(out, /checkpoint: .* :: /);
  const old = parseMarkdownTemplate(
    '# S\n## Step\nBody\n\n> checkpoint: Which port :: 443 | https \\| tls\n',
  );
  assert.deepEqual(old.content[0].steps[0].checkpoint.answers, ['https | tls']);
});

test('a blank line ends a hint so following body text is not swallowed', () => {
  const md = '# S\n## Step\nBody\n\n> hint: L :: text\n\nMore body after the hint.\n';
  const step = parseMarkdownTemplate(md).content[0].steps[0];
  assert.equal(step.hints[0].text, 'text');
  assert.equal(step.body, 'Body\n\nMore body after the hint.');
});

test('steps before any section heading get an implicit section', () => {
  const t = parseMarkdownTemplate('## [computer] Only\nBody\n');
  assert.equal(t.content[0].title, 'Section 1');
  assert.equal(t.content[0].steps[0].type, 'computer');
});

test('frontmatter variables are parsed', () => {
  const t = parseMarkdownTemplate(
    '---\ntitle: T\nvariables:\n  A = seat\n  B = A + 1\n---\n# S\n## Step\nb\n',
  );
  assert.equal(t.title, 'T');
  assert.deepEqual(t.variables, [
    { name: 'A', expression: 'seat' },
    { name: 'B', expression: 'A + 1' },
  ]);
});

test('a full sample imports cleanly with no unknown placeholders', () => {
  const t = parseMarkdownTemplate(SAMPLE_MARKDOWN);
  assert.equal(t.content.length, 2);
  assert.deepEqual(findUnknownPlaceholders(t), []);
  const confirm = t.content[1].steps[1];
  assert.deepEqual(confirm.checkpoint.answers, ['{{ HOST_IP }}/24']);
  assert.equal(confirm.checkpoint.placeholder, 'e.g. 10.0.0.1XX');
  assert.match(t.content[1].steps[0].body, /# this comment inside a code block/);
  assert.deepEqual(parseMarkdownTemplate(templateToMarkdown(t)), t);
});

test('invalid inputs are rejected', () => {
  assert.throws(() => parseMarkdownTemplate('just some text'), /No sections/);
  assert.throws(() => fromJson('nope'));
});

test('info steps and pattern checkpoints round-trip through markdown', () => {
  const md = `---
title: Serials
---

# S1

## [info] Background
Context only. Hello {{ FIRST_NAME }}.

> hint: ignored :: info steps carry no hints

## [desk] Read the label

> checkpoint: Enter the serial
> pattern: XXXX.XXXX.XXXX
> capture: SERIAL
> placeholder: e.g. ABCD.1234.WXYZ

## [computer] Use it
You entered {{ SERIAL }}.

> checkpoint: Confirm :: {{ SERIAL }}
> capture: CONFIRMED
`;
  const tpl = parseMarkdownTemplate(md);
  const [info, pat, exact] = tpl.content[0].steps;
  assert.equal(info.type, 'info');
  assert.deepEqual(info.hints, [], 'hints are stripped from info steps');
  assert.equal(info.checkpoint, null);
  assert.deepEqual(pat.checkpoint, {
    prompt: 'Enter the serial',
    placeholder: 'e.g. ABCD.1234.WXYZ',
    mode: 'pattern',
    answer: '',
    answers: [],
    pattern: 'XXXX.XXXX.XXXX',
    capture: 'SERIAL',
  });
  assert.equal(exact.checkpoint.mode, 'exact');
  assert.equal(exact.checkpoint.answer, '{{ SERIAL }}');
  assert.equal(exact.checkpoint.capture, 'CONFIRMED');
  // Captured names are known placeholders from the following step onward.
  assert.deepEqual(findUnknownPlaceholders(tpl), []);

  const out = templateToMarkdown(tpl);
  assert.match(out, /^## \[info\] Background$/m);
  assert.match(
    out,
    /^> checkpoint: Enter the serial\n> pattern: XXXX\.XXXX\.XXXX\n> capture: SERIAL$/m,
  );
  assert.deepEqual(parseMarkdownTemplate(out), tpl, 'lossless');
  assert.deepEqual(fromJson(templateToJson(tpl)), tpl, 'json lossless');
});

test('a capture referenced before its checkpoint is flagged as early', () => {
  const tpl = parseMarkdownTemplate(`# S
## [desk] A
Serial is {{ SERIAL }}
> checkpoint: Serial
> pattern: 9999
> capture: SERIAL
`);
  const unknown = findUnknownPlaceholders(tpl);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].name, 'SERIAL');
  assert.equal(unknown[0].early, true);
});

test('section time allocation: `> minutes:` round-trips; old templates are unaffected', () => {
  const md = `---
title: Timed
---

# Setup
> minutes: 15

## [desk] Cable it
Plug in.

# Untimed

## [info] Read
Text.
`;
  const t = parseMarkdownTemplate(md);
  assert.equal(t.content[0].minutes, 15);
  assert.equal(t.content[1].minutes, null);
  assert.equal(t.content[0].steps[0].body, 'Plug in.');
  const again = parseMarkdownTemplate(templateToMarkdown(t));
  assert.deepEqual(again, t);
  assert.deepEqual(fromJson(templateToJson(t)), t);
  // Out-of-range or non-integer allocations normalise to "none".
  assert.equal(
    normaliseTemplate({ content: [{ title: 'x', minutes: 0, steps: [] }] }).content[0].minutes,
    null,
  );
  assert.equal(
    normaliseTemplate({ content: [{ title: 'x', minutes: '20', steps: [] }] }).content[0].minutes,
    20,
  );
  assert.equal(
    normaliseTemplate({ content: [{ title: 'x', minutes: 601, steps: [] }] }).content[0].minutes,
    null,
  );
});

test('a `> minutes:` line inside a step parses exactly as before (body / hint text)', () => {
  const md = `---
title: Compat
---

# S

## [desk] Step
Body line
> minutes: 5 is quoted body text here

> hint: H :: first
> minutes: continuation of the hint
`;
  const t = parseMarkdownTemplate(md);
  assert.equal(t.content[0].minutes, null);
  assert.match(t.content[0].steps[0].body, /> minutes: 5 is quoted body text here/);
  assert.equal(t.content[0].steps[0].hints[0].text, 'first\nminutes: continuation of the hint');
});
