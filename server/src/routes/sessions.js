import { Router } from 'express';
import crypto from 'node:crypto';
import db from '../db/index.js';
import { requireInstructor, instructorDenial } from '../middleware/auth.js';
import { openStream } from '../lib/liveEvents.js';
import { asyncHandler, httpError, idParam } from '../middleware/errorHandler.js';
import { isoInMinutes, nowIso, secondsBetween, parseUtc } from '../lib/time.js';
import {
  isSectionCleared,
  stepHasCheckpoint,
  checkpointMode,
  checkpointKey,
  computeUnlockedSection,
  isStepReachable,
  matchCheckpoint,
  injectVariables,
  injectImages,
} from '../../../shared/templating.js';
import { imageUrlMap } from '../lib/images.js';
import { labProgress } from '../lib/labProgress.js';
import {
  breaksOf,
  currentBreak,
  totalBreakSeconds,
  activeSecondsBetween,
  sectionSecondsView,
  sectionAverages,
  timeStatus,
  allocatedSeconds,
} from '../lib/sectionTiming.js';
import {
  examParticipantView,
  examParticipantDetail,
  examQuestionStats,
  examQuestionResponses,
  gradeParticipant,
  sessionAnswerLog,
} from '../lib/examGrading.js';
import { jsonArray, jsonObject } from '../lib/json.js';
import { seatContext } from '../lib/seatContext.js';
import {
  listQuestions,
  totalPoints,
  describeExpected,
  sectionItems,
  isQuestion,
  isSubmitSection,
  isValidMarkPoints,
} from '../../../shared/exam-schema.js';
import { isOptionalSection } from '../../../shared/lab-progress.js';
import {
  sweepExpiredSessions,
  snapshotTemplateIntoSession,
  collectExamSubmissions,
  labCompletion,
  logLabCompletion,
} from '../lib/sessionLifecycle.js';
import { sectionTimeDetail, labStepStats } from '../lib/sectionDetail.js';
import {
  MAX_SEAT_NUMBER,
  checkSeatSource,
  labSeatMap,
  seatHolder,
  seatSourceSummary,
} from '../lib/seatSource.js';
import { log } from '../lib/logger.js';
import { idOverlap } from '../lib/contentRemap.js';
import { updateParticipant } from '../lib/participantUpdate.js';
import { clockStatus } from '../lib/clock.js';
import { cleanName, nameKey, nameProblem } from '../lib/names.js';
import { joinFailures, resetJoinLimits } from '../middleware/joinLimits.js';

const router = Router();
router.use(requireInstructor);

/** Session length when the launcher sends none, in minutes. */
const DEFAULT_SESSION_MINUTES = Object.freeze({ lab: 8 * 60, exam: 60 });

