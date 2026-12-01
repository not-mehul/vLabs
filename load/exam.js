/**
 * k6 load test: a full exam class autosaving long answers while instructors
 * watch (load/README.md). Item 12 of the 1.20.0 release:
 *
 *   100 seats + 3 monitors for 10 minutes
 *   answer save p95 < 300 ms, p99 < 1 s · monitor p95 < 800 ms
 *   zero 5xx · (event-loop lag p99 < 200 ms: read the server's log, LOG_EVENT_LOOP=1)
 *
 *   k6 run -e BASE=https://vlabs.local -e ROOM=123456 -e SESSION=42 \
 *          -e USER=instructor -e PASS='…' load/exam.js
 *
 * ROOM / SESSION: an exam session launched beforehand from a template whose
 * first section holds at least one long-answer question (the sample exam
 * does). SEATS, MONITORS and DURATION override the defaults. Every seat
 * comes from the machine running k6, i.e. one IP, as a class behind one NAT.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE || 'https://vlabs.local').replace(/\/$/, '');
const ROOM = __ENV.ROOM;
const SESSION = __ENV.SESSION;
const SEATS = Number(__ENV.SEATS || 100);
const MONITORS = Number(__ENV.MONITORS || 3);
const DURATION = __ENV.DURATION || '10m';

const saveTime = new Trend('answer_save_ms', true);
const monitorTime = new Trend('monitor_ms', true);
const serverErrors = new Counter('server_errors_5xx');

export const options = {
  insecureSkipTLSVerify: true, // the Pi's internal CA
  scenarios: {
    seats: {
      executor: 'per-vu-iterations',
      vus: SEATS,
      iterations: 1,
      maxDuration: DURATION,
      exec: 'seat',
    },
    monitors: {
      executor: 'constant-vus',
      vus: MONITORS,
      duration: DURATION,
      exec: 'monitor',
    },
  },
  thresholds: {
    answer_save_ms: ['p(95)<300', 'p(99)<1000'],
    monitor_ms: ['p(95)<800'],
    server_errors_5xx: ['count==0'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };
const auth = (token) => ({
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
});
const durationMs = () => {
  const m = /^(\d+)(s|m|h)$/.exec(DURATION);
  const n = m ? Number(m[1]) : 600;
  return n * ({ s: 1000, m: 60_000, h: 3_600_000 }[m ? m[2] : 's'] || 1000);
};

function note(res) {
  if (res.status >= 500) serverErrors.add(1);
  return res;
}

export function setup() {
  if (!ROOM || !SESSION) throw new Error('Set ROOM (room code) and SESSION (session id)');
  const login = http.post(
    `${BASE}/api/auth/login`,
    JSON.stringify({ username: __ENV.USER || 'instructor', password: __ENV.PASS || '' }),
    json,
  );
  if (login.status !== 200) throw new Error(`Instructor login failed: ${login.status}`);
  return { instructor: login.json('token') };
}

/** One participant: join, find the long questions, type into them for the whole test. */
export function seat() {
  const joined = note(
    http.post(
      `${BASE}/api/participant/join`,
      JSON.stringify({ room_code: ROOM, first_name: 'Load', last_name: `Seat ${__VU}` }),
      json,
    ),
  );
  if (!check(joined, { joined: (r) => r.status === 200 })) return;
  const token = joined.json('token');
  const exam = note(http.get(`${BASE}/api/participant/exam`, auth(token)));
  const keys = [];
  for (const sec of exam.json('sections') || []) {
    for (const it of sec.items || []) if (it.key && it.type === 'long') keys.push(it.key);
  }
  if (!keys.length) throw new Error('The exam needs a long-answer question in its first section');

  const end = Date.now() + durationMs() - 5000;
  let text = '';
  let lastPoll = Date.now();
  while (Date.now() < end) {
    // A debounced client saves after 1.5 s idle, at least every 10 s: a save
    // every 2–4 s per seat while typing.
    text += ' The quick brown fox jumps over the lazy dog.';
    const res = note(
      http.put(
        `${BASE}/api/participant/exam/answer`,
        JSON.stringify({ key: keys[0], value: text.slice(-4000) }),
        auth(token),
      ),
    );
    saveTime.add(res.timings.duration);
    check(res, { saved: (r) => r.status === 200 });
    if (Date.now() - lastPoll > 15_000) {
      note(http.get(`${BASE}/api/participant/status`, auth(token)));
      lastPoll = Date.now();
    }
    sleep(2 + Math.random() * 2);
  }
}

/** One instructor tab on the exam monitor (it refreshes every 5 s). */
export function monitor(data) {
  const res = note(http.get(`${BASE}/api/sessions/${SESSION}`, auth(data.instructor)));
  monitorTime.add(res.timings.duration);
  check(res, { monitor: (r) => r.status === 200 });
  sleep(5);
}
