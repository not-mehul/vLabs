/**
 * Participant names, the same at join and when an instructor corrects one:
 * one Unicode form (so "José" matches however it was typed), spaces
 * collapsed, 1–60 characters each; the seat is found by `nameKey`.
 */

export const MAX_NAME_LENGTH = 60;

/** Names as typed, one Unicode form, spaces collapsed. */
export const cleanName = (v) =>
  String(v || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');

/** The key a seat is found by (rejoin, clashes): "first last", lower case. */
export const nameKey = (first, last) => `${first} ${last}`.toLowerCase();

/** Why a cleaned first / last name cannot be used, or ''. */
export function nameProblem(first, last) {
  if (!first || first.length > MAX_NAME_LENGTH) return 'Enter your first name';
  if (!last || last.length > MAX_NAME_LENGTH) return 'Enter your last name';
  return '';
}