const q = {
  codeClash: db.prepare('SELECT 1 FROM sessions WHERE room_code = ? AND is_active = 1'),
  template: db.prepare('SELECT * FROM templates WHERE id = ?'),
  templateContent: db.prepare('SELECT content FROM templates WHERE id = ?'),
  insert: db.prepare(
    `INSERT INTO sessions
       (room_code, title, kind, template_id, instructor_id, template_version, template_title,
        content, variables, is_active, expires_at, seat_source_session_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  ),
  byId: db.prepare('SELECT * FROM sessions WHERE id = ?'),
  clearHelp: db.prepare('UPDATE participants SET help_requested_at = NULL WHERE id = ?'),
  // LEFT JOIN: the master template may have been archived or deleted since;
  // the session's own copy is authoritative for content and title.
  // Any instructor may READ any session (shared monitors, read-only); only
  // the instructor who launched it may change it (ownedOr404).
  detail: db.prepare(
    `SELECT s.*, t.version AS latest_template_version, t.archived_at AS template_archived_at,
            t.title AS latest_template_title, i.username AS owner_username
       FROM sessions s LEFT JOIN templates t ON t.id = s.template_id
       LEFT JOIN instructors i ON i.id = s.instructor_id
      WHERE s.id = ?`,
  ),
  list: db.prepare(
    `SELECT s.id, s.room_code, s.title, s.kind, s.template_id, s.template_title, s.template_version,
            s.is_active, s.expires_at, s.created_at, s.ended_at, s.instructor_id,
            t.version AS latest_template_version, i.username AS owner_username,
            (SELECT COUNT(*) FROM participants p WHERE p.session_id = s.id) AS participant_count
       FROM sessions s LEFT JOIN templates t ON t.id = s.template_id
       LEFT JOIN instructors i ON i.id = s.instructor_id
      WHERE (? = 1 OR s.instructor_id = ?)
      ORDER BY s.created_at DESC`,
  ),
  participants: db.prepare('SELECT * FROM participants WHERE session_id = ? ORDER BY seat_number'),
  participant: db.prepare('SELECT * FROM participants WHERE id = ? AND session_id = ?'),
  byNameKey: db.prepare(
    'SELECT id, seat_number, first_name, last_name FROM participants WHERE session_id = ? AND name_key = ?',
  ),
  terminate: db.prepare('UPDATE sessions SET is_active = 0, ended_at = ? WHERE id = ?'),
  extend: db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?'),
  remove: db.prepare('DELETE FROM sessions WHERE id = ?'),
  setBreaks: db.prepare('UPDATE sessions SET breaks = ? WHERE id = ?'),
  removeParticipant: db.prepare('DELETE FROM participants WHERE id = ? AND session_id = ?'),
  setSeat: db.prepare('UPDATE participants SET seat_number = ? WHERE id = ?'),
  // Unbinds the exam seat from its device and signs that device out; the next
  // join with the same name (on any device) takes the seat over.
  releaseSeat: db.prepare(
    'UPDATE participants SET resume_hash = NULL, token_version = token_version + 1 WHERE id = ?',
  ),
  // Reopening restarts the section clock now (time while submitted doesn't count).
  reopenExam: db.prepare(
    `UPDATE participants SET submitted_at = NULL, completed_at = NULL, finished_at = NULL,
            auto_submitted = 0, section_entered_at = ? WHERE id = ?`,
  ),
};

/** The participant :pid of the session, or 404. */
function participantOr404(req, row) {
  const pid = Number(req.params.pid);
  const p = Number.isInteger(pid) ? q.participant.get(pid, row.id) : null;
  if (!p) throw httpError(404, 'Participant not found');
  return p;
}

const isExam = (row) => row.kind === 'exam';

/** The seat this participant had in the linked lab: a number, null (not in it), or undefined (no link). */
const labSeatOf = (labSeats, p) => (labSeats ? (labSeats.get(p.name_key) ?? null) : undefined);

/** Resolve library image names in exam prompts/options for the instructor's view. */
function withImages(question) {
  const images = imageUrlMap();
  return {
    ...question,
    prompt: injectImages(question.prompt, images),
    options: (question.options || []).map((o) => injectImages(o, images)),
  };
}

/** Generate a 6-digit code not currently used by an active session. */
function generateRoomCode() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (!q.codeClash.get(code)) return code;
  }
  throw httpError(503, 'Unable to allocate a room code, please retry');
}

/** Live status derived from is_active + expiry. */
function sessionStatus(row) {
  if (!row.is_active) return 'ended';
  if (parseUtc(row.expires_at) < Date.now()) return 'expired';
  return 'active';
}

/** A session's per-seat variable formulas (exams resolve them per participant). */
const variablesOf = (row) => jsonArray(row.variables);

/** A session's own copy of the manual or exam. */
const contentOf = (row) => jsonArray(row.content);

/** Any session, for reading (every instructor can open any monitor), or 404. */
function viewableOr404(req) {
  const row = q.detail.get(idParam(req, 'Session not found'));
  if (!row) throw httpError(404, 'Session not found');
  return row;
}

/** A session the caller launched, for changing it; 403 for someone else's. */
function ownedOr404(req) {
  const row = viewableOr404(req);
  if (row.instructor_id !== req.instructor.id) {
    throw httpError(
      403,
      `Only ${row.owner_username || 'the instructor who launched it'} can change this session`,
      'NOT_SESSION_OWNER',
    );
  }
  return row;
}

/** Names captured by pattern checkpoints, in template order. */
function captureNamesOf(sections) {
  const out = [];
  for (const s of sections) {
    for (const step of s.steps || []) {
      const c = step.checkpoint?.capture;
      if (c && !out.includes(c)) out.push(c);
    }
  }
  return out;
}

/**
 * Per-section flow for the monitor (labs and exams): seats whose furthest
 * section this is, seats that have completed it, the time allocated, and the
 * average time spent by those who completed it (`final` once everyone has).
 */
function sectionFlow(sections, views, extra = () => ({})) {
  const averages = sectionAverages(sections, views);
  return sections.map((sec, i) => ({
    index: i,
    title: sec.title || `Section ${i + 1}`,
    minutes: sec.minutes || null,
    // Seats whose furthest section is this one (finished seats are counted under `complete`).
    seats_here: views.filter((v) => !v.complete && v.furthest_section === i).length,
    // Seats that have completed this section. Finishing the lab or submitting
    // the exam does not complete a section the participant left undone (an
    // optional one, say).
    seats_past: views.filter((v) => v.sections_done[i]).length,
    ...averages[i],
    ...extra(sec, i),
  }));
}

/** Longest break message kept (client/src/components/BreakControl.jsx). */
const MAX_BREAK_MESSAGE = 280;

/** Break state of a session for API responses. */
function breakView(row) {
  const breaks = breaksOf(row);
  const running = currentBreak(breaks);
  return {
    on_break: Boolean(running),
    break_started_at: running ? running.start : null,
    // What participants see at the top of their lab during the break.
    break_message: running?.message || '',
    // Prefills the next break's message (the same lunch note every day).
    last_break_message: breaks.length ? breaks[breaks.length - 1].message || '' : '',
    break_total_seconds: totalBreakSeconds(breaks),
  };
}

/**
 * Build the analytics view for one LAB participant.
 *
 * The monitor tracks each seat by its FURTHEST section (a monotonic high-water
 * mark): a participant who goes back to review an earlier section is still
 * shown where they got to, and sections they moved past stay completed. Their
 * exact current location (current_section / reviewing) is still reported, and
 * the participant drawer shows it. Optional / wrap-up sections are flagged and
 * excluded from progress (see lib/labProgress.js).
 */
function participantView(p, sections, breaks = []) {
  const now = nowIso();
  const completed = new Set(jsonArray(p.completed_checkpoints));
  const sectionCount = sections.length;
  const progress = labProgress(sections, p, completed);
  // "Complete" is recorded server-side the moment the lab is cleared, so a
  // participant who keeps reviewing (never presses Finish) still counts and
  // their clock stays stopped. Rows from before migration 4 fall back to the
  // computed state.
  const complete = progress.complete;
  const completedAt = p.completed_at || (complete ? p.finished_at || null : null);
  const finished = Boolean(p.finished_at);
  const secondsSinceSeen = secondsBetween(p.last_seen_at, now);
  const clockEnd = completedAt || (complete ? now : null);
  // Time on sections excludes class breaks; once complete the clock is frozen.
  const sectionSeconds = sectionSecondsView(p, sectionCount, {
    now,
    breaks,
    frozen: Boolean(p.completed_at),
    // Optional sections keep counting after completion (participant.js /progress).
    keepsCounting: sections.map((s) => isOptionalSection(s)),
  });
  const onFurthest = complete ? 0 : sectionSeconds[progress.furthest] || 0;
  const allocated = allocatedSeconds(sections[progress.furthest]);
  return {
    id: p.id,
    seat_number: p.seat_number,
    first_name: p.first_name,
    last_name: p.last_name,
    name: `${p.first_name} ${p.last_name}`.trim(),
    // Where they got to (what the monitor shows)…
    furthest_section: progress.furthest,
    // …and exactly where they are right now (participant drawer only).
    current_section: p.current_section,
    reviewing: !complete && p.current_section < progress.furthest,
    max_section: p.max_section,
    completed_sections: progress.completedCounting,
    counting_sections: progress.countingTotal,
    sections_done: progress.done,
    completed_checkpoints: [...completed],
    captured: jsonObject(p.captured_values),
    hints_taken: jsonArray(p.hints_taken).length,
    solutions_revealed: jsonArray(p.revealed_solutions).length,
    wrong_attempts: jsonArray(p.checkpoint_log).filter((e) => !e.ok).length,
    complete,
    completed_at: completedAt,
    finished,
    finished_at: p.finished_at,
    status: complete ? 'finished' : secondsSinceSeen < 90 ? 'active' : 'idle',
    seconds_on_current_section: complete
      ? 0
      : activeSecondsBetween(p.section_entered_at, now, breaks),
    // Accumulated time on the furthest section (all visits, incl. the open one).
    seconds_on_furthest_section: onFurthest,
    // Judged against the section's allocated minutes (fallback thresholds when unset).
    allocated_seconds: allocated,
    time_status: complete ? 'ok' : timeStatus(onFurthest, allocated),
    // Joined → completed, plus any time spent in optional sections after that.
    total_seconds: Math.max(
      activeSecondsBetween(p.joined_at, clockEnd || now, breaks),
      complete ? sectionSeconds.reduce((n, s) => n + s, 0) : 0,
    ),
    section_seconds: sectionSeconds,
    progress_pct: progress.progressPct,
    joined_at: p.joined_at,
    last_seen_at: p.last_seen_at,
    seconds_since_seen: secondsSinceSeen,
    // Names corrected by an instructor: [{ from, to, by, at }].
    name_changes: jsonArray(p.name_log),
    // "Call instructor": when they asked, and how long they have waited.
    help_requested_at: p.help_requested_at || null,
    help_waiting_seconds: p.help_requested_at ? secondsBetween(p.help_requested_at, now) : null,
  };
}

/**
 * Everything the instructor's per-participant drawer needs, resolved against
 * the session's own copy of the manual so titles/labels are right even if the
 * master template changed since. Answers are shown as typed; the authored
 * expected answers are NOT included (they are per-seat secrets and the
 * instructor can open the template).
 */
function participantDetail(p, sections, breaks = []) {
  const view = participantView(p, sections, breaks);
  const stepTitle = (si, sti) => {
    const sec = sections[si];
    const step = sec?.steps?.[sti];
    return {
      section_index: si,
      step_index: sti,
      section_title: sec?.title || `Section ${si + 1}`,
      step_title: step?.title || `Step ${sti + 1}`,
    };
  };
  const parseKey = (k) =>
    String(k)
      .split('.')
      .map((n) => parseInt(n, 10));

  // Checkpoints in manual order with their attempts.
  const log = jsonArray(p.checkpoint_log);
  const completedSet = new Set(view.completed_checkpoints);
  const checkpoints = [];
  sections.forEach((sec, si) => {
    (sec.steps || []).forEach((step, sti) => {
      if (!stepHasCheckpoint(step)) return;
      const key = `${si}.${sti}`;
      const attempts = log
        .filter((e) => e.k === key)
        .map((e) => ({ answer: e.a, correct: Boolean(e.ok), at: e.at, by: e.by || null }));
      const accepted = attempts.find((a) => a.correct);
      const cleared = view.completed_checkpoints.includes(key);
      checkpoints.push({
        key,
        ...stepTitle(si, sti),
        prompt: step.checkpoint.prompt || 'Enter the value to continue',
        mode: checkpointMode(step),
        capture: step.checkpoint.capture || null,
        cleared,
        cleared_at: accepted?.at || null,
        // Set when an instructor unlocked it for the participant.
        cleared_by: accepted?.by || null,
        // The checkpoint the participant can see but has not passed yet.
        can_unlock: !cleared && isStepReachable(sections, si, sti, completedSet),
        accepted_answer:
          accepted?.answer ??
          (step.checkpoint.capture ? (view.captured[step.checkpoint.capture] ?? null) : null),
        wrong_attempts: attempts.filter((a) => !a.correct),
        attempt_count: attempts.length,
      });
    });
  });

  const hints = jsonArray(p.hints_taken).map((k) => {
    const [si, sti, hi] = parseKey(k);
    const label = sections[si]?.steps?.[sti]?.hints?.[hi]?.label || `Hint ${hi + 1}`;
    return { key: k, ...stepTitle(si, sti), hint_index: hi, label };
  });
  const solutions = jsonArray(p.revealed_solutions).map((k) => {
    const [si, sti] = parseKey(k);
    return { key: k, ...stepTitle(si, sti) };
  });
  const sectionTimes = sections.map((sec, i) => ({
    index: i,
    title: sec.title || `Section ${i + 1}`,
    seconds: view.section_seconds[i] || 0,
    minutes: sec.minutes || null,
    // Exact location: the section on screen right now (even when reviewing).
    current: !view.complete && p.current_section === i,
    furthest: i === view.furthest_section,
    optional: isOptionalSection(sec),
    done: view.sections_done[i],
    cleared: isSectionCleared(sec, i, new Set(view.completed_checkpoints)),
  }));

  return { ...view, checkpoints, hints, solutions, section_times: sectionTimes };
}

/** Common session summary fields. */
function summarise(row, viewerId) {
  return {
    id: row.id,
    owner: row.owner_username ?? null,
    // False on a colleague's session: the monitor is read-only.
    can_manage: row.instructor_id === viewerId,
    room_code: row.room_code,
    title: row.title,
    kind: isExam(row) ? 'exam' : 'lab',
    template_id: row.template_id,
    template_title: row.template_title,
    template_version: row.template_version,
    latest_template_version: row.latest_template_version ?? null,
    update_available:
      row.latest_template_version != null && row.latest_template_version > row.template_version,
    status: sessionStatus(row),
    expires_at: row.expires_at,
    created_at: row.created_at,
    ended_at: row.ended_at,
    // Lets the monitor's countdown correct for the instructor device's clock.
    server_time: nowIso(),
    // Failed joins over the last 5 minutes, per network (middleware/joinLimits.js).
    join_failures: sessionStatus(row) === 'active' ? joinFailures(row.id) : null,
  };
}

/**
 * POST /api/sessions — create a live class.
 * The template's current title/content/variables are COPIED into the session
 * (frozen at launch). Archived templates cannot be launched.
 */
router.post('/', (req, res) => {
  sweepExpiredSessions();
  const templateId = Number(req.body?.template_id);
  const title = String(req.body?.title || '')
    .trim()
    .slice(0, 200);

  const template = Number.isInteger(templateId) ? q.template.get(templateId) : null;
  if (!template) throw httpError(400, 'template_id does not reference a template');
  if (template.archived_at)
    throw httpError(409, 'This template is archived — restore it to launch a session');

  // A Pi has no real-time clock: until NTP has set it, an expiry worked out
  // now could be days off. Launch only once synchronised, or when told to.
  if (req.body?.allow_unsynced_clock !== true && clockStatus().synced === false) {
    throw httpError(
      409,
      "This server's clock has not been synchronised yet, so the session's end time could be wrong. " +
        'Connect the server to a network with internet access and wait a minute, or launch anyway.',
      'CLOCK_UNSYNCED',
    );
  }

  const exam = template.kind === 'exam';
  // Default length: a lab day (8 h) or an exam hour.
  const fallback = DEFAULT_SESSION_MINUTES[exam ? 'exam' : 'lab'];
  const durationMinutes = Math.min(
    Math.max(parseInt(req.body?.duration_minutes ?? fallback, 10) || fallback, 5),
    24 * 60,
  );

  // Optional: reuse the seat numbers of one of the instructor's labs (an exam
  // after a lab, or day two of a multi-day lab).
  const seatSource = checkSeatSource(req.body?.seat_source_session_id, req.instructor.id);

  const roomCode = generateRoomCode();
  const info = q.insert.run(
    roomCode,
    title || template.title,
    exam ? 'exam' : 'lab',
    template.id,
    req.instructor.id,
    template.version,
    template.title,
    template.content,
    template.variables,
    isoInMinutes(durationMinutes),
    seatSource,
  );

  const row = q.detail.get(info.lastInsertRowid);
  log.info('session.created', {
    session: row.id,
    template: template.id,
    instructor: req.instructor.id,
    seat_source: seatSource,
  });
  res.status(201).json(summarise(row, req.instructor.id));
});

/** GET /api/sessions — list this instructor's sessions with live counts. */
router.get('/', (req, res) => {
  sweepExpiredSessions();
  const all = req.query.scope === 'all' ? 1 : 0;
  const rows = q.list.all(all, req.instructor.id);
  res.json(
    rows.map((r) => ({
      ...summarise(r, req.instructor.id),
      participant_count: r.participant_count,
    })),
  );
});

/**
 * GET /api/sessions/:id/participants/:pid — one participant in depth:
 * checkpoints with accepted answer + wrong attempts, hints opened, solutions
 * revealed, time per section, captured values.
 */
router.get('/:id/participants/:pid', (req, res) => {
  const row = viewableOr404(req);
  const p = participantOr404(req, row);
  const content = contentOf(row);
  if (!isExam(row)) {
    return res.json({
      ...participantDetail(p, content, breaksOf(row)),
      lab_seat: labSeatOf(labSeatMap(row), p),
    });
  }
  const detail = examParticipantDetail(p, content, breaksOf(row), variablesOf(row));
  res.json({
    ...detail,
    lab_seat: labSeatOf(labSeatMap(row), p),
    questions: detail.questions.map(withImages),
  });
});

/**
 * PUT /api/sessions/:id/participants/:pid/name — body { first_name, last_name }.
 * Owner only; labs and exams, active or ended. Corrects a name typed wrong
 * at join: the same rules and Unicode form as joining, and refused with 409
 * NAME_IN_USE when another seat of the session has that name. The seat
 * number, progress and answers are unchanged; formulas using first_name /
 * last_name follow the new name (the participant's page reloads through
 * /participant/status). An exam seat stays bound to its device; a lab seat
 * is rejoined with the new name from now on. Logged in the seat's name_log
 * (shown in the drawer and exports).
 */
router.put('/:id/participants/:pid/name', (req, res) => {
  const row = ownedOr404(req);
  const p0 = participantOr404(req, row);
  const first = cleanName(req.body?.first_name);
  const last = cleanName(req.body?.last_name);
  const problem = nameProblem(first, last);
  if (problem) throw httpError(400, problem.replace('your', 'a'));
  const key = nameKey(first, last);
  const now = nowIso();
  let from = null;
  const { row: p } = updateParticipant(p0.id, (seat) => {
    if (seat.first_name === first && seat.last_name === last) return null;
    const clash = q.byNameKey.get(row.id, key);
    if (clash && clash.id !== seat.id) {
      throw httpError(
        409,
        `${`${clash.first_name} ${clash.last_name}`.trim()} (seat ${clash.seat_number}) already has this name`,
        'NAME_IN_USE',
      );
    }
    from = { first_name: seat.first_name, last_name: seat.last_name };
    const changes = jsonArray(seat.name_log);
    changes.push({
      from,
      to: { first_name: first, last_name: last },
      by: req.instructor.username,
      at: now,
    });
    return { first_name: first, last_name: last, name_key: key, name_log: changes.slice(-50) };
  });
  if (from) {
    log.info('participant.name.changed', {
      session: row.id,
      participant: p.id,
      instructor: req.instructor.id,
    });
  }
  res.json({
    id: p.id,
    seat_number: p.seat_number,
    first_name: p.first_name,
    last_name: p.last_name,
    name: `${p.first_name} ${p.last_name}`.trim(),
    name_changes: jsonArray(p.name_log),
  });
});

/**
 * PUT /api/sessions/:id/participants/:pid/seat — body { seat_number }. Gives
 * the participant another seat number (a typo or a name clash kept them from
 * their lab seat). Refused when someone else holds that number. Their exam or
 * manual, its checks and the marking use the new seat's values at once,
 * because all are worked out from the seat whenever they are read; answers
 * and checkpoints already given are kept as they are.
 */
router.put('/:id/participants/:pid/seat', (req, res) => {
  const row = ownedOr404(req);
  const p = participantOr404(req, row);
  const seat = Number(req.body?.seat_number);
  if (!Number.isInteger(seat) || seat < 1 || seat > MAX_SEAT_NUMBER) {
    throw httpError(400, `Seat must be a whole number from 1 to ${MAX_SEAT_NUMBER}`);
  }
  if (seat !== p.seat_number) {
    const holder = seatHolder(row.id, seat);
    if (holder) {
      throw httpError(
        409,
        `Seat ${seat} is taken by ${`${holder.first_name} ${holder.last_name}`.trim()}`,
        'SEAT_IN_USE',
      );
    }
    q.setSeat.run(seat, p.id);
    log.info('participant.seat.changed', {
      session: row.id,
      participant: p.id,
      from: p.seat_number,
      to: seat,
      instructor: req.instructor.id,
    });
  }
  res.json({ seat_number: seat });
});

/**
 * DELETE /api/sessions/:id/participants/:pid/help — LAB sessions: the
 * instructor has dealt with a participant's "Call instructor" request.
 * Idempotent. Owner only, like every other change to a session.
 */
router.delete('/:id/participants/:pid/help', (req, res) => {
  const row = ownedOr404(req);
  if (isExam(row)) throw httpError(409, 'Only lab participants can call the instructor');
  const p = participantOr404(req, row);
  if (p.help_requested_at) {
    q.clearHelp.run(p.id);
    log.info('participant.help.answered', {
      session: row.id,
      participant: p.id,
      instructor: req.instructor.id,
    });
  }
  res.json({ ok: true });
});

/**
 * POST /api/sessions/:id/participants/:pid/checkpoints/:key/unlock — LAB
 * sessions: clear a checkpoint for a participant who is stuck on it
 * (instructor only; participants can never skip a checkpoint). Only the
 * checkpoint the participant can currently see, while the session is live.
 * Body { value } is needed when the checkpoint saves a pattern answer as a
 * variable (later steps show it); an exact checkpoint saves the seat's own
 * expected answer. Logged as an accepted attempt marked with the instructor.
 */
router.post('/:id/participants/:pid/checkpoints/:key/unlock', (req, res) => {
  const row = ownedOr404(req);
  if (isExam(row)) throw httpError(409, 'Only lab checkpoints can be unlocked');
  if (sessionStatus(row) !== 'active') throw httpError(409, 'The session is not active');
  const p0 = participantOr404(req, row);
  const sections = contentOf(row);
  const [si, sti] = String(req.params.key)
    .split('.')
    .map((n) => (/^\d+$/.test(n) ? Number(n) : NaN));
  const step = sections[si]?.steps?.[sti];
  if (!step || !stepHasCheckpoint(step)) throw httpError(404, 'Checkpoint not found');
  const key = checkpointKey(si, sti);
  const now = nowIso();
  let already = false;
  const { row: p } = updateParticipant(p0.id, (seat) => {
    const completed = new Set(jsonArray(seat.completed_checkpoints));
    if (completed.has(key)) {
      already = true;
      return null;
    }
    if (
      si > computeUnlockedSection(sections, completed) ||
      !isStepReachable(sections, si, sti, completed)
    ) {
      throw httpError(409, 'The participant has not reached this checkpoint yet');
    }

    const captured = jsonObject(seat.captured_values);
    const capture = step.checkpoint.capture || null;
    let value = null;
    if (capture) {
      const context = seatContext(variablesOf(row), seat.seat_number, {
        firstName: seat.first_name,
        lastName: seat.last_name,
        captured,
      });
      if (checkpointMode(step) === 'pattern') {
        const typed = typeof req.body?.value === 'string' ? req.body.value : '';
        const match = matchCheckpoint(step, context, typed);
        if (!match.ok) {
          throw httpError(
            400,
            `This checkpoint saves the answer as {{ ${capture} }}: enter a value in the expected format`,
            'VALUE_REQUIRED',
          );
        }
        value = match.value;
      } else {
        // The seat's own answer as authored (placeholders resolved, casing kept),
        // exactly what the participant entering it would have saved.
        value = injectVariables(String(step.checkpoint.answer), context).trim();
      }
      captured[capture] = value;
    }

    const entries = jsonArray(seat.checkpoint_log);
    entries.push({ k: key, a: value ?? '', ok: 1, at: now, by: req.instructor.username });
    completed.add(key);
    const patch = {
      completed_checkpoints: [...completed],
      captured_values: captured,
      checkpoint_log: entries.slice(-200),
    };
    // Clearing the last checkpoint completes the lab, as it would for the participant.
    if (labProgress(sections, seat, completed).complete) {
      Object.assign(patch, labCompletion(seat, now, breaksOf(row)));
    }
    return patch;
  });
  if (already) return res.json({ ok: true, already: true });
  if (p.completed_at === now) logLabCompletion(p);
  log.info('checkpoint.unlocked', {
    session: row.id,
    participant: p.id,
    section: si,
    step: sti,
    instructor: req.instructor.id,
  });
  res.json({ ok: true });
});

/**
 * PUT /api/sessions/:id/participants/:pid/marks/:key — EXAM sessions only.
 * Body (any of): { correct: true | false | null, points: N | null,
 * comment: string | null }. `correct` marks the response correct or incorrect
 * by hand (overriding the automatic verdict); `points` gives part of the
 * question's points instead (0 … its points, halves allowed); null clears
 * either and falls back to the automatic verdict. `comment` is the marker's
 * note (empty or null removes it); participants never see it. Allowed during
 * and after the session.
 */
router.put('/:id/participants/:pid/marks/:key', (req, res) => {
  const row = ownedOr404(req);
  if (!isExam(row)) throw httpError(409, 'Marks only apply to exam sessions');
  const p = participantOr404(req, row);
  const content = contentOf(row);
  const key = String(req.params.key);
  const entry = listQuestions(content).find((x) => x.key === key);
  if (!entry) throw httpError(404, 'Unknown question');
  const body = req.body || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!has('correct') && !has('points') && !has('comment')) {
    throw httpError(400, 'Give correct, points or comment');
  }
  const question = entry.q;
  // Check the request first; apply it to the mark as stored at write time.
  if (has('correct') && ![true, false, null].includes(body.correct)) {
    throw httpError(400, 'correct must be true, false or null');
  }
  if (has('points') && body.points !== null && !isValidMarkPoints(body.points, question.points)) {
    throw httpError(400, `points must be from 0 to ${question.points}, in steps of 0.5 (or null)`);
  }
  if (has('comment') && body.comment !== null && typeof body.comment !== 'string') {
    throw httpError(400, 'comment must be text or null');
  }
  const comment = has('comment') && body.comment !== null ? body.comment.trim() : '';
  if (comment.length > 1000) throw httpError(400, 'A comment can be at most 1000 characters');

  let grades;
  updateParticipant(p.id, (seat) => {
    grades = jsonObject(seat.grades);
    const mark = { ...(grades[key] || {}) };
    if (has('correct')) {
      delete mark.points;
      if (body.correct === null) delete mark.correct;
      else mark.correct = body.correct ? 1 : 0;
    }
    if (has('points')) {
      delete mark.correct;
      if (body.points === null) delete mark.points;
      else mark.points = body.points;
    }
    if (has('comment')) {
      if (comment) mark.comment = comment;
      else delete mark.comment;
    }
    if ('correct' in mark || 'points' in mark || 'comment' in mark) {
      grades[key] = { ...mark, by: req.instructor.username, at: nowIso() };
    } else {
      delete grades[key];
    }
    return { grades };
  });
  log.info('exam.marked', {
    session: row.id,
    participant: p.id,
    question: key,
    correct: grades[key]?.correct ?? null,
    points: grades[key]?.points ?? null,
    instructor: req.instructor.id,
  });
  const fresh = q.participant.get(p.id, row.id);
  res.json(gradeParticipant(fresh, content, variablesOf(row)).find((g) => g.key === key));
});

/**
 * DELETE /api/sessions/:id/participants/:pid — remove a participant (e.g. a
 * duplicate or mistyped registration). Their device is signed out at its next
 * request (SEAT_REMOVED) and their data is deleted. Seat numbers are never
 * reused within a session.
 */
router.delete('/:id/participants/:pid', (req, res) => {
  const row = ownedOr404(req);
  const p = participantOr404(req, row);
  q.removeParticipant.run(p.id, row.id);
  log.warn('participant.removed', {
    session: row.id,
    participant: p.id,
    seat: p.seat_number,
    instructor: req.instructor.id,
  });
  res.status(204).end();
});

/**
 * POST /api/sessions/:id/participants/:pid/release — EXAM sessions: let this
 * seat be resumed on another device (a dead battery, a closed private tab).
 * Signs out the current device; answers are kept.
 */
router.post('/:id/participants/:pid/release', (req, res) => {
  const row = ownedOr404(req);
  if (!isExam(row)) throw httpError(409, 'Lab seats can always be resumed by name');
  const p = participantOr404(req, row);
  q.releaseSeat.run(p.id);
  log.info('participant.released', {
    session: row.id,
    participant: p.id,
    instructor: req.instructor.id,
  });
  res.json({ ok: true });
});

/**
 * POST /api/sessions/:id/participants/:pid/reopen — EXAM sessions: undo a
 * submission (e.g. submitted by mistake) so the participant can keep
 * answering. Only while the session is live.
 */
router.post('/:id/participants/:pid/reopen', (req, res) => {
  const row = ownedOr404(req);
  if (!isExam(row)) throw httpError(409, 'Only exam submissions can be reopened');
  if (sessionStatus(row) !== 'active') throw httpError(409, 'The session is no longer active');
  const p = participantOr404(req, row);
  q.reopenExam.run(nowIso(), p.id);
  log.info('exam.reopened', { session: row.id, participant: p.id, instructor: req.instructor.id });
  res.json({ ok: true });
});

/** GET /api/sessions/:id/questions/:key — EXAM sessions: every response to one question. */
router.get('/:id/questions/:key', (req, res) => {
  const row = viewableOr404(req);
  if (!isExam(row)) throw httpError(409, 'Only exam sessions have questions');
  const out = examQuestionResponses(
    q.participants.all(row.id),
    contentOf(row),
    String(req.params.key),
    variablesOf(row),
  );
  if (!out) throw httpError(404, 'Unknown question');
  res.json(withImages(out));
});

/**
 * GET /api/sessions/:id/sections/:index — the monitor's section drawer: who is
 * on the section, who completed it and how long it took against the time
 * allocated (breaks excluded), plus per-step activity (labs) or per-question
 * results (exams).
 */
router.get('/:id/sections/:index', (req, res) => {
  const row = viewableOr404(req);
  const index = Number(req.params.index);
  const content = contentOf(row);
  if (!Number.isInteger(index) || index < 0 || index >= content.length) {
    throw httpError(404, 'Unknown section');
  }
  const section = content[index];
  const rows = q.participants.all(row.id);
  const breaks = breaksOf(row);
  if (isExam(row)) {
    const variables = variablesOf(row);
    const graded = rows.map((p) => gradeParticipant(p, content, variables));
    const views = rows.map((p, i) => examParticipantView(p, content, breaks, variables, graded[i]));
    return res.json({
      kind: 'exam',
      ...sectionTimeDetail(section, index, views),
      optional: !isSubmitSection(section) && isOptionalSection(section),
      question_count: sectionItems(section).filter(isQuestion).length,
      questions: examQuestionStats(rows, content, variables, graded).filter(
        (x) => x.section_index === index,
      ),
    });
  }
  const views = rows.map((p) => participantView(p, content, breaks));
  res.json({
    kind: 'lab',
    ...sectionTimeDetail(section, index, views),
    optional: isOptionalSection(section),
    step_count: (section.steps || []).length,
    steps: labStepStats(section, index, rows),
  });
});

/** Monitor data for an EXAM session. */
function examSessionDetail(row, viewerId) {
  const content = contentOf(row);
  const rows = q.participants.all(row.id);
  const variables = variablesOf(row);
  const breaks = breaksOf(row);
  const labSeats = labSeatMap(row);
  // Each seat's exam is rendered and graded once, for the rows and the statistics.
  const graded = rows.map((p) => gradeParticipant(p, content, variables));
  const participants = rows.map((p, i) => ({
    ...examParticipantView(p, content, breaks, variables, graded[i]),
    lab_seat: labSeatOf(labSeats, p),
  }));
  return {
    ...summarise(row, viewerId),
    ...breakView(row),
    seat_source: seatSourceSummary(row),
    template_exists: row.latest_template_version != null,
    template_archived: Boolean(row.template_archived_at),
    section_count: content.length,
    // Sections before the submit section (what the Section column counts).
    part_count: content.filter((sec) => !isSubmitSection(sec)).length,
    section_distribution: sectionFlow(content, participants, (sec) => ({
      optional: !isSubmitSection(sec) && isOptionalSection(sec),
      question_count: sectionItems(sec).filter(isQuestion).length,
    })),
    // Exams are complete once submitted.
    complete_count: participants.filter((p) => p.submitted).length,
    question_count: listQuestions(content).length,
    total_points: totalPoints(content),
    pending_count: participants.reduce((n, p) => n + p.pending_count, 0),
    questions: examQuestionStats(rows, content, variables, graded),
    participants,
  };
}

/** GET /api/sessions/:id — detail + live analytics dashboard data. */
/**
 * GET /api/sessions/:id/events — live updates for a monitor (1.22.0): a
 * Server-Sent Events stream with `change` whenever anyone in the session acts
 * (join, checkpoint, help call, autosave…; bursts are coalesced). Any
 * instructor may watch, as with GET /:id. The monitor refetches on `change`.
 */
router.get('/:id/events', (req, res) => {
  const row = viewableOr404(req);
  const claims = req.instructorClaims;
  openStream(req, res, {
    sessionId: row.id,
    channels: [`session:${row.id}`],
    key: `instructor:${req.instructor.id}:${row.id}`,
    check: () =>
      instructorDenial(claims) ||
      (q.byId.get(row.id)
        ? null
        : { status: 404, error: 'Session not found', code: 'SESSION_DELETED' }),
  });
});

router.get('/:id', (req, res) => {
  const row = viewableOr404(req);
  if (isExam(row)) return res.json(examSessionDetail(row, req.instructor.id));
  const sections = contentOf(row);
  const sectionCount = sections.length;
  const breaks = breaksOf(row);
  const labSeats = labSeatMap(row);
  const participants = q.participants.all(row.id).map((p) => ({
    ...participantView(p, sections, breaks),
    lab_seat: labSeatOf(labSeats, p),
  }));

  // Aggregate: how many seats have got to each section. Seats are placed by
  // their FURTHEST section, so reviewing an earlier one doesn't move them back.
  const sectionDistribution = sectionFlow(sections, participants, (s) => ({
    optional: isOptionalSection(s),
    step_count: (s.steps && s.steps.length) || 0,
    checkpoint_count: (s.steps || []).filter((step) => stepHasCheckpoint(step)).length,
    has_checkpoint: (s.steps || []).some((step) => stepHasCheckpoint(step)),
  }));
  const completeCount = participants.filter((p) => p.complete).length;

  res.json({
    ...summarise(row, req.instructor.id),
    ...breakView(row),
    capture_names: captureNamesOf(sections),
    seat_source: seatSourceSummary(row),
    complete_count: completeCount,
    template_exists: row.latest_template_version != null,
    template_archived: Boolean(row.template_archived_at),
    section_count: sectionCount,
    section_distribution: sectionDistribution,
    participants,
  });
});

/**
 * POST /api/sessions/:id/break — body { on: true | false, message? }. Starts
 * or ends a class-wide break. Time inside a break is excluded from every
 * participant's section time and total time; when it ends the counters
 * resume for everyone. The session's expiry is NOT extended (use +30 min if
 * needed).
 *
 * `message` (optional, ≤ 280 characters) is shown to participants at the top
 * of their lab. With `on: true` during a running break it replaces that
 * break's message ('' removes it), so the instructor can correct a time.
 */
router.post('/:id/break', (req, res) => {
  const row = ownedOr404(req);
  if (sessionStatus(row) !== 'active') throw httpError(409, 'The session is not active');
  const on = req.body?.on;
  if (on !== true && on !== false) throw httpError(400, 'on must be true or false');
  const raw = req.body?.message;
  if (raw != null && typeof raw !== 'string') throw httpError(400, 'message must be text');
  const message = raw == null ? null : raw.trim().slice(0, MAX_BREAK_MESSAGE);

  const breaks = breaksOf(row);
  const running = currentBreak(breaks);
  const now = nowIso();
  let event = null;
  if (on && !running) {
    breaks.push({ start: now, end: null, ...(message ? { message } : {}) });
    event = 'session.break.start';
  } else if (on && running && message !== null && message !== (running.message || '')) {
    if (message) running.message = message;
    else delete running.message;
    event = 'session.break.message';
  } else if (!on && running) {
    running.end = now;
    event = 'session.break.end';
  }
  if (event) {
    q.setBreaks.run(JSON.stringify(breaks.slice(-200)), row.id);
    log.info(event, { session: row.id, instructor: req.instructor.id });
  }
  res.json({ id: row.id, ...breakView({ breaks: JSON.stringify(breaks) }) });
});

/**
 * POST /api/sessions/:id/terminate — end a session NOW.
 * Flips is_active to 0; the participant auth guard immediately rejects every
 * outstanding token (spec: "access tokens are invalidated immediately").
 */
router.post('/:id/terminate', (req, res) => {
  const row = ownedOr404(req);
  if (!row.is_active) {
    return res.json({ id: row.id, status: 'ended', already: true });
  }
  const now = nowIso();
  // A break still running when the class ends is closed at the end time.
  const breaks = breaksOf(row);
  const running = currentBreak(breaks);
  if (running) running.end = now;
  const collected = db.transaction(() => {
    if (running) q.setBreaks.run(JSON.stringify(breaks), row.id);
    q.terminate.run(now, row.id);
    return isExam(row)
      ? collectExamSubmissions({ ...row, breaks: JSON.stringify(breaks) }, now)
      : 0;
  })();
  log.info('session.terminated', { session: row.id, instructor: req.instructor.id });
  res.json({ id: row.id, status: 'ended', auto_submitted: collected });
});

/**
 * POST /api/sessions/:id/extend — ADD time to the current expiry.
 * The new expiry is computed from whichever is later — the existing expiry or
 * now — plus the requested minutes, so "+30" always grants 30 more minutes
 * rather than resetting the clock.
 */
router.post('/:id/extend', (req, res) => {
  const minutes = Math.min(Math.max(parseInt(req.body?.minutes ?? 30, 10) || 30, 5), 24 * 60);
  const row = ownedOr404(req);
  if (!row.is_active) throw httpError(409, 'Cannot extend an ended session');
  const base = Math.max(parseUtc(row.expires_at), Date.now());
  const expiresAt = new Date(base + minutes * 60_000).toISOString();
  q.extend.run(expiresAt, row.id);
  log.info('session.extended', { session: row.id, minutes, instructor: req.instructor.id });
  res.json({ id: row.id, expires_at: expiresAt });
});

/**
 * POST /api/sessions/:id/push-template — copy the template's LATEST version
 * into this live session. Participants pick it up on their next content load
 * (the status poll reports template_version so the client reloads promptly).
 * Checkpoints already cleared are re-evaluated against the new structure, so
 * a reordered manual can move participants forwards or backwards — the UI
 * warns before calling this.
 *
 * Work moves by stable id (lib/contentRemap.js). When the new version keeps
 * fewer than half of the session's ids (a template rebuilt by hand, or a
 * Markdown file without its `> id:` lines), most work would be paired up by
 * position instead, so the push is refused with 409 LOW_ID_OVERLAP and the
 * overlap until it is repeated with { "allow_positional": true }.
 */
router.post('/:id/push-template', (req, res) => {
  const row = ownedOr404(req);
  if (!row.is_active) throw httpError(409, 'Cannot update an ended session');
  if (!row.template_id) throw httpError(409, 'The master template was deleted; nothing to push');
  const latest = q.templateContent.get(row.template_id);
  if (latest && req.body?.allow_positional !== true) {
    const overlap = idOverlap(jsonArray(row.content), jsonArray(latest.content), row.kind || 'lab');
    if (overlap.ratio < 0.5) {
      const pct = Math.round(overlap.ratio * 100);
      const err = httpError(
        409,
        `The new version keeps ${overlap.matched} of this session's ${overlap.total} section and ` +
          `item ids (${pct}%), so most answers and progress would be matched by position and may ` +
          'move to different questions. Push anyway with allow_positional.',
        'LOW_ID_OVERLAP',
      );
      err.overlap = overlap;
      throw err;
    }
  }
  const result = snapshotTemplateIntoSession(row.id, row.template_id);
  log.info('session.template.pushed', {
    session: row.id,
    version: result.version,
    instructor: req.instructor.id,
  });
  res.json({ id: row.id, template_version: result.version, section_count: result.section_count });
});

