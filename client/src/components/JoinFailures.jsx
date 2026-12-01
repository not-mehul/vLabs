import { formatDateTime } from '../lib/datetime.js';
import Icon from './Icon.jsx';

/**
 * Failed joins to this session over the last few minutes, per network
 * (server: middleware/joinLimits.js). Usually typos in names; a network that
 * reaches the limit is refused until the window passes, or until the owner
 * resets it here.
 */
export default function JoinFailures({ failures, canReset, busy, onReset }) {
  if (!failures || !failures.total) return null;
  const locked = failures.networks.filter((n) => n.locked).length;
  return (
    <details className={`banner ${locked ? 'banner--warn' : 'banner--info'} join-failures`}>
      <summary>
        <Icon name="info" size={16} />
        <span>
          <strong>
            {failures.total} failed join{failures.total === 1 ? '' : 's'}
          </strong>{' '}
          in the last {failures.window_minutes} minutes from {failures.networks.length} network
          {failures.networks.length === 1 ? '' : 's'}
          {locked
            ? ` — ${locked} locked out (${failures.limit} failures each). Participants there cannot join until you reset or the time passes.`
            : '.'}
        </span>
        {canReset && (
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={(e) => {
              e.preventDefault();
              onReset();
            }}
            disabled={busy}
          >
            Reset join limits
          </button>
        )}
      </summary>
      <div className="table-wrap">
        <table className="table table--compact">
          <thead>
            <tr>
              <th>Network</th>
              <th>Failed</th>
              <th>Last</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {failures.networks.map((n) => (
              <tr key={n.ip}>
                <td className="mono">{n.ip}</td>
                <td>
                  {n.failed} / {failures.limit}
                </td>
                <td>{formatDateTime(n.last_at)}</td>
                <td>{n.locked ? <span className="tag">locked out</span> : 'can join'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
