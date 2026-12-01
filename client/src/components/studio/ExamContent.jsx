import { useState } from 'react';
import Icon from '../Icon.jsx';
import {
  ITEM_TYPES,
  ITEM_TYPE_NAMES,
  blankItem,
  isQuestion,
  isSubmitSection,
} from '../../../../shared/exam-schema.js';
import { Chips, Field, ItemTools, MarkdownField, MaskField, StringList } from './fields.jsx';

/** An item turned into another type, keeping its id and its text. */
function convertItem(it, type) {
  const next = blankItem(type);
  const text = isQuestion(it) ? it.prompt : [it.title, it.body].filter(Boolean).join('\n\n');
  if (isQuestion(next)) next.prompt = text || '';
  else next.body = text || '';
  if (it.id) next.id = it.id;
  if (isQuestion(it) && isQuestion(next) && it.points != null) next.points = it.points;
  if (it.options?.length && next.options) next.options = [...it.options];
  return next;
}

function OptionsEditor({ item, path, edit }) {
  const multiple = item.type === 'multiple';
  const isCorrect = (i) => (multiple ? (item.correct || []).includes(i) : item.correct === i);
  const setOptions = (fn) => edit({ type: 'update', path, fn });
  return (
    <div className="field">
      <span className="field__label">
        Options <span className="muted small">(tick the correct {multiple ? 'ones' : 'one'})</span>
      </span>
      <ul className="studio-list">
        {(item.options || []).map((o, oi) => (
          <li key={oi} className="studio-list__row">
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={`${path.join('-')}-correct`}
              checked={isCorrect(oi)}
              aria-label={`Option ${oi + 1} is correct`}
              onChange={(e) =>
                setOptions((q) => ({
                  ...q,
                  correct: multiple
                    ? e.target.checked
                      ? [...new Set([...(q.correct || []), oi])].sort((a, b) => a - b)
                      : (q.correct || []).filter((c) => c !== oi)
                    : oi,
                }))
              }
            />
            <input
              className="field__input"
              value={o}
              aria-label={`Option ${oi + 1}`}
              onChange={(e) =>
                setOptions((q) => ({
                  ...q,
                  options: q.options.map((x, j) => (j === oi ? e.target.value : x)),
                }))
              }
            />
            <button
              type="button"
              className="btn btn--sm btn--icon btn--ghost"
              aria-label={`Remove option ${oi + 1}`}
              disabled={item.options.length <= 2}
              onClick={() =>
                setOptions((q) => {
                  const shift = (c) => (c > oi ? c - 1 : c);
                  return {
                    ...q,
                    options: q.options.filter((_, j) => j !== oi),
                    correct: multiple
                      ? (q.correct || []).filter((c) => c !== oi).map(shift)
                      : q.correct === oi
                        ? null
                        : shift(q.correct),
                  };
                })
              }
            >
              <Icon name="close" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn--sm btn--ghost studio-add"
        onClick={() => setOptions((q) => ({ ...q, options: [...(q.options || []), ''] }))}
      >
        <Icon name="plus" size={14} /> Add an option
      </button>
    </div>
  );
}

function ItemEditor({ item, si, ii, count, edit, collapsed, onToggle }) {
  const path = ['content', si, 'items', ii];
  const set = (key, value) => edit({ type: 'set', path: [...path, key], value });
  const question = isQuestion(item);
  const label = `item ${si + 1}.${ii + 1}`;
  return (
    <article className={`studio-card studio-card--${question ? 'question' : 'info'}`}>
      <header className="studio-card__head">
        <button
          type="button"
          className="studio-card__toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          <span className="studio-card__num">
            {si + 1}.{ii + 1}
          </span>
          <span className="tag">{ITEM_TYPES[item.type]}</span>
          <span className="studio-card__title">
            {(question ? item.prompt : item.title || item.body)?.split('\n')[0] || 'Untitled'}
          </span>
          {question && (
            <span className="muted small">
              {item.points} pt{item.points === 1 ? '' : 's'}
            </span>
          )}
        </button>
        <ItemTools
          index={ii}
          count={count}
          label={label}
          onMove={(to) => edit({ type: 'move', path: ['content', si, 'items'], from: ii, to })}
          onDuplicate={() => edit({ type: 'duplicate', path: ['content', si, 'items'], index: ii })}
          onRemove={() => {
            if (window.confirm(`Delete ${label}?`)) {
              edit({ type: 'remove', path: ['content', si, 'items'], index: ii });
            }
          }}
        />
      </header>
      {!collapsed && (
        <div className="studio-card__body">
          <Field label="Type">
            <select
              className="field__input"
              value={item.type}
              onChange={(e) =>
                edit({ type: 'update', path, fn: (it) => convertItem(it, e.target.value) })
              }
            >
              {ITEM_TYPE_NAMES.map((t) => (
                <option key={t} value={t}>
                  {ITEM_TYPES[t]}
                </option>
              ))}
            </select>
          </Field>

          {!question && (
            <>
              <Field label="Title">
                <input
                  className="field__input"
                  value={item.title || ''}
                  onChange={(e) => set('title', e.target.value)}
                />
              </Field>
              <MarkdownField
                label={item.type === 'checklist' ? 'Instructions (optional)' : 'Text'}
                value={item.body || ''}
                minRows={3}
                onChange={(v) => set('body', v)}
              />
              {item.type === 'checklist' && (
                <StringList
                  label="Items to tick"
                  values={item.tasks || []}
                  placeholder="e.g. My instructor has checked my bench"
                  addLabel="Add an item"
                  onChange={(list) => set('tasks', list)}
                />
              )}
            </>
          )}

          {question && (
            <>
              <MarkdownField
                label="Question"
                value={item.prompt || ''}
                minRows={2}
                onChange={(v) => set('prompt', v)}
              />
              <Field label="Points" className="studio-points">
                <input
                  className="field__input"
                  type="number"
                  min={0}
                  step={0.5}
                  value={item.points ?? 1}
                  onChange={(e) =>
                    set('points', e.target.value === '' ? 0 : Number(e.target.value))
                  }
                />
              </Field>
              {(item.type === 'single' || item.type === 'multiple') && (
                <OptionsEditor item={item} path={path} edit={edit} />
              )}
              {item.type === 'truefalse' && (
                <Chips
                  label="Correct answer"
                  options={[
                    { value: true, label: 'True' },
                    { value: false, label: 'False' },
                  ]}
                  value={item.correct !== false}
                  onChange={(v) => set('correct', v)}
                />
              )}
              {item.type === 'short' && (
                <>
                  <Chips
                    label="Graded by"
                    options={[
                      { value: 'exact', label: 'Accepted answers' },
                      { value: 'pattern', label: 'Matches a format' },
                    ]}
                    value={item.match === 'pattern' ? 'pattern' : 'exact'}
                    onChange={(m) => set('match', m)}
                  />
                  {item.match === 'pattern' ? (
                    <MaskField value={item.pattern || ''} onChange={(v) => set('pattern', v)} />
                  ) : (
                    <StringList
                      label="Accepted answers"
                      hint="None: marked by hand"
                      placeholder="An accepted answer (case and spacing ignored)"
                      addLabel="Add an accepted answer"
                      values={item.accepted || []}
                      onChange={(list) => set('accepted', list)}
                    />
                  )}
                  <div className="studio-row">
                    <Field label="Example in the box" className="studio-row__grow">
                      <input
                        className="field__input"
                        value={item.placeholder || ''}
                        onChange={(e) => set('placeholder', e.target.value)}
                      />
                    </Field>
                    <Field
                      label="Save the answer as"
                      hint="A variable later sections can show"
                      className="studio-row__grow"
                    >
                      <input
                        className="field__input mono"
                        value={item.capture || ''}
                        onChange={(e) => set('capture', e.target.value)}
                      />
                    </Field>
                  </div>
                </>
              )}
              {item.type === 'long' && (
                <p className="muted small">Long answers are marked by hand on the monitor.</p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}

const ADD_TYPES = ['single', 'multiple', 'truefalse', 'short', 'long', 'info', 'checklist'];

/** Exam sections, their items, and the submit section (always last). */
export default function ExamContent({ template, edit }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = (key) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const content = template.content || [];
  const parts = content.filter((s) => !isSubmitSection(s));
  const submitIndex = content.findIndex(isSubmitSection);
  const submit = content[submitIndex];

  return (
    <div className="studio-content">
      {content.map((sec, si) => {
        if (isSubmitSection(sec)) return null;
        const key = sec.id || `s${si}`;
        const open = !collapsed.has(key);
        const items = sec.items || [];
        return (
          <section key={key} className="panel studio-section">
            <header className="studio-section__head">
              <button
                type="button"
                className="studio-card__toggle"
                onClick={() => toggle(key)}
                aria-expanded={open}
              >
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={15} />
                <span className="studio-section__num">Section {si + 1}</span>
                {sec.optional && <span className="tag tag--optional">Optional</span>}
                <span className="muted small">
                  {items.filter(isQuestion).length} question
                  {items.filter(isQuestion).length === 1 ? '' : 's'}
                </span>
              </button>
              <ItemTools
                index={si}
                count={parts.length}
                label={`section ${si + 1}`}
                onMove={(to) => edit({ type: 'move', path: ['content'], from: si, to })}
                onDuplicate={() => edit({ type: 'duplicate', path: ['content'], index: si })}
                onRemove={() => {
                  if (window.confirm(`Delete section ${si + 1} and its questions?`)) {
                    edit({ type: 'remove', path: ['content'], index: si });
                  }
                }}
              />
            </header>
            <div className="studio-row">
              <Field label="Section title" className="studio-row__grow">
                <input
                  className="field__input"
                  value={sec.title}
                  onChange={(e) =>
                    edit({ type: 'set', path: ['content', si, 'title'], value: e.target.value })
                  }
                />
              </Field>
              <Field label="Minutes" hint="Time allocated (optional)">
                <input
                  className="field__input studio-minutes"
                  type="number"
                  min={1}
                  max={600}
                  value={sec.minutes ?? ''}
                  onChange={(e) =>
                    edit({
                      type: 'set',
                      path: ['content', si, 'minutes'],
                      value: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                />
              </Field>
              <label className="studio-switch studio-switch--inline">
                <input
                  type="checkbox"
                  checked={Boolean(sec.optional)}
                  onChange={(e) =>
                    edit({
                      type: 'set',
                      path: ['content', si, 'optional'],
                      value: e.target.checked,
                    })
                  }
                />
                Optional
              </label>
            </div>
            {open && (
              <>
                {items.map((it, ii) => {
                  const ikey = it.id || `${key}-${ii}`;
                  return (
                    <ItemEditor
                      key={ikey}
                      item={it}
                      si={si}
                      ii={ii}
                      count={items.length}
                      edit={edit}
                      collapsed={collapsed.has(ikey)}
                      onToggle={() => toggle(ikey)}
                    />
                  );
                })}
                <div className="studio-addrow">
                  <span className="muted small">Add:</span>
                  {ADD_TYPES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={() =>
                        edit({
                          type: 'insert',
                          path: ['content', si, 'items'],
                          value: blankItem(t),
                        })
                      }
                    >
                      <Icon name="plus" size={14} /> {ITEM_TYPES[t]}
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        );
      })}
      <button
        type="button"
        className="btn btn--ghost studio-add"
        onClick={() =>
          edit({
            type: 'insert',
            path: ['content'],
            // Before the submit section, which always stays last.
            index: submitIndex < 0 ? content.length : submitIndex,
            value: {
              title: `Section ${parts.length + 1}`,
              minutes: null,
              optional: false,
              items: [blankItem('single')],
            },
          })
        }
      >
        <Icon name="plus" size={16} /> Add a section
      </button>

      {submit && (
        <section className="panel studio-section studio-section--submit">
          <header className="studio-section__head">
            <span className="studio-section__num">
              <Icon name="flag" size={15} /> Submit section (always last)
            </span>
          </header>
          <Field label="Title">
            <input
              className="field__input"
              value={submit.title}
              onChange={(e) =>
                edit({
                  type: 'set',
                  path: ['content', submitIndex, 'title'],
                  value: e.target.value,
                })
              }
            />
          </Field>
          <MarkdownField
            label="Text above the Submit button"
            value={submit.body || ''}
            minRows={2}
            onChange={(v) =>
              edit({ type: 'set', path: ['content', submitIndex, 'body'], value: v })
            }
          />
          <label className="studio-switch">
            <input
              type="checkbox"
              checked={submit.review !== false}
              onChange={(e) =>
                edit({
                  type: 'set',
                  path: ['content', submitIndex, 'review'],
                  value: e.target.checked,
                })
              }
            />
            Show the review (unanswered questions and unticked checklists)
          </label>
        </section>
      )}
    </div>
  );
}