/**
 * POST /api/sessions/:id/reset-join-limits — owner only. Forgets this
 * session's failed joins and lifts the per-network lockouts they caused
 * (a class that mistyped names, say), so everyone can try again at once.
 */
router.post(
  '/:id/reset-join-limits',
  asyncHandler(async (req, res) => {
    const row = ownedOr404(req);
    const networks = await resetJoinLimits(row.id);
    log.info('session.join_limits.reset', {
      session: row.id,
      networks,
      instructor: req.instructor.id,
    });
    res.json({ ok: true, networks_reset: networks, join_failures: joinFailures(row.id) });
  }),
);

/** DELETE /api/sessions/:id — permanently delete a session and its data. */
router.delete('/:id', (req, res) => {
  const row = ownedOr404(req);
  // Participants cascade-delete via the FK. The room code (if it was active) is
  // freed for reuse.
  q.remove.run(row.id);
  log.warn('session.deleted', { session: row.id, instructor: req.instructor.id });
  res.status(204).end();
});

/**
 * GET /api/sessions/:id/export — full session data for archival/reporting.
 * Returns a JSON document (meta + per-participant analytics). Works for
 * sessions whose master template has since been archived or deleted, because
 * the session carries its own copy.
 */
router.get('/:id/export', (req, res) => {
  const row = viewableOr404(req);
  if (isExam(row)) return res.json(examExport(row));
  const sections = contentOf(row);
  const captureNames = captureNamesOf(sections);
  const rows = q.participants.all(row.id);
  const breaks = breaksOf(row);
  const details = rows.map((p) => participantDetail(p, sections, breaks));

  // Self-describing index of the manual so consumers (and the CSV builder)
  // can lay out uniform per-section / per-checkpoint columns without parsing
  // the template themselves.
  const averages = sectionAverages(sections, details);
  const sectionIndex = sections.map((sec, i) => ({
    index: i,
    number: i + 1,
    title: sec.title || `Section ${i + 1}`,
    step_count: (sec.steps || []).length,
    // Optional / wrap-up sections are excluded from sections_completed and progress_pct.
    optional: isOptionalSection(sec),
    // Time allocated (minutes) and the average time of those who completed it
    // (seconds, breaks excluded); `final` once every participant has moved on.
    minutes: sec.minutes || null,
    avg_seconds: averages[i].avg_seconds,
    completed_count: averages[i].completed_count,
    avg_final: averages[i].final,
  }));
  const checkpointIndex = [];
  sections.forEach((sec, si) => {
    (sec.steps || []).forEach((step, sti) => {
      if (!stepHasCheckpoint(step)) return;
      checkpointIndex.push({
        key: `${si}.${sti}`,
        section_number: si + 1,
        step_number: sti + 1,
        section_title: sec.title || `Section ${si + 1}`,
        step_title: step.title || `Step ${sti + 1}`,
        prompt: step.checkpoint.prompt || 'Enter the value to continue',
        mode: checkpointMode(step),
        capture: step.checkpoint.capture || null,
      });
    });
  });

  const participants = rows.map((p, pi) => {
    const d = details[pi];
    return {
      number: d.seat_number,
      first_name: p.first_name,
      last_name: p.last_name,
      name: d.name,
      // One key per captured variable (empty string until the seat gets there),
      // so every row has the same columns.
      captured: Object.fromEntries(captureNames.map((n) => [n, d.captured[n] ?? ''])),
      current_section: d.current_section + 1,
      furthest_section: d.furthest_section + 1,
      sections_completed: d.completed_sections,
      counting_sections: d.counting_sections,
      total_sections: sections.length,
      progress_pct: d.progress_pct,
      checkpoints_cleared: d.completed_checkpoints.length,
      hints_taken: d.hints.length,
      solutions_revealed: d.solutions.length,
      wrong_attempts: d.wrong_attempts,
      complete: d.complete,
      completed_at: d.completed_at,
      finished: d.finished,
      finished_at: p.finished_at,
      total_seconds: d.total_seconds,
      joined_at: p.joined_at,
      last_seen_at: p.last_seen_at,
      // Names corrected by an instructor: [{ from, to, by, at }].
      name_changes: d.name_changes,
      // Time spent per section, in manual order (seconds; the open visit of an
      // in-progress seat is included up to export time).
      section_seconds: d.section_seconds,
      section_times: d.section_times.map((t) => ({
        number: t.index + 1,
        title: t.title,
        seconds: t.seconds,
        cleared: t.cleared,
        done: t.done,
        optional: t.optional,
      })),
      // Every checkpoint in the manual with what this seat typed: the accepted
      // answer (as typed) and each incorrect attempt with its timestamp.
      checkpoints: d.checkpoints.map((c) => ({
        key: c.key,
        section_number: c.section_index + 1,
        step_number: c.step_index + 1,
        step_title: c.step_title,
        mode: c.mode,
        capture: c.capture,
        cleared: c.cleared,
        cleared_at: c.cleared_at,
        accepted_answer: c.accepted_answer,
        attempt_count: c.attempt_count,
        wrong_attempts: c.wrong_attempts.map((a) => ({ answer: a.answer, at: a.at })),
      })),
      hints_opened: d.hints.map((h) => ({
        section_number: h.section_index + 1,
        step_number: h.step_index + 1,
        step_title: h.step_title,
        hint_index: h.hint_index + 1,
        label: h.label,
      })),
      solutions_revealed_list: d.solutions.map((x) => ({
        section_number: x.section_index + 1,
        step_number: x.step_index + 1,
        step_title: x.step_title,
      })),
    };
  });

  // Flat chronological attempt log across the whole class — one row per
  // submission — for spreadsheet analysis ("which checkpoint tripped people up").
  const attempts = [];
  for (const pr of participants) {
    for (const c of pr.checkpoints) {
      for (const a of c.wrong_attempts) {
        attempts.push({
          at: a.at,
          number: pr.number,
          name: pr.name,
          checkpoint: c.key,
          section_number: c.section_number,
          step_number: c.step_number,
          step_title: c.step_title,
          answer: a.answer,
          correct: false,
        });
      }
      if (c.cleared && c.cleared_at) {
        attempts.push({
          at: c.cleared_at,
          number: pr.number,
          name: pr.name,
          checkpoint: c.key,
          section_number: c.section_number,
          step_number: c.step_number,
          step_title: c.step_title,
          answer: c.accepted_answer,
          correct: true,
        });
      }
    }
  }
  attempts.sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.number - b.number);

  res.json({
    exported_at: nowIso(),
    session: {
      id: row.id,
      title: row.title,
      room_code: row.room_code,
      template_title: row.template_title,
      template_version: row.template_version,
      status: sessionStatus(row),
      break_total_seconds: totalBreakSeconds(breaks),
      section_count: sections.length,
      capture_names: captureNames,
      created_at: row.created_at,
      expires_at: row.expires_at,
      ended_at: row.ended_at,
    },
    sections: sectionIndex,
    checkpoints: checkpointIndex,
    participants,
    attempts,
  });
});

