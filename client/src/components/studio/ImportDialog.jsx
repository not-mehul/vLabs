import { useState } from 'react';
import Icon from '../Icon.jsx';
import { readPackage } from '../../lib/zip.js';
import { parseImport, sampleDoc } from './editorState.js';

const MIMES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * Import a template into the editor: a vLabs package (.zip: template.json and
 * its images, read by lib/zip.js with its safety limits), Markdown, JSON,
 * pasted text, or a sample. `onImport(doc, images)` replaces the editor's
 * content (undoable) and uploads the package's images to the library.
 */
export default function ImportDialog({ kindLocked, onImport, onClose }) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState(null); // { doc, images, name, leftOut }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function readFile(file) {
    setError('');
    setPending(null);
    setBusy(true);
    try {
      if (/\.zip$/i.test(file.name)) {
        const pkg = await readPackage(file);
        const doc = parseImport(pkg.templateJson, { kindLocked });
        const images = pkg.images.map(({ name, bytes }) => {
          const ext = name.split('.').pop().toLowerCase();
          return new File([bytes], name, { type: MIMES[ext] || 'application/octet-stream' });
        });
        setPending({ doc, images, name: file.name, leftOut: pkg.leftOut });
      } else {
        const doc = parseImport(await file.text(), { kindLocked });
        setPending({ doc, images: [], name: file.name, leftOut: [] });
      }
    } catch (err) {
      setError(err.message || 'This file could not be read.');
    } finally {
      setBusy(false);
    }
  }

  function readText() {
    setError('');
    try {
      setPending({ doc: parseImport(text, { kindLocked }), images: [], name: 'pasted text' });
    } catch (err) {
      setError(err.message);
    }
  }

  const counts = (doc) => {
    const sections = doc.template.content || [];
    const n = sections.reduce((k, s) => k + (s.steps || s.items || []).length, 0);
    return `${sections.length} section${sections.length === 1 ? '' : 's'}, ${n} ${
      doc.kind === 'exam' ? 'items' : 'steps'
    }`;
  };

  return (
    <div className="drawer-root">
      <div className="drawer__scrim" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Import a template">
        <header className="drawer__head">
          <div className="drawer__title">
            <h2>Import</h2>
            <span className="muted small">
              Replaces what is in the editor (Undo brings it back)
            </span>
          </div>
          <button className="btn btn--sm btn--icon btn--ghost" onClick={onClose} aria-label="Close">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="drawer__body">
          <section className="drawer__section">
            <h3>From a file</h3>
            <p className="muted small">
              A vLabs package (<code>.zip</code>: <code>template.json</code> and its images), or a{' '}
              <code>.md</code> / <code>.json</code> file.
            </p>
            <label className="btn btn--primary btn--sm">
              <Icon name="upload" size={14} /> {busy ? 'Reading…' : 'Choose a file'}
              <input
                type="file"
                accept=".zip,.md,.markdown,.txt,.json,application/zip,application/json,text/markdown"
                hidden
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) readFile(f);
                }}
              />
            </label>
          </section>
          <section className="drawer__section">
            <h3>Paste Markdown or JSON</h3>
            <textarea
              className="field__input studio-textarea mono"
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                '---\ntitle: My lab\n---\n\n# Section 1\n\n## [desk] First step\nDo this.'
              }
            />
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              disabled={!text.trim()}
              onClick={readText}
            >
              Read it
            </button>
          </section>
          <section className="drawer__section">
            <h3>Start from a sample</h3>
            <div className="studio-addrow">
              {(!kindLocked || kindLocked === 'lab') && (
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() =>
                    setPending({ doc: sampleDoc('lab'), images: [], name: 'sample lab' })
                  }
                >
                  Sample lab
                </button>
              )}
              {(!kindLocked || kindLocked === 'exam') && (
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() =>
                    setPending({ doc: sampleDoc('exam'), images: [], name: 'sample exam' })
                  }
                >
                  Sample exam
                </button>
              )}
            </div>
          </section>

          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          {pending && (
            <section className="drawer__section">
              <h3>Ready to import</h3>
              <p>
                <span className={`kind kind--${pending.doc.kind}`}>
                  {pending.doc.kind === 'exam' ? 'Exam' : 'Lab'}
                </span>{' '}
                <strong>{pending.doc.template.title || 'Untitled'}</strong> from {pending.name}:{' '}
                {counts(pending.doc)}
                {pending.images.length > 0 &&
                  `, ${pending.images.length} image${pending.images.length === 1 ? '' : 's'} for the library`}
                .
              </p>
              {pending.leftOut?.length > 0 && (
                <p className="muted small">
                  Left out (a package holds template.json and images/ only):{' '}
                  {pending.leftOut.join(', ')}
                </p>
              )}
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => onImport(pending.doc, pending.images)}
              >
                Import into the editor
              </button>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
