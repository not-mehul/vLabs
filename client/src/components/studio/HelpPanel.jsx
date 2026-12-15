import { useEffect, useState } from 'react';
import { BUILTIN_PLACEHOLDERS, BUILTIN_IDENTIFIERS } from '../../../../shared/template-schema.js';
import { FUNCTION_NAMES } from '../../../../shared/templating.js';
import { copyToClipboard } from '../../api.js';
import {
  PLACEHOLDER_HELP,
  IDENTIFIER_HELP,
  FUNCTION_HELP,
  MASK_TOKENS,
} from '../../lib/authoringHelp.js';
import Icon from '../Icon.jsx';

/**
 * Authoring help inside the template editor (1.22.0): the Markdown a step body
 * understands, placeholders, formulas, checkpoints and images, each with a
 * snippet to copy. Lists of built-ins and functions come from the shared
 * modules the server validates with, so the help cannot drift from the rules.
 * The full reference is docs/TEMPLATE_GUIDE.md.
 */

function Snippet({ code, label }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    if (await copyToClipboard(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  }
  return (
    <div className="help-snippet">
      <pre>
        <code>{code}</code>
      </pre>
      <button
        type="button"
        className="btn btn--xs btn--ghost"
        onClick={copy}
        aria-label={`Copy ${label || 'snippet'}`}
      >
        <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function Section({ title, children, open = false }) {
  return (
    <details className="help-section" open={open}>
      <summary>{title}</summary>
      <div className="help-section__body">{children}</div>
    </details>
  );
}

export default function HelpPanel({ kind = 'lab', onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.classList.add('has-drawer');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('has-drawer');
    };
  }, [onClose]);

  const lab = kind !== 'exam';

  return (
    <div className="drawer-root">
      <div className="drawer__scrim" onClick={onClose} aria-hidden="true" />
      <aside
        className="drawer help-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Writing help"
      >
        <header className="drawer__head">
          <div>
            <div className="drawer__title">
              <h2>Writing help</h2>
            </div>
            <p className="muted small">
              What {lab ? 'step bodies, hints and solutions' : 'questions and info blocks'}{' '}
              understand. Copy a snippet, then paste it where you are typing.
            </p>
          </div>
          <button className="btn btn--icon btn--ghost" onClick={onClose} aria-label="Close help">
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="drawer__body">
          <Section title="Markdown" open>
            <p>Text formatting in bodies{lab ? ', hints and solutions' : ''}.</p>
            <Snippet
              label="formatting"
              code={'**bold**  *italic*  `code`  [a link](https://example.com)'}
            />
            <Snippet
              label="lists"
              code={'1. First step\n2. Second step\n\n- a bullet\n- another'}
            />
            <Snippet label="a code block" code={'```\nshow ip interface brief\n```'} />
            <Snippet label="a note" code={'> Keep this manual open on your iPad.'} />
            <Snippet label="a table" code={'| Port | VLAN |\n| ---- | ---- |\n| 1    | 10   |'} />
            <p className="muted small">
              Links open in a new tab. HTML, scripts and styles are removed.
            </p>
          </Section>

          <Section title="Placeholders">
            <p>
              <code>{'{{ NAME }}'}</code> is replaced for each participant: in titles, bodies,
              hints, solutions{lab ? ' and checkpoint prompts and answers' : ' and questions'}.
            </p>
            <table className="help-table">
              <tbody>
                {BUILTIN_PLACEHOLDERS.map((n) => (
                  <tr key={n}>
                    <td>
                      <code>{`{{ ${n} }}`}</code>
                    </td>
                    <td>{PLACEHOLDER_HELP[n] || 'built in'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              Your own placeholders are the ones in the <strong>Variables</strong> tab: each is a
              formula worked out per seat.
            </p>
            <Snippet label="a placeholder" code={'Connect to switch port **{{ PORT_NUM }}**.'} />
          </Section>

          <Section title="Formulas (variables)">
            <p>
              Numbers, <code>{"'text'"}</code>, <code>+ - * / %</code> and brackets. <code>+</code>{' '}
              joins text when either side is text. Use earlier variables by name, and:
            </p>
            <table className="help-table">
              <tbody>
                {BUILTIN_IDENTIFIERS.map((n) => (
                  <tr key={n}>
                    <td>
                      <code>{n}</code>
                    </td>
                    <td>{IDENTIFIER_HELP[n] || 'built in'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="help-table">
              <tbody>
                {FUNCTION_NAMES.map((n) => (
                  <tr key={n}>
                    <td>
                      <code>{n}()</code>
                    </td>
                    <td>
                      {FUNCTION_HELP[n]?.[0] || ''}
                      {FUNCTION_HELP[n]?.[1] && (
                        <div className="muted small">
                          <code>{FUNCTION_HELP[n][1]}</code>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Snippet label="an IP address formula" code={"'10.0.' + seat + '.10'"} />
            <Snippet
              label="a username formula"
              code={"lower(initials(first_name + ' ' + last_name)) + pad(seat, 2)"}
            />
          </Section>

          {lab && (
            <Section title="Checkpoints">
              <p>
                A checkpoint holds the next steps back until the participant enters the right value.
              </p>
              <p>
                <strong>Exact value</strong>: the answer (placeholders work) plus alternatives.
                Spacing and capitals do not matter.
              </p>
              <p>
                <strong>Matches a format</strong>: any value of the right shape, for things only the
                participant can see (a serial number, a MAC address):
              </p>
              <table className="help-table">
                <tbody>
                  {MASK_TOKENS.map(([t, d]) => (
                    <tr key={t}>
                      <td>
                        <code>{t}</code>
                      </td>
                      <td>{d}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Snippet label="a serial number format" code="XXXX.XXXX.XXXX" />
              <Snippet label="a MAC address format" code="XX:XX:XX:XX:XX:XX" />
              <p>
                <strong>Save the answer as</strong> a name (e.g. <code>SERIAL</code>) to use the
                value from the next step on as <code>{'{{ SERIAL }}'}</code>.
              </p>
            </Section>
          )}

          <Section title="Images">
            <p>
              Upload images in the <strong>Images</strong> tab, then refer to them by name. A
              placeholder in the name gives each seat its own picture.
            </p>
            <Snippet label="an image" code={'![Front panel](switch-front.png)'} />
            <Snippet label="a per-seat image" code={'![Your bench](bench-{{ SEAT_ID }}.png)'} />
          </Section>
        </div>
      </aside>
    </div>
  );
}