/**
 * Export document for an EXAM session: the question index (with expected
 * answers), one record per participant (score, every response with its
 * automatic verdict and manual mark), and a chronological log of every
 * answer change across the class.
 */
function examExport(row) {
  const content = contentOf(row);
  const rows = q.participants.all(row.id);
  const breaks = breaksOf(row);
  const variables = variablesOf(row);
  const graded = rows.map((p) => gradeParticipant(p, content, variables));
  const views = rows.map((p, i) => examParticipantView(p, content, breaks, variables, graded[i]));
  const averages = sectionAverages(content, views);
  const sectionIndex = content.map((sec, i) => ({
    index: i,
    number: i + 1,
    title: sec.title || `Section ${i + 1}`,
    question_count: sectionItems(sec).filter(isQuestion).length,
    // Optional sections are left out of progress; their time is counted.
    optional: !isSubmitSection(sec) && isOptionalSection(sec),
    minutes: sec.minutes || null,
    avg_seconds: averages[i].avg_seconds,
    completed_count: averages[i].completed_count,
    avg_final: averages[i].final,
  }));
  const questions = listQuestions(content).map(({ key, si, qi, number, q: qq }) => ({
    key,
    number,
    section_number: si + 1,
    question_number: qi + 1,
    section_title: content[si]?.title || `Section ${si + 1}`,
    type: qq.type,
    prompt: qq.prompt,
    options: qq.options,
    points: qq.points,
    expected: describeExpected(qq),
  }));
  const participants = rows.map((p, pi) => {
    const v = views[pi];
    return {
      number: v.seat_number,
      first_name: p.first_name,
      last_name: p.last_name,
      name: v.name,
      submitted: v.submitted,
      submitted_at: v.submitted_at,
      auto_submitted: v.auto_submitted,
      answered: v.answered,
      question_count: v.question_count,
      score: v.score,
      max_score: v.max_score,
      score_pct: v.score_pct,
      pending_count: v.pending_count,
      fully_graded: v.fully_graded,
      total_seconds: v.total_seconds,
      furthest_section: v.furthest_section + 1,
      // Seconds per section in exam order (breaks excluded).
      section_seconds: v.section_seconds,
      name_changes: v.name_changes,
      joined_at: p.joined_at,
      last_seen_at: p.last_seen_at,
      responses: graded[pi].map((g) => ({
        key: g.key,
        number: g.number,
        response: g.response,
        answered: g.answered,
        auto: g.auto,
        override: g.override,
        correct: g.correct,
        partial: g.partial,
        pending: g.pending,
        points_awarded: g.points_awarded,
        comment: g.comment,
        marked_by: g.marked_by,
        marked_at: g.marked_at,
      })),
    };
  });
  const answerLog = sessionAnswerLog(row.id);
  return {
    exported_at: nowIso(),
    session: {
      id: row.id,
      kind: 'exam',
      title: row.title,
      room_code: row.room_code,
      template_title: row.template_title,
      template_version: row.template_version,
      status: sessionStatus(row),
      break_total_seconds: totalBreakSeconds(breaks),
      section_count: content.length,
      question_count: questions.length,
      total_points: totalPoints(content),
      created_at: row.created_at,
      expires_at: row.expires_at,
      ended_at: row.ended_at,
    },
    sections: sectionIndex,
    questions,
    participants,
    answer_log: answerLog,
  };
}

