/**
 * Thin fetch wrapper around the vLabs REST API.
 *
 * The instructor token is persisted to sessionStorage so a portal refresh
 * doesn't force a re-login. The participant token is persisted to localStorage
 * so a participant who accidentally closes their browser can return and resume
 * their session and progress. Only the access token is stored — never any lab
 * content — and the server still gates every request against the live session,
 * so the stored token is worthless the moment the session ends or expires.
 */

const INSTRUCTOR_KEY = 'vlabs.instructor.token';
const PARTICIPANT_KEY = 'vlabs.participant.session';
const RESUME_KEYS = 'vlabs.resume';

export class ApiError extends Error {
  constructor(message, status, code, details, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    // The whole error body, for errors that carry more (e.g. `overlap` on a
    // 409 LOW_ID_OVERLAP).
    this.data = data;
  }
}

async function request(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Network error — is the server reachable?', 0);
  }

  if (res.status === 204) return null;

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    throw new ApiError(
      (data && data.error) || `Request failed (${res.status})`,
      res.status,
      data && data.code,
      data && data.details,
      data,
    );
  }
  return data;
}

/* ------------------------------ Instructor ------------------------------ */

export const instructorToken = {
  get: () => sessionStorage.getItem(INSTRUCTOR_KEY),
  set: (t) => sessionStorage.setItem(INSTRUCTOR_KEY, t),
  clear: () => sessionStorage.removeItem(INSTRUCTOR_KEY),
};

/**
 * Persisted participant session (token + display metadata) enabling resume
 * after an accidental browser close. Stored in localStorage so it survives a
 * full browser restart; cleared automatically when the session ends.
 */
