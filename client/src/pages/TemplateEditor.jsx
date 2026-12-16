import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useBlocker, useNavigate, useParams } from 'react-router';
import { api } from '../api.js';
import { useInstructorApi } from '../hooks/useInstructorApi.js';
import PortalShell from '../components/PortalShell.jsx';
import Icon from '../components/Icon.jsx';
import ChangeHistory from '../components/editor/ChangeHistory.jsx';
import { buildZip } from '../lib/zip.js';
import {
  auditDoc,
  blankDoc,
  docKey,
  editorInit,
  editorReducer,
  exportJson,
  exportMarkdown,
  fileSlug,
  imageRefs,
  makeDoc,
  savePayload,
} from '../components/studio/editorState.js';
import { Field, MarkdownField, StudioContext } from '../components/studio/fields.jsx';
import LabContent from '../components/studio/LabContent.jsx';
import ExamContent from '../components/studio/ExamContent.jsx';
import VariablesPanel from '../components/studio/VariablesPanel.jsx';
import HelpPanel from '../components/studio/HelpPanel.jsx';
import PreviewPanel from '../components/studio/PreviewPanel.jsx';
import AuditPanel from '../components/studio/AuditPanel.jsx';
import ImageLibrary from '../components/studio/ImageLibrary.jsx';
import ImportDialog from '../components/studio/ImportDialog.jsx';

const NEW_IDS = new Set(['new', 'new-lab', 'new-exam']);

const TABS = [
  { id: 'content', label: 'Content', icon: 'edit' },
  { id: 'variables', label: 'Variables', icon: 'key' },
  { id: 'preview', label: 'Preview', icon: 'eye' },
  { id: 'audit', label: 'Audit', icon: 'check-circle' },
  { id: 'images', label: 'Images', icon: 'image' },
];

