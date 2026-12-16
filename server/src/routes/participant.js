import { Router } from 'express';
import crypto from 'node:crypto';
import db from '../db/index.js';
import { requireParticipant, participantAccess } from '../middleware/auth.js';
import { checkpointLimiter, contentLimiter, actionLimiter } from '../middleware/rateLimit.js';
import {
  attemptsLeft,
  joinFloodLimiter,
  joinRoomLimiter,
  joinScanLimiter,
  trackJoinFailures,
} from '../middleware/joinLimits.js';
import { httpError } from '../middleware/errorHandler.js';
import { signParticipantToken } from '../lib/tokens.js';
import { nowIso, parseUtc } from '../lib/time.js';
import { log } from '../lib/logger.js';
import { openStream } from '../lib/liveEvents.js';
import { imageUrlMap } from '../lib/images.js';
import { nextSeatNumber } from '../lib/seatSource.js';
import { labProgress } from '../lib/labProgress.js';
import { cleanName, nameKey as nameKeyOf, nameProblem } from '../lib/names.js';
import { isOptionalSection } from '../../../shared/lab-progress.js';
import { breaksOf, currentBreak, closeOpenVisit } from '../lib/sectionTiming.js';
import { labCompletion, logLabCompletion } from '../lib/sessionLifecycle.js';
import { updateParticipant } from '../lib/participantUpdate.js';
import { jsonArray, jsonObject } from '../lib/json.js';
import { noStore, touchSeat } from '../lib/seatRequest.js';
import { seatContext } from '../lib/seatContext.js';
import {
  matchCheckpoint,
  renderSection,
  isSectionCleared,
  computeUnlockedSection,
  computeSectionVisibleThrough,
  isStepReachable,
  checkpointKey,
  countSteps,
  injectVariables,
  stepHasCheckpoint,
} from '../../../shared/templating.js';

const router = Router();

const MAX_PARTICIPANTS = 100;

/** The class break as participants see it: whether one is on, and the instructor's message. */
function breakNotice(session) {
  const running = currentBreak(breaksOf(session));
  return {
    on_break: Boolean(running),
    // With the message, identifies what the participant dismissed: a new
    // break or an edited message shows the banner again.
    break_started_at: running ? running.start : null,
    break_message: running?.message || '',
  };
}

