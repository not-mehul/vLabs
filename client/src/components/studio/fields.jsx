import { createContext, useContext, useId, useMemo, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import Markdown from '../Markdown.jsx';
import {
  BUILTIN_PLACEHOLDERS,
  compileMask,
  matchMask,
  maskExample,
} from '../../../../shared/template-schema.js';
import { injectImages } from '../../../../shared/templating.js';

/**
 * Small building blocks of the template editor. StudioContext carries what
 * every field may offer: the template's placeholders and the image library.
 */
export const StudioContext = createContext({ variables: [], images: [], imageMap: new Map() });
export const useStudio = () => useContext(StudioContext);

/** A labelled field. */
export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`field ${className}`}>
      <span className="field__label">{label}</span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

/** A textarea that grows with its text. */
export function GrowingTextarea({ value, onChange, minRows = 2, inputRef, ...rest }) {
  const rows = Math.min(30, Math.max(minRows, String(value || '').split('\n').length + 1));
  return (
    <textarea
      ref={inputRef}
      className="field__input studio-textarea"
      rows={rows}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      {...rest}
    />
  );
}

/** Insert `text` into a textarea at its cursor, then hand the new value up. */
function insertAtCursor(el, value, text, onChange) {
  const v = String(value ?? '');
  const start = el?.selectionStart ?? v.length;
  const end = el?.selectionEnd ?? v.length;
  onChange(v.slice(0, start) + text + v.slice(end));
  requestAnimationFrame(() => {
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = start + text.length;
  });
}

/**
 * Markdown text with a toolbar: insert a placeholder or a library image, and
 * a preview rendered exactly as participants see it (library images shown).
 */
