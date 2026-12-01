import Icon from '../Icon.jsx';

/**
 * Validation audit: what saving would refuse (the server's own validators,
 * run here on every change) and warnings worth a look.
 */
export default function AuditPanel({ audit }) {
  const { errors, warnings, variables } = audit;
  const variableMessages = variables.map((v) => v.message).filter((m) => !errors.includes(m));
  const clean = !errors.length && !warnings.length && !variableMessages.length;
  return (
    <div className="studio-panel">
      <div className="panel">
        <h2 className="panel__title">Validation audit</h2>
        {clean ? (
          <p className="text-success">
            <Icon name="check-circle" size={16} /> No problems: this template saves as it is.
          </p>
        ) : (
          <p className="muted small">
            The same checks vLabs runs when saving. Errors must be fixed before it saves; warnings
            are worth a look.
          </p>
        )}
        {(errors.length > 0 || variableMessages.length > 0) && (
          <>
            <h3 className="studio-audit__head text-warn">
              {errors.length + variableMessages.length} error
              {errors.length + variableMessages.length === 1 ? '' : 's'}
            </h3>
            <ul className="error-list">
              {[...errors, ...variableMessages].map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </>
        )}
        {warnings.length > 0 && (
          <>
            <h3 className="studio-audit__head">
              {warnings.length} warning{warnings.length === 1 ? '' : 's'}
            </h3>
            <ul className="studio-warnings">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