const q = {
  sessionByCode: db.prepare('SELECT * FROM sessions WHERE room_code = ? AND is_active = 1'),
  byName: db.prepare('SELECT * FROM participants WHERE session_id = ? AND name_key = ?'),
  byId: db.prepare('SELECT * FROM participants WHERE id = ?'),
  seatStats: db.prepare(
    'SELECT COALESCE(MAX(seat_number), 0) AS maxSeat, COUNT(*) AS count FROM participants WHERE session_id = ?',
  ),
  insert: db.prepare(
    `INSERT INTO participants
       (session_id, seat_number, first_name, last_name, name_key, section_entered_at, joined_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ),
  setResume: db.prepare('UPDATE participants SET resume_hash = ? WHERE id = ?'),
  setHelp: db.prepare(
    'UPDATE participants SET help_requested_at = ?, last_seen_at = ? WHERE id = ?',
  ),
};

/**
 * The manual a session renders from is the session's OWN snapshot (taken at
 * launch or when the instructor pushed a newer version) — never the live
 * template, so mid-class edits can't shift step indices under participants.
 */
function loadManual(session) {
  return { sections: jsonArray(session.content), variables: jsonArray(session.variables) };
}

/* Exam seats are bound to the device that joined via a random resume key. */
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const newResumeKey = () => crypto.randomBytes(18).toString('base64url');
function resumeKeyMatches(key, hash) {
  if (!key || !hash) return false;
  const a = Buffer.from(sha256(key), 'hex');
  const b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const parseIndex = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
};

const completedSetOf = (p) => new Set(jsonArray(p.completed_checkpoints));

/** Checkpoint attempt log entries kept per seat (newest last), so a guessing seat can't grow it unbounded. */
const MAX_LOG = 200;

/** The participant's full placeholder context: seat, names, formulas, captures. */
function contextFor(p, variables) {
  return seatContext(variables, p.seat_number, {
    firstName: p.first_name,
    lastName: p.last_name,
    captured: jsonObject(p.captured_values),
    images: imageUrlMap(),
  });
}

/** 400/403 unless (section, step) exists and is reachable for this seat. */
function requireReachableStep(sections, si, sti, completed) {
  if (Number.isNaN(si) || !sections[si]) throw httpError(400, 'Invalid section index');
  if (Number.isNaN(sti) || !sections[si].steps?.[sti]) throw httpError(400, 'Invalid step index');
  if (si > computeUnlockedSection(sections, completed)) throw httpError(403, 'Section is locked');
  if (!isStepReachable(sections, si, sti, completed)) throw httpError(403, 'Step is locked');
  return sections[si].steps[sti];
}

/* -------------------------------------------------------------------------- */
/*  Join (anonymous)                                                          */
/* -------------------------------------------------------------------------- */

// Assign the next seat number atomically inside a transaction so concurrent
// joins can never collide on a number. An exam linked to a lab session gives
// a matching name its lab seat (lib/seatSource.js).
//
// Resuming by name: lab seats resume on name alone (a documented trade-off —
// a lab seat holds nothing worth stealing). EXAM seats are bound to the device
// that took them by a resume key the client keeps in localStorage; rejoining
// that name without the key is refused until the instructor releases the
// seat (POST /sessions/:id/participants/:pid/release).
const registerParticipant = db.transaction((session, firstName, lastName, nameKey, resumeKey) => {
  const exam = session.kind === 'exam';
  const existing = q.byName.get(session.id, nameKey);
  if (existing) {
    let key = null;
    if (exam) {
      if (existing.resume_hash) {
        if (!resumeKeyMatches(resumeKey, existing.resume_hash)) {
          throw httpError(
            409,
            'This name is already taking the exam on another device. Ask your instructor to release your seat.',
            'SEAT_TAKEN',
          );
        }
        key = resumeKey;
      } else {
        key = newResumeKey();
        q.setResume.run(sha256(key), existing.id);
      }
    }
    touchSeat(existing.id);
    return { participant: q.byId.get(existing.id), resumed: true, resumeKey: key };
  }

  const { maxSeat, count } = q.seatStats.get(session.id);
  if (count >= MAX_PARTICIPANTS) {
    throw httpError(409, `This session is full (${MAX_PARTICIPANTS} participants max).`);
  }
  const seatNumber = nextSeatNumber(session, nameKey, maxSeat);
  const now = nowIso();
  const info = q.insert.run(session.id, seatNumber, firstName, lastName, nameKey, now, now, now);
  let key = null;
  if (exam) {
    key = newResumeKey();
    q.setResume.run(sha256(key), info.lastInsertRowid);
  }
  return { participant: q.byId.get(info.lastInsertRowid), resumed: false, resumeKey: key };
});

/**
 * POST /api/participant/join
 * Body: { room_code, first_name, last_name }
 *
 * Registers a participant by name and assigns the next ascending seat number
 * in join order (or, in an exam linked to a lab, their lab seat; at most 100
 * participants). Rejoining with the same name resumes the same seat
 * and progress, so a participant who closes their browser can come straight
 * back in. Returns a participant token plus lightweight session metadata —
 * never the manual body.
 */
function join(req, res) {
  const roomCode = String(req.body?.room_code || '').trim();
  const firstName = cleanName(req.body?.first_name);
  const lastName = cleanName(req.body?.last_name);
  if (!/^\d{6}$/.test(roomCode)) {
    throw httpError(400, 'Enter a valid 6-digit room code');
  }
  const problem = nameProblem(firstName, lastName);
  if (problem) throw httpError(400, problem);

  const session = q.sessionByCode.get(roomCode);
  // Live updates: app.js tells this session's monitors once the join succeeds.
  if (session) res.locals.liveSessionId = session.id;
  // Uniform error for "wrong code" vs "expired" to avoid leaking which codes
  // exist (anti-enumeration).
  if (!session || parseUtc(session.expires_at) < Date.now()) {
    throw httpError(401, 'Invalid or expired room code');
  }

  const nameKey = nameKeyOf(firstName, lastName);
  const resumeKeyIn =
    typeof req.body?.resume_key === 'string' ? req.body.resume_key.slice(0, 100) : '';
  let registered;
  try {
    registered = registerParticipant(session, firstName, lastName, nameKey, resumeKeyIn);
  } catch (err) {
    if (err.code === 'SEAT_TAKEN') {
      log.warn('participant.resume.refused', { session: session.id, ip: req.ip });
    }
    throw err;
  }
  const { participant, resumed, resumeKey } = registered;

  const sections = jsonArray(session.content);
  const token = signParticipantToken(participant, session);
  log.info(resumed ? 'participant.resumed' : 'participant.joined', {
    session: session.id,
    participant: participant.id,
    seat: participant.seat_number,
  });
  noStore(res);
  res.json({
    token,
    resumed,
    // Exam seats only: keep this on the device to resume the same seat later.
    resume_key: resumeKey,
    seat_number: participant.seat_number,
    first_name: participant.first_name,
    last_name: participant.last_name,
    session: {
      kind: session.kind || 'lab',
      title: session.title,
      expires_at: session.expires_at,
      section_count: sections.length,
      step_count: session.kind === 'exam' ? 0 : countSteps(sections),
      template_version: session.template_version,
    },
  });
}

router.post(
  '/join',
  trackJoinFailures,
  joinFloodLimiter,
  joinRoomLimiter,
  joinScanLimiter,
  (req, res) => {
    try {
      join(req, res);
    } catch (err) {
      // How many more failures this network may make (the join page warns).
      if (err.status >= 400 && err.status < 500) err.attemptsLeft = attemptsLeft(req);
      throw err;
    }
  },
);

/* -------------------------------------------------------------------------- */
/*  Everything below requires a live seat. Per-seat rate limiters are mounted */
/*  AFTER the guard so they can key on the verified participant id.           */
/* -------------------------------------------------------------------------- */
router.use(requireParticipant);

/**
 * GET /api/participant/events — live updates for labs and exams (1.22.0).
 * A Server-Sent Events stream: `change` whenever the session changes (a
 * break, a pushed version, the instructor answering a help call…), `end`
 * with the REST API's code (SESSION_ENDED, SEAT_REMOVED…) when the seat
 * loses access. The device then refetches through the normal endpoints.
 */
router.get('/events', contentLimiter, (req, res) => {
  const claims = req.participantClaims;
  openStream(req, res, {
    sessionId: req.session.id,
    channels: [`class:${req.session.id}`, `seat:${req.participant.id}`],
    key: `seat:${req.participant.id}`,
    check: () => {
      const access = participantAccess(claims);
      return access.error ? access : null;
    },
  });
});

/**
 * Everything below except /status and /events is LAB-only. Exam sessions are served by
 * routes/exam.js (mounted at /api/participant/exam, ahead of this router).
 */
router.use((req, res, next) => {
  if (req.path === '/status' || req.path === '/events' || (req.session.kind || 'lab') === 'lab') {
    return next();
  }
  res.status(409).json({ error: 'This session is an exam', code: 'WRONG_KIND' });
});

/**
 * GET /api/participant/content
 * Returns ONLY the sections this seat has unlocked, rendered for the seat.
 * Within the furthest section, steps reveal progressively up to the first
 * uncompleted checkpoint. Checkpoint answers are stripped. This progressive
 * delivery is the anti-scraping / IP-protection core: a seat can never pull
 * sections it has not legitimately reached.
 */
router.get('/content', contentLimiter, (req, res) => {
  const p = req.participant;
  const { sections, variables } = loadManual(req.session);
  const context = contextFor(p, variables);
  const completed = completedSetOf(p);
  const unlockedSection = computeUnlockedSection(sections, completed);

  touchSeat(p.id);

  const hintsTaken = new Set(jsonArray(p.hints_taken));
  const revealed = new Set(jsonArray(p.revealed_solutions));

  // Send sections 0..unlockedSection. Cleared sections send all steps; the
  // furthest (current) section reveals steps up to its first open checkpoint.
  const rendered = [];
  for (let s = 0; s <= unlockedSection && s < sections.length; s += 1) {
    const cleared = isSectionCleared(sections[s], s, completed);
    const stepLimit = cleared ? undefined : computeSectionVisibleThrough(sections[s], s, completed);
    const section = renderSection(sections[s], context, s, completed, stepLimit);
    section.cleared = cleared;

    // Augment each step with hint-taken state and step-level solution
    // metadata. A solution (if authored) can be revealed once every hint on
    // the step has been opened — vacuously true when the step has no hints —
    // and only ships to the browser once the participant reveals it.
    section.steps.forEach((step) => {
      const raw = sections[s].steps[step.index];
      step.hints = (step.hints || []).map((h, hi) => ({
        ...h,
        taken: hintsTaken.has(`${s}.${step.index}.${hi}`),
      }));
      if (raw.solution) {
        const allHintsTaken = step.hints.every((h) => h.taken);
        step.has_solution = true;
        step.solution_available = allHintsTaken;
        if (revealed.has(`${s}.${step.index}`)) {
          step.solution = injectVariables(String(raw.solution), context);
        }
      }
    });
    rendered.push(section);
  }

  // Progress for the bar and stepper — the same computation the instructor
  // monitor uses. Optional / wrap-up sections are flagged and not counted.
  const total = sections.length;
  const progress = labProgress(sections, p, completed);

  noStore(res);
  res.json({
    seat_number: p.seat_number,
    first_name: p.first_name,
    last_name: p.last_name,
    total_sections: total,
    unlocked_section: unlockedSection,
    current_section: Math.min(p.current_section, Math.max(total - 1, 0)),
    completed_sections: progress.completedCounting,
    counting_sections: progress.countingTotal,
    progress_pct: progress.progressPct,
    // Per section index: { optional, done } — titles of locked sections are
    // deliberately not included.
    section_flags: sections.map((_, i) => ({
      optional: progress.optional[i],
      done: progress.done[i],
    })),
    completed_checkpoints: [...completed],
    completed: progress.complete,
    finished: Boolean(p.finished_at),
    expires_at: req.session.expires_at,
    // Lets the client correct its countdown for device clock skew.
    server_time: nowIso(),
    ...breakNotice(req.session),
    help_requested_at: p.help_requested_at || null,
    template_version: req.session.template_version,
    sections: rendered,
  });
});

/**
 * POST /api/participant/checkpoint
 * Body: { section_index, step_index, answer }
 * Validates the entry server-side — against the seat-specific answer(s) for an
 * exact checkpoint, or against the authored mask for a pattern checkpoint —
 * and, on success, records completion (which may clear the section and unlock
 * the next). When the checkpoint captures a variable, the canonical value is
 * stored so later steps can reference it as {{ NAME }}.
 */
router.post('/checkpoint', checkpointLimiter, (req, res) => {
  const si = parseIndex(req.body?.section_index);
  const sti = parseIndex(req.body?.step_index);
  const answer = req.body?.answer;
  if (typeof answer !== 'string' || answer.length > 500) {
    throw httpError(400, 'Answer must be a short string');
  }

  const { sections, variables } = loadManual(req.session);
  const breaks = breaksOf(req.session);
  const key = checkpointKey(si, sti);
  const now = nowIso();
  let completed;
  let outcome; // 'already' | 'wrong' | 'cleared'
  // Read, check and record in one transaction (lib/participantUpdate.js).
  const { row: p } = updateParticipant(req.participant.id, (seat) => {
    completed = completedSetOf(seat);
    const step = requireReachableStep(sections, si, sti, completed);
    if (!stepHasCheckpoint(step)) throw httpError(400, 'This step has no checkpoint');
    // Already cleared? Idempotent success; don't log a duplicate attempt.
    if (completed.has(key)) {
      outcome = 'already';
      return null;
    }
    const { ok, value } = matchCheckpoint(step, contextFor(seat, variables), answer);
    // Attempt log for the instructor's per-participant view (what was typed,
    // right or wrong). Bounded length; the text is capped too.
    const entries = jsonArray(seat.checkpoint_log);
    entries.push({ k: key, a: answer.trim().slice(0, 200), ok: ok ? 1 : 0, at: now });
    const checkpoint_log = entries.slice(-MAX_LOG);
    if (!ok) {
      outcome = 'wrong';
      return { checkpoint_log, last_seen_at: now };
    }
    outcome = 'cleared';
    completed.add(key);
    const captured = jsonObject(seat.captured_values);
    if (step.checkpoint.capture && value !== null) captured[step.checkpoint.capture] = value;
    const patch = {
      completed_checkpoints: [...completed],
      captured_values: captured,
      checkpoint_log,
      last_seen_at: now,
    };
    // Clearing the last checkpoint completes the lab, in the same write.
    if (labProgress(sections, seat, completed, si).complete) {
      Object.assign(patch, labCompletion(seat, now, breaks));
    }
    return patch;
  });

  noStore(res);
  if (outcome === 'wrong') {
    log.debug('checkpoint.wrong', { participant: p.id, section: si, step: sti });
    return res.status(200).json({ correct: false });
  }
  const body = {
    correct: true,
    section_cleared: isSectionCleared(sections[si], si, completed),
    unlocked_section: computeUnlockedSection(sections, completed),
  };
  if (outcome === 'already') return res.json(body);
  log.info('checkpoint.cleared', {
    participant: p.id,
    session: req.session.id,
    section: si,
    step: sti,
  });
  if (p.completed_at === now) logLabCompletion(p);
  res.json({ ...body, completed: Boolean(p.completed_at) });
});

/**
 * POST /api/participant/progress
 * Body: { section_index }
 * Records the section a seat is actively viewing (drives instructor analytics:
 * time-on-section and section distribution).
 */
router.post('/progress', actionLimiter, (req, res) => {
  const si = parseIndex(req.body?.section_index);
  const { sections } = loadManual(req.session);
  if (Number.isNaN(si) || si >= sections.length) throw httpError(400, 'Invalid section index');
  const breaks = breaksOf(req.session);
  const now = nowIso();
  let moved = false;
  const { row: p } = updateParticipant(req.participant.id, (seat) => {
    const completed = completedSetOf(seat);
    if (si > computeUnlockedSection(sections, completed)) {
      throw httpError(403, 'Section is locked');
    }
    const patch = {};
    let next = seat;
    if (si !== seat.current_section) {
      // Close the visit to the section being left (time-per-section
      // analytics), then move. max_section is a monotonic high-water mark so
      // progress never drops when a participant navigates back to review an
      // earlier section. Once complete the clock is frozen — except in
      // optional sections, which are often opened only after completing the
      // lab and whose time the monitor must still show.
      const keepsCounting = !seat.completed_at || isOptionalSection(sections[seat.current_section]);
      Object.assign(patch, {
        section_times: keepsCounting
          ? closeOpenVisit(seat, now, breaks)
          : jsonObject(seat.section_times),
        current_section: si,
        max_section: Math.max(seat.max_section, si),
        section_entered_at: now,
        last_seen_at: now,
      });
      next = { ...seat, ...patch, section_times: JSON.stringify(patch.section_times) };
      moved = true;
    }
    // Reaching a checkpoint-free last counting section is what completes such a manual.
    if (labProgress(sections, next, completed).complete) {
      Object.assign(patch, labCompletion(next, now, breaks));
    }
    return Object.keys(patch).length ? patch : null;
  });
  if (!moved) touchSeat(p.id, now);
  if (p.completed_at === now) logLabCompletion(p);
  res.json({ current_section: si, completed: Boolean(p.completed_at) });
});

/**
 * POST /api/participant/hint
 * Body: { section_index, step_index, hint_index }
 * Records that a participant opened a hint (drives "hints taken" analytics and
 * gates the reveal-solution feature). The step must be reachable — the same
 * gate every other participant action applies.
 */
router.post('/hint', actionLimiter, (req, res) => {
  const si = parseIndex(req.body?.section_index);
  const sti = parseIndex(req.body?.step_index);
  const hi = parseIndex(req.body?.hint_index);
  const { sections } = loadManual(req.session);
  let size = 0;
  updateParticipant(req.participant.id, (seat) => {
    const step = requireReachableStep(sections, si, sti, completedSetOf(seat));
    if (Number.isNaN(hi) || !step.hints || hi >= step.hints.length) {
      throw httpError(400, 'Invalid hint');
    }
    const taken = new Set(jsonArray(seat.hints_taken));
    taken.add(`${si}.${sti}.${hi}`);
    size = taken.size;
    return { hints_taken: [...taken], last_seen_at: nowIso() };
  });
  res.json({ ok: true, hints_taken: size });
});

/**
 * POST /api/participant/solution
 * Body: { section_index, step_index }
 * Reveals a step's authored markdown solution — but ONLY once every hint on
 * that step has been opened (vacuously satisfied when the step has no hints).
 * Until then the solution never leaves the server.
 */
router.post('/solution', contentLimiter, (req, res) => {
  const si = parseIndex(req.body?.section_index);
  const sti = parseIndex(req.body?.step_index);
  const { sections, variables } = loadManual(req.session);
  let step;
  const { row: p } = updateParticipant(req.participant.id, (seat) => {
    step = requireReachableStep(sections, si, sti, completedSetOf(seat));
    if (!step.solution) throw httpError(404, 'No solution authored for this step');
    const taken = new Set(jsonArray(seat.hints_taken));
    const allTaken = (step.hints || []).every((_, hi) => taken.has(`${si}.${sti}.${hi}`));
    if (!allTaken) throw httpError(403, 'Open all hints before revealing the solution');
    const revealed = new Set(jsonArray(seat.revealed_solutions));
    revealed.add(`${si}.${sti}`);
    return { revealed_solutions: [...revealed], last_seen_at: nowIso() };
  });

  const context = contextFor(p, variables);
  const solution = injectVariables(String(step.solution), context);
  log.info('solution.revealed', {
    participant: p.id,
    session: req.session.id,
    section: si,
    step: sti,
  });
  noStore(res);
  res.json({ solution });
});

/**
 * POST /api/participant/finish
 * Marks the participant as finished (idempotent) — only once the lab is
 * complete (optional / wrap-up sections are not required). Powers the
 * completion screen and the instructor "finished" status.
 */
router.post('/finish', actionLimiter, (req, res) => {
  const { sections } = loadManual(req.session);
  const breaks = breaksOf(req.session);
  const now = nowIso();
  let wasFinished = false;
  const { row: p } = updateParticipant(req.participant.id, (seat) => {
    // Require genuine completion: every counting section cleared and reached.
    if (!labProgress(sections, seat, completedSetOf(seat)).complete) {
      throw httpError(400, 'Lab is not complete yet');
    }
    wasFinished = Boolean(seat.finished_at);
    return {
      ...labCompletion(seat, now, breaks),
      ...(wasFinished ? {} : { finished_at: now, last_seen_at: now }),
    };
  });
  if (p.completed_at === now) logLabCompletion(p);
  if (!wasFinished)
    log.info('participant.finished', { participant: p.id, session: req.session.id });
  res.json({ finished: true });
});

/**
 * POST /api/participant/help
 * Body: { on: true | false }. "Call instructor": puts the seat in the lab
 * monitor's help queue, or takes it out (the participant cancelled). Asking
 * again while a request is open keeps its original time, so the queue stays
 * first come, first served. The instructor clears it with
 * DELETE /api/sessions/:id/participants/:pid/help.
 */
router.post('/help', actionLimiter, (req, res) => {
  const on = req.body?.on;
  if (on !== true && on !== false) throw httpError(400, 'on must be true or false');
  const p = req.participant;
  const now = nowIso();
  const at = on ? p.help_requested_at || now : null;
  if (at !== (p.help_requested_at || null)) {
    q.setHelp.run(at, now, p.id);
    log.info(on ? 'participant.help.requested' : 'participant.help.cancelled', {
      participant: p.id,
      session: req.session.id,
    });
  } else {
    touchSeat(p.id, now);
  }
  noStore(res);
  res.json({ help_requested_at: at });
});

/**
 * GET /api/participant/status
 * Lightweight liveness poll. Doubles as the presence heartbeat (updates
 * last_seen_at) and lets the client keep the countdown fresh (instructor "+30"),
 * detect session-end and notice a pushed template version WITHOUT re-pulling
 * the whole rendered manual on every tick. requireParticipant already 403s a
 * terminated/expired session, so a 200 here means "still live".
 */
router.get('/status', contentLimiter, (req, res) => {
  const p = req.participant;
  const now = nowIso();
  touchSeat(p.id, now);
  noStore(res);
  res.json({
    session_active: true,
    kind: req.session.kind || 'lab',
    expires_at: req.session.expires_at,
    server_time: now,
    ...breakNotice(req.session),
    help_requested_at: p.help_requested_at || null,
    completed: Boolean(p.completed_at),
    finished: Boolean(p.finished_at),
    submitted: Boolean(p.submitted_at),
    template_version: req.session.template_version,
    // Labs: the instructor can unlock a checkpoint; a change reloads the manual.
    checkpoints_cleared: completedSetOf(p).size,
    // The instructor can change the seat (and so its values) mid-session…
    seat_number: p.seat_number,
    // …or correct the name (formulas using first_name / last_name change):
    // a change reloads the page.
    first_name: p.first_name,
    last_name: p.last_name,
  });
});

export default router;
