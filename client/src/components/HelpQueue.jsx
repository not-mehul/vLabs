import { useEffect, useRef, useState } from 'react';
import { fmtDuration } from '../lib/format.js';
import Icon from './Icon.jsx';

/** Remembered per browser: an instructor who mutes the chime keeps it muted. */
const SOUND_KEY = 'vlabs.helpSound';

/** Two short tones. Silent when the browser has no Web Audio or blocks it. */
function chime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const start = ctx.currentTime;
    [880, 1320].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = start + i * 0.16;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.4);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1000);
  } catch {
    /* no sound is fine */
  }
}

/**
 * The lab monitor's help queue: participants who pressed **Call instructor**,
 * longest wait first. Hidden while nobody is waiting. A new request plays a
 * chime (mutable) and puts the count in the tab title, so it is noticed from
 * across the room or another tab.
 *
 * @param {object} props
 * @param {Array} props.participants monitor participant views (help_requested_at, help_waiting_seconds)
 * @param {Array} props.sections section_distribution (titles for "where they are")
 * @param {boolean} props.canAnswer the viewer owns the session and it is live
 * @param {boolean} props.busy a monitor action is in flight
 * @param {(id: number) => void} props.onOpen open the participant drawer
 * @param {(p: object) => void} props.onAnswer mark the request as dealt with
 */
export default function HelpQueue({ participants, sections, canAnswer, busy, onOpen, onAnswer }) {
  const waiting = participants
    .filter((p) => p.help_requested_at)
    .sort((a, b) => (b.help_waiting_seconds || 0) - (a.help_waiting_seconds || 0));

  const [sound, setSound] = useState(() => {
    try {
      return localStorage.getItem(SOUND_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  function toggleSound() {
    setSound((on) => {
      try {
        localStorage.setItem(SOUND_KEY, on ? 'off' : 'on');
      } catch {
        /* the choice just won't be remembered */
      }
      return !on;
    });
  }

  // Chime for requests that arrive while the monitor is open, not for those
  // already waiting when it was opened. A cancelled and repeated request has
  // a new time, so it counts as new.
  const seenRef = useRef(null);
  const key = waiting.map((p) => `${p.id}@${p.help_requested_at}`).join('|');
  useEffect(() => {
    const ids = key ? key.split('|') : [];
    const seen = seenRef.current;
    seenRef.current = new Set(ids);
    if (seen && sound && ids.some((k) => !seen.has(k))) chime();
  }, [key, sound]);

  // "(2) vLabs": the waiting count in the tab title.
  const count = waiting.length;
  useEffect(() => {
    const strip = (t) => t.replace(/^\(\d+\) /, '');
    document.title = count ? `(${count}) ${strip(document.title)}` : strip(document.title);
    return () => {
      document.title = strip(document.title);
    };
  }, [count]);

  if (!count) return null;

  const where = (p) => {
    const i = p.current_section ?? p.furthest_section ?? 0;
    const title = sections?.[i]?.title;
    return `Section ${i + 1}${title ? `: ${title}` : ''}`;
  };

  return (
    <section className="panel help-queue" aria-labelledby="help-queue-title">
      <div className="panel__head help-queue__head">
        <h2 className="panel__title" id="help-queue-title">
          <Icon name="bell" size={16} />{' '}
          {count === 1 ? '1 participant needs help' : `${count} participants need help`}
        </h2>
        <button
          type="button"
          className="btn btn--xs btn--ghost"
          onClick={toggleSound}
          aria-pressed={sound}
          title="Play a sound when someone calls"
        >
          {sound ? 'Sound on' : 'Sound off'}
        </button>
      </div>
      <ul className="help-queue__list">
        {waiting.map((p) => (
          <li key={p.id} className="help-queue__item">
            <button
              type="button"
              className="help-queue__who"
              onClick={() => onOpen(p.id)}
              title="Open their progress"
            >
              <span className="seat-num">{p.seat_number}</span>
              <span className="help-queue__name">{p.name}</span>
              <span className="muted small help-queue__where">{where(p)}</span>
            </button>
            <span
              className={`help-queue__wait ${(p.help_waiting_seconds || 0) >= 300 ? 'text-warn' : 'muted'}`}
            >
              waiting {fmtDuration(p.help_waiting_seconds || 0)}
            </span>
            {canAnswer && (
              <button
                type="button"
                className="btn btn--sm btn--primary"
                onClick={() => onAnswer(p)}
                disabled={busy}
                aria-label={`Mark ${p.name} as helped`}
              >
                <Icon name="check" size={14} /> Mark helped
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