export function MarkdownField({ label, value, onChange, minRows = 3, placeholder, hint }) {
  const { variables, images, imageMap } = useStudio();
  const ref = useRef(null);
  const [preview, setPreview] = useState(false);
  const id = useId();
  const names = useMemo(
    () => [...BUILTIN_PLACEHOLDERS, ...variables.map((v) => v.name).filter(Boolean)],
    [variables],
  );
  return (
    <div className="field studio-md">
      <div className="studio-md__head">
        <label className="field__label" htmlFor={id}>
          {label}
        </label>
        <div className="studio-md__tools">
          <select
            className="studio-md__select"
            aria-label={`Insert a placeholder into ${label}`}
            value=""
            onChange={(e) => {
              if (e.target.value)
                insertAtCursor(ref.current, value, `{{ ${e.target.value} }}`, onChange);
            }}
          >
            <option value="">{'{{ }}'} Insert…</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          {images.length > 0 && (
            <select
              className="studio-md__select"
              aria-label={`Insert an image into ${label}`}
              value=""
              onChange={(e) => {
                if (e.target.value) {
                  const alt = e.target.value.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
                  insertAtCursor(ref.current, value, `![${alt}](${e.target.value})`, onChange);
                }
              }}
            >
              <option value="">Image…</option>
              {images.map((img) => (
                <option key={img.name} value={img.name}>
                  {img.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={`btn btn--sm btn--ghost${preview ? ' is-active' : ''}`}
            onClick={() => setPreview((p) => !p)}
            aria-pressed={preview}
          >
            <Icon name={preview ? 'edit' : 'eye'} size={14} /> {preview ? 'Edit' : 'Preview'}
          </button>
        </div>
      </div>
      {preview ? (
        <div className="studio-md__preview">
          <Markdown>{injectImages(String(value || ''), imageMap)}</Markdown>
        </div>
      ) : (
        <GrowingTextarea
          id={id}
          inputRef={ref}
          value={value}
          onChange={onChange}
          minRows={minRows}
          placeholder={placeholder}
        />
      )}
      {hint && <span className="field__hint">{hint}</span>}
    </div>
  );
}

/** Move up / down, duplicate and delete for one entry of a list. */
export function ItemTools({ index, count, label, onMove, onDuplicate, onRemove }) {
  return (
    <div className="studio-tools" role="group" aria-label={`${label} actions`}>
      <button
        type="button"
        className="btn btn--sm btn--icon btn--ghost"
        onClick={() => onMove(index - 1)}
        disabled={index === 0}
        aria-label={`Move ${label} up`}
        title="Move up"
      >
        <Icon name="arrowUp" size={14} />
      </button>
      <button
        type="button"
        className="btn btn--sm btn--icon btn--ghost"
        onClick={() => onMove(index + 1)}
        disabled={index === count - 1}
        aria-label={`Move ${label} down`}
        title="Move down"
      >
        <Icon name="arrowDown" size={14} />
      </button>
      {onDuplicate && (
        <button
          type="button"
          className="btn btn--sm btn--icon btn--ghost"
          onClick={onDuplicate}
          aria-label={`Duplicate ${label}`}
          title="Duplicate"
        >
          <Icon name="copy" size={14} />
        </button>
      )}
      <button
        type="button"
        className="btn btn--sm btn--icon btn--danger-ghost"
        onClick={onRemove}
        aria-label={`Delete ${label}`}
        title="Delete"
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  );
}

/** A segmented choice. */
export function Chips({ options, value, onChange, label }) {
  return (
    <div className="studio-chips" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={`studio-chip${value === o.value ? ' is-on' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A list of short strings (accepted answers, checklist items). */
export function StringList({ label, hint, values, onChange, placeholder, addLabel, first }) {
  const list = values.length ? values : [''];
  return (
    <div className="field">
      <span className="field__label">{label}</span>
      <ul className="studio-list">
        {list.map((v, i) => (
          <li key={i} className="studio-list__row">
            <input
              className="field__input"
              value={v}
              placeholder={i === 0 && first ? first : placeholder}
              aria-label={`${label} ${i + 1}`}
              onChange={(e) => onChange(list.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <button
              type="button"
              className="btn btn--sm btn--icon btn--ghost"
              aria-label={`Remove ${label} ${i + 1}`}
              onClick={() => onChange(list.filter((_, j) => j !== i))}
              disabled={list.length === 1}
            >
              <Icon name="close" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn--sm btn--ghost studio-add"
        onClick={() => onChange([...list, ''])}
      >
        <Icon name="plus" size={14} /> {addLabel}
      </button>
      {hint && <span className="field__hint">{hint}</span>}
    </div>
  );
}

/**
 * A pattern (mask) with its rules checked as you type, an example of an
 * accepted answer and a box to try answers against it.
 */
export function MaskField({ value, onChange }) {
  const [sample, setSample] = useState('');
  let problem = '';
  try {
    if (value) compileMask(value);
  } catch (err) {
    problem = err.message;
  }
  const example = !problem && value ? maskExample(value) : '';
  // matchMask: the answer as it would be saved, or null when it does not fit.
  const tried = sample && !problem && value ? { saved: matchMask(value, sample) } : null;
  return (
    <div className="studio-mask">
      <Field
        label="Pattern"
        hint="9 digit · A letter · X letter or digit · ? any character · * anything · \\c a required character; other punctuation is an optional separator"
      >
        <input
          className="field__input mono"
          value={value}
          placeholder="e.g. XXXX.XXXX.XXXX"
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={Boolean(problem) || undefined}
        />
      </Field>
      {problem && <p className="form__error small">{problem}</p>}
      {example && (
        <p className="muted small">
          Accepts e.g. <code>{example}</code>
        </p>
      )}
      {value && !problem && (
        <Field label="Try an answer">
          <input
            className="field__input"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
            placeholder={example}
          />
        </Field>
      )}
      {tried && (
        <p className={`small ${tried.saved !== null ? 'text-success' : 'text-warn'}`}>
          {tried.saved !== null ? (
            <>
              Accepted, saved as <code>{tried.saved}</code>
            </>
          ) : (
            'Not accepted'
          )}
        </p>
      )}
    </div>
  );
}
