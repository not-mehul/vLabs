/**
 * Exam autosave, built for 100 seats on one Raspberry Pi and for flaky Wi-Fi.
 *
 * - Debounced: a typed answer saves after SAVE_TIMING.idleMs without typing,
 *   and at least every SAVE_TIMING.maxWaitMs while typing goes on. Choices
 *   and blur save at once (`immediate`).
 * - One request in flight per seat. Changes made meanwhile are coalesced:
 *   only the newest value of each key is sent next.
 * - Every change is queued in durable storage first (answerQueue.js, per
 *   session + seat) and sent oldest first. Offline, it retries with backoff
 *   (and at once when the browser says it is back online); a reload replays
 *   whatever is still queued.
 * - Each save carries an order stamp { seq, client_at, device }, so the
 *   server ignores a replayed value older than the one it has.
 * - flushOnExit() sends what is pending with fetch keepalive (pagehide, tab
 *   hidden); the queue keeps it in case that does not land either.
 *
 * Framework-free and timer-injectable so the rules are unit-tested
 * (tests/answerSaver.test.js); pages/Exam.jsx wires it to React.
 */

export const SAVE_TIMING = Object.freeze({
  idleMs: 1500,
  maxWaitMs: 10_000,
  retryBaseMs: 2000,
  retryMaxMs: 30_000,
});

/** The server refuses this save for good (not worth retrying): drop it. */
const isRejected = (err) =>
  err && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;

/** The seat can no longer save at all (ended, signed out, handed in). */
const isFatal = (err) =>
  err &&
  (err.status === 401 ||
    (err.status === 403 && Boolean(err.code)) ||
    err.code === 'SUBMITTED' ||
    err.code === 'WRONG_KIND');

/**
 * @param {object} o
 * @param {(key, value, stamp) => Promise<object>} o.send       one save (throws on failure)
 * @param {(key, value, stamp) => void} [o.sendOnExit]          keepalive save
 * @param {{ load: () => Promise<object[]>, put: (r) => Promise, markSaved: (key, seq) => Promise }} o.queue
 * @param {string} o.device                                    this browser's id
 * @param {(state: 'idle'|'saving'|'saved'|'offline') => void} [o.onState]
 * @param {(key, value, response) => void} [o.onSaved]
 * @param {(key, err) => void} [o.onRejected]                  a save refused for good
 * @param {(err) => void} [o.onFatal]                          the seat cannot save any more
 * @param {{ set, clear, now }} [o.timers]
 */
