// Live updates (1.22.0): the Server-Sent Events streams for monitors and
// participant devices, their access checks and the kill switch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './harness.js';

let h;
let lab; // { id, room_code }
before(async () => {
  h = await startServer();
  const tpls = (await h.call('/api/templates', { token: h.token })).data;
  const list = tpls.templates || tpls;
  lab = await h.launch(list.find((t) => t.kind === 'lab').id);
});
after(async () => {
  const { closeAllStreams } = await import('../src/lib/liveEvents.js');
  closeAllStreams();
  h.close();
});

/** Open a stream; returns { res, next(event) } where next waits for an event. */
async function openStream(path, token, headers = {}) {
  const ctrl = new AbortController();
  const res = await fetch(h.base + path, {
    headers: { authorization: `Bearer ${token}`, ...headers },
    signal: ctrl.signal,
  });
  if (!res.ok) return { res, close: () => ctrl.abort() };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const queue = [];
  let done = false;
  async function pump() {
    try {
      for (;;) {
        const { value, done: d } = await reader.read();
        if (d) break;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block);
          const data = /^data: (.+)$/m.exec(block);
          if (ev) queue.push({ event: ev[1], data: data ? JSON.parse(data[1]) : null });
        }
      }
    } catch {
      /* aborted */
    }
    done = true;
  }
  pump();
  async function next(name, ms = 3000) {
    const until = Date.now() + ms;
    for (;;) {
      const i = queue.findIndex((e) => e.event === name);
      if (i >= 0) return queue.splice(i, 1)[0];
      if (done) throw new Error(`stream closed before "${name}"`);
      if (Date.now() > until) throw new Error(`no "${name}" within ${ms} ms`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  return { res, next, isDone: () => done, close: () => ctrl.abort() };
}

test('live: a monitor stream opens, is not compressed, and hears a join', async () => {
  const s = await openStream(`/api/sessions/${lab.id}/events`, h.token, {
    'accept-encoding': 'gzip, br',
  });
  try {
    assert.equal(s.res.status, 200);
    assert.match(s.res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(s.res.headers.get('content-encoding'), null);
    assert.match(s.res.headers.get('cache-control'), /no-transform/);
    const ready = await s.next('ready');
    assert.equal(ready.data.session, lab.id);
    await h.join(lab.room_code, 'Live', 'Joiner');
    await s.next('change');
  } finally {
    s.close();
  }
});

test('live: streams need a valid token; one session cannot be watched as another', async () => {
  const anon = await fetch(`${h.base}/api/sessions/${lab.id}/events`);
  assert.equal(anon.status, 401);
  const missing = await openStream('/api/sessions/999999/events', h.token);
  assert.equal(missing.res.status, 404);
  const seatless = await fetch(`${h.base}/api/participant/events`);
  assert.equal(seatless.status, 401);
});

test('live: a participant hears the instructor, then the kill switch ends the stream', async () => {
  const other = await h.launch(await firstLabTemplate());
  const seat = await h.join(other.room_code, 'Kill', 'Switch');
  const s = await openStream('/api/participant/events', seat.token);
  try {
    assert.equal(s.res.status, 200);
    await s.next('ready');
    // A break (an instructor write) reaches the participant…
    const brk = await h.call(`/api/sessions/${other.id}/break`, {
      method: 'POST',
      token: h.token,
      body: { on: true, message: 'Ten minutes' },
    });
    assert.equal(brk.status, 200);
    await s.next('change');
    // …and ending the session ends the stream with the REST API's code.
    const term = await h.call(`/api/sessions/${other.id}/terminate`, {
      method: 'POST',
      token: h.token,
    });
    assert.equal(term.status, 200);
    const end = await s.next('end');
    assert.equal(end.data.code, 'SESSION_ENDED');
    for (let i = 0; i < 50 && !s.isDone(); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(s.isDone(), 'the server closed the stream');
  } finally {
    s.close();
  }
});

test('live: a seat may hold only a few streams at once', async () => {
  const seat = await h.join(lab.room_code, 'Many', 'Tabs');
  const open = [];
  try {
    for (let i = 0; i < 4; i += 1) {
      const s = await openStream('/api/participant/events', seat.token);
      assert.equal(s.res.status, 200);
      open.push(s);
    }
    const fifth = await openStream('/api/participant/events', seat.token);
    assert.equal(fifth.res.status, 429);
    assert.equal((await fifth.res.json()).code, 'TOO_MANY_STREAMS');
  } finally {
    for (const s of open) s.close();
  }
});

async function firstLabTemplate() {
  const tpls = (await h.call('/api/templates', { token: h.token })).data;
  return (tpls.templates || tpls).find((t) => t.kind === 'lab').id;
}

/** True if `name` arrives within `ms` (no throw). */
async function arrives(s, name, ms) {
  try {
    await s.next(name, ms);
    return true;
  } catch {
    return false;
  }
}

test('live: a seat hears its own instructor changes, not other seats', async () => {
  const room = await h.launch(await firstLabTemplate());
  const a = await h.join(room.room_code, 'Seat', 'Alpha');
  const b = await h.join(room.room_code, 'Seat', 'Bravo');
  const sa = await openStream('/api/participant/events', a.token);
  const sb = await openStream('/api/participant/events', b.token);
  const mon = await openStream(`/api/sessions/${room.id}/events`, h.token);
  try {
    await Promise.all([sa.next('ready'), sb.next('ready'), mon.next('ready')]);
    // Bravo's own action reaches the monitor only.
    const help = await h.call('/api/participant/help', {
      method: 'POST',
      token: b.token,
      body: { on: true },
    });
    assert.equal(help.status, 200);
    await mon.next('change');
    assert.equal(await arrives(sa, 'change', 900), false, 'Alpha was not woken');
    assert.equal(await arrives(sb, 'change', 100), false, "Bravo's own write is not echoed");
    // The instructor answering Bravo reaches Bravo (and the monitor), not Alpha.
    const pid = await h.participantId(room.id, b.seat_number);
    const answered = await h.call(`/api/sessions/${room.id}/participants/${pid}/help`, {
      method: 'DELETE',
      token: h.token,
    });
    assert.equal(answered.status, 200);
    await sb.next('change');
    await mon.next('change');
    assert.equal(await arrives(sa, 'change', 900), false, 'Alpha was not woken');
  } finally {
    sa.close();
    sb.close();
    mon.close();
  }
});
