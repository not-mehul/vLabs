import { useMemo } from 'react';
import Icon from '../Icon.jsx';
import { FUNCTION_NAMES } from '../../../../shared/templating.js';
import { variableIssues } from '../../../../shared/validate-template.js';
import { Field, ItemTools } from './fields.jsx';
import { seatValues } from './editorState.js';

/** Where each variable is used: its name in {{ }} across the template's text. */
function usage(template) {
  const text = JSON.stringify(template.content || []);
  const counts = {};
  for (const m of text.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)) {
    counts[m[1]] = (counts[m[1]] || 0) + 1;
  }
  return counts;
}

/**
 * Variables & formulas: each one's value for the seat being previewed, any
 * problem the server would refuse (checked for seats 1–100), and how often
 * the template uses it.
 */
export default function VariablesPanel({ doc, edit, seat, setSeat }) {
  const vars = useMemo(() => doc.template.variables || [], [doc.template.variables]);
  const { values, errors } = useMemo(
    () => seatValues(doc, seat.number, { firstName: seat.first, lastName: seat.last }),
    [doc, seat],
  );
  const issues = useMemo(() => variableIssues(vars), [vars]);
  const used = useMemo(() => usage(doc.template), [doc.template]);
  const issueAt = (i) => issues.find((x) => x.index === i)?.message;

  return (
    <div className="studio-panel">
      <div className="panel">
        <h2 className="panel__title">Per-seat values</h2>
        <p className="muted small">
          A formula works out a value for each seat; write <code>{'{{ NAME }}'}</code> anywhere in
          the text to show it. Formulas can use <code>seat</code>, <code>first_name</code>,{' '}
          <code>last_name</code>, earlier variables, numbers, <code>'text'</code>,{' '}
          <code>+ - * / %</code> and the functions{' '}
          {FUNCTION_NAMES.map((f, i) => (
            <span key={f}>
              {i ? ', ' : ''}
              <code>{f}</code>
            </span>
          ))}
          .
        </p>
        <SeatPicker seat={seat} setSeat={setSeat} />
      </div>

      <div className="panel">
        <ul className="studio-vars">
          {vars.map((v, i) => (
            <li key={i} className="studio-var">
              <div className="studio-row">
                <Field label="Name" className="studio-var__name">
                  <input
                    className="field__input mono"
                    value={v.name}
                    placeholder="HOST_IP"
                    onChange={(e) =>
                      edit({ type: 'set', path: ['variables', i, 'name'], value: e.target.value })
                    }
                  />
                </Field>
                <Field label="Formula" className="studio-row__grow">
                  <input
                    className="field__input mono"
                    value={v.expression}
                    placeholder="'10.0.0.' + (100 + seat)"
                    onChange={(e) =>
                      edit({
                        type: 'set',
                        path: ['variables', i, 'expression'],
                        value: e.target.value,
                      })
                    }
                  />
                </Field>
                <ItemTools
                  index={i}
                  count={vars.length}
                  label={`variable ${v.name || i + 1}`}
                  onMove={(to) => edit({ type: 'move', path: ['variables'], from: i, to })}
                  onRemove={() => edit({ type: 'remove', path: ['variables'], index: i })}
                />
              </div>
              <p className="studio-var__value small">
                {issueAt(i) ? (
                  <span className="text-warn">{issueAt(i)}</span>
                ) : errors[v.name] ? (
                  <span className="text-warn">{errors[v.name]}</span>
                ) : (
                  <>
                    Seat {seat.number}: <code>{String(values[v.name] ?? '')}</code>
                  </>
                )}
                <span className="muted">
                  {' '}
                  · used {used[v.name] || 0} time{used[v.name] === 1 ? '' : 's'}
                </span>
              </p>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="btn btn--sm btn--ghost studio-add"
          onClick={() =>
            edit({ type: 'insert', path: ['variables'], value: { name: '', expression: '' } })
          }
        >
          <Icon name="plus" size={14} /> Add a variable
        </button>
      </div>
    </div>
  );
}

/** The seat (and name) previews and values are worked out for. */
export function SeatPicker({ seat, setSeat }) {
  return (
    <div className="studio-row studio-seat">
      <Field label="Seat">
        <input
          className="field__input studio-minutes"
          type="number"
          min={1}
          max={999}
          value={seat.number}
          onChange={(e) => setSeat({ ...seat, number: Math.max(1, Number(e.target.value) || 1) })}
        />
      </Field>
      <Field label="First name" className="studio-row__grow">
        <input
          className="field__input"
          value={seat.first}
          onChange={(e) => setSeat({ ...seat, first: e.target.value })}
        />
      </Field>
      <Field label="Last name" className="studio-row__grow">
        <input
          className="field__input"
          value={seat.last}
          onChange={(e) => setSeat({ ...seat, last: e.target.value })}
        />
      </Field>
    </div>
  );
}