export const participantSession = {
  get() {
    try {
      const raw = localStorage.getItem(PARTICIPANT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  set(session) {
    try {
      localStorage.setItem(PARTICIPANT_KEY, JSON.stringify(session));
    } catch {
      /* storage may be unavailable (private mode / quota); resume just won't work */
    }
  },
  clear() {
    try {
      localStorage.removeItem(PARTICIPANT_KEY);
    } catch {
      /* ignore */
    }
  },
};

/**
 * Exam seats are bound to the device that joined them: the server hands out a
 * resume key per seat, kept here per room code + name (a shared iPad may hold
 * several students' seats) and NOT cleared on Exit, so a participant who exits
 * can come back on the same device. Without it a rejoin by name is refused
 * until the instructor releases the seat.
 */
const seatId = (roomCode, first, last) =>
  `${roomCode}:${`${first} ${last}`.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()}`;

export const resumeKeys = {
  get(roomCode, first, last) {
    try {
      return (
        JSON.parse(localStorage.getItem(RESUME_KEYS) || '{}')[seatId(roomCode, first, last)] || ''
      );
    } catch {
      return '';
    }
  },
  set(roomCode, first, last, key) {
    try {
      const all = JSON.parse(localStorage.getItem(RESUME_KEYS) || '{}');
      delete all[seatId(roomCode, first, last)]; // re-insert as newest
      all[seatId(roomCode, first, last)] = key;
      // Keep the map small: room codes are recycled, old entries are useless.
      const entries = Object.entries(all).slice(-50);
      localStorage.setItem(RESUME_KEYS, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* storage unavailable: the seat can still be released by the instructor */
    }
  },
  /**
   * The instructor corrected the name of this device's seat: keep its key
   * under the new name, so rejoining with it on this device still resumes.
   */
  rename(roomCode, from, to) {
    try {
      const old = this.get(roomCode, from.first_name, from.last_name);
      if (old) this.set(roomCode, to.first_name, to.last_name, old);
    } catch {
      /* the instructor can still release the seat */
    }
  },
};

/**
 * Milliseconds to add to Date.now() to get the server's clock, from a response
 * carrying `server_time`. Keeps countdowns right on devices whose clock is off.
 */
export function clockOffset(serverTime) {
  const t = Date.parse(serverTime || '');
  return Number.isNaN(t) ? 0 : t - Date.now();
}

export const api = {
  login: (username, password) =>
    request('/auth/login', { method: 'POST', body: { username, password } }),
  me: (token) => request('/auth/me', { token }),
  changePassword: (token, currentPassword, newPassword) =>
    request('/auth/password', {
      method: 'PUT',
      body: { current_password: currentPassword, new_password: newPassword },
      token,
    }),

  /* ---------------------------- Instructor accounts ------------------------ */

  listInstructors: (token) => request('/auth/instructors', { token }),
  /** Create an instructor (admin only; Admin → Add an instructor). */
  createInstructor: (token, { username, password }) =>
    request('/auth/instructors', {
      method: 'POST',
      body: { username, password: password || undefined },
      token,
    }),
  resetInstructorPassword: (token, id) =>
    request(`/auth/instructors/${id}/reset-password`, { method: 'POST', token }),
  removeInstructor: (token, id) => request(`/auth/instructors/${id}`, { method: 'DELETE', token }),

  listTemplates: (token, { includeArchived = false } = {}) =>
    request(`/templates${includeArchived ? '?include_archived=1' : ''}`, { token }),
  getTemplate: (token, id) => request(`/templates/${id}`, { token }),
  /** Change history, newest first: what each entry changed, no snapshots. */
  getTemplateAudit: (token, id) => request(`/templates/${id}/audit`, { token }),
  /** Every class run from a lab template, aggregated (1.22.0). */
  templateReport: (token, id) => request(`/templates/${id}/report`, { token }),
  /** One history entry with its full snapshot (revert). */
  getTemplateVersion: (token, id, entryId) =>
    request(`/templates/${id}/audit/${entryId}`, { token }),
  createTemplate: (token, payload) =>
    request('/templates', { method: 'POST', body: payload, token }),
  updateTemplate: (token, id, payload) =>
    request(`/templates/${id}`, { method: 'PUT', body: payload, token }),
  /** Archive (default) or permanently delete a template. */
  deleteTemplate: (token, id, { permanent = false } = {}) =>
    request(`/templates/${id}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE', token }),
  restoreTemplate: (token, id) => request(`/templates/${id}/restore`, { method: 'POST', token }),
  duplicateTemplate: (token, id, title) =>
    request(`/templates/${id}/duplicate`, { method: 'POST', body: title ? { title } : {}, token }),

  /** This instructor's sessions; { all: true } adds everyone else's (read-only for them). */
  listSessions: (token, { all = false } = {}) =>
    request(`/sessions${all ? '?scope=all' : ''}`, { token }),
  getSession: (token, id) => request(`/sessions/${id}`, { token }),
  createSession: (token, payload) => request('/sessions', { method: 'POST', body: payload, token }),
  /** Owner only: forget a session's failed joins and lift the lockouts they caused. */
  resetJoinLimits: (token, id) =>
    request(`/sessions/${id}/reset-join-limits`, { method: 'POST', token }),
  terminateSession: (token, id) => request(`/sessions/${id}/terminate`, { method: 'POST', token }),
  extendSession: (token, id, minutes) =>
    request(`/sessions/${id}/extend`, { method: 'POST', body: { minutes }, token }),
  /** `allowPositional`: push even when most ids would not match (409 LOW_ID_OVERLAP). */
  pushTemplate: (token, id, { allowPositional = false } = {}) =>
    request(`/sessions/${id}/push-template`, {
      method: 'POST',
      token,
      body: allowPositional ? { allow_positional: true } : undefined,
    }),
  deleteSession: (token, id) => request(`/sessions/${id}`, { method: 'DELETE', token }),
  exportSession: (token, id) => request(`/sessions/${id}/export`, { token }),
  getParticipant: (token, sessionId, participantId) =>
    request(`/sessions/${sessionId}/participants/${participantId}`, { token }),
  /** Exams: mark a response by hand. body: { correct } | { points } | { comment } (null clears). */
  markResponse: (token, sessionId, participantId, key, body) =>
    request(`/sessions/${sessionId}/participants/${participantId}/marks/${key}`, {
      method: 'PUT',
      body,
      token,
    }),
  /** Exam sessions: every participant's response to one question. */
  questionResponses: (token, sessionId, key) =>
    request(`/sessions/${sessionId}/questions/${key}`, { token }),
  /** Monitor: one section's timings, seats and per-step / per-question detail. */
  getSection: (token, sessionId, index) =>
    request(`/sessions/${sessionId}/sections/${index}`, { token }),
  /** Where participants can reach this vLabs right now (follows the Pi across networks). */
  serverAddresses: (token) => request('/server/addresses', { token }),
  /** { synced: true | false | null, source, checked_at, server_time } */
  serverClock: (token) => request('/server/clock', { token }),
  /**
   * Start (on: true) or end (on: false) a class-wide break. `message` is shown
   * to participants; on: true during a running break changes it.
   */
  setBreak: (token, id, on, message) =>
    request(`/sessions/${id}/break`, {
      method: 'POST',
      body: message === undefined ? { on } : { on, message },
      token,
    }),
  /** Labs: the instructor has dealt with a participant's "Call instructor" request. */
  answerHelp: (token, sessionId, participantId) =>
    request(`/sessions/${sessionId}/participants/${participantId}/help`, {
      method: 'DELETE',
      token,
    }),
  removeParticipant: (token, sessionId, participantId) =>
    request(`/sessions/${sessionId}/participants/${participantId}`, { method: 'DELETE', token }),
  /** Labs: clear a checkpoint for a stuck participant (value: a pattern answer it saves). */
  unlockCheckpoint: (token, sessionId, participantId, key, value) =>
    request(`/sessions/${sessionId}/participants/${participantId}/checkpoints/${key}/unlock`, {
      method: 'POST',
      body: value == null ? {} : { value },
      token,
    }),
  /** Exams: let the seat be resumed on another device (signs out the current one). */
  releaseSeat: (token, sessionId, participantId) =>
    request(`/sessions/${sessionId}/participants/${participantId}/release`, {
      method: 'POST',
      token,
    }),
  /** Labs and exams: give the participant another seat number (and so that seat's values). */
  /** Owner only: correct a participant's name ({ first_name, last_name }); 409 NAME_IN_USE on a clash. */
  renameParticipant: (token, sessionId, participantId, names) =>
    request(`/sessions/${sessionId}/participants/${participantId}/name`, {
      method: 'PUT',
      body: names,
      token,
    }),
  changeSeat: (token, sessionId, participantId, seatNumber) =>
    request(`/sessions/${sessionId}/participants/${participantId}/seat`, {
      method: 'PUT',
      body: { seat_number: seatNumber },
      token,
    }),
  /** Exams: undo a submission. */
  reopenExam: (token, sessionId, participantId) =>
    request(`/sessions/${sessionId}/participants/${participantId}/reopen`, {
      method: 'POST',
      token,
    }),

  /* -------------------------------- Images ------------------------------ */

  listImages: (token) => request('/images', { token }),
  /** Upload a File/Blob as the raw body; the server sniffs the real type. */
  uploadImage: async (token, file, { name, replace = false } = {}) => {
    const qs = new URLSearchParams({ name: name || file.name });
    if (replace) qs.set('replace', '1');
    let res;
    try {
      res = await fetch(`/api/images?${qs}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: file,
      });
    } catch {
      throw new ApiError('Network error — is the server reachable?', 0);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new ApiError(
        (data && data.error) || `Upload failed (${res.status})`,
        res.status,
        data && data.code,
      );
      err.existing = data && data.existing;
      throw err;
    }
    return data;
  },
  imageReferences: (token, id) => request(`/images/${id}/references`, { token }),
  deleteImage: (token, id) => request(`/images/${id}`, { method: 'DELETE', token }),

  /* ------------------------------ Participant --------------------------- */

  join: async (roomCode, firstName, lastName) => {
    const res = await request('/participant/join', {
      method: 'POST',
      body: {
        room_code: roomCode,
        first_name: firstName,
        last_name: lastName,
        resume_key: resumeKeys.get(roomCode, firstName, lastName) || undefined,
      },
    });
    if (res?.resume_key) resumeKeys.set(roomCode, firstName, lastName, res.resume_key);
    return res;
  },
  content: (token) => request('/participant/content', { token }),
  submitCheckpoint: (token, sectionIndex, stepIndex, answer) =>
    request('/participant/checkpoint', {
      method: 'POST',
      body: { section_index: sectionIndex, step_index: stepIndex, answer },
      token,
    }),
  reportProgress: (token, sectionIndex) =>
    request('/participant/progress', {
      method: 'POST',
      body: { section_index: sectionIndex },
      token,
    }),
  recordHint: (token, sectionIndex, stepIndex, hintIndex) =>
    request('/participant/hint', {
      method: 'POST',
      body: { section_index: sectionIndex, step_index: stepIndex, hint_index: hintIndex },
      token,
    }),
  revealSolution: (token, sectionIndex, stepIndex) =>
    request('/participant/solution', {
      method: 'POST',
      body: { section_index: sectionIndex, step_index: stepIndex },
      token,
    }),
  finish: (token) => request('/participant/finish', { method: 'POST', token }),
  status: (token) => request('/participant/status', { token }),
  /** Labs: "Call instructor" (on: true) or cancel it (on: false). */
  requestHelp: (token, on) => request('/participant/help', { method: 'POST', body: { on }, token }),

  /* ------------------------------ Exam (participant) --------------------- */

  exam: (token) => request('/participant/exam', { token }),
  /** `stamp`: { seq, client_at, device } — the server ignores a save older than the stored one. */
  saveAnswer: (token, key, value, stamp = {}) =>
    request('/participant/exam/answer', {
      method: 'PUT',
      body: { key, value, ...stamp },
      token,
    }),
  submitExam: (token) => request('/participant/exam/submit', { method: 'POST', token }),
  /** Exams: the section being viewed (time per section, furthest section). */
  examProgress: (token, sectionIndex) =>
    request('/participant/exam/progress', {
      method: 'POST',
      body: { section_index: sectionIndex },
      token,
    }),
  /**
   * Fire-and-forget save that survives the page closing (fetch keepalive):
   * used to flush a typed answer still waiting for its debounce on pagehide.
   */
  saveAnswerOnExit: (token, key, value, stamp = {}) => {
    try {
      fetch('/api/participant/exam/answer', {
        method: 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ key, value, ...stamp }),
      }).catch(() => {});
    } catch {
      /* best effort */
    }
  },
};

/**
 * Copy text to the clipboard with a fallback for non-secure contexts (e.g. a
 * LAN deployment over plain HTTP, where navigator.clipboard is unavailable).
 */
export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
