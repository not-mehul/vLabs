import { useEffect, useState, useCallback, useMemo } from 'react';
import { usePolling } from '../hooks/usePolling.js';
import { LiveContext, useLiveUpdates } from '../hooks/useLiveUpdates.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useParams, useNavigate, Link } from 'react-router';
import { api, copyToClipboard, clockOffset } from '../api.js';
import { downloadFile } from '../lib/files.js';
import {
  slug,
  fmtDuration,
  participantsToCsv,
  attemptsToCsv,
  examResultsToCsv,
  examKeyToCsv,
  examLogToCsv,
} from '../lib/format.js';
import { formatDateTime } from '../lib/datetime.js';
import { useCountdown } from '../hooks/useCountdown.js';
import { useInstructorApi } from '../hooks/useInstructorApi.js';
import PortalShell from '../components/PortalShell.jsx';
import Icon from '../components/Icon.jsx';
import Menu from '../components/Menu.jsx';
import ExamMonitor from '../components/ExamMonitor.jsx';
import SeatChange from '../components/SeatChange.jsx';
import NameEdit, { NameChanges } from '../components/NameEdit.jsx';
import SectionFlow, { timeRowClass, timeAgainst } from '../components/SectionFlow.jsx';
import JoinFailures from '../components/JoinFailures.jsx';
import SectionDrawer from '../components/SectionDrawer.jsx';
import BreakControl from '../components/BreakControl.jsx';
import HelpQueue from '../components/HelpQueue.jsx';

