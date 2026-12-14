import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';

/** Longest break message the server keeps (routes/sessions.js MAX_BREAK_MESSAGE). */
export const MAX_BREAK_MESSAGE = 280;

/**
 * Break controls for the session monitor's bar. **Start break** opens a short
 * form for the message participants see at the top of their lab (prefilled
 * with the last break's message, so a daily lunch note is one click). While a
 * break runs: **Edit message** (participants see the new text, even those who
 * dismissed the old one) and **End break**.
 *
 * @param {object} props
 * @param {boolean} props.onBreak a break is running
 * @param {string} props.message the running break's message
 * @param {string} props.lastMessage the most recent break's message (prefill)
 * @param {boolean} props.busy a monitor action is in flight
 * @param {(on: boolean, message?: string) => Promise<void>} props.onSave
 */
export default function BreakControl({ onBreak, message, lastMessage, busy, onSave }) {
  const [draft, setDraft] = useState(null); // text being edited, or null when closed
  const rootRef = useRef(null);
  const inputId = useId();
  const hintId = useId();
  const open = draft !== null;

  // Close on Escape or a click outside, like the Download menu.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && setDraft(null);
    const onDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setDraft(null);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  async function submit(e) {
    e.preventDefault();
    const text = draft.trim();
    setDraft(null);
    await onSave(true, text);
  }

  return (
    <div className="menu break-control" ref={rootRef}>
      {onBreak ? (
        <>
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => setDraft(message || '')}
            disabled={busy}
            aria-expanded={open}
          >
            <Icon name="edit" size={14} /> Edit message
          </button>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => onSave(false)}
            disabled={busy}
          >
            End break
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => setDraft(lastMessage || '')}
          disabled={busy}
          aria-expanded={open}
          title="Pause every participant's section timer (e.g. lunch) and show them a message"
        >
          <Icon name="coffee" size={15} /> Start break
        </button>
      )}

      {open && (
        <form className="menu__list break-control__form" onSubmit={submit}>
          <label className="field__label" htmlFor={inputId}>
            Message for participants
          </label>
          <textarea
            id={inputId}
            className="field__input break-control__input"
            rows={3}
            maxLength={MAX_BREAK_MESSAGE}
            placeholder="Lunch break. We start again at 1:00 PM."
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-describedby={hintId}
            autoFocus
          />
          <span className="menu__hint" id={hintId}>
            Shown at the top of every lab still in progress, until the participant dismisses it.
            Leave it empty for the standard break notice.
          </span>
          <div className="break-control__actions">
            <span className="menu__hint">
              {draft.length}/{MAX_BREAK_MESSAGE}
            </span>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn--sm btn--primary" disabled={busy}>
              {onBreak ? 'Update message' : 'Start break'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