export function createAnswerSaver(o) {
  const timers = o.timers || {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id),
    now: () => Date.now(),
  };
  const pending = new Map(); // key → { value, seq, at, since }
  const seqs = new Map(); // key → last seq used on this device
  let inflight = null; // { key, seq }
  let timer = null;
  let lastChange = 0;
  let failures = 0;
  let offline = false;
  let stopped = false;
  let flushing = false;
  // A flush sends the changes made up to when it started (so someone typing
  // on does not turn it into a request per round trip); flush() sends all.
  let flushUpTo = 0;
  let waiters = [];
  let state = 'idle';

  const setState = (s) => {
    if (s !== state) {
      state = s;
      o.onState?.(s);
    }
  };

  const stampOf = (e) => ({ seq: e.seq, client_at: e.at, device: o.device });

  function settleWaiters(ok) {
    const w = waiters;
    waiters = [];
    for (const resolve of w) resolve(ok);
  }

  /** When the next flush is due: idle after the last change, or the oldest change's max wait. */
  function schedule() {
    if (stopped) return;
    if (timer) timers.clear(timer);
    timer = null;
    if (!pending.size || inflight) return;
    if (offline) {
      const wait = Math.min(SAVE_TIMING.retryMaxMs, SAVE_TIMING.retryBaseMs * 2 ** (failures - 1));
      timer = timers.set(() => flushNow(), wait);
      return;
    }
    const now = timers.now();
    const oldest = Math.min(...[...pending.values()].map((e) => e.since));
    const due = Math.min(lastChange + SAVE_TIMING.idleMs, oldest + SAVE_TIMING.maxWaitMs);
    timer = timers.set(() => flushNow(), Math.max(0, due - now));
  }

  /** Send everything pending now, one request at a time, oldest first. */
  async function pump() {
    if (inflight || stopped) return;
    if (!pending.size) {
      flushing = false;
      flushUpTo = 0;
      if (state !== 'idle') setState('saved');
      settleWaiters(true);
      return;
    }
    const due = [...pending.entries()]
      .filter(([, e]) => e.at <= flushUpTo)
      .sort((a, b) => a[1].at - b[1].at);
    if (!due.length) {
      flushing = false;
      flushUpTo = 0;
      schedule();
      return;
    }
    const [key, entry] = due[0];
    inflight = { key, seq: entry.seq };
    setState('saving');
    try {
      const res = await o.send(key, entry.value, stampOf(entry));
      failures = 0;
      offline = false;
      const now = pending.get(key);
      if (now && now.seq === entry.seq) pending.delete(key);
      await o.queue.markSaved(key, entry.seq).catch(() => {});
      o.onSaved?.(key, entry.value, res);
    } catch (err) {
      if (isFatal(err)) {
        inflight = null;
        stop();
        o.onFatal?.(err);
        settleWaiters(false);
        return;
      }
      if (isRejected(err)) {
        const now = pending.get(key);
        if (now && now.seq === entry.seq) pending.delete(key);
        await o.queue.markSaved(key, entry.seq).catch(() => {});
        o.onRejected?.(key, err);
      } else {
        // Network down, server busy (429/5xx): keep it and retry with backoff.
        failures += 1;
        offline = true;
        inflight = null;
        flushing = false;
        flushUpTo = 0;
        setState('offline');
        settleWaiters(false);
        schedule();
        return;
      }
    }
    inflight = null;
    if (flushing) pump();
    else schedule();
  }

  function flushNow(upTo = timers.now()) {
    if (stopped) return;
    if (timer) timers.clear(timer);
    timer = null;
    flushing = true;
    flushUpTo = Math.max(flushUpTo, upTo);
    pump();
  }

  function stop() {
    stopped = true;
    if (timer) timers.clear(timer);
    timer = null;
  }

  return {
    /** Record a change (queued durably first) and schedule its save. */
    change(key, value, { immediate = false } = {}) {
      if (stopped) return;
      const now = timers.now();
      const seq = (seqs.get(key) || 0) + 1;
      seqs.set(key, seq);
      const since = pending.get(key)?.since ?? now;
      const entry = { value, seq, at: now, since };
      pending.set(key, entry);
      lastChange = now;
      o.queue.put({ key, value, seq, at: now, saved: false }).catch(() => {});
      if (state !== 'offline') setState('saving');
      if (immediate) flushNow();
      else if (!flushing) schedule();
    },

    /**
     * Save everything pending now. Resolves true once all of it is on the
     * server, false if it could not be (offline, or the seat ended).
     */
    flush() {
      if (stopped) return Promise.resolve(!pending.size);
      if (!pending.size && !inflight) return Promise.resolve(true);
      const done = new Promise((resolve) => waiters.push(resolve));
      offline = false;
      flushNow(Infinity);
      return done;
    },

    /** The page is going away: send what is pending with keepalive (the queue keeps it too). */
    flushOnExit() {
      if (stopped) return;
      for (const [key, e] of pending) o.sendOnExit?.(key, e.value, stampOf(e));
    },

    /** The browser is back online: retry at once. */
    online() {
      if (offline && pending.size) {
        failures = 0;
        flushNow();
      }
    },

    /** Replay what an earlier page left in the queue (oldest first), and continue its sequence numbers. */
    async start() {
      const records = await o.queue.load().catch(() => []);
      for (const r of records) {
        seqs.set(r.key, Math.max(seqs.get(r.key) || 0, r.seq));
        if (!r.saved && !pending.has(r.key)) {
          pending.set(r.key, { value: r.value, seq: r.seq, at: r.at, since: r.at });
        }
      }
      // Everything replayed is due now (its time may even be "later" than
      // this page's clock, after a clock change).
      if (pending.size) flushNow(Math.max(timers.now(), ...[...pending.values()].map((e) => e.at)));
      return Object.fromEntries([...pending].map(([k, e]) => [k, e.value]));
    },

    /** Values changed here but not yet on the server (to keep over a reload of the page data). */
    pendingValues() {
      return Object.fromEntries([...pending].map(([k, e]) => [k, e.value]));
    },

    get state() {
      return state;
    },

    stop,
  };
}
