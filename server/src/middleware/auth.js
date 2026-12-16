import db from '../db/index.js';
import { verifyInstructorToken, verifyParticipantToken, bearer } from '../lib/tokens.js';
import { parseUtc } from '../lib/time.js';

const q = {
  instructor: db.prepare('SELECT id, username, token_version FROM instructors WHERE id = ?'),
  participant: db.prepare('SELECT * FROM participants WHERE id = ? AND session_id = ?'),
  session: db.prepare('SELECT * FROM sessions WHERE id = ?'),
};

/**
 * Why an instructor token is refused right now, or null. Shared by
 * requireInstructor and the live-update streams (which re-check it while
 * open, so a password change also ends an open monitor stream).
 */
export function instructorDenial(claims) {
  const instructor = q.instructor.get(Number(claims.sub));
  if (!instructor) return { status: 401, error: 'Instructor no longer exists' };
  // Password changes bump token_version; older tokens are rejected.
  if ((claims.tv ?? 0) !== (instructor.token_version ?? 0)) {
    return { status: 401, error: 'Session expired — please sign in again', code: 'TOKEN_REVOKED' };
  }
  return null;
}

/** Guard instructor-only routes. */
export function requireInstructor(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  let claims;
  try {
    claims = verifyInstructorToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  // Database errors from here on are real 500s, not auth failures — let them
  // reach the error handler instead of masquerading as "invalid token".
  const denied = instructorDenial(claims);
  if (denied) return res.status(denied.status).json({ error: denied.error, code: denied.code });
  const instructor = q.instructor.get(Number(claims.sub));
  req.instructor = { id: instructor.id, username: instructor.username };
  req.instructorClaims = claims;
  next();
}

/**
 * Guard participant routes. Beyond verifying the JWT signature this re-validates
 * the live session on every request:
 *   - session must still exist and be is_active = 1
 *   - session must not be past expires_at
 *   - the participant (seat) record must still exist
 * Any failure -> 401/403, giving instructors an immediate kill-switch.
 */
/**
 * Why a participant token is refused right now, or null (with the live rows).
 * Shared by requireParticipant and the live-update streams, so an open stream
 * honours the same kill switch: session ended or expired, seat removed or
 * moved to another device.
 */
export function participantAccess(claims) {
  const participant = q.participant.get(Number(claims.sub), claims.session);
  if (!participant) {
    return { status: 401, error: 'Seat is no longer registered', code: 'SEAT_REMOVED' };
  }
  if ((claims.tv ?? 0) !== (participant.token_version ?? 0)) {
    return {
      status: 401,
      error: 'This seat was moved to another device by the instructor.',
      code: 'SEAT_RELEASED',
    };
  }
  const session = q.session.get(claims.session);
  if (!session || !session.is_active) {
    return { status: 403, error: 'This session has ended. Access revoked.', code: 'SESSION_ENDED' };
  }
  if (parseUtc(session.expires_at) < Date.now()) {
    return {
      status: 403,
      error: 'This session has expired. Access revoked.',
      code: 'SESSION_EXPIRED',
    };
  }
  return { participant, session };
}

export function requireParticipant(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  let claims;
  try {
    claims = verifyParticipantToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  const access = participantAccess(claims);
  if (access.error) {
    return res.status(access.status).json({ error: access.error, code: access.code });
  }
  const { participant, session } = access;

  req.participant = participant;
  req.session = session;
  req.participantClaims = claims;
  next();
}
