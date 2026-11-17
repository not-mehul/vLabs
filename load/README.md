# Load tests

Scripts that put a vLabs server under the load of a real class, to check a
Raspberry Pi (or any host) before relying on it. Run them from a laptop on
the same network as the Pi; every request then comes from one address, as a
class behind one NAT does.

| Script                                                                          | What it does                                                                                             | Pass when                                                                                        |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`join-storm.js`](join-storm.js) (k6)                                           | 100 joins within 60 s, 20% typing the room code wrong first                                              | 100 seats; zero `429` for the correct code                                                       |
| [`exam.js`](exam.js) (k6)                                                       | 100 exam seats autosaving a long answer every 2–4 s, plus 3 instructors on the monitor, for 10 minutes   | answer save p95 < 300 ms, p99 < 1 s; monitor p95 < 800 ms; zero 5xx; event-loop lag p99 < 200 ms |
| [`../server/scripts/fsync-bench.mjs`](../server/scripts/fsync-bench.mjs) (Node) | Commits autosave-sized SQLite transactions on the server's own disk with `synchronous=FULL` and `NORMAL` | (numbers for choosing `DB_SYNCHRONOUS`)                                                          |

## Before you start

1. Install [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) on the
   laptop.
2. On the Pi, turn on the event-loop log and restart:
   `echo LOG_EVENT_LOOP=1 | sudo tee -a /etc/vlabs/vlabs.env && sudo systemctl restart vlabs`.
   Every 10 s the journal gets an `event_loop` line with `p50_ms`, `p99_ms`
   and `max_ms` (`journalctl -u vlabs -f | grep event_loop`). Remove the line
   afterwards.
3. Sign in to the portal and launch the sessions the tests use:
   - a **lab** session for the join storm (any lab; it must have room for 100
     seats, so a fresh one);
   - an **exam** session from a template whose first section has a
     long-answer question (the sample exam does), for `exam.js`.
     Note each room code, and the exam session's id (the number in the
     monitor's address, `/instructor/sessions/<id>`).

## Running

```sh
# Join storm
k6 run -e BASE=https://vlabs.local -e ROOM=123456 load/join-storm.js

# 100 seats autosaving + 3 monitors, 10 minutes
k6 run -e BASE=https://vlabs.local -e ROOM=654321 -e SESSION=42 \
       -e USER=instructor -e PASS='your password' load/exam.js

# Storage (on the Pi, against the SD card, as the service user)
sudo -u vlabs node /opt/vlabs/server/scripts/fsync-bench.mjs --dir /var/lib/vlabs
```

`exam.js` takes `SEATS`, `MONITORS` and `DURATION` (`10m`) too;
`join-storm.js` takes `SEATS` and `TYPO_RATE` (`0.2`). k6 prints each
threshold as passed or failed at the end. End the test sessions from the
portal afterwards (they are ordinary sessions).

To compare `DB_SYNCHRONOUS=FULL` with `NORMAL` under real load, set it in
`/etc/vlabs/vlabs.env`, restart, and run `exam.js` once with each.

## Results

Record runs here and in
[docs/PRODUCTION_READINESS.md](../docs/PRODUCTION_READINESS.md) (hardware,
storage, setting, numbers).

| Date | Hardware / storage | `DB_SYNCHRONOUS` | Test                   | Result   |
| ---- | ------------------ | ---------------- | ---------------------- | -------- |
|      | Pi 4, SD card      | FULL             | fsync-bench            | _to run_ |
|      | Pi 4, SD card      | NORMAL           | fsync-bench            | _to run_ |
|      | Pi 5, SD card      | FULL             | fsync-bench            | _to run_ |
|      | Pi 5, SD card      | NORMAL           | fsync-bench            | _to run_ |
|      | Pi 4, SD card      | default          | join-storm             | _to run_ |
|      | Pi 4, SD card      | FULL / NORMAL    | exam (100 + 3, 10 min) | _to run_ |
|      | Pi 5, SD card      | FULL / NORMAL    | exam (100 + 3, 10 min) | _to run_ |
