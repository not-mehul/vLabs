/**
 * k6 join storm: a whole class joining at once from ONE address (one NAT),
 * some typing the room code wrong first (load/README.md). Item 11 of the
 * 1.20.0 release:
 *
 *   100 joins within 60 s, 20% with a mistyped code first
 *   → 100 seats, zero 429 for the correct code
 *
 *   k6 run -e BASE=https://vlabs.local -e ROOM=123456 load/join-storm.js
 *
 * ROOM: a lab or exam session launched beforehand with room for 100 seats.
 * SEATS and TYPO_RATE override the defaults.
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = (__ENV.BASE || 'https://vlabs.local').replace(/\/$/, '');
const ROOM = __ENV.ROOM;
const SEATS = Number(__ENV.SEATS || 100);
const TYPO_RATE = Number(__ENV.TYPO_RATE || 0.2);

const seats = new Counter('seats_joined');
const throttledCorrect = new Counter('throttled_correct_code');
const typos = new Counter('mistyped_codes');

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: {
    storm: {
      executor: 'shared-iterations',
      vus: SEATS,
      iterations: SEATS,
      maxDuration: '60s',
    },
  },
  thresholds: {
    seats_joined: [`count==${SEATS}`],
    throttled_correct_code: ['count==0'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };

/** A six-digit code one digit off the real one (a typo, not a random guess). */
function typo(code) {
  const i = Math.floor(Math.random() * code.length);
  const d = (Number(code[i]) + 1 + Math.floor(Math.random() * 8)) % 10;
  return code.slice(0, i) + d + code.slice(i + 1);
}

export function setup() {
  if (!/^\d{6}$/.test(ROOM || '')) throw new Error('Set ROOM to the six-digit room code');
}

export default function () {
  // A distinct name per join (one iteration per VU here, but be safe).
  const body = (code) =>
    JSON.stringify({ room_code: code, first_name: 'Storm', last_name: `Seat ${__VU}-${__ITER}` });
  if (Math.random() < TYPO_RATE) {
    typos.add(1);
    const wrong = http.post(`${BASE}/api/participant/join`, body(typo(ROOM)), json);
    check(wrong, { 'typo refused': (r) => r.status === 401 || r.status === 429 });
  }
  const res = http.post(`${BASE}/api/participant/join`, body(ROOM), json);
  if (res.status === 429) throttledCorrect.add(1);
  if (check(res, { joined: (r) => r.status === 200 })) seats.add(1);
}
