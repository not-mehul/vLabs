/**
 * The template editor's state, without React: what is being edited, edits
 * with undo/redo, what to save, import/export and the validation audit.
 * Every rule comes from shared/ (the server runs the same code); nothing here
 * is a copy. Unit-tested in client/tests/editorState.test.js.
 *
 * A document is { kind: 'lab' | 'exam', template } where `template` is the
 * canonical shape of shared/template-schema.js (labs) or exam-schema.js
 * (exams), ids included.
 */
import {
  IMAGE_MD_RE,
  findUnknownPlaceholders,
  imageRefName,
  normaliseTemplate,
} from '../../../../shared/template-schema.js';
import { normaliseExam, unknownExamPlaceholders } from '../../../../shared/exam-schema.js';
import {
  parseMarkdownTemplate,
  templateToJson,
  templateToMarkdown,
} from '../../../../shared/template-format.js';
import {
  SAMPLE_EXAM_MARKDOWN,
  examToMarkdown,
  looksLikeExamMarkdown,
  parseExamMarkdown,
} from '../../../../shared/exam-format.js';
import { validateTemplatePayload, variableIssues } from '../../../../shared/validate-template.js';
import { validateExamPayload } from '../../../../shared/validate-exam.js';
import { resolveVariables } from '../../../../shared/templating.js';
import {
  SAMPLE_LAB_CONTENT,
  SAMPLE_LAB_DESCRIPTION,
  SAMPLE_LAB_TITLE,
  SAMPLE_LAB_VARIABLES,
} from '../../../../shared/sample-lab.js';

/* ------------------------------------------------------------------------ */
/*  Documents                                                                */
/* ------------------------------------------------------------------------ */

/** The canonical template of a kind (exams drop the `kind` key normaliseExam adds). */
function canonical(kind, template) {
  if (kind === 'exam') {
    const { kind: _k, ...rest } = normaliseExam(template);
    return rest;
  }
  return normaliseTemplate(template);
}

/** A document from a stored or imported template. */
export function makeDoc(kind, template) {
  const k = kind === 'exam' ? 'exam' : 'lab';
  return { kind: k, template: canonical(k, template || {}) };
}

/** A new, empty template of a kind: one section to start from. */
export function blankDoc(kind) {
  if (kind === 'exam') {
    return makeDoc('exam', {
      title: '',
      content: [{ title: 'Section 1', items: [{ type: 'single', options: ['', ''] }] }],
    });
  }
  return makeDoc('lab', {
    title: '',
    content: [{ title: 'Section 1', steps: [{ type: 'desk', title: '', body: '' }] }],
  });
}

/** The sample template of a kind (the one seeded on a new install). */
export function sampleDoc(kind) {
  if (kind === 'exam') return makeDoc('exam', parseExamMarkdown(SAMPLE_EXAM_MARKDOWN));
  return makeDoc('lab', {
    title: SAMPLE_LAB_TITLE,
    description: SAMPLE_LAB_DESCRIPTION,
    variables: structuredClone(SAMPLE_LAB_VARIABLES),
    content: structuredClone(SAMPLE_LAB_CONTENT),
  });
}

/** A stable string of a document, for "unsaved changes". */
export const docKey = (doc) => (doc ? JSON.stringify(makeDoc(doc.kind, doc.template)) : '');

/** The body of POST / PUT /api/templates. */
export function savePayload(doc, expectedVersion) {
  const payload = { ...makeDoc(doc.kind, doc.template).template, kind: doc.kind };
  if (expectedVersion !== undefined && expectedVersion !== null) {
    payload.expected_version = expectedVersion;
  }
  return payload;
}

/* ------------------------------------------------------------------------ */
/*  Editing with undo / redo                                                 */
/* ------------------------------------------------------------------------ */

const HISTORY_LIMIT = 100;

/** Initial editor state for a document. */
export const editorInit = (doc) => ({ doc, past: [], future: [], lastSet: null });

