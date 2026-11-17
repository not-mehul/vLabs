import { useState } from 'react';
import { formatDateTime } from '../lib/datetime.js';
import Icon from './Icon.jsx';

/**
 * "Edit name" for the monitor drawers (owner only): corrects a name typed
 * wrong at join. The seat, progress and answers stay; values worked out from
 * the name (a user name formula, say) follow it, and the participant's page
 * reloads. `onSave({ first_name, last_name })` calls the API.
 */
export default function NameEdit({ firstName, lastName, onSave, onError }) {
  const [draft, setDraft] = useState(null); // { first, last } while editing

  async function save(e) {
    e.preventDefault();
    try {
      await onSave({ first_name: draft.first, last_name: draft.last });
      setDraft(null);
    } catch (err) {
      onError(err.message);
    }
  }

  if (!draft) {
    return (
      <button
        className="btn btn--sm btn--ghost"
        onClick={() => setDraft({ first: firstName, last: lastName })}
        title="Correct their name (seat and progress stay the same)"
      >
        <Icon name="edit" size={14} /> Edit name
      </button>
    );
  }
  return (
    <form className="name-edit" onSubmit={save}>
      <label className="field">
        <span className="field__label">First name</span>
        <input
          className="field__input"
          required
          maxLength={60}
          autoFocus
          value={draft.first}
          onChange={(e) => setDraft({ ...draft, first: e.target.value })}
        />
      </label>
      <label className="field">
        <span className="field__label">Last name</span>
        <input
          className="field__input"
          required
          maxLength={60}
          value={draft.last}
          onChange={(e) => setDraft({ ...draft, last: e.target.value })}
        />
      </label>
      <div className="name-edit__buttons">
        <button className="btn btn--sm btn--primary">Save name</button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDraft(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The drawer's record of name corrections, newest first. */
export function NameChanges({ changes }) {
  if (!changes?.length) return null;
  const full = (n) => `${n.first_name} ${n.last_name}`.trim();
  return (
    <section className="drawer__section">
      <h3>Name changes</h3>
      <ul className="name-changes">
        {[...changes].reverse().map((c) => (
          <li key={c.at}>
            <span>
              {full(c.from)} → <strong>{full(c.to)}</strong>
            </span>
            <span className="muted small">
              {' '}
              by {c.by} · {formatDateTime(c.at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
