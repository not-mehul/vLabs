import { useState } from 'react';
import Icon from './Icon.jsx';

/**
 * "Call instructor" in the lab header. Pressing it puts the seat in the
 * monitor's help queue; pressing it again cancels. The instructor clears it
 * with "Mark helped", and the next status poll resets this button.
 *
 * @param {object} props
 * @param {string|null} props.requestedAt when the request was made (null: none open)
 * @param {(on: boolean) => Promise<void>} props.onToggle sends the request / the cancel
 */
export default function CallInstructor({ requestedAt, onToggle }) {
  const [busy, setBusy] = useState(false);
  const waiting = Boolean(requestedAt);

  async function click() {
    setBusy(true);
    try {
      await onToggle(!waiting);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className={`btn btn--sm call-btn ${waiting ? 'call-btn--waiting' : 'btn--ghost'}`}
      onClick={click}
      disabled={busy}
      aria-pressed={waiting}
      aria-label={waiting ? 'Help requested. Press to cancel' : 'Call instructor'}
      title={
        waiting
          ? 'Your instructor has been notified. Press to cancel.'
          : 'Ask your instructor to come to your seat'
      }
    >
      <Icon name="bell" size={15} />
      <span className="call-btn__label">{waiting ? 'Help requested' : 'Call instructor'}</span>
      {waiting && <span className="call-btn__cancel">Cancel</span>}
    </button>
  );
}