/** A copy of `obj` with the value at `path` (keys / indexes) replaced by fn(old). */
function updateIn(obj, path, fn) {
  if (!path.length) return fn(obj);
  const [head, ...rest] = path;
  const copy = Array.isArray(obj) ? [...obj] : { ...obj };
  copy[head] = updateIn(obj?.[head], rest, fn);
  return copy;
}

const getIn = (obj, path) => path.reduce((o, k) => o?.[k], obj);

/** A section, step or item copied as new (its id dropped; saving gives it one). */
function freshCopy(value) {
  const copy = structuredClone(value);
  const strip = (v) => {
    if (Array.isArray(v)) v.forEach(strip);
    else if (v && typeof v === 'object') {
      delete v.id;
      Object.values(v).forEach(strip);
    }
  };
  strip(copy);
  return copy;
}

function applyEdit(template, a) {
  switch (a.type) {
    case 'set':
      return updateIn(template, a.path, () => a.value);
    case 'update':
      return updateIn(template, a.path, a.fn);
    case 'insert':
      return updateIn(template, a.path, (list = []) => {
        const next = [...list];
        next.splice(a.index ?? next.length, 0, a.value);
        return next;
      });
    case 'remove':
      return updateIn(template, a.path, (list = []) => list.filter((_, i) => i !== a.index));
    case 'move':
      return updateIn(template, a.path, (list = []) => {
        if (a.to < 0 || a.to >= list.length) return list;
        const next = [...list];
        const [item] = next.splice(a.from, 1);
        next.splice(a.to, 0, item);
        return next;
      });
    case 'duplicate':
      return updateIn(template, a.path, (list = []) => {
        const next = [...list];
        next.splice(a.index + 1, 0, freshCopy(list[a.index]));
        return next;
      });
    default:
      return template;
  }
}

/**
 * Reducer: edits on the template ('set' a path, 'update' with a function,
 * 'insert' / 'remove' / 'move' / 'duplicate' in a list), 'meta' for the
 * whole template, 'load' (a fresh document, history cleared or kept with
 * `keepHistory`), 'undo' and 'redo'. Consecutive 'set's of one path (typing)
 * are one undo step.
 */
export function editorReducer(state, a) {
  if (a.type === 'load') {
    if (a.keepHistory && state.doc) {
      return {
        doc: a.doc,
        past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
        future: [],
        lastSet: null,
      };
    }
    return editorInit(a.doc);
  }
  if (a.type === 'undo') {
    if (!state.past.length) return state;
    return {
      doc: state.past[state.past.length - 1],
      past: state.past.slice(0, -1),
      future: [state.doc, ...state.future],
      lastSet: null,
    };
  }
  if (a.type === 'redo') {
    if (!state.future.length) return state;
    return {
      doc: state.future[0],
      past: [...state.past, state.doc],
      future: state.future.slice(1),
      lastSet: null,
    };
  }
  const template = applyEdit(state.doc.template, a);
  if (template === state.doc.template) return state;
  const setKey = a.type === 'set' ? JSON.stringify(a.path) : null;
  const coalesce = setKey !== null && setKey === state.lastSet;
  return {
    doc: { ...state.doc, template },
    past: coalesce ? state.past : [...state.past, state.doc].slice(-HISTORY_LIMIT),
    future: [],
    lastSet: setKey,
  };
}

export { getIn };

/* ------------------------------------------------------------------------ */
/*  Import / export                                                          */
/* ------------------------------------------------------------------------ */

/**
 * A document from imported text: canonical JSON (a template, or a
 * { kind, template } export), exam Markdown or lab Markdown. `kindLocked`
 * (an existing template's kind) refuses the other kind.
 *
 * @throws {Error} with a message to show
 */
