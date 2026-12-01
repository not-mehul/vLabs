import { monitorEventLoopDelay } from 'node:perf_hooks';
import { log } from './logger.js';

/**
 * LOG_EVENT_LOOP=1: every 10 s, one `event_loop` log line with the event
 * loop's delay over those 10 s (p50, p99 and max, in ms). How busy the one
 * Node process is under load (load/README.md: p99 should stay under 200 ms
 * with 100 seats autosaving).
 *
 * @returns {() => void} stop
 */
export function startEventLoopLog(intervalMs = 10_000) {
  const resolution = 10;
  const histogram = monitorEventLoopDelay({ resolution });
  histogram.enable();
  // The histogram records the time between its timer's runs; the lag is what
  // exceeds the timer's own period.
  const ms = (ns) => Math.max(0, Math.round((ns / 1e6 - resolution) * 10) / 10);
  const timer = setInterval(() => {
    log.info('event_loop', {
      p50_ms: ms(histogram.percentile(50)),
      p99_ms: ms(histogram.percentile(99)),
      max_ms: ms(histogram.max),
      window_s: intervalMs / 1000,
    });
    histogram.reset();
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    histogram.disable();
  };
}
