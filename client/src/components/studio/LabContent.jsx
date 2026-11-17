import { useState } from 'react';
import Icon from '../Icon.jsx';
import { Chips, Field, ItemTools, MarkdownField, MaskField, StringList } from './fields.jsx';

const STEP_TYPES = [
  { value: 'desk', label: 'Hands-On' },
  { value: 'computer', label: 'Workstation' },
  { value: 'info', label: 'Read' },
];

const blankStep = (type = 'desk') => ({
  type,
  title: '',
  body: '',
  hints: [],
  solution: '',
  checkpoint: null,
});

/** The editor of one lab step. `edit(action)` takes a reducer action relative to the step. */
function StepEditor({ step, si, sti, count, edit, collapsed, onToggle }) {
  const path = ['content', si, 'steps', sti];
  const set = (key, value) => edit({ type: 'set', path: [...path, key], value });
  const cp = step.checkpoint;
  const setCp = (key, value) => edit({ type: 'set', path: [...path, 'checkpoint', key], value });
  const label = `step ${si + 1}.${sti + 1}`;
  const answers = cp ? [cp.answer || '', ...(cp.answers || [])] : [];
  return (
    <article className={`studio-card studio-card--${step.type}`}>
      <header className="studio-card__head">
        <button
          type="button"
          className="studio-card__toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
        >
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          <span className="studio-card__num">
            {si + 1}.{sti + 1}
          </span>
          <span className="studio-card__title">{step.title || 'Untitled step'}</span>
          {cp && <span className="tag">checkpoint</span>}
        </button>
        <ItemTools
          index={sti}
          count={count}
          label={label}
          onMove={(to) => edit({ type: 'move', path: ['content', si, 'steps'], from: sti, to })}
          onDuplicate={() =>
            edit({ type: 'duplicate', path: ['content', si, 'steps'], index: sti })
          }
          onRemove={() => {
            if (window.confirm(`Delete step ${si + 1}.${sti + 1}?`)) {
              edit({ type: 'remove', path: ['content', si, 'steps'], index: sti });
            }
          }}
        />
      </header>
      {!collapsed && (
        <div className="studio-card__body">
          <Chips
            label="Step type"
            options={STEP_TYPES}
            value={step.type}
            onChange={(type) =>
              edit({
                type: 'update',
                path,
                // A Read step carries no task: no hints, solution or checkpoint.
                fn: (s) =>
                  type === 'info'
                    ? { ...s, type, hints: [], solution: '', checkpoint: null }
                    : { ...s, type },
              })
            }
          />
          <Field label="Title">
            <input
              className="field__input"
              value={step.title}
              onChange={(e) => set('title', e.target.value)}
            />
          </Field>
          <MarkdownField
            label="Instructions"
            value={step.body}
            onChange={(v) => set('body', v)}
            minRows={4}
          />

          {step.type !== 'info' && (
            <>
              <div className="studio-sub">
                <h4 className="studio-sub__title">
                  Hints <span className="muted small">(opened one by one, in any order)</span>
                </h4>
                {(step.hints || []).map((h, hi) => (
                  <div key={hi} className="studio-hint">
                    <div className="studio-hint__row">
                      <Field label={`Hint ${hi + 1} label`}>
                        <input
                          className="field__input"
                          value={h.label}
                          onChange={(e) =>
                            edit({
                              type: 'set',
                              path: [...path, 'hints', hi, 'label'],
                              value: e.target.value,
                            })
                          }
                        />
                      </Field>
                      <ItemTools
                        index={hi}
                        count={step.hints.length}
                        label={`hint ${hi + 1}`}
                        onMove={(to) =>
                          edit({ type: 'move', path: [...path, 'hints'], from: hi, to })
                        }
                        onRemove={() =>
                          edit({ type: 'remove', path: [...path, 'hints'], index: hi })
                        }
                      />
                    </div>
                    <MarkdownField
                      label={`Hint ${hi + 1} text`}
                      value={h.text}
                      minRows={2}
                      onChange={(v) =>
                        edit({ type: 'set', path: [...path, 'hints', hi, 'text'], value: v })
                      }
                    />
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn--sm btn--ghost studio-add"
                  onClick={() =>
                    edit({
                      type: 'insert',
                      path: [...path, 'hints'],
                      value: { label: `Hint ${(step.hints || []).length + 1}`, text: '' },
                    })
                  }
                >
                  <Icon name="plus" size={14} /> Add a hint
                </button>
              </div>

              <MarkdownField
                label="Solution"
                hint="Revealed once every hint has been opened (at once when there are none)."
                value={step.solution}
                minRows={2}
                onChange={(v) => set('solution', v)}
              />

              <div className="studio-sub">
                <label className="studio-switch">
                  <input
                    type="checkbox"
                    checked={Boolean(cp)}
                    onChange={(e) =>
                      set(
                        'checkpoint',
                        e.target.checked
                          ? {
                              prompt: '',
                              placeholder: '',
                              mode: 'exact',
                              answer: '',
                              answers: [],
                              pattern: '',
                              capture: '',
                            }
                          : null,
                      )
                    }
                  />
                  Checkpoint{' '}
                  <span className="muted small">
                    (the next steps open once the participant enters the right value)
                  </span>
                </label>
                {cp && (
                  <div className="studio-checkpoint">
                    <Field label="Prompt">
                      <input
                        className="field__input"
                        value={cp.prompt}
                        placeholder="Enter the value to continue"
                        onChange={(e) => setCp('prompt', e.target.value)}
                      />
                    </Field>
                    <Chips
                      label="Answer type"
                      options={[
                        { value: 'exact', label: 'Exact value' },
                        { value: 'pattern', label: 'Matches a format' },
                      ]}
                      value={cp.mode === 'pattern' ? 'pattern' : 'exact'}
                      onChange={(mode) => setCp('mode', mode)}
                    />
                    {cp.mode === 'pattern' ? (
                      <MaskField value={cp.pattern || ''} onChange={(v) => setCp('pattern', v)} />
                    ) : (
                      <StringList
                        label="Accepted answers"
                        first="The answer, e.g. {{ HOST_IP }}"
                        placeholder="Another accepted answer"
                        addLabel="Add an accepted answer"
                        values={answers}
                        onChange={(list) =>
                          edit({
                            type: 'update',
                            path: [...path, 'checkpoint'],
                            fn: (c) => ({ ...c, answer: list[0] ?? '', answers: list.slice(1) }),
                          })
                        }
                      />
                    )}
                    <div className="studio-row">
                      <Field label="Example in the box" className="studio-row__grow">
                        <input
                          className="field__input"
                          value={cp.placeholder}
                          onChange={(e) => setCp('placeholder', e.target.value)}
                        />
                      </Field>
                      <Field
                        label="Save the answer as"
                        hint="A variable later steps can show, e.g. SERIAL"
                        className="studio-row__grow"
                      >
                        <input
                          className="field__input mono"
                          value={cp.capture}
                          onChange={(e) => setCp('capture', e.target.value)}
                        />
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </article>
  );
}

/** Lab sections and steps. `edit(action)` dispatches to the editor reducer. */
export default function LabContent({ template, edit }) {
  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = (key) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const sections = template.content || [];
  return (
    <div className="studio-content">
      {sections.map((sec, si) => {
        const key = sec.id || `s${si}`;
        const open = !collapsed.has(key);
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
              </button>
              <ItemTools
                index={si}
                count={sections.length}
                label={`section ${si + 1}`}
                onMove={(to) => edit({ type: 'move', path: ['content'], from: si, to })}
                onDuplicate={() => edit({ type: 'duplicate', path: ['content'], index: si })}
                onRemove={() => {
                  if (window.confirm(`Delete section ${si + 1} and its steps?`)) {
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
                {(sec.steps || []).map((step, sti) => {
                  const skey = step.id || `${key}-${sti}`;
                  return (
                    <StepEditor
                      key={skey}
                      step={step}
                      si={si}
                      sti={sti}
                      count={sec.steps.length}
                      edit={edit}
                      collapsed={collapsed.has(skey)}
                      onToggle={() => toggle(skey)}
                    />
                  );
                })}
                <div className="studio-addrow">
                  {STEP_TYPES.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={() =>
                        edit({
                          type: 'insert',
                          path: ['content', si, 'steps'],
                          value: blankStep(t.value),
                        })
                      }
                    >
                      <Icon name="plus" size={14} /> {t.label} step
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
            value: {
              title: `Section ${sections.length + 1}`,
              minutes: null,
              optional: false,
              steps: [blankStep()],
            },
          })
        }
      >
        <Icon name="plus" size={16} /> Add a section
      </button>
    </div>
  );
}
