import { Router } from 'express';
import { requireParticipant } from '../middleware/auth.js';
import { actionLimiter, answerLimiter, contentLimiter } from '../middleware/rateLimit.js';
import { httpError } from '../middleware/errorHandler.js';
import { nowIso } from '../lib/time.js';
import { log } from '../lib/logger.js';
import { imageUrlMap } from '../lib/images.js';
import { seatExam } from '../lib/examSeat.js';
import { jsonArray, jsonObject } from '../lib/json.js';
import { visitedSections } from '../lib/labProgress.js';
import { noStore, touchSeat } from '../lib/seatRequest.js';
import { updateParticipant } from '../lib/participantUpdate.js';
import { flushAnswerHistory, loggedResponse, recordAnswerChange } from '../lib/answerHistory.js';
import { injectImages } from '../../../shared/templating.js';
import { breaksOf, currentBreak, closeOpenVisit } from '../lib/sectionTiming.js';
import {
  QUESTION_TYPES,
  listQuestions,
  publicQuestion,
  isAnswered,
  examUnlockedSection,
  isExamSectionComplete,
  listTasks,
  sectionLayout,
  isSubmitSection,
} from '../../../shared/exam-schema.js';

/**
 * Participant side of EXAM sessions, mounted at /api/participant/exam.
 *
 * Sections unlock like a lab's: a section opens once every question in the
 * sections before it has an answer and every checklist item is ticked —
 * unticking one locks what follows again — and locked sections are never sent
 * (nor can they be answered). Ticks are stored with the answers, under
 * "<section>.t<n>" keys. Participants may move freely back through what they
 * have unlocked. Correct answers and accepted-answer lists never leave the
 * server, and participants are never told whether a response was right.
 * Responses autosave (latest value per question on the seat; the history in
 * exam_answer_events is throttled, see lib/answerHistory.js). Time per section is tracked like a lab's (breaks
 * excluded). Once the exam is SUBMITTED nothing more is served: no questions,
 * no answers — the participant cannot go back and review.
 */
const router = Router();
router.use(requireParticipant);
router.use((req, res, next) => {
  if (req.session.kind === 'exam') return next();
  res.status(409).json({ error: 'This session is not an exam', code: 'WRONG_KIND' });
});

const contentOf = (session) => jsonArray(session.content);
const variablesOf = (session) => jsonArray(session.variables);
const unlockedFor = (content, p) =>
  examUnlockedSection(content, jsonObject(p.answers), p.max_section);

/**
 * GET /api/participant/exam
 * The unlocked sections (no correct answers) and this seat's saved responses
 * to them. After submission: only the confirmation, no questions or answers.
 */