/* -------------------------------------------------------------------------- */
/*  Reports across classes (1.22.0)                                            */
/* -------------------------------------------------------------------------- */

const reportQ = {
  sessions: db.prepare(
    "SELECT * FROM sessions WHERE template_id = ? AND COALESCE(kind, 'lab') = ? ORDER BY created_at, id",
  ),
};

const avg = (xs) => (xs.length ? Math.round(xs.reduce((n, x) => n + x, 0) / xs.length) : null);
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * One report over every class run from a LAB template: where people get
 * stuck (checkpoint attempts, wrong answers, instructor unlocks), how long
 * each section takes, and hint / solution use. Aggregates only: no names or
 * answers. Each session is read against its own copy of the manual and
 * matched to the template by stable section / step ids (1.20.0), so classes
 * that ran different versions line up; ids the current template no longer
 * has are listed at the end as `removed`.
 */
export function labTemplateReport(template) {
  const current = jsonArray(template.content);
  const sessionsOut = [];
  const sections = new Map(); // section id -> aggregate
  const checkpoints = new Map(); // step id -> aggregate
  const help = new Map(); // step id -> { hints, solutions }
  const totals = { sessions: 0, participants: 0, completed: 0, completed_seconds: [] };

  const sectionAgg = (id, title, order) => {
    if (!sections.has(id)) {
      sections.set(id, { id, title, order, reached: 0, seconds: [], minutes: null });
    }
    return sections.get(id);
  };
  const stepAgg = (map, id, init) => {
    if (!map.has(id)) map.set(id, init());
    return map.get(id);
  };
  // Template order first; ids only older versions had keep their own order after.
  const order = new Map();
  current.forEach((sec, si) => {
    order.set(sec.id, [si, -1]);
    (sec.steps || []).forEach((st, sti) => order.set(st.id, [si, sti]));
  });
  const orderOf = (id, fallback) => order.get(id) || [10_000 + fallback[0], fallback[1]];

  for (const row of reportQ.sessions.all(template.id, 'lab')) {
    const content = contentOf(row);
    const breaks = breaksOf(row);
    const people = q.participants.all(row.id).map((p) => participantDetail(p, content, breaks));
    const completed = people.filter((p) => p.complete);
    totals.sessions += 1;
    totals.participants += people.length;
    totals.completed += completed.length;
    totals.completed_seconds.push(...completed.map((p) => p.total_seconds));
    sessionsOut.push({
      id: row.id,
      title: row.title,
      template_version: row.template_version,
      status: sessionStatus(row),
      created_at: row.created_at,
      participants: people.length,
      completed: completed.length,
    });

    content.forEach((sec, si) => {
      const sid = sec.id || `index:${si}`;
      const agg = sectionAgg(sid, sec.title || `Section ${si + 1}`, orderOf(sid, [si, -1]));
      if (sec.minutes) agg.minutes = sec.minutes;
      for (const p of people) {
        const secs = p.section_seconds[si] || 0;
        if (secs > 0 || p.furthest_section >= si) agg.reached += 1;
        if (secs > 0) agg.seconds.push(secs);
      }
    });

    const stepId = (si, sti) => content[si]?.steps?.[sti]?.id || `index:${si}.${sti}`;
    for (const p of people) {
      for (const c of p.checkpoints) {
        const id = stepId(c.section_index, c.step_index);
        const agg = stepAgg(checkpoints, id, () => ({
          id,
          section_title: c.section_title,
          step_title: c.step_title,
          prompt: c.prompt,
          mode: c.mode,
          order: orderOf(id, [c.section_index, c.step_index]),
          reached: 0,
          cleared: 0,
          unlocked_by_instructor: 0,
          attempts: 0,
          wrong: 0,
          with_wrong: 0,
          stuck: 0,
        }));
        const reached = c.cleared || c.can_unlock || c.attempt_count > 0;
        if (!reached) continue;
        agg.reached += 1;
        if (c.cleared) agg.cleared += 1;
        if (c.cleared_by) agg.unlocked_by_instructor += 1;
        agg.attempts += c.attempt_count;
        agg.wrong += c.wrong_attempts.length;
        if (c.wrong_attempts.length) agg.with_wrong += 1;
        if (!c.cleared) agg.stuck += 1;
      }
      for (const h of p.hints) {
        const id = stepId(h.section_index, h.step_index);
        stepAgg(help, id, () => ({
          hints: 0,
          solutions: 0,
          title: h.step_title,
          section_title: h.section_title,
          order: orderOf(id, [h.section_index, h.step_index]),
        })).hints += 1;
      }
      for (const s of p.solutions) {
        const id = stepId(s.section_index, s.step_index);
        stepAgg(help, id, () => ({
          hints: 0,
          solutions: 0,
          title: s.step_title,
          section_title: s.section_title,
          order: orderOf(id, [s.section_index, s.step_index]),
        })).solutions += 1;
      }
    }
  }

  const byOrder = (a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1];
  const currentIds = new Set(order.keys());
  // Titles from the template as it is now, where the id still exists.
  const currentTitle = new Map();
  current.forEach((sec) => {
    currentTitle.set(sec.id, sec.title);
    (sec.steps || []).forEach((st) => currentTitle.set(st.id, st.title));
  });
  const finish = (x) => {
    const { order: _order, ...rest } = x;
    return { ...rest, removed: !currentIds.has(x.id) };
  };

  return {
    template: {
      id: template.id,
      title: template.title,
      kind: template.kind,
      version: template.version,
    },
    totals: {
      sessions: totals.sessions,
      participants: totals.participants,
      completed: totals.completed,
      completion_rate: totals.participants ? totals.completed / totals.participants : null,
      median_completed_seconds: median(totals.completed_seconds),
    },
    sessions: sessionsOut,
    sections: [...sections.values()].sort(byOrder).map((s) =>
      finish({
        ...s,
        title: currentTitle.get(s.id) || s.title,
        avg_seconds: avg(s.seconds),
        median_seconds: median(s.seconds),
        seconds: undefined,
      }),
    ),
    checkpoints: [...checkpoints.values()].sort(byOrder).map((c) =>
      finish({
        ...c,
        step_title: currentTitle.get(c.id) || c.step_title,
        avg_attempts: c.reached ? Math.round((c.attempts / c.reached) * 10) / 10 : null,
      }),
    ),
    help: [...help.entries()]
      .map(([id, h]) => ({ id, ...h }))
      .sort(byOrder)
      .map((h) => finish({ ...h, title: currentTitle.get(h.id) || h.title })),
  };
}

export default router;
