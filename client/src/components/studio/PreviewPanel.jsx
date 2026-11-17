import { useMemo, useState } from 'react';
import StepCard from '../StepCard.jsx';
import ExamQuestion from '../ExamQuestion.jsx';
import Markdown from '../Markdown.jsx';
import Icon from '../Icon.jsx';
import {
  checkpointKey,
  injectVariables,
  matchCheckpoint,
  renderStep,
  stepHasCheckpoint,
} from '../../../../shared/templating.js';
import {
  capturedValue,
  describeExpected,
  examCaptures,
  gradeResponse,
  isQuestion,
  isSubmitSection,
  publicQuestion,
  sectionLayout,
} from '../../../../shared/exam-schema.js';
import { maskExample } from '../../../../shared/template-schema.js';
import { makeDoc, seatValues } from './editorState.js';
import { SeatPicker } from './VariablesPanel.jsx';
import { useStudio } from './fields.jsx';

/** Stand-in values for answers a participant would save, until the preview enters them. */
function labStandIns(template, ctx) {
  const out = {};
  for (const sec of template.content || []) {
    for (const step of sec.steps || []) {
      const cp = step.checkpoint;
      if (!cp?.capture) continue;
      out[cp.capture] =
        cp.mode === 'pattern'
          ? maskExample(cp.pattern) || 'SAMPLE'
          : injectVariables(String(cp.answer || 'SAMPLE'), ctx);
    }
  }
  return out;
}

/** `values` plus `extra`, keeping the library images attached to it (templating.js IMAGES). */
function withValues(values, extra) {
  const c = { ...values, ...extra };
  for (const sym of Object.getOwnPropertySymbols(values)) {
    Object.defineProperty(c, sym, { value: values[sym], enumerable: false });
  }
  return c;
}

