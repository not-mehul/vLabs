import { createContext, useEffect, useRef, useState } from 'react';
import { createSseParser } from '../lib/sse.js';

/**
 * Live updates (1.22.0) for a monitor: SessionMonitor provides it, and
 * `usePolling(task, ms, { live: true })` below it refetches on every change
 * and polls slowly while the stream is up.
 */
export const LiveContext = createContext({ connected: false, kick: 0 });

/** Polling interval while the live stream is up (a safety net only). */
export const LIVE_FALLBACK_MS = 30_000;

/**
 * Hold a live-update stream (server/src/lib/liveEvents.js) open on `path`
 * (e.g. `/sessions/4/events`, `/participant/events`) with `token`.
 *
 * Read with fetch rather than EventSource so the token goes in the
 * Authorization header, never in a URL. Reconnects with backoff (1 s → 30 s)
 * after a network drop; stops for good on 401/403/404 or an `end` event (the
 * caller's own requests then see the same refusal and show it).
 *
 * Returns `{ connected, kick }`: `kick` counts `change` events, for effects
 * that refetch when it moves. `onChange` / `onEnd` are optional callbacks.
 */
export function useLiveUpdates(path, token, { onChange, onEnd, enabled = true } = {}) {
  const [connected, setConnected] = useState(false);
  const [kick, setKick] = useState(0);
  const handlers = useRef({ onChange, onEnd });
  useEffect(() => {
    handlers.current = { onChange, onEnd };
  }, [onChange, onEnd]);

  useEffect(() => {
    if (!enabled || !token || !path || typeof fetch !== 'function') return undefined;
    let stopped = false;
    let ctrl = null;
    let wait = null;

    async function run() {
      let retry = 1000;
      while (!stopped) {
        ctrl = new AbortController();
        try {
          const res = await fetch(`/api${path}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: ctrl.signal,
            cache: 'no-store',
          });
          if ([401, 403, 404].includes(res.status)) {
            stopped = true;
            handlers.current.onEnd?.({ status: res.status });
            break;
          }
          if (!res.ok || !res.body) throw new Error(`live: ${res.status}`);
          setConnected(true);
          retry = 1000;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          const parser = createSseParser();
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const ev of parser.push(decoder.decode(value, { stream: true }))) {
              if (ev.event === 'change') {
                setKick((k) => k + 1);
                handlers.current.onChange?.(ev.data);
              } else if (ev.event === 'end') {
                stopped = true;
                handlers.current.onEnd?.(ev.data);
              }
            }
          }
        } catch {
          /* dropped or aborted: reconnect below unless stopped */
        }
        setConnected(false);
        if (stopped) break;
        await new Promise((resolve) => {
          wait = setTimeout(resolve, retry);
        });
        retry = Math.min(retry * 2, 30_000);
      }
    }
    run();
    return () => {
      stopped = true;
      clearTimeout(wait);
      ctrl?.abort();
    };
  }, [path, token, enabled]);

  return { connected, kick };
}