function CopyCode({ code }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    if (await copyToClipboard(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  }
  return (
    <button className="roomcode roomcode--xl roomcode--copy" onClick={copy} title="Copy room code">
      <span>{code}</span>
      <span className="roomcode__copy">
        <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy'}
      </span>
    </button>
  );
}

function StatusPill({ p }) {
  if (p.complete) {
    return (
      <span
        className="pill pill--active"
        title={p.finished ? 'Pressed Finish' : 'All sections cleared (still reviewing)'}
      >
        <Icon name="check" size={14} /> Complete
      </span>
    );
  }
  if (p.seconds_since_seen < 90) {
    return (
      <span className="status-live">
        <span className="dot dot--live" /> active
      </span>
    );
  }
  return <span className="muted">{fmtDuration(p.seconds_since_seen)} ago</span>;
}

/** Slide-over with one participant's answers, attempts, hints and timings. Live-refreshes. */
function ParticipantDrawer({ sessionId, participantId, readOnly, onClose, onRemoved, onChanged }) {
  const { call } = useInstructorApi();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(
    async (isCurrent = () => true) => {
      try {
        const res = await call((t) => api.getParticipant(t, sessionId, participantId));
        if (isCurrent()) {
          setD(res);
          setError('');
        }
      } catch (err) {
        if (isCurrent()) setError(err.message);
      }
    },
    [call, sessionId, participantId],
  );
  usePolling(load, 5000, { live: true });

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    // Dialog semantics on touch devices: the page behind must not scroll.
    document.body.classList.add('has-drawer');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('has-drawer');
    };
  }, [onClose]);

  const maxSectionSeconds = d ? Math.max(1, ...d.section_times.map((s) => s.seconds)) : 1;

  async function unlock(c) {
    let value = null;
    if (c.capture && c.mode === 'pattern') {
      value = window.prompt(
        `This checkpoint saves the answer as {{ ${c.capture} }} for later steps.\n\nEnter the value for ${d?.name || 'this participant'}:`,
      );
      if (value === null) return;
    } else if (
      !window.confirm(
        `Unlock "${c.step_title}" for ${d?.name || 'this participant'}?\n\nThe checkpoint is marked as cleared by you and the next steps open for them.`,
      )
    ) {
      return;
    }
    try {
      await call((t) => api.unlockCheckpoint(t, sessionId, participantId, c.key, value));
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove() {
    if (
      !window.confirm(
        `Remove ${d?.name || 'this participant'} from this session?\n\nTheir progress, answers and timings are deleted. This cannot be undone.`,
      )
    )
      return;
    try {
      await call((t) => api.removeParticipant(t, sessionId, participantId));
      onRemoved();
      onClose();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="drawer-root">
      <div className="drawer__scrim" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Participant details">
        <header className="drawer__head">
          {d ? (
            <div>
              <div className="drawer__title">
                <span className="seat-num">{d.seat_number}</span>
                <h2>{d.name}</h2>
                <StatusPill p={d} />
              </div>
              <p className="muted small">
                Joined {formatDateTime(d.joined_at)}
                {d.completed_at ? ` · completed ${formatDateTime(d.completed_at)}` : ''}
                {d.finished_at ? ` · pressed Finish ${formatDateTime(d.finished_at)}` : ''}
                {d.lab_seat === null && ' · not found in the linked lab'}
                {d.lab_seat != null &&
                  d.lab_seat !== d.seat_number &&
                  ` · seat ${d.lab_seat} in the linked lab`}
              </p>
            </div>
          ) : (
            <h2>Loading…</h2>
          )}
          <button className="btn btn--icon btn--ghost" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </header>

        {error && <p className="form__error">{error}</p>}

        {d && (
          <div className="drawer__body">
            <div className="stat-row stat-row--compact">
              <div className="stat">
                <span className="stat__num">{fmtDuration(d.total_seconds)}</span>
                <span className="stat__label">{d.complete ? 'Total time' : 'Elapsed'}</span>
              </div>
              <div className="stat">
                <span className="stat__num">
                  {d.completed_sections}
                  <span className="muted">/{d.counting_sections}</span>
                </span>
                <span className="stat__label">Sections</span>
              </div>
              <div className="stat">
                <span className="stat__num">{d.hints.length}</span>
                <span className="stat__label">Hints</span>
              </div>
              <div className="stat">
                <span className={`stat__num ${d.wrong_attempts ? 'text-warn' : ''}`}>
                  {d.wrong_attempts}
                </span>
                <span className="stat__label">Wrong attempts</span>
              </div>
            </div>

            {!readOnly && (
              <div className="drawer__actions">
                <NameEdit
                  firstName={d.first_name}
                  lastName={d.last_name}
                  onSave={async (names) => {
                    await call((t) => api.renameParticipant(t, sessionId, participantId, names));
                    await load();
                    onChanged();
                  }}
                  onError={setError}
                />
                <SeatChange
                  name={d.name}
                  seatNumber={d.seat_number}
                  what="Their manual and checkpoints"
                  onSave={async (seat) => {
                    await call((t) => api.changeSeat(t, sessionId, participantId, seat));
                    await load();
                    onChanged();
                  }}
                  onError={setError}
                />
                <button className="btn btn--sm btn--danger-ghost" onClick={remove}>
                  <Icon name="trash" size={14} /> Remove participant
                </button>
              </div>
            )}

            {!d.complete && (
              <p className="drawer__where" role="status">
                <Icon name="eye" size={14} /> Currently viewing{' '}
                <strong>
                  {d.section_times[d.current_section]?.title || `Section ${d.current_section + 1}`}
                </strong>
                {d.reviewing && (
                  <span className="muted">
                    {' '}
                    — reviewing; furthest reached is Section {d.furthest_section + 1}
                  </span>
                )}
              </p>
            )}

            <NameChanges changes={d.name_changes} />

            <section className="drawer__section">
              <h3>Time per section</h3>
              <ul className="timebars">
                {d.section_times.map((s) => (
                  <li
                    key={s.index}
                    className={`timebars__row ${s.current ? 'timebars__row--current' : ''}`}
                  >
                    <span className={`dist__index ${s.done ? 'dist__index--done' : ''}`}>
                      {s.done ? <Icon name="check" size={12} /> : s.index + 1}
                    </span>
                    <span className="timebars__title" title={s.title}>
                      {s.title}
                      {s.optional && <span className="tag tag--optional">Optional</span>}
                      {s.current && <span className="muted small"> · viewing now</span>}
                    </span>
                    <span className="timebars__bar" aria-hidden="true">
                      <span
                        className={`timebars__fill ${s.done ? '' : 'timebars__fill--open'}`}
                        style={{ width: `${Math.round((s.seconds / maxSectionSeconds) * 100)}%` }}
                      />
                    </span>
                    <span
                      className={`timebars__val ${s.minutes && s.seconds > s.minutes * 60 ? 'text-warn' : ''}`}
                      title={s.minutes ? `${s.minutes} min allocated` : 'No time allocated'}
                    >
                      {s.seconds ? fmtDuration(s.seconds) : '—'}
                      {s.minutes ? <span className="muted"> / {s.minutes}m</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="drawer__section">
              <h3>Checkpoints</h3>
              {d.checkpoints.length === 0 ? (
                <p className="muted small">This manual has no checkpoints.</p>
              ) : (
                <ol className="cplist">
                  {d.checkpoints.map((c) => (
                    <li
                      key={c.key}
                      className={`cplist__item ${c.cleared ? 'cplist__item--cleared' : ''}`}
                    >
                      <div className="cplist__head">
                        <span className={`cplist__state ${c.cleared ? 'cplist__state--ok' : ''}`}>
                          <Icon name={c.cleared ? 'check' : 'lock'} size={13} />
                        </span>
                        <span className="cplist__where">
                          <span className="muted small">
                            {c.section_index + 1}.{c.step_index + 1} · {c.section_title}
                          </span>
                          <strong>{c.step_title}</strong>
                        </span>
                        <span className="muted small cplist__count">
                          {c.attempt_count} attempt{c.attempt_count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <p className="muted small cplist__prompt">{c.prompt}</p>
                      {c.cleared && (
                        <p className="cplist__answer">
                          <span className="muted small">Accepted</span>{' '}
                          <code>{c.accepted_answer ?? '—'}</code>
                          {c.capture && (
                            <span className="tag">
                              <code>{c.capture}</code>
                            </span>
                          )}
                          {c.cleared_at && (
                            <span className="muted small"> · {formatDateTime(c.cleared_at)}</span>
                          )}
                          {c.cleared_by && (
                            <span className="muted small"> · unlocked by {c.cleared_by}</span>
                          )}
                        </p>
                      )}
                      {c.can_unlock && !d.complete && !readOnly && (
                        <button
                          type="button"
                          className="btn btn--xs btn--ghost"
                          onClick={() => unlock(c)}
                        >
                          <Icon name="unlock" size={13} /> Unlock for this participant
                        </button>
                      )}
                      {c.wrong_attempts.length > 0 && (
                        <ul className="cplist__wrong">
                          {c.wrong_attempts.map((a, i) => (
                            <li key={i}>
                              <code>{a.answer || '(empty)'}</code>
                              <span className="muted small"> {formatDateTime(a.at)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section className="drawer__section">
              <h3>Hints &amp; solutions</h3>
              {d.hints.length === 0 && d.solutions.length === 0 ? (
                <p className="muted small">No hints opened, no solutions revealed.</p>
              ) : (
                <ul className="plainlist">
                  {d.hints.map((h) => (
                    <li key={h.key}>
                      <Icon name="hint" size={13} />{' '}
                      <span className="muted small">
                        {h.section_index + 1}.{h.step_index + 1}
                      </span>{' '}
                      {h.step_title} — <em>{h.label}</em>
                    </li>
                  ))}
                  {d.solutions.map((x) => (
                    <li key={`s-${x.key}`} className="text-warn">
                      <Icon name="key" size={13} />{' '}
                      <span className="muted small">
                        {x.section_index + 1}.{x.step_index + 1}
                      </span>{' '}
                      {x.step_title} — solution revealed
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {Object.keys(d.captured).length > 0 && (
              <section className="drawer__section">
                <h3>Captured values</h3>
                <div className="preview__vars">
                  {Object.entries(d.captured).map(([k, v]) => (
                    <span className="tag" key={k}>
                      <code>{k}</code> = <code>{String(v)}</code>
                    </span>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

/**
 * The monitor holds a live-update stream (1.22.0) for its session: every
 * view below that polls with `{ live: true }` refetches as soon as anyone in
 * the session acts, and polls only as a slow safety net while it is up.
 */
export default function SessionMonitor() {
  const { id } = useParams();
  const { token } = useAuth();
  const live = useLiveUpdates(`/sessions/${id}/events`, token);
  return (
    <LiveContext.Provider value={live}>
      <SessionMonitorView />
    </LiveContext.Provider>
  );
}

function SessionMonitorView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { call } = useInstructorApi();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null); // participant id open in the drawer
  const [sectionOpen, setSectionOpen] = useState(null); // section index open in the drawer
  const closeSection = useCallback(() => setSectionOpen(null), []);
  const openFromSection = useCallback((pid) => {
    setSectionOpen(null);
    setSelected(pid);
  }, []);
  const offsetMs = useMemo(() => clockOffset(data?.server_time), [data?.server_time]);
  const remaining = useCountdown(data?.status === 'active' ? data?.expires_at : null, {
    hours: true,
    offsetMs,
  });

  const refresh = useCallback(
    async (isCurrent = () => true) => {
      try {
        const res = await call((t) => api.getSession(t, id));
        if (!isCurrent()) return;
        setData(res);
        setError('');
      } catch (err) {
        if (isCurrent()) setError(err.message);
      }
    },
    [call, id],
  );
  usePolling(refresh, 5000, { live: true });

  // Join addresses: they change when the Pi is moved to another network.
  const [joinUrls, setJoinUrls] = useState([]);
  const loadJoinUrls = useCallback(
    (isCurrent) =>
      call((t) => api.serverAddresses(t))
        .then((r) => isCurrent() && setJoinUrls(r.urls || []))
        .catch(() => {}),
    [call],
  );
  usePolling(loadJoinUrls, 30000);

  async function act(fn, { confirmText, okMessage } = {}) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await call(fn);
      // null: the action was called off at a second question (see pushTemplate).
      if (okMessage && result !== null) setNotice(okMessage);
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const terminate = () =>
    act((t) => api.terminateSession(t, id), {
      confirmText:
        data?.kind === 'exam'
          ? 'End this session now? All participant access will be revoked immediately, and every exam not yet submitted is handed in as it stands.'
          : 'End this session now? All participant access will be revoked immediately.',
    });

  const extend = () => act((t) => api.extendSession(t, id, 30));

  // Lift the per-network join lockouts of this session (typos in names).
  const resetJoinLimits = () =>
    act((t) => api.resetJoinLimits(t, id), {
      okMessage: 'Join limits reset: everyone can try joining again.',
    });

  // Class-wide break: section timers pause for everyone until it ends. The
  // message (optional) is shown at the top of every lab still in progress.
  const saveBreak = (on, message) => act((t) => api.setBreak(t, id, on, message));
  const endBreak = () => saveBreak(false);

  // "Call instructor": mark a participant's request as dealt with.
  const answerHelp = (p) => act((t) => api.answerHelp(t, id, p.id));

  // A push whose new version keeps under half of this session's ids would
  // match most work by position: the server says so (409 LOW_ID_OVERLAP) and
  // the push goes ahead only once the instructor confirms.
  const pushWithOverlapCheck = async (t) => {
    try {
      return await api.pushTemplate(t, id);
    } catch (err) {
      if (err.code !== 'LOW_ID_OVERLAP') throw err;
      const o = err.data?.overlap || {};
      const what = data.kind === 'exam' ? 'answers and marks' : 'progress';
      const ok = window.confirm(
        `Only ${o.matched ?? 0} of this session's ${o.total ?? 0} sections and ` +
          `${data.kind === 'exam' ? 'questions' : 'steps'} are recognisable in v${data.latest_template_version} ` +
          `(${Math.round((o.ratio || 0) * 100)}%).\n\n` +
          `The template was probably rebuilt or re-imported without its ids, so ${what} ` +
          'will be matched by position instead: some participants may find their work under a ' +
          'different question or step, or lose it.\n\nPush anyway?',
      );
      if (!ok) return null;
      return api.pushTemplate(t, id, { allowPositional: true });
    }
  };

  const pushTemplate = () =>
    act(pushWithOverlapCheck, {
      confirmText:
        `Push template v${data.latest_template_version} to this live session?\n\n` +
        (data.kind === 'exam'
          ? 'Participants will see the updated exam within a few seconds. Answers and marks move ' +
            'with their questions, wherever they now are; answers to removed questions are dropped.'
          : 'Participants will see the updated manual within a few seconds. Progress moves with ' +
            'its sections and checkpoints, wherever they now are; progress on removed ones is ' +
            'dropped, so some participants may move back.'),
      okMessage: `Session updated to template v${data.latest_template_version}.`,
    });

  async function remove() {
    if (!window.confirm('Delete this session and all its participant data? This cannot be undone.'))
      return;
    setBusy(true);
    try {
      await call((t) => api.deleteSession(t, id));
      navigate('/instructor');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function exportData(format) {
    try {
      const doc = await call((t) => api.exportSession(t, id));
      const base = slug(doc.session.title, 'session');
      if (format === 'exam-results') {
        downloadFile(`${base}-results.csv`, examResultsToCsv(doc), 'text/csv');
      } else if (format === 'exam-key') {
        downloadFile(`${base}-answer-key.csv`, examKeyToCsv(doc), 'text/csv');
      } else if (format === 'exam-log') {
        downloadFile(`${base}-answer-log.csv`, examLogToCsv(doc), 'text/csv');
      } else if (format === 'csv') {
        downloadFile(`${base}-participants.csv`, participantsToCsv(doc), 'text/csv');
      } else if (format === 'attempts') {
        downloadFile(`${base}-attempts.csv`, attemptsToCsv(doc), 'text/csv');
      } else {
        downloadFile(`${base}.json`, JSON.stringify(doc, null, 2), 'application/json');
      }
    } catch (err) {
      setError(err.message);
    }
  }

  const downloads =
    data?.kind === 'exam'
      ? [
          {
            label: 'Results CSV',
            hint: 'One row per participant: score and every response',
            onSelect: () => exportData('exam-results'),
          },
          {
            label: 'Answer key',
            hint: 'Every question with its expected answer',
            onSelect: () => exportData('exam-key'),
          },
          {
            label: 'Answer log',
            hint: 'Every answer change across the class, in time order',
            onSelect: () => exportData('exam-log'),
          },
          { label: 'JSON', hint: 'The full session export', onSelect: () => exportData('json') },
        ]
      : [
          {
            label: 'Participants CSV',
            hint: 'Progress, section times, answers, hints and solutions',
            onSelect: () => exportData('csv'),
          },
          {
            label: 'Attempts CSV',
            hint: 'Every checkpoint submission, in time order',
            onSelect: () => exportData('attempts'),
          },
          { label: 'JSON', hint: 'The full session export', onSelect: () => exportData('json') },
        ];

  if (!data) {
    return (
      <PortalShell>
        {error ? <p className="form__error">{error}</p> : <p className="muted">Loading…</p>}
      </PortalShell>
    );
  }

  const active = data.status === 'active';
  const isExam = data.kind === 'exam';
  // A colleague's session opens read-only (every instructor can watch any session).
  const manage = data.can_manage !== false;
  const activeSeats = data.participants.filter((p) => p.seconds_since_seen < 90).length;
  const avg = (field) =>
    data.participants.length
      ? Math.round(data.participants.reduce((a, p) => a + p[field], 0) / data.participants.length)
      : 0;

  return (
    <PortalShell>
      <button className="linkback" onClick={() => navigate('/instructor')}>
        <Icon name="chevronLeft" size={15} /> Sessions
      </button>

      <div className="monitor-head">
        <div>
          <h1>{data.title}</h1>
          <p className="muted">
            {data.template_exists ? (
              <Link to={`/instructor/templates/${data.template_id}`} className="inline-link">
                {data.template_title}
              </Link>
            ) : (
              data.template_title
            )}{' '}
            · v{data.template_version} ·{' '}
            {isExam
              ? `${data.question_count} questions · ${data.total_points} points`
              : `${data.section_count} sections`}
            {isExam && <span className="tag tag--exam">exam</span>}
            {!data.template_exists && (
              <span
                className="tag tag--archived"
                title="The master template was deleted; this session runs on its own copy."
              >
                template deleted
              </span>
            )}
            {data.template_exists && data.template_archived && (
              <span className="tag tag--archived">template archived</span>
            )}
          </p>
        </div>
        <div className="monitor-head__code">
          <span className="editor-label">Room code — click to copy</span>
          <CopyCode code={data.room_code} />
          {joinUrls.length > 0 && (
            <span className="join-urls muted small" title="Where participants open vLabs">
              Join at{' '}
              {joinUrls.map((u, i) => (
                <span key={u}>
                  {i > 0 && ' · '}
                  <code>{u.replace(/^https:\/\//, '')}</code>
                </span>
              ))}
            </span>
          )}
          <span className={`pill pill--${data.status}`}>{data.status}</span>
        </div>
      </div>

      {!manage && (
        <div className="banner banner--info" role="status">
          <span>
            <Icon name="eye" size={15} /> <strong>Read-only.</strong> This session belongs to{' '}
            {data.owner || 'another instructor'}; only they can end it, extend it, push updates or
            change participants{isExam ? ' and marks' : ''}.
          </span>
        </div>
      )}

      {manage && active && data.update_available && (
        <div className="banner banner--info" role="status">
          <span>
            <strong>Template v{data.latest_template_version} is available.</strong> This session is
            running v{data.template_version}. Participants keep seeing the version they started with
            until you push the update.
          </span>
          <button className="btn btn--sm btn--primary" onClick={pushTemplate} disabled={busy}>
            <Icon name="refresh" size={15} /> Push latest version
          </button>
        </div>
      )}

      {active && (
        <JoinFailures
          failures={data.join_failures}
          canReset={manage}
          busy={busy}
          onReset={resetJoinLimits}
        />
      )}

      <div className="stat-row">
        <div className="stat">
          <span className="stat__num">{data.participants.length}</span>
          <span className="stat__label">Registered</span>
        </div>
        {isExam ? (
          <>
            <div className="stat">
              <span className="stat__num">
                {data.complete_count}
                <span className="muted">/{data.participants.length}</span>
              </span>
              <span className="stat__label">Submitted</span>
            </div>
            <div className="stat">
              <span className="stat__num">{avg('progress_pct')}%</span>
              <span className="stat__label">Avg progress</span>
            </div>
            <div className="stat" title="Provisional while answers still need marking">
              <span className="stat__num">{avg('score_pct')}%</span>
              <span className="stat__label">Avg score</span>
            </div>
            <div className="stat">
              <span className={`stat__num ${data.pending_count ? 'text-warn' : ''}`}>
                {data.pending_count}
              </span>
              <span className="stat__label">To mark</span>
            </div>
          </>
        ) : (
          <>
            <div className="stat">
              <span className="stat__num">{activeSeats}</span>
              <span className="stat__label">Active now</span>
            </div>
            <div className="stat">
              <span className="stat__num">{avg('progress_pct')}%</span>
              <span className="stat__label">Avg progress</span>
            </div>
          </>
        )}
      </div>

      <div className="monitor-bar" role="toolbar" aria-label="Session controls">
        {active && (
          <>
            <div className="monitor-bar__group">
              <span className="monitor-bar__time">
                <Icon name="clock" size={15} /> Time left{' '}
                <strong className={remaining === 'expired' ? 'text-warn' : ''}>
                  {remaining || '—'}
                </strong>
              </span>
              {manage && (
                <button className="btn btn--ghost btn--sm" onClick={extend} disabled={busy}>
                  <Icon name="plus" size={15} /> 30 min
                </button>
              )}
            </div>
            {manage && (
              <div className="monitor-bar__group">
                <BreakControl
                  onBreak={data.on_break}
                  message={data.break_message}
                  lastMessage={data.last_break_message}
                  busy={busy}
                  onSave={saveBreak}
                />
              </div>
            )}
          </>
        )}
        <div className="monitor-bar__group monitor-bar__end">
          <Menu label="Download" icon="download" disabled={busy} items={downloads} />
          {!manage ? null : active ? (
            <button className="btn btn--danger btn--sm" onClick={terminate} disabled={busy}>
              <Icon name="power" size={15} /> End session
            </button>
          ) : (
            <button className="btn btn--danger-ghost btn--sm" onClick={remove} disabled={busy}>
              <Icon name="trash" size={16} /> Delete
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <div className="banner banner--success" role="status">
          {notice}
        </div>
      )}
      {data.on_break && (
        <div className="banner banner--info" role="status">
          <span>
            <strong>On break</strong> since {formatDateTime(data.break_started_at)} — section timers
            are paused for everyone and resume when the break ends. The session countdown keeps
            running (+30 min if you need it).
            {data.break_message ? (
              <span className="monitor-break__message">Participants see: {data.break_message}</span>
            ) : (
              <span className="monitor-break__message muted">
                Participants see the standard break notice.
              </span>
            )}
          </span>
          {manage && (
            <button className="btn btn--sm btn--primary" onClick={endBreak} disabled={busy}>
              End break
            </button>
          )}
        </div>
      )}

      {isExam ? (
        <ExamMonitor data={data} sessionId={id} onChanged={refresh} />
      ) : (
        <>
          <HelpQueue
            participants={data.participants}
            sections={data.section_distribution}
            canAnswer={manage && active}
            busy={busy}
            onOpen={setSelected}
            onAnswer={answerHelp}
          />
          <SectionFlow data={data} onSelect={setSectionOpen} />

          <div className="panel">
            <div className="panel__head">
              <h2 className="panel__title">Participants</h2>
              <span className="muted small">
                {data.seat_source &&
                  `Seats from ${data.seat_source.title} (${data.seat_source.room_code}) · `}
                {data.complete_count} of {data.participants.length} complete · click a row for
                answers, attempts, hints and timings
              </span>
            </div>
            {data.participants.length === 0 ? (
              <p className="muted">No participants have joined yet. Share code {data.room_code}.</p>
            ) : (
              <div className="table-wrap">
                <table className="table table--clickable">
                  <thead>
                    <tr>
                      <th className="col--seat">#</th>
                      <th>Participant</th>
                      <th title="Furthest section reached">Section</th>
                      <th className="col--sm">Progress</th>
                      <th title="Time spent on the furthest section">Time on section</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.participants.map((p) => (
                      <tr
                        key={p.id}
                        tabIndex={0}
                        className={`${p.complete ? 'row--done' : timeRowClass(p.time_status)} ${
                          selected === p.id ? 'row--selected' : ''
                        }`}
                        onClick={() => setSelected(p.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelected(p.id);
                          }
                        }}
                        aria-label={`Open details for ${p.name}`}
                      >
                        <td className="col--seat">
                          <span className="seat-num">{p.seat_number}</span>
                        </td>
                        <td className="table__primary">
                          {p.name}
                          {p.help_requested_at && (
                            <span className="tag tag--help" title="Pressed Call instructor">
                              <Icon name="bell" size={12} /> needs help
                            </span>
                          )}
                          {p.lab_seat === null && (
                            <span className="tag" title="No one by this name in the linked lab">
                              not in lab
                            </span>
                          )}
                          {p.lab_seat != null && p.lab_seat !== p.seat_number && (
                            <span className="tag" title="Their seat number in the linked lab">
                              lab #{p.lab_seat}
                            </span>
                          )}
                        </td>
                        <td>
                          {p.complete ? (
                            <span className="muted">Done</span>
                          ) : (
                            <>
                              <span className="section-cell__num">
                                {p.furthest_section + 1}
                                <span className="muted"> / {data.section_count}</span>
                              </span>
                              <span className="section-cell__title muted small">
                                {data.section_distribution[p.furthest_section]?.title}
                              </span>
                            </>
                          )}
                        </td>
                        <td className="col--sm">
                          <div className="progress-cell">
                            <div
                              className="minibar"
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={p.progress_pct}
                              title={`${p.completed_sections}/${p.counting_sections} sections`}
                            >
                              <div
                                className="minibar__fill"
                                style={{ width: `${p.progress_pct}%` }}
                              />
                            </div>
                            <span className="muted small">{p.progress_pct}%</span>
                          </div>
                        </td>
                        <td
                          className={!p.complete && p.time_status === 'over' ? 'text-warn' : ''}
                          title={
                            p.allocated_seconds
                              ? 'Time on this section / time allocated'
                              : 'No time allocated: highlighted from 8 min, red after 15'
                          }
                        >
                          {p.complete
                            ? '—'
                            : timeAgainst(p.seconds_on_furthest_section, p.allocated_seconds)}
                        </td>
                        <td>
                          <StatusPill p={p} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted small legend">
              <span className="dot dot--slow" /> nearing the section&apos;s allocated time (80%) ·{' '}
              <span className="dot dot--stuck" /> over the allocated time (may need help) ·{' '}
              <span className="dot dot--live" /> complete. Sections without an allocation use 8 / 15
              min. Break time never counts.
            </p>
          </div>

          {sectionOpen != null && (
            <SectionDrawer
              sessionId={id}
              index={sectionOpen}
              onClose={closeSection}
              onParticipant={openFromSection}
            />
          )}
          {selected != null && (
            <ParticipantDrawer
              sessionId={id}
              participantId={selected}
              readOnly={!manage}
              onClose={() => setSelected(null)}
              onRemoved={refresh}
              onChanged={refresh}
            />
          )}
        </>
      )}
    </PortalShell>
  );
}