/** Save `content` as a download. */
function download(filename, content, type) {
  const url = URL.createObjectURL(
    content instanceof Blob ? content : new Blob([content], { type }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * /instructor/templates/:id — the template editor (labs and exams), native to
 * the portal since 1.20.0 (it used to frame vLabs Template Studio).
 *   new       → a blank lab with the Import panel open
 *   new-lab   → a blank lab
 *   new-exam  → a blank exam
 *   <id>      → that template (its kind is fixed)
 * Editing state, import/export and the audit live in
 * components/studio/editorState.js; every rule comes from shared/.
 */
export default function TemplateEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { call } = useInstructorApi();
  const isNew = NEW_IDS.has(id);
  // After the first save of a new template the URL changes to its id; the
  // editor already holds it, so that change must not reload it.
  const createdRef = useRef(null);

  const [record, setRecord] = useState(null); // the stored template (null while new)
  const [state, dispatch] = useReducer(editorReducer, null, () => editorInit(null));
  const [baseline, setBaseline] = useState('');
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState('content');
  const [helpOpen, setHelpOpen] = useState(false);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [errorDetails, setErrorDetails] = useState([]);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(null); // the newer stored template
  const [images, setImages] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [audit, setAudit] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showImport, setShowImport] = useState(id === 'new');
  const [exportOpen, setExportOpen] = useState(false);
  const [seat, setSeat] = useState({ number: 1, first: 'Mary-Jane', last: "O'Neil" });

  const doc = state.doc;
  const edit = useCallback((action) => dispatch(action), []);

  /* ------------------------------- Loading ------------------------------- */

  useEffect(() => {
    if (createdRef.current === id) return undefined;
    if (isNew) {
      const fresh = blankDoc(id === 'new-exam' ? 'exam' : 'lab');
      dispatch({ type: 'load', doc: fresh });
      setBaseline(docKey(fresh));
      setRecord(null);
      return undefined;
    }
    let cancelled = false;
    setLoadError('');
    call((t) => api.getTemplate(t, id))
      .then((t) => {
        if (cancelled) return;
        const loaded = makeDoc(t.kind, t);
        setRecord(t);
        dispatch({ type: 'load', doc: loaded });
        setBaseline(docKey(loaded));
      })
      .catch((err) => !cancelled && setLoadError(err.message));
    return () => {
      cancelled = true;
    };
  }, [call, id, isNew]);

  const loadImages = useCallback(
    () =>
      call((t) => api.listImages(t))
        .then((r) => {
          setImages(r.images || []);
          return r.images || [];
        })
        .catch(() => []),
    [call],
  );
  useEffect(() => {
    loadImages();
  }, [loadImages]);

  const loadAudit = useCallback(
    (tid) => {
      if (!tid || NEW_IDS.has(String(tid))) return;
      call((t) => api.getTemplateAudit(t, tid))
        .then(setAudit)
        .catch(() => {});
    },
    [call],
  );
  useEffect(() => {
    loadAudit(id);
  }, [id, loadAudit]);

  /* ------------------------------- Derived ------------------------------- */

  const key = useMemo(() => docKey(doc), [doc]);
  const dirty = Boolean(doc) && key !== baseline;
  const libraryNames = useMemo(() => images.map((i) => i.name), [images]);
  const check = useMemo(() => (doc ? auditDoc(doc, libraryNames) : null), [doc, libraryNames]);
  const problems = check ? check.errors.length + check.variables.length : 0;
  const studio = useMemo(
    () => ({
      variables: doc?.template.variables || [],
      images,
      imageMap: new Map(images.map((i) => [i.name.toLowerCase(), i.url])),
    }),
    [doc, images],
  );

  /* ------------------------------- Saving -------------------------------- */

  const save = useCallback(
    async ({ overwrite = null } = {}) => {
      if (!doc || saving) return;
      setSaving(true);
      setError('');
      setErrorDetails([]);
      setNotice('');
      try {
        // Refused with VERSION_CONFLICT if a colleague saved in the meantime;
        // `overwrite` (their version) saves over it once the author has chosen to.
        const expected = isNew ? undefined : (overwrite?.version ?? record?.version);
        const payload = savePayload(doc, expected);
        const saved = isNew
          ? await call((t) => api.createTemplate(t, payload))
          : await call((t) => api.updateTemplate(t, record.id, payload));
        const savedDoc = makeDoc(saved.kind, saved);
        setRecord(saved);
        setConflict(null);
        // The server gives new sections and items their ids: take them, keeping undo.
        dispatch({ type: 'load', doc: savedDoc, keepHistory: true });
        setBaseline(docKey(savedDoc));
        setNotice(`Saved as v${saved.version}.`);
        if (isNew) {
          createdRef.current = String(saved.id);
          navigate(`/instructor/templates/${saved.id}`, { replace: true });
        }
        loadAudit(saved.id);
      } catch (err) {
        if (err.code === 'VERSION_CONFLICT' && record) {
          try {
            setConflict(await call((t) => api.getTemplate(t, record.id)));
          } catch {
            /* the message below still says what happened */
          }
          setError(err.message);
        } else {
          setError(err.details ? 'vLabs did not save it. Please fix the following:' : err.message);
          setErrorDetails(err.details || []);
        }
      } finally {
        setSaving(false);
      }
    },
    [doc, saving, isNew, record, call, navigate, loadAudit],
  );

  // Ctrl/Cmd+S saves; Ctrl/Cmd+Z / Shift+Z undo and redo outside text fields.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        saveRef.current();
      } else if (k === 'z' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* --------------------------- Unsaved changes --------------------------- */

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // In-app navigation (portal links, Back) asks too. Saving a new template
  // replaces the URL with its id: that is not leaving.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      currentLocation.pathname !== nextLocation.pathname &&
      !nextLocation.pathname.startsWith('/instructor/templates/') &&
      !saving,
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('Leave without saving your changes?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  /* --------------------------- Image library ----------------------------- */

  const uploadImages = useCallback(
    async (files) => {
      setUploading(true);
      const notes = [];
      const clashes = [];
      try {
        for (const file of files) {
          try {
            const r = await call((t) => api.uploadImage(t, file));
            notes.push(`uploaded ${r.name}`);
          } catch (err) {
            if (err.code === 'IMAGE_EXISTS') clashes.push({ file, existing: err.existing });
            else notes.push(`${file.name}: ${err.message}`);
          }
        }
        // The library is shared: say which other templates a replacement changes.
        const others = new Map();
        for (const c of clashes) {
          for (const t of c.existing?.templates || []) {
            if (t.id !== record?.id) others.set(t.id, t.title);
          }
        }
        const affects = others.size
          ? `\n\nThis also changes ${others.size === 1 ? 'another template' : `${others.size} other templates`} that use${others.size === 1 ? 's' : ''} ${clashes.length === 1 ? 'it' : 'them'}:\n${[
              ...others.values(),
            ]
              .slice(0, 8)
              .map((t) => `• ${t}`)
              .join(
                '\n',
              )}${others.size > 8 ? `\n… and ${others.size - 8} more` : ''}\n\nTo keep theirs, cancel and rename your file first.`
          : '';
        if (
          clashes.length &&
          window.confirm(
            `${clashes.length} image(s) already exist in the library (${clashes.map((c) => c.file.name).join(', ')}).\n\nReplace them?${affects}`,
          )
        ) {
          for (const { file } of clashes) {
            try {
              await call((t) => api.uploadImage(t, file, { replace: true }));
              notes.push(`replaced ${file.name}`);
            } catch (err) {
              notes.push(`${file.name}: ${err.message}`);
            }
          }
        } else if (clashes.length) {
          notes.push(`kept existing ${clashes.map((c) => c.file.name).join(', ')}`);
        }
        await loadImages();
        if (notes.length) setNotice(`Images: ${notes.join(', ')}`);
      } finally {
        setUploading(false);
      }
    },
    [call, loadImages, record],
  );

  const deleteImage = useCallback(
    async (img) => {
      try {
        const refs = await call((t) => api.imageReferences(t, img.id));
        const used = [
          ...refs.templates.map((t) => `${t.archived ? 'archived ' : ''}template "${t.title}"`),
          ...refs.sessions.map((x) => `active session "${x.title}"`),
        ];
        if (used.length) {
          window.alert(
            `"${img.name}" is still used by ${used.join(', ')}. Remove the references first.`,
          );
          return;
        }
        if (!window.confirm(`Delete "${img.name}" from the library? Every template shares it.`)) {
          return;
        }
        await call((t) => api.deleteImage(t, img.id));
        await loadImages();
        setNotice(`Deleted ${img.name}.`);
      } catch (err) {
        setError(err.message);
      }
    },
    [call, loadImages],
  );

  /* ---------------------------- Import / export --------------------------- */

  async function importDoc(next, files) {
    dispatch({ type: 'load', doc: next, keepHistory: true });
    setShowImport(false);
    setTab('content');
    setNotice(
      `Imported "${next.template.title || 'Untitled'}". Check it, then Save${
        files.length ? '; its images are going to the library' : ''
      }.`,
    );
    if (files.length) await uploadImages(files);
  }

  async function exportZip() {
    setExportOpen(false);
    const files = [
      { name: 'template.json', data: exportJson(doc) },
      { name: 'template.md', data: exportMarkdown(doc) },
    ];
    // This template's images (all of them when a name depends on the seat).
    const refs = imageRefs(doc.template);
    const wanted = refs.some((r) => r.dynamic)
      ? images
      : images.filter((i) => refs.some((r) => r.name.toLowerCase() === i.name.toLowerCase()));
    for (const img of wanted) {
      try {
        const res = await fetch(img.url);
        if (res.ok) {
          files.push({
            name: `images/${img.name}`,
            data: new Uint8Array(await res.arrayBuffer()),
          });
        }
      } catch {
        setError(`Could not add ${img.name} to the package.`);
      }
    }
    download(`${fileSlug(doc)}.zip`, new Blob([await buildZip(files)]), 'application/zip');
  }

  /* -------------------------------- Other -------------------------------- */

  async function handleRestore() {
    try {
      const t = await call((tok) => api.restoreTemplate(tok, record.id));
      setRecord((r) => ({ ...r, archived_at: t.archived_at, version: t.version }));
      loadAudit(record.id);
    } catch (err) {
      setError(err.message);
    }
  }

  async function revert(entry) {
    try {
      const { snapshot } = await call((t) => api.getTemplateVersion(t, record.id, entry.id));
      dispatch({ type: 'load', doc: makeDoc(record.kind, snapshot), keepHistory: true });
      setShowHistory(false);
      setNotice(`Loaded v${entry.version}. Save to apply it as a new version (Undo goes back).`);
    } catch (err) {
      setError(err.message);
    }
  }

  function loadTheirs() {
    const theirs = makeDoc(conflict.kind, conflict);
    setRecord(conflict);
    dispatch({ type: 'load', doc: theirs, keepHistory: true });
    setBaseline(docKey(theirs));
    setConflict(null);
    setError('');
    setNotice(`Loaded v${conflict.version}. Undo brings your edits back.`);
  }

  if (loadError) {
    return (
      <PortalShell>
        <p className="form__error">{loadError}</p>
      </PortalShell>
    );
  }
  if (!doc) {
    return (
      <PortalShell>
        <p className="muted">Opening…</p>
      </PortalShell>
    );
  }

  const kind = doc.kind;
  const title = doc.template.title || '';
  const heading = isNew ? `New ${kind === 'exam' ? 'exam' : 'lab'}` : title || 'Untitled';
  const status = saving
    ? 'Saving…'
    : isNew
      ? dirty
        ? 'Not saved yet'
        : 'New'
      : dirty
        ? 'Unsaved changes'
        : 'All changes saved';

  return (
    <PortalShell>
      <StudioContext.Provider value={studio}>
        <div className="page-head page-head--row studio-head">
          <div>
            <button className="linkback" onClick={() => navigate('/instructor/templates')}>
              <Icon name="chevronLeft" size={15} /> Templates
            </button>
            <h1>
              <span className={`kind kind--${kind}`}>{kind === 'exam' ? 'Exam' : 'Lab'}</span>{' '}
              {heading}
              {record?.version != null && <span className="muted small"> · v{record.version}</span>}
            </h1>
          </div>
          <div className="page-head__actions">
            <span className={`muted small studio-head__status${dirty ? ' is-dirty' : ''}`}>
              {status}
            </span>
            <button
              className="btn btn--sm btn--icon btn--ghost"
              onClick={() => dispatch({ type: 'undo' })}
              disabled={!state.past.length}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
            >
              <Icon name="undo" size={16} />
            </button>
            <button
              className="btn btn--sm btn--icon btn--ghost studio-redo"
              onClick={() => dispatch({ type: 'redo' })}
              disabled={!state.future.length}
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
            >
              <Icon name="undo" size={16} />
            </button>
            <button
              className="btn btn--ghost"
              onClick={() => setHelpOpen(true)}
              aria-haspopup="dialog"
              title="Markdown, placeholders, formulas, checkpoints and images"
            >
              <Icon name="hint" size={16} /> Help
            </button>
            <button className="btn btn--ghost" onClick={() => setShowImport(true)}>
              <Icon name="upload" size={16} /> Import
            </button>
            <div className="studio-menu">
              <button
                className="btn btn--ghost"
                onClick={() => setExportOpen((o) => !o)}
                aria-expanded={exportOpen}
              >
                <Icon name="download" size={16} /> Export
              </button>
              {exportOpen && (
                <div className="studio-menu__list" role="menu">
                  <button role="menuitem" onClick={exportZip}>
                    Package (.zip, with images)
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setExportOpen(false);
                      download(`${fileSlug(doc)}.md`, exportMarkdown(doc), 'text/markdown');
                    }}
                  >
                    Markdown (.md)
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setExportOpen(false);
                      download(`${fileSlug(doc)}.json`, exportJson(doc), 'application/json');
                    }}
                  >
                    JSON (.json)
                  </button>
                </div>
              )}
            </div>
            {!isNew && (
              <button className="btn btn--ghost" onClick={() => setShowHistory(true)}>
                <Icon name="history" size={16} /> History
              </button>
            )}
            <button
              className="btn btn--primary"
              onClick={() => save()}
              disabled={saving || (!dirty && !isNew)}
              title="Save to vLabs (Ctrl+S)"
            >
              <Icon name="save" size={16} /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>

        {record?.archived_at && (
          <div className="banner banner--warn" role="status">
            <span>
              <strong>This template is archived.</strong> It is hidden from the session launcher.
            </span>
            <button className="btn btn--sm btn--ghost" onClick={handleRestore}>
              <Icon name="undo" size={14} /> Restore
            </button>
          </div>
        )}
        {conflict && (
          <div className="banner banner--warn" role="alert">
            <span>
              <strong>Someone saved v{conflict.version} while you were editing.</strong> Load theirs
              (Undo brings yours back), or save yours over it.
            </span>
            <span className="studio-addrow">
              <button className="btn btn--sm btn--ghost" onClick={loadTheirs}>
                Load v{conflict.version}
              </button>
              <button
                className="btn btn--sm btn--primary"
                onClick={() => save({ overwrite: conflict })}
              >
                Save mine over it
              </button>
            </span>
          </div>
        )}
        {notice && (
          <div className="banner banner--success" role="status">
            <span>{notice}</span>
            <button
              className="btn btn--sm btn--icon btn--ghost"
              onClick={() => setNotice('')}
              aria-label="Dismiss"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {error && !conflict && (
          <div className="form__error" role="alert">
            {error}
            {errorDetails.length > 0 && (
              <ul className="error-list">
                {errorDetails.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <nav className="studio-tabs" aria-label="Editor views">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`studio-tab${tab === t.id ? ' is-on' : ''}`}
              aria-current={tab === t.id ? 'page' : undefined}
              onClick={() => setTab(t.id)}
            >
              <Icon name={t.icon} size={15} /> {t.label}
              {t.id === 'audit' && problems > 0 && (
                <span className="studio-tab__badge" aria-label={`${problems} problems`}>
                  {problems}
                </span>
              )}
              {t.id === 'variables' && (doc.template.variables || []).length > 0 && (
                <span className="studio-tab__count">{doc.template.variables.length}</span>
              )}
            </button>
          ))}
        </nav>

        {tab === 'content' && (
          <>
            <div className="panel studio-details">
              <Field label="Title">
                <input
                  className="field__input"
                  value={doc.template.title}
                  placeholder={
                    kind === 'exam'
                      ? 'e.g. Network Fundamentals — Unit Test'
                      : 'e.g. Switch Bench Lab'
                  }
                  onChange={(e) => edit({ type: 'set', path: ['title'], value: e.target.value })}
                />
              </Field>
              <MarkdownField
                label="Description"
                value={doc.template.description}
                minRows={1}
                onChange={(v) => edit({ type: 'set', path: ['description'], value: v })}
              />
            </div>
            {kind === 'exam' ? (
              <ExamContent template={doc.template} edit={edit} />
            ) : (
              <LabContent template={doc.template} edit={edit} />
            )}
          </>
        )}
        {tab === 'variables' && (
          <VariablesPanel doc={doc} edit={edit} seat={seat} setSeat={setSeat} />
        )}
        {tab === 'preview' && <PreviewPanel doc={doc} seat={seat} setSeat={setSeat} />}
        {tab === 'audit' && check && <AuditPanel audit={check} />}
        {tab === 'images' && (
          <ImageLibrary
            template={doc.template}
            onUpload={uploadImages}
            onDelete={deleteImage}
            busy={uploading}
          />
        )}

        {showImport && (
          <ImportDialog
            kindLocked={isNew ? null : record?.kind}
            onImport={importDoc}
            onClose={() => setShowImport(false)}
          />
        )}

        {showHistory && (
          <div className="drawer-root">
            <div
              className="drawer__scrim"
              onClick={() => setShowHistory(false)}
              aria-hidden="true"
            />
            <aside className="drawer" role="dialog" aria-modal="true" aria-label="Change history">
              <header className="drawer__head">
                <div className="drawer__title">
                  <h2>Change history</h2>
                  <span className="muted small">
                    {audit.length} {audit.length === 1 ? 'entry' : 'entries'}
                  </span>
                </div>
                <button
                  className="btn btn--sm btn--icon btn--ghost"
                  onClick={() => setShowHistory(false)}
                  aria-label="Close"
                >
                  <Icon name="close" size={16} />
                </button>
              </header>
              <div className="drawer__body">
                {audit.length ? (
                  <ChangeHistory audit={audit} onRevert={revert} />
                ) : (
                  <p className="muted small">No history yet.</p>
                )}
              </div>
            </aside>
          </div>
        )}
        {helpOpen && <HelpPanel kind={kind} onClose={closeHelp} />}
      </StudioContext.Provider>
    </PortalShell>
  );
}
