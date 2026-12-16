/**
 * Text for the editor's writing help (components/studio/HelpPanel.jsx), kept
 * apart from the component so tests/authoringHelp.test.js can check it
 * covers every built-in and formula function the server accepts.
 */

export const PLACEHOLDER_HELP = {
  SEAT_ID: 'the seat number (1, 2, 3…)',
  FIRST_NAME: 'first name as registered',
  LAST_NAME: 'last name as registered',
  FULL_NAME: '"First Last"',
};

export const IDENTIFIER_HELP = {
  seat: 'seat number (a number)',
  first_name: 'first name (text)',
  last_name: 'last name (text)',
};

/** One line per function: what it does and an example (shared/templating.js). */
export const FUNCTION_HELP = {
  pad: ['Pad on the left (zeros by default)', "pad(seat, 2) → 07 · pad(seat, 3, 'x') → xx7"],
  hex: ['Hexadecimal of a whole number', 'hex(seat + 9) → 10 for seat 7'],
  floor: ['Round down', 'floor((seat - 1) / 4) + 1 → the pod of four'],
  ceil: ['Round up', 'ceil(seat / 2) → the pair'],
  round: ['Round to the nearest whole number', 'round(seat * 1.5)'],
  abs: ['Absolute value', 'abs(seat - 10)'],
  mod: ['Remainder, never negative', 'mod(seat - 1, 4) + 1 → 1–4 repeating'],
  min: ['Smallest of several values', 'min(seat, 24)'],
  max: ['Largest of several values', 'max(seat, 1)'],
  upper: ['Upper case', 'upper(first_name)'],
  lower: ['Lower case', 'lower(last_name)'],
  str: ['Text, to join numbers as text', "str(seat) + '0' → 70 for seat 7"],
  slug: ['Letters and digits only, lower case', 'slug(first_name + last_name) → adalovelace'],
  initials: ['First letter of each word', "initials(first_name + ' ' + last_name) → AL"],
};

export const MASK_TOKENS = [
  ['9', 'a digit'],
  ['A / a', 'a letter (shown upper / lower case)'],
  ['X / x', 'a letter or digit (upper / lower case)'],
  ['?', 'any one character except a space'],
  ['*', 'one or more of anything (at most three per format)'],
  ['\\c', 'the character c, required (e.g. \\. makes a dot mandatory)'],
  ['other letters / digits', 'required as written (SN-9999 must start with SN)'],
  ['. - : / space', 'separators: put back in the saved value, optional to type'],
];