export function parseImport(text, { kindLocked = null } = {}) {
  const src = String(text ?? '').trim();
  if (!src) throw new Error('The file is empty.');
  let doc;
  if (src.startsWith('{')) {
    let obj;
    try {
      obj = JSON.parse(src);
    } catch {
      throw new Error('This JSON file could not be read.');
    }
    const template = obj && typeof obj.template === 'object' ? obj.template : obj;
    const kind = obj.kind === 'exam' || template.kind === 'exam' ? 'exam' : 'lab';
    doc = makeDoc(kind, template);
  } else if (looksLikeExamMarkdown(src)) {
    doc = makeDoc('exam', parseExamMarkdown(src));
  } else {
    doc = makeDoc('lab', parseMarkdownTemplate(src));
  }
  if (kindLocked && doc.kind !== kindLocked) {
    throw new Error(
      `This file is ${doc.kind === 'exam' ? 'an exam' : 'a lab'}, and this template is ${
        kindLocked === 'exam' ? 'an exam' : 'a lab'
      }. Import it as a new template from the Templates page instead.`,
    );
  }
  return doc;
}

export const exportMarkdown = (doc) =>
  doc.kind === 'exam'
    ? examToMarkdown({ ...doc.template, kind: 'exam' })
    : templateToMarkdown(doc.template);

export const exportJson = (doc) =>
  doc.kind === 'exam'
    ? `${JSON.stringify({ ...makeDoc('exam', doc.template).template, kind: 'exam' }, null, 2)}\n`
    : `${templateToJson(doc.template)}\n`;

/** A file name for a template's exports, from its title. */
export function fileSlug(doc) {
  return (
    String(doc.template.title || doc.kind)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || doc.kind
  );
}

/* ------------------------------------------------------------------------ */
/*  Images                                                                   */
/* ------------------------------------------------------------------------ */

/** Every image a template references: [{ name, dynamic }] (names as written, distinct). */
export function imageRefs(template) {
  const out = new Map();
  const walk = (v) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(IMAGE_MD_RE)) {
        const dynamic = /\{\{/.test(m[2]);
        const name = dynamic ? m[2] : imageRefName(m[2]);
        if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, dynamic });
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(template);
  return [...out.values()];
}

/** Referenced library images the library does not have. */
export function missingImages(template, libraryNames) {
  const have = new Set([...(libraryNames || [])].map((n) => String(n).toLowerCase()));
  return imageRefs(template).filter((r) => !r.dynamic && !have.has(r.name.toLowerCase()));
}

/* ------------------------------------------------------------------------ */
/*  Validation audit                                                         */
/* ------------------------------------------------------------------------ */

/**
 * Everything saving would refuse, plus warnings, from the server's own
 * validators: { errors: string[], warnings: string[], variables: issues[] }.
 */
export function auditDoc(doc, libraryNames) {
  const payload = savePayload(doc);
  const errors = [];
  const warnings = [];
  try {
    if (doc.kind === 'exam') validateExamPayload(payload, { imageNames: libraryNames });
    else validateTemplatePayload(payload, { imageNames: libraryNames });
  } catch (err) {
    errors.push(...(err.details || [err.message]));
  }
  const unknown =
    doc.kind === 'exam'
      ? unknownExamPlaceholders({ ...doc.template, kind: 'exam' })
      : findUnknownPlaceholders(doc.template);
  for (const u of unknown) {
    const msg = u.early
      ? `{{ ${u.name} }} in ${u.where} is used before the answer that saves it`
      : `{{ ${u.name} }} in ${u.where} is not a variable`;
    if (!errors.some((e) => e.includes(`{{ ${u.name} }}`) && e.includes(u.where))) {
      warnings.push(msg);
    }
  }
  for (const ref of imageRefs(doc.template)) {
    if (ref.dynamic) {
      warnings.push(
        `Image "${ref.name}" depends on the seat: check every seat's file is in the library`,
      );
    }
  }
  return {
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    variables: variableIssues(doc.template.variables),
  };
}

/* ------------------------------------------------------------------------ */
/*  Per-seat values                                                          */
/* ------------------------------------------------------------------------ */

/**
 * The placeholder values for one seat: { values, errors } (errors by variable
 * name, as a participant page would show ⟨error:NAME⟩).
 */
export function seatValues(doc, seat, { firstName = '', lastName = '', images } = {}) {
  const errors = {};
  const values = resolveVariables(doc.template.variables, seat, {
    firstName,
    lastName,
    images,
    onError: (name, err) => {
      errors[name] = err.message;
    },
  });
  return { values, errors };
}