function LabPreview({ template, values }) {
  const [cleared, setCleared] = useState(() => new Set());
  const [captured, setCaptured] = useState({});
  const context = useMemo(
    () => withValues(values, { ...labStandIns(template, values), ...captured }),
    [template, captured, values],
  );

  return (
    <div className="studio-preview">
      <div className="studio-preview__bar">
        <span className="muted small">
          Everything is shown; checkpoints accept the seat's answers, and solutions are open.
        </span>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => {
            setCleared(new Set());
            setCaptured({});
          }}
        >
          <Icon name="refresh" size={14} /> Reset checkpoints
        </button>
      </div>
      {(template.content || []).map((sec, si) => (
        <section key={sec.id || si} className="studio-preview__section">
          <h3>
            {si + 1}. {injectVariables(sec.title || `Section ${si + 1}`, context)}
            {sec.optional && <span className="tag tag--optional">Optional</span>}
          </h3>
          {(sec.steps || []).map((raw, sti) => {
            const step = renderStep(raw, context, sti);
            const key = checkpointKey(si, sti);
            if (step.checkpoint) step.checkpoint.completed = cleared.has(key);
            if (raw.type !== 'info' && raw.solution) {
              step.has_solution = true;
              step.solution = injectVariables(raw.solution, context);
            }
            const cp = stepHasCheckpoint(raw) ? raw.checkpoint : null;
            return (
              <div key={raw.id || sti} className="studio-preview__step">
                <StepCard
                  step={step}
                  total={sec.steps.length}
                  sectionIndex={si}
                  onHintOpen={() => {}}
                  onRevealSolution={async () => step.solution}
                  onCheckpoint={async (_si, _sti, answer) => {
                    const { ok, value } = matchCheckpoint(raw, context, answer);
                    if (ok) {
                      setCleared((c) => new Set(c).add(key));
                      if (cp.capture && value !== null) {
                        setCaptured((c) => ({ ...c, [cp.capture]: value }));
                      }
                    }
                    return ok;
                  }}
                />
                {cp && (
                  <p className="studio-preview__expected small">
                    <Icon name="key" size={13} />{' '}
                    {cp.mode === 'pattern' ? (
                      <>
                        Fits <code>{cp.pattern}</code>, e.g. <code>{maskExample(cp.pattern)}</code>
                      </>
                    ) : (
                      <>
                        Accepts{' '}
                        {[cp.answer, ...(cp.answers || [])].filter(Boolean).map((a, i) => (
                          <span key={i}>
                            {i ? ' or ' : ''}
                            <code>{injectVariables(a, context)}</code>
                          </span>
                        ))}
                      </>
                    )}
                    {cp.capture && (
                      <>
                        {' '}
                        · saved as <code>{`{{ ${cp.capture} }}`}</code>
                      </>
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function ExamPreview({ template, values }) {
  const [answers, setAnswers] = useState({});
  const context = useMemo(() => {
    const exam = { ...template, kind: 'exam' };
    const c = withValues(values, {});
    // Saved answers: what the preview typed, else a stand-in.
    for (const cap of examCaptures(exam)) {
      const [si, qi] = cap.key.split('.').map(Number);
      const q = sectionLayout(template.content[si], si).find((a) => a.qi === qi)?.item;
      const typed = answers[cap.key];
      c[cap.name] = typed
        ? capturedValue(q, typed)
        : q?.match === 'pattern'
          ? maskExample(q.pattern) || 'SAMPLE'
          : q?.accepted?.[0] || 'SAMPLE';
    }
    return c;
  }, [template, values, answers]);
  const inject = (t) => injectVariables(String(t ?? ''), context);

  return (
    <div className="studio-preview">
      {(template.content || []).map((sec, si) => {
        if (isSubmitSection(sec)) {
          return (
            <section key={sec.id || si} className="studio-preview__section">
              <h3>
                <Icon name="flag" size={15} /> {inject(sec.title)}
              </h3>
              {sec.body && <Markdown>{inject(sec.body)}</Markdown>}
              <button type="button" className="btn btn--primary" disabled>
                Submit
              </button>
            </section>
          );
        }
        return (
          <section key={sec.id || si} className="studio-preview__section">
            <h3>
              {si + 1}. {inject(sec.title)}
              {sec.optional && <span className="tag tag--optional">Optional</span>}
            </h3>
            {sectionLayout(sec, si).map((at) => {
              const it = at.item;
              if (!isQuestion(it)) {
                return (
                  <div key={it.id || at.ii} className="exam-step">
                    {it.title && <h4>{inject(it.title)}</h4>}
                    {it.body && <Markdown>{inject(it.body)}</Markdown>}
                    {it.type === 'checklist' && (
                      <ul className="exam-checklist">
                        {(it.tasks || []).map((t, ti) => (
                          <li key={ti}>
                            <label>
                              <input type="checkbox" disabled /> {inject(t)}
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              }
              const pub = publicQuestion(it);
              const q = {
                ...pub,
                key: at.key,
                number: at.n,
                prompt: inject(pub.prompt),
                ...(pub.options ? { options: pub.options.map(inject) } : {}),
                ...(pub.placeholder ? { placeholder: inject(pub.placeholder) } : {}),
              };
              // This seat's question: placeholders resolved, as vLabs grades it.
              const seatQ = {
                ...it,
                options: (it.options || []).map(inject),
                accepted: (it.accepted || []).map(inject),
              };
              const expected = describeExpected(seatQ);
              const value = answers[at.key];
              const verdict = value === undefined ? null : gradeResponse(seatQ, value);
              return (
                <div key={it.id || at.ii} className="studio-preview__step">
                  <ExamQuestion
                    q={q}
                    value={answers[at.key]}
                    onChange={(v) => setAnswers((a) => ({ ...a, [at.key]: v }))}
                  />
                  <p className="studio-preview__expected small">
                    <Icon name="key" size={13} />{' '}
                    {expected ? (
                      <>
                        Expected: <code>{expected}</code>
                      </>
                    ) : (
                      'Marked by hand'
                    )}{' '}
                    · {it.points} pt{it.points === 1 ? '' : 's'}
                    {verdict?.answered && (
                      <span
                        className={
                          verdict.correct === true
                            ? 'text-success'
                            : verdict.correct === false
                              ? 'text-warn'
                              : 'muted'
                        }
                      >
                        {' '}
                        · your answer:{' '}
                        {verdict.correct === true
                          ? 'correct'
                          : verdict.correct === false
                            ? 'incorrect'
                            : 'marked by hand'}
                      </span>
                    )}
                  </p>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

/** The template as one seat sees it, worked out with the shared rendering code. */
export default function PreviewPanel({ doc, seat, setSeat }) {
  const { imageMap } = useStudio();
  const clean = useMemo(() => makeDoc(doc.kind, doc.template), [doc]);
  const { values, errors } = useMemo(
    () =>
      seatValues(clean, seat.number, {
        firstName: seat.first,
        lastName: seat.last,
        images: imageMap,
      }),
    [clean, seat, imageMap],
  );
  const failing = Object.entries(errors);
  return (
    <div className="studio-panel">
      <div className="panel">
        <h2 className="panel__title">Preview as a participant</h2>
        <SeatPicker seat={seat} setSeat={setSeat} />
        {failing.length > 0 && (
          <p className="form__error small">
            For this seat: {failing.map(([n, m]) => `${n}: ${m}`).join('; ')}
          </p>
        )}
      </div>
      {clean.kind === 'exam' ? (
        <ExamPreview template={clean.template} values={values} />
      ) : (
        <LabPreview template={clean.template} values={values} />
      )}
    </div>
  );
}