router.get('/', contentLimiter, (req, res) => {
  const p = req.participant;
  // This seat's exam: {{ PLACEHOLDERS }} resolved as in a lab manual.
  const content = seatExam(contentOf(req.session), variablesOf(req.session), p);
  const questions = listQuestions(content);
  const now = nowIso();
  touchSeat(p.id, now);
  const all = jsonObject(p.answers);
  const base = {
    seat_number: p.seat_number,
    first_name: p.first_name,
    last_name: p.last_name,
    title: req.session.title,
    expires_at: req.session.expires_at,
    server_time: now,
    on_break: Boolean(currentBreak(breaksOf(req.session))),
    template_version: req.session.template_version,
    question_count: questions.length,
    total_sections: content.length,
    // -1 for sessions launched before exams had a submit section.
    submit_section: content.findIndex(isSubmitSection),
    submitted: Boolean(p.submitted_at),
    submitted_at: p.submitted_at,
  };
  noStore(res);

  if (p.submitted_at) {
    // No review after handing in: counts only.
    return res.json({
      ...base,
      answered_count: questions.filter(({ key }) => isAnswered(all[key])).length,
      unlocked_section: null,
      current_section: null,
      sections: [],
      answers: {},
    });
  }

  const unlocked = unlockedFor(content, p);
  const images = imageUrlMap();
  const numbers = new Map(questions.map(({ key, number }) => [key, number]));
  const sections = [];
  content.forEach((sec, si) => {
    if (si > unlocked) return;
    const submit = isSubmitSection(sec);
    const block = {
      index: si,
      type: submit ? 'submit' : 'part',
      title: sec.title,
      complete: isExamSectionComplete(content, si, all),
    };
    if (submit) {
      block.body = injectImages(sec.body || '', images);
      block.review = sec.review !== false;
    } else {
      // Questions without their answers; steps with their tick keys.
      block.items = sectionLayout(sec, si).map((at) => {
        const it = at.item;
        if (!('qi' in at)) {
          return {
            type: it.type,
            title: it.title || '',
            body: injectImages(it.body || '', images),
            ...(it.type === 'checklist'
              ? {
                  tasks: at.tasks.map((t) => ({
                    key: t.key,
                    text: injectImages(t.text, images),
                  })),
                }
              : {}),
          };
        }
        const pub = publicQuestion(it);
        return {
          ...pub,
          key: at.key,
          index: at.qi,
          number: numbers.get(at.key),
          prompt: injectImages(pub.prompt, images),
          ...(pub.options ? { options: pub.options.map((o) => injectImages(o, images)) } : {}),
        };
      });
    }
    sections.push(block);
  });
  const answers = {};
  for (const { key, si } of [...questions, ...listTasks(content)]) {
    if (si <= unlocked && key in all) answers[key] = all[key];
  }

  res.json({
    ...base,
    answered_count: questions.filter(({ key }) => isAnswered(all[key])).length,
    unlocked_section: unlocked,
    current_section: Math.min(p.current_section, unlocked),
    // Sections this seat has opened (a section with nothing to answer only
    // shows as done once it has been opened), as the monitor counts them.
    visited_sections: [...visitedSections(p)].sort((a, b) => a - b),
    sections,
    answers,
  });
});

/**
 * The order stamp a client sends with an autosave (all optional; older
 * clients send none): `seq` counts up per answer key on one device, `client_at`
 * is the device's time (ms), `device` a random id kept by the browser.
 */
function saveStamp(body) {
  const seq = Number(body?.seq);
  const at = Number(body?.client_at);
  const device = typeof body?.device === 'string' ? body.device.slice(0, 64) : '';
  if (!Number.isInteger(seq) || seq < 0 || !Number.isFinite(at) || !device) return null;
  return { seq, at, device };
}

/**
 * True when a save is older than the one already applied to its key: a lower
 * (or equal) sequence number from the same device, or an earlier client time
 * from another device (a queue replayed after the seat moved devices).
 */
function isStale(prev, next) {
  if (!prev) return false;
  if (prev.device === next.device) return next.seq <= prev.seq;
  return next.at < prev.at;
}

/**
 * PUT /api/participant/exam/answer
 * Body: { key: "section.question", value, seq?, client_at?, device? } — value
 * null clears the response. With the order stamp (see saveStamp), a save
 * older than the stored one is ignored (`ignored: true`): the client's offline
 * queue may replay saves after newer ones already reached the server.
 * Shapes: single → option index, multiple → array of indices, truefalse →
 * boolean, short / long → text. A checklist item ("section.tN") takes true
 * (ticked) or null / false (unticked). Refused for a locked section and once
 * the exam has been submitted. Returns the (possibly newly) unlocked section.
 */
