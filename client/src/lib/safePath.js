/**
 * The app's redirect guard: a path the app may navigate() to because it came
 * from somewhere the user could influence (router state today, a query string
 * tomorrow). Only a plain absolute path inside `prefix` passes; anything that
 * a browser or the router could read as another origin or another place is
 * refused:
 *
 *  - absolute and protocol-relative URLs (`https://x`, `//x`, `javascript:`),
 *  - backslashes, raw or encoded (`/\x`, `%5c` — browsers treat `\` as `/`),
 *  - encoded slashes, `.`/`..` segments, control characters and whitespace,
 *  - query strings and fragments (callers pass a pathname).
 *
 * @param {unknown} path
 * @param {string} prefix e.g. '/instructor'
 * @returns {string|null} the path when safe, else null
 */
export function safeInternalPath(path, prefix = '/') {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return null;
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  if (/[\\\s?#]/.test(path)) return null;
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses.
  if (/[\x00-\x1f\x7f]/.test(path)) return null;
  if (/%(?:2f|5c|00|0[9ad])/i.test(path)) return null;
  if (/^\/[^/]*:/.test(path)) return null;
  const segments = path.split('/').slice(1);
  if (segments.some((s) => s === '.' || s === '..' || /^%2e/i.test(s))) return null;
  const base = prefix.replace(/\/+$/, '');
  if (base && path !== base && !path.startsWith(`${base}/`)) return null;
  return path;
}
