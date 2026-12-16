import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.js';
import { useInstructorApi } from '../hooks/useInstructorApi.js';
import PortalShell from '../components/PortalShell.jsx';
import Icon from '../components/Icon.jsx';
import { fmtDuration } from '../lib/format.js';
import { formatDateTime } from '../lib/datetime.js';

const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '—');

/** Share of `n` in `max` as a bar (the time-per-section bars' style). */
function Bar({ value, max, tone = '' }) {
  const w = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span className="timebars__bar report__bar" aria-hidden="true">
      <span className={`timebars__fill ${tone}`} style={{ width: `${w}%` }} />
    </span>
  );
}

function Removed({ show }) {
  return show ? (
    <span className="tag tag--archived" title="Not in the current version of the template">
      Removed
    </span>
  ) : null;
}

/**
 * Reports across classes (1.22.0): every session run from one lab template,
 * aggregated — where people get stuck, how long sections take, and hint use.
 * Matched across template versions by stable section / step ids.
 */
export default function TemplateReport() {
  const { id } = useParams();
  const { call } = useInstructorApi();
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setReport(await call((t) => api.templateReport(t, id)));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [call, id]);
  useEffect(() => {
    load();
  }, [load]);

  const r = report;
  const maxSection = Math.max(0, ...(r?.sections || []).map((s) => s.avg_seconds || 0));
  const maxWrong = Math.max(0, ...(r?.checkpoints || []).map((c) => c.wrong));
  // The three checkpoints that hold people up most (wrong answers, then unlocks).
  const hardest = [...(r?.checkpoints || [])]
    .filter((c) => c.wrong + c.unlocked_by_instructor + c.stuck > 0)
    .sort(
      (a, b) =>
        b.wrong - a.wrong ||
        b.unlocked_by_instructor - a.unlocked_by_instructor ||
        b.stuck - a.stuck,
    )
    .slice(0, 3);

  return (
    <PortalShell>
      <div className="page-head page-head--row">
        <div>
          <Link to="/instructor/templates" className="page-head__eyebrow inline-link">
            <Icon name="chevronLeft" size={14} /> Templates
          </Link>
          <h1>{r ? r.template.title : 'Report'}</h1>
          <p className="muted">
            Every class run from this lab, together. Matched across versions by step; names and
            answers are not included.
          </p>
        </div>
        <div className="page-head__actions">
          <Link className="btn btn--ghost" to={`/instructor/templates/${id}`}>
            <Icon name="edit" size={16} /> Open template
          </Link>
        </div>
      </div>

      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {!r && !error && <p className="muted">Loading…</p>}

      {r && r.totals.sessions === 0 && (
        <div className="panel">
          <p className="muted">No classes have been run from this template yet.</p>
        </div>
      )}

      {r && r.totals.sessions > 0 && (
        <>
          <div className="stat-row">
            <div className="stat">
              <span className="stat__num">{r.totals.sessions}</span>
              <span className="stat__label">Classes</span>
            </div>
            <div className="stat">
              <span className="stat__num">{r.totals.participants}</span>
              <span className="stat__label">Participants</span>
            </div>
            <div className="stat">
              <span className="stat__num">{pct(r.totals.completed, r.totals.participants)}</span>
              <span className="stat__label">Completed</span>
            </div>
            <div className="stat">
              <span className="stat__num">
                {r.totals.median_completed_seconds != null
                  ? fmtDuration(r.totals.median_completed_seconds)
                  : '—'}
              </span>
              <span className="stat__label">Median time to complete</span>
            </div>
          </div>

          {hardest.length > 0 && (
            <div className="panel">
              <h2 className="panel__title">
                <Icon name="flag" size={18} /> Where people get stuck
              </h2>
              <ol className="report__hardest">
                {hardest.map((c) => (
                  <li key={c.id}>
                    <strong>{c.step_title}</strong>{' '}
                    <span className="muted">· {c.section_title}</span>
                    <div className="muted small">
                      {[
                        c.wrong > 0 &&
                          `${c.wrong} wrong answer${c.wrong === 1 ? '' : 's'} from ${c.with_wrong} of ${c.reached}`,
                        c.unlocked_by_instructor > 0 &&
                          `unlocked by an instructor for ${c.unlocked_by_instructor} of ${c.reached}`,
                        c.stuck > 0 && `${c.stuck} never got past it`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div className="panel">
            <h2 className="panel__title">
              <Icon name="clock" size={18} /> Time per section
            </h2>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Section</th>
                    <th>Reached</th>
                    <th>Average</th>
                    <th className="col--md">Median</th>
                    <th className="col--md">Allocated</th>
                    <th className="col--lg" aria-label="Average, relative" />
                  </tr>
                </thead>
                <tbody>
                  {r.sections.map((s) => (
                    <tr key={s.id}>
                      <td className="table__primary">
                        {s.title} <Removed show={s.removed} />
                      </td>
                      <td>{s.reached}</td>
                      <td>{s.avg_seconds != null ? fmtDuration(s.avg_seconds) : '—'}</td>
                      <td className="col--md">
                        {s.median_seconds != null ? fmtDuration(s.median_seconds) : '—'}
                      </td>
                      <td className="col--md muted">{s.minutes ? `${s.minutes} min` : '—'}</td>
                      <td className="col--lg">
                        <Bar
                          value={s.avg_seconds || 0}
                          max={maxSection}
                          tone={
                            s.minutes && s.avg_seconds > s.minutes * 60 ? 'report__fill--over' : ''
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <h2 className="panel__title">
              <Icon name="check-circle" size={18} /> Checkpoints
            </h2>
            {r.checkpoints.length === 0 ? (
              <p className="muted">This lab has no checkpoints.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Checkpoint</th>
                      <th>Reached</th>
                      <th>Cleared</th>
                      <th>Wrong answers</th>
                      <th className="col--md">Avg tries</th>
                      <th className="col--md">Unlocked</th>
                      <th className="col--lg" aria-label="Wrong answers, relative" />
                    </tr>
                  </thead>
                  <tbody>
                    {r.checkpoints.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <div className="table__primary">
                            {c.step_title} <Removed show={c.removed} />
                          </div>
                          <div className="muted small">{c.section_title}</div>
                        </td>
                        <td>{c.reached}</td>
                        <td>
                          {c.cleared}{' '}
                          <span className="muted small">{pct(c.cleared, c.reached)}</span>
                        </td>
                        <td>
                          {c.wrong}
                          {c.with_wrong > 0 && (
                            <span className="muted small"> · {c.with_wrong} people</span>
                          )}
                        </td>
                        <td className="col--md">{c.avg_attempts ?? '—'}</td>
                        <td className="col--md">{c.unlocked_by_instructor || '—'}</td>
                        <td className="col--lg">
                          <Bar value={c.wrong} max={maxWrong} tone="report__fill--wrong" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {r.help.length > 0 && (
            <div className="panel">
              <h2 className="panel__title">
                <Icon name="hint" size={18} /> Hints and solutions
              </h2>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Step</th>
                      <th>Hints opened</th>
                      <th>Solutions revealed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.help.map((h) => (
                      <tr key={h.id}>
                        <td>
                          <div className="table__primary">
                            {h.title} <Removed show={h.removed} />
                          </div>
                          <div className="muted small">{h.section_title}</div>
                        </td>
                        <td>{h.hints}</td>
                        <td>{h.solutions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="panel">
            <h2 className="panel__title">
              <Icon name="users" size={18} /> Classes
            </h2>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th className="col--md">Version</th>
                    <th>Participants</th>
                    <th>Completed</th>
                    <th className="col--lg">Started</th>
                  </tr>
                </thead>
                <tbody>
                  {r.sessions.map((s) => (
                    <tr key={s.id}>
                      <td className="table__primary">
                        <Link to={`/instructor/sessions/${s.id}`}>{s.title}</Link>{' '}
                        {s.status === 'active' && <span className="pill pill--active">live</span>}
                      </td>
                      <td className="col--md">v{s.template_version}</td>
                      <td>{s.participants}</td>
                      <td>
                        {s.completed}{' '}
                        <span className="muted small">{pct(s.completed, s.participants)}</span>
                      </td>
                      <td className="col--lg muted">{formatDateTime(s.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </PortalShell>
  );
}
