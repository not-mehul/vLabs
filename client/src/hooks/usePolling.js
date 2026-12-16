import { useContext, useEffect, useRef } from 'react';
import { LiveContext, LIVE_FALLBACK_MS } from './useLiveUpdates.js';

/**
 * Run `task` now and then every `intervalMs` (the monitors' live views). A
 * tick is skipped while the tab is hidden, and the task runs again as soon as
 * the tab is shown; a tick is also skipped while the previous run is still in
 * flight, so a slow server never has one tab's requests piling up.
 *
 * With `{ live: true }` inside a LiveContext (the monitor's live-update
 * stream, 1.22.0) the task also runs on every change event (once more after
 * an in-flight run, if one arrives meanwhile), and the interval drops to a
 * slow safety net while the stream is connected.
 *
 * `task` gets `isCurrent()`, false once the component has unmounted or `task`
 * has changed: a late answer for an old view can be dropped. A new `task`
 * (new dependencies) starts over with an immediate run. The task reports its
 * own errors.
 *
 * @param {(isCurrent: () => boolean) => Promise<void>} task stable (useCallback)
 * @param {number} intervalMs
 * @param {{ live?: boolean }} [options]
 */
export function usePolling(task, intervalMs, { live = false } = {}) {
  const liveState = useContext(LiveContext);
  const connected = live && liveState.connected;
  const kick = live ? liveState.kick : 0;
  const every = connected ? Math.max(intervalMs, LIVE_FALLBACK_MS) : intervalMs;
  const tickRef = useRef(null);

  useEffect(() => {
    let stopped = false;
    let running = false;
    let again = false;
    const isCurrent = () => !stopped;
    // `fromChange`: a live change event; if a run is in flight it runs once
    // more afterwards (that run may have read the state before the change).
    const tick = async (fromChange = false) => {
      if (stopped || document.visibilityState === 'hidden') return;
      if (running) {
        if (fromChange) again = true;
        return;
      }
      running = true;
      try {
        await task(isCurrent);
      } catch {
        /* the task shows its own errors */
      } finally {
        running = false;
      }
      if (again && !stopped) {
        again = false;
        tick(true);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') tick();
    };
    tickRef.current = () => tick(true);
    tick();
    const timer = setInterval(() => tick(), every);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      tickRef.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [task, every]);

  useEffect(() => {
    if (kick) tickRef.current?.();
  }, [kick]);
}
