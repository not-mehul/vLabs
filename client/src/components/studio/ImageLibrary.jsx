import { useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import { copyToClipboard } from '../../api.js';
import { imageRefs, missingImages } from './editorState.js';
import { useStudio } from './fields.jsx';

/**
 * The image library (shared by every template): upload, see which images
 * this template uses or misses, copy a snippet, delete. Uploading and
 * deleting go through the page (onUpload / onDelete), which asks before
 * replacing an image other templates use and refuses to delete one in use.
 */
export default function ImageLibrary({ template, onUpload, onDelete, busy }) {
  const { images } = useStudio();
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState('');
  const refs = useMemo(() => imageRefs(template), [template]);
  const used = new Set(refs.map((r) => r.name.toLowerCase()));
  const missing = useMemo(
    () =>
      missingImages(
        template,
        images.map((i) => i.name),
      ),
    [template, images],
  );
  const pick = (files) => {
    const list = [...(files || [])].filter((f) => f && f.size);
    if (list.length) onUpload(list);
  };
  return (
    <div className="studio-panel">
      {missing.length > 0 && (
        <div className="banner banner--warn" role="status">
          <span>
            <strong>Missing from the library:</strong> {missing.map((m) => m.name).join(', ')}.
            Upload them (same file name) or change the references.
          </span>
        </div>
      )}
      <div
        className={`panel studio-drop${dragging ? ' is-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files);
        }}
      >
        <h2 className="panel__title">Image library</h2>
        <p className="muted small">
          Shared by every template. Show one with <code>![description](file-name.png)</code>. PNG,
          JPEG, GIF or WebP, up to 3 MB each. Drop files here or
        </p>
        <label className="btn btn--primary btn--sm">
          <Icon name="upload" size={14} /> {busy ? 'Uploading…' : 'Choose images'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            disabled={busy}
            onChange={(e) => {
              pick(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <ul className="studio-images">
        {images.map((img) => {
          const snippet = `![${img.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')}](${img.name})`;
          return (
            <li
              key={img.id || img.name}
              className={`studio-image${used.has(img.name.toLowerCase()) ? ' is-used' : ''}`}
            >
              <img src={img.url} alt="" loading="lazy" />
              <div className="studio-image__meta">
                <span className="studio-image__name" title={img.name}>
                  {img.name}
                </span>
                {used.has(img.name.toLowerCase()) && <span className="tag">used here</span>}
              </div>
              <div className="studio-image__tools">
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={async () => {
                    await copyToClipboard(snippet);
                    setCopied(img.name);
                    setTimeout(() => setCopied(''), 1500);
                  }}
                  title={snippet}
                >
                  <Icon name="copy" size={14} /> {copied === img.name ? 'Copied' : 'Snippet'}
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--icon btn--danger-ghost"
                  onClick={() => onDelete(img)}
                  aria-label={`Delete ${img.name}`}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {!images.length && <p className="muted small">No images yet.</p>}
    </div>
  );
}
