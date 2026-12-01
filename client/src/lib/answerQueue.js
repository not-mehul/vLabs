/**
 * The durable side of exam autosave (answerSaver.js): the latest change of
 * each answer, per session + seat, in IndexedDB, so answers typed while the
 * network was down survive a reload or a closed tab and are sent when the
 * page comes back. One record per (scope, key): { value, seq, at, saved }.
 * Saved records keep their sequence number (later saves must count on from
 * it) and drop their value.
 *
 * Falls back to memory when IndexedDB is unavailable (private browsing on
 * some browsers): autosave then works as before, just not across reloads.
 */

const DB_NAME = 'vlabs-answers';
const STORE = 'answers';

/** The scope of a participant token: "<session>:<participant>" (from its payload). */
export function tokenScope(token) {
  try {
    const part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part));
    return `${claims.session}:${claims.sub}`;
  } catch {
    return 'unknown';
  }
}

/** This browser's id for autosave order stamps (kept in localStorage). */
export function deviceId() {
  const fresh = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  try {
    let id = localStorage.getItem('vlabs.device');
    if (!id) {
      id = fresh();
      localStorage.setItem('vlabs.device', id);
    }
    return id;
  } catch {
    return fresh();
  }
}

/** An in-memory queue with the same interface (tests; no IndexedDB). */
export function memoryQueue() {
  const records = new Map();
  return {
    records,
    async load() {
      return [...records.values()].sort((a, b) => a.at - b.at);
    },
    async put(r) {
      records.set(r.key, { ...r });
    },
    async markSaved(key, seq) {
      const r = records.get(key);
      if (r && r.seq === seq) records.set(key, { ...r, value: null, saved: true });
    },
  };
}

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: ['scope', 'key'] });
        store.createIndex('scope', 'scope');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(mode, run) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const result = run(t.objectStore(STORE));
        t.oncomplete = () => resolve(result?.result ?? result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

/** The IndexedDB queue for one seat (scope), or a memory queue if IndexedDB is unavailable. */
export function answerQueue(scope) {
  if (typeof indexedDB === 'undefined') return memoryQueue();
  const fallback = memoryQueue();
  let broken = false;
  const guard =
    (fn, alt) =>
    (...args) =>
      broken
        ? alt(...args)
        : fn(...args).catch(() => {
            broken = true;
            return alt(...args);
          });
  return {
    load: guard(
      () =>
        tx('readonly', (s) => s.index('scope').getAll(scope)).then((rows) =>
          rows
            .map(({ key, value, seq, at, saved }) => ({ key, value, seq, at, saved }))
            .sort((a, b) => a.at - b.at),
        ),
      fallback.load,
    ),
    put: guard((r) => tx('readwrite', (s) => s.put({ ...r, scope })), fallback.put),
    markSaved: guard(
      (key, seq) =>
        tx('readwrite', (s) => {
          const get = s.get([scope, key]);
          get.onsuccess = () => {
            const r = get.result;
            if (r && r.seq === seq) s.put({ ...r, value: null, saved: true });
          };
        }),
      fallback.markSaved,
    ),
  };
}