router.put('/answer', answerLimiter, (req, res) => {
  const key = String(req.body?.key ?? '');
  const content = contentOf(req.session);
  const entry =
    listQuestions(content).find((x) => x.key === key) ||
    listTasks(content).find((x) => x.key === key);
  if (!entry) throw httpError(400, 'Unknown question');

  const raw = req.body?.value;
  let value = null;
  if (!entry.q) value = raw === true ? true : null;
  else if (raw !== null && raw !== undefined) {
    value = QUESTION_TYPES[entry.q.type].normaliseResponse(raw, entry.q);
  }

  const now = nowIso();
  const stamp = saveStamp(req.body);
  let answers;
  let changed = false;
  let ignored = false;
  // Read, check and save (answer, and its history row when due) in one transaction.
  const { row: p } = updateParticipant(req.participant.id, (seat) => {
    if (seat.submitted_at) {
      throw httpError(409, 'This exam has already been submitted', 'SUBMITTED');
    }
    if (entry.si > unlockedFor(content, seat)) throw httpError(403, 'Section is locked');
    answers = jsonObject(seat.answers);
    const meta = jsonObject(seat.answer_meta);
    if (stamp && isStale(meta[key], stamp)) {
      ignored = true;
      return null;
    }
    const before = JSON.stringify(answers[key] ?? null);
    if (isAnswered(value)) answers[key] = value;
    else delete answers[key];
    if (before === JSON.stringify(answers[key] ?? null)) return null;
    changed = true;
    // History: at most one row per key per 30 s; flushed on leaving the
    // section and on hand-in (lib/answerHistory.js).
    recordAnswerChange(seat.id, key, loggedResponse(entry, value), now);
    if (stamp) meta[key] = stamp;
    return { answers, ...(stamp ? { answer_meta: meta } : {}), last_seen_at: now };
  });
  const unlocked = examUnlockedSection(content, answers, p.max_section);
  noStore(res);
  if (!changed) {
    touchSeat(p.id, now);
    return res.json({
      ok: true,
      saved_at: now,
      unlocked_section: unlocked,
      ...(ignored ? { ignored: true } : {}),
    });
  }
  res.json({
    ok: true,
    saved_at: now,
    unlocked_section: unlocked,
    section_complete: isExamSectionComplete(content, entry.si, answers),
  });
});

/**
 * POST /api/participant/exam/progress
 * Body: { section_index } — the section being viewed. Drives time-per-section
 * (breaks excluded) and the furthest-section high-water mark, exactly like a
 * lab. Only unlocked sections; ignored after submission.
 */
router.post('/progress', actionLimiter, (req, res) => {
  const si = Number(req.body?.section_index);
  const content = contentOf(req.session);
  if (!Number.isInteger(si) || si < 0 || si >= content.length) {
    throw httpError(400, 'Invalid section index');
  }
  const breaks = breaksOf(req.session);
  const now = nowIso();
  let submitted = false;
  let moved = false;
  updateParticipant(req.participant.id, (seat) => {
    if (seat.submitted_at) {
      submitted = true;
      return null;
    }
    if (si > unlockedFor(content, seat)) throw httpError(403, 'Section is locked');
    if (si === seat.current_section) return null;
    moved = true;
    // Leaving a section: its answers' history catches up now.
    flushAnswerHistory(seat, content, now, { onlySection: seat.current_section });
    return {
      section_times: closeOpenVisit(seat, now, breaks),
      current_section: si,
      max_section: Math.max(seat.max_section, si),
      section_entered_at: now,
      last_seen_at: now,
    };
  });
  if (submitted) return res.json({ current_section: null, submitted: true });
  if (!moved) touchSeat(req.participant.id, now);
  res.json({ current_section: si });
});

/**
 * POST /api/participant/exam/submit
 * Hands the exam in (idempotent). Responses are locked and no longer served;
 * the participant is not shown a score. The section clock stops here.
 */
router.post('/submit', actionLimiter, (req, res) => {
  const breaks = breaksOf(req.session);
  const now = nowIso();
  const content = contentOf(req.session);
  const { row: p, changed } = updateParticipant(req.participant.id, (seat) => {
    if (seat.submitted_at) return null;
    // Handing in: every answer's last history row is the value handed in.
    flushAnswerHistory(seat, content, now);
    return {
      submitted_at: now,
      completed_at: seat.completed_at || now,
      finished_at: seat.finished_at || now,
      // Submitting stops the clock: the open visit is closed at the same moment.
      section_times: closeOpenVisit(seat, now, breaks),
      last_seen_at: now,
    };
  });
  if (changed) {
    const all = jsonObject(p.answers);
    const answered = listQuestions(content).filter(({ key }) => isAnswered(all[key])).length;
    log.info('exam.submitted', { participant: p.id, session: req.session.id, answered });
  }
  noStore(res);
  res.json({ submitted: true, submitted_at: p.submitted_at });
});

export default router;
