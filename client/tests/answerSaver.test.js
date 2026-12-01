/** Exam autosave rules (client/src/lib/answerSaver.js), with fake timers. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnswerSaver, SAVE_TIMING } from '../src/lib/answerSaver.js';
import { memoryQueue } from '../src/lib/answerQueue.js';

/** Fake clock + timers: advance(ms) runs due timers in order. */
function fakeTimers() {
  let now = 1_000_000;
  let id = 0;
  const due = new Map();
  return {
    now: () => now,
    set: (fn, ms) => {
      id += 1;
      due.set(id, { fn, at: now + ms });
      return id;
    },
    clear: (i) => due.delete(i),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        due.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}
/** Let pending promise chains (fake requests, queue writes) run. */
async function settle() {
  for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
}

/** A fake server: records requests; `fail` makes the next sends fail. */
function fakeServer() {
  const s = {
    sent: [],
    inFlight: 0,
    maxInFlight: 0,
    failWith: null,
    async send(key, value, stamp) {
      s.inFlight += 1;
      s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
      await new Promise((r) => setImmediate(r));
      s.inFlight -= 1;
      if (s.failWith) throw s.failWith;
      s.sent.push({ key, value, ...stamp });
      return { ok: true, unlocked_section: 0 };
    },
  };
  return s;
}

function setup(extra = {}) {
  const timers = fakeTimers();
  const server = fakeServer();
  const queue = memoryQueue();
  const states = [];
  const saver = createAnswerSaver({
    send: (...a) => server.send(...a),
    queue,
    device: 'dev-1',
    timers,
    onState: (s) => states.push(s),
    ...extra,
  });
  return { timers, server, queue, saver, states };
}

test('typing saves after 1.5 s idle, once, with the latest value and an order stamp', async () => {
  const { timers, server, saver, states } = setup();
  for (const v of ['h', 'he', 'hel', 'hell', 'hello']) {
    saver.change('0.0', v);
    await timers.advance(300);
  }
  assert.equal(server.sent.length, 0);
  await timers.advance(SAVE_TIMING.idleMs);
  assert.deepEqual(
    server.sent.map((x) => x.value),
    ['hello'],
  );
  assert.equal(server.sent[0].seq, 5);
  assert.equal(server.sent[0].device, 'dev-1');
  assert.equal(typeof server.sent[0].client_at, 'number');
  assert.equal(states.at(-1), 'saved');
});

test('typing without a pause still saves at least every 10 s', async () => {
  const { timers, server, saver } = setup();
  for (let i = 0; i < 60; i += 1) {
    saver.change('0.0', `v${i}`);
    await timers.advance(500); // never 1.5 s idle
  }
  // 30 s of typing: a save at 10 s, 20 s and 30 s.
  assert.equal(server.sent.length, 3);
  assert.ok(server.sent.every((x, i) => i === 0 || x.seq > server.sent[i - 1].seq));
});

test('never more than one request in flight; changes meanwhile are coalesced', async () => {
  const { timers, server, saver } = setup();
  for (let k = 0; k < 10; k += 1) saver.change(`0.${k}`, 'x', { immediate: true });
  saver.change('0.0', 'newer');
  await timers.advance(SAVE_TIMING.idleMs * 2);
  assert.equal(server.maxInFlight, 1);
  const last = server.sent.filter((x) => x.key === '0.0').at(-1);
  assert.equal(last.value, 'newer');
});

test('offline: retries with backoff, says so, and saves when back', async () => {
  const { timers, server, saver, states } = setup();
  server.failWith = Object.assign(new Error('Network error'), { status: 0 });
  saver.change('0.0', 'typed offline', { immediate: true });
  await timers.advance(10);
  assert.equal(states.at(-1), 'offline');
  await timers.advance(SAVE_TIMING.retryBaseMs);
  await timers.advance(SAVE_TIMING.retryBaseMs * 2);
  assert.equal(server.sent.length, 0);
  server.failWith = null;
  saver.online();
  await timers.advance(10);
  assert.deepEqual(
    server.sent.map((x) => x.value),
    ['typed offline'],
  );
  assert.equal(states.at(-1), 'saved');
});

test('the queue keeps unsent answers; a new page replays them oldest first, counting on', async () => {
  const first = setup();
  first.server.failWith = Object.assign(new Error('Network error'), { status: 0 });
  first.saver.change('0.1', 'second key', { immediate: true });
  await first.timers.advance(5);
  first.saver.change('0.0', 'a');
  first.saver.change('0.0', 'ab');
  first.saver.stop(); // the tab closes

  // A reload: a new saver on the same queue.
  const timers = fakeTimers();
  const server = fakeServer();
  const saver = createAnswerSaver({
    send: (...a) => server.send(...a),
    queue: first.queue,
    device: 'dev-1',
    timers,
  });
  const replayed = await saver.start();
  assert.deepEqual(replayed, { 0.1: 'second key', '0.0': 'ab' });
  await timers.advance(10);
  assert.deepEqual(
    server.sent.map((x) => x.key),
    ['0.1', '0.0'],
    'oldest first',
  );
  assert.equal(server.sent[1].seq, 2);
  saver.change('0.0', 'abc', { immediate: true });
  await timers.advance(10);
  assert.equal(server.sent.at(-1).seq, 3, 'sequence numbers continue from the queue');
  assert.ok([...first.queue.records.values()].every((r) => r.saved));
});

test('flush() resolves true once everything is saved, false when it cannot be', async () => {
  const ok = setup();
  ok.saver.change('0.0', 'x');
  const done = ok.saver.flush();
  await ok.timers.advance(10);
  assert.equal(await done, true);

  const down = setup();
  down.server.failWith = Object.assign(new Error('Network error'), { status: 0 });
  down.saver.change('0.0', 'x');
  const failed = down.saver.flush();
  await down.timers.advance(10);
  assert.equal(await failed, false);
});

test('a save refused for good is dropped; the seat ending stops the saver', async () => {
  const rejected = [];
  const fatal = [];
  const { timers, server, saver } = setup({
    onRejected: (key) => rejected.push(key),
    onFatal: (err) => fatal.push(err.code),
  });
  server.failWith = Object.assign(new Error('Section is locked'), { status: 403 });
  saver.change('3.0', 'x', { immediate: true });
  await timers.advance(10);
  assert.deepEqual(rejected, ['3.0']);
  server.failWith = Object.assign(new Error('Submitted'), { status: 409, code: 'SUBMITTED' });
  saver.change('0.0', 'y', { immediate: true });
  await timers.advance(10);
  assert.deepEqual(fatal, ['SUBMITTED']);
  server.failWith = null;
  saver.change('0.0', 'z', { immediate: true });
  await timers.advance(SAVE_TIMING.retryMaxMs);
  assert.equal(server.sent.length, 0, 'stopped');
});

test('flushOnExit sends every pending answer with its stamp', async () => {
  const exits = [];
  const { saver } = setup({
    sendOnExit: (key, value, stamp) => exits.push({ key, value, ...stamp }),
  });
  saver.change('0.0', 'a');
  saver.change('0.1', 'b');
  saver.flushOnExit();
  assert.deepEqual(
    exits.map((e) => [e.key, e.value, e.seq]),
    [
      ['0.0', 'a', 1],
      ['0.1', 'b', 1],
    ],
  );
});
