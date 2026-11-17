/**
 * Authored Markdown → HTML with the app's marked options, before sanitising.
 * Kept apart from markdown.js (which needs a DOM for DOMPurify) so node tests
 * can pin marked's output across upgrades (tests/markdownSnapshot.test.js).
 */
import { Marked } from 'marked';

const marked = new Marked({ breaks: true, gfm: true });

export function markdownToHtml(text) {
  return marked.parse(String(text || ''));
}
