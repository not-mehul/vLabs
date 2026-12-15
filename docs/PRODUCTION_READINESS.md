# vLabs production readiness

Scope: the whole system as of **1.20.0** — server, data layer,
authentication and authorisation, the lab and exam participant flows, the
instructor portal and its template editor, deployment on the Raspberry Pi
(systemd, Caddy, backups, updates) and CI. Checked 2026-11-30.

The full audit was done at 1.5.1 and re-checked at each release that changed
the exam model; a code-level audit at 1.18.1 is in
[CODEBASE_AUDIT.md](CODEBASE_AUDIT.md), and 1.19.0 fixes its findings. 1.20.0
follows [plans/RELEASE_1.20.md](plans/RELEASE_1.20.md). What each release
fixed is in [CHANGES.md](../CHANGES.md). This page is the current state.

## Verdict

**Ready for classroom production on the Raspberry Pi**, once the
[go-live checklist](#go-live-checklist) is done **and the 1.20.0 load tests
below have been run on the Pi model you use**. What remains below are design
trade-offs and features to plan for, not blockers for a LAN classroom. A
public/internet deployment needs the extra items marked **(hosted)**.

## Verification at 1.20.0

1.20.0 was written in an environment without the npm registry, so its new
dependency versions (Express 5, express-rate-limit 8, bcryptjs 3, Vite 8 with
@vitejs/plugin-react 6, react-router 7) are exercised by the tests
on a developer machine and in CI, not here. Rows marked _to run_ are for the
release PR.

| Check                                                                  | Result                                                                                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Server test suite (`npm test --prefix server`)                         | 149 tests; all pass on the old dependency set except the Express-5-only SPA test; _to run_ on the new set    |
| Client test suite (`npm test --prefix client`)                         | 61 / 61 pass (Markdown snapshot also checked against marked 18)                                              |
| Lint and format check (as CI)                                          | Clean (ESLint 9; eslint-plugin-react does not support ESLint 10 yet)                                        |
| Client production build (Vite 8)                                       | _to run_ (the bundle graph was checked with esbuild: the editor is only in its lazy chunk)                   |
| Upgrade: a database written by 1.18.1 (schema 12) started on 1.20.0     | Migrations 13–15 run; integrity and foreign-key checks ok; the app works on it (`migrations.test.js`)        |
| Browser checks: participant lab and exam, monitors, native editor, light and dark | _to run_                                                                                          |
| `npm audit --omit=dev` (server, client)                                | _to run_ after `npm install` (react-router 7 clears the two moderate advisories of 1.19.0)                   |

### Load tests (load/README.md) — _to run on a Pi 4 and a Pi 5_

| Test                                   | Target                                                    | Pi 4 (SD) | Pi 5 (SD) |
| -------------------------------------- | --------------------------------------------------------- | --------- | --------- |
| `fsync-bench.mjs`, `synchronous=FULL`  | (for choosing `DB_SYNCHRONOUS`)                           | _to run_  | _to run_  |
| `fsync-bench.mjs`, `synchronous=NORMAL`| (for choosing `DB_SYNCHRONOUS`)                           | _to run_  | _to run_  |
| `join-storm.js`                        | 100 seats, zero `429` for the correct code                | _to run_  | _to run_  |
| `exam.js`, 100 seats + 3 monitors, 10 min, FULL | save p95 < 300 ms, p99 < 1 s; monitor p95 < 800 ms; no 5xx; event-loop p99 < 200 ms | _to run_ | _to run_ |
| `exam.js`, as above, NORMAL            | as above                                                  | _to run_  | _to run_  |

`DB_SYNCHRONOUS` stays **FULL** by default; switch to NORMAL only if FULL
misses the targets on your Pi. The trade-off: NORMAL does not fsync each
commit, so a power cut can lose the last moments of writes (a few autosaves),
but never corrupts the database (WAL).

## Architecture in one paragraph

One Node 22 process (Express 5) serves the API and the built React SPA
(template editor included), bound to loopback behind Caddy, which terminates HTTPS with
its internal CA on the Pi. State is one SQLite file in WAL mode
(`/var/lib/vlabs`), including uploaded images. Instructors and participants
authenticate with separate JWT audiences; every participant request is
re-validated against the live session, so ending a session revokes access
instantly. Lab content is delivered progressively (locked sections never
leave the server); exam answers and checkpoint answers never leave the
server. systemd runs the service hardened (read-only system, no
capabilities), a nightly timer takes online backups, and `update.sh` does
backup → pull → build → restart → health check with code rollback.

This is the right shape for a single classroom box: no external services, one
file to back up, nothing to keep in sync. Its natural ceiling is one machine
(see [scale](#scale-and-capacity)).

## What is in place (verified)

- **Secrets and boot guard rails**: weak/placeholder/identical JWT secrets and
  creating the bootstrap account with the public default password are fatal in
  production.
- **Authentication**: bcrypt; constant-work login for unknown users; failed
  login throttling; instructor tokens revoked by password change or reset;
  separate participant/instructor token audiences; HS256 pinned. Only the
  admin account adds, resets or removes instructor accounts (1.20.0).
- **Session ownership**: any instructor can watch any session read-only; only
  its owner ends, extends, marks or changes it (`403 NOT_SESSION_OWNER`).
- **Session kill switch**: every participant request re-checks the session is
  live and the seat still exists.
- **Exam integrity**: exam seats are bound to the joining device; answers
  autosave (debounced, one request in flight per seat, queued on the device
  while offline and replayed in order; a late replay never overwrites a
  newer answer); ending the session hands in every open exam; the answer
  history keeps a snapshot every 30 s and the handed-in value.
- **Per-seat state** changes in one transaction from read to write
  (`updateParticipant`, enforced by lint), so simultaneous requests from one
  seat never lose each other's change.
- **Clock safety**: the Pi waits up to 90 s for NTP at boot; sessions are not
  launched on an unsynchronised clock without confirmation; a clock jump
  shifts running sessions' timers instead of expiring them.
- **IP protection**: progressive lab delivery; checkpoint answers, masks and
  exam answers never sent; `no-store` on content; no file downloads.
- **Browser hardening**: strict CSP without `unsafe-inline` or `unsafe-eval`,
  `frame-ancestors 'none'` and `X-Frame-Options: DENY` (nothing frames vLabs
  since 1.20.0, and no `postMessage` listener exists), HSTS, `nosniff`, no referrer; Markdown sanitised with DOMPurify;
  images type-sniffed server-side (no SVG/HTML); CSV exports neutralise
  spreadsheet formulas.
- **Sandboxed formulas**: a hand-written evaluator, no `eval`, whitelisted
  functions, length and depth caps; the template editor uses the same module.
- **Rate limiting** keyed on verified identity (seat / instructor), per-IP for
  anonymous routes; joins limited per network + room (owner can reset from
  the monitor), per network for codes that are not live rooms, and overall.
- **Imports**: `.zip` packages are checked before anything is inflated
  (entry names, 200 entries, 3 MB per image, 50 MB in all, 100:1 ratio).
- **Data safety**: durable writes (`synchronous=FULL` by default;
  `DB_SYNCHRONOUS=NORMAL` is faster on SD cards and can lose the last
  moments of writes on a power cut, never corrupting: measure with
  `load/README.md` before choosing); append-only template
  audit (DB triggers); sessions keep their own template copy, and pushing a
  new version moves work by stable id; archive-by-default; online backups;
  ordered, one-way migrations run on start.
- **Operations**: hardened systemd unit, graceful shutdown with WAL
  checkpoint, health endpoint used by Caddy and `update.sh`, code rollback on a
  failed update, structured logs without bodies or tokens, the Pi follows
  network changes (certificate and join addresses).

## Residual risks and recommendations

None of these block a LAN classroom deployment. Ordered by priority.

### Before go-live (operational, no code)

1. **Get backups off the SD card.** Nightly snapshots land on the same card as
   the database; a dead card loses both. Set `BACKUP_DIR` to a USB stick or
   network share in `/etc/vlabs/vlabs.env` and test one restore (DEPLOYMENT
   §1.7).
2. **Clock.** The Pi has no RTC. 1.20.0 waits for NTP at boot (90 s at
   most), warns on the dashboard and asks before launching while the clock
   is unsynchronised, and shifts running sessions when the clock jumps. Still
   give the Pi network time at boot, or add an RTC module: a session
   launched on a wrong clock anyway is only corrected by the jump.
3. **Change the bootstrap password and create named accounts** (the portal
   nags until you do). Keep the admin account's password safe: it is the only
   one that resets others in the portal.
4. **DHCP reservation** for the Pi, so the certificate's IP list stays stable
   (it is also refreshed at every boot and network change).

### Known limitations (design trade-offs)

5. **One admin, everyone else equal.** Any signed-in instructor can edit
   any template (templates are a shared workspace); only the admin account
   adds, resets or removes accounts. Fine for a small trusted
   team; finer roles are listed in DEPLOYMENT §2.5.
6. **Lab seats resume by name only** (documented trade-off; exam seats are
   device-bound). Someone could open a classmate's lab seat by typing their
   name. Low impact for labs.
7. **Instructor sign-out is client-side.** A copied instructor token stays
   valid for up to 12 h unless the password is changed or reset. Acceptable
   on a LAN; for a hosted deployment add server-side "sign out everywhere"
   (bump `token_version`) or shorten `JWT_INSTRUCTOR_TTL`. **(hosted)**
8. **No data retention.** Sessions, participants and answers are kept until
   deleted by hand. Decide a retention period (especially for exam results)
   and either delete sessions after exporting or add a retention job.
   Deleting is irreversible.
9. **react-router advisories**: resolved in 1.20.0 by the react-router 7
   upgrade. The app's one dynamic navigation target (the page to return to
   after signing in) also goes through its own guard
   (`client/src/lib/safePath.js`), which refuses absolute URLs, backslashes
   and dot segments.
10. **Exam anti-cheating features** are not in scope: no question or option
    shuffling, no per-student time limit (the session expiry is the limit),
    no lockdown or tab-switch detection. Use managed devices / Guided Access
    for high-stakes exams.
11. **Push after rebuilding a template.** Since 1.20.0 Markdown keeps stable
    ids (`> id:` lines), and a push that would keep fewer than half of a
    session's ids asks first (`409 LOW_ID_OVERLAP`). A template rebuilt by
    hand still pairs work up by position once confirmed.

### Scale and capacity

12. **One machine, one process.** Rate limits live in memory and the database
    is a local SQLite file, so the app cannot be load-balanced across
    processes as is. Measured at 1.5.1: 100 concurrent exam seats autosaving
    plus monitor polling sustained ~600 req/s (p95 228 ms) in a container,
    roughly 30× a real class (Pi ≈ 3–5× slower). 1.20.0 adds reproducible
    load tests for the Pi itself (see above). A session is capped at 100
    participants; several concurrent classes on one Pi are fine. Beyond one
    box (DEPLOYMENT Part 2) stay on a single VM.
13. **Room codes** are 6 digits with per-IP throttling of codes that are not
    live rooms (50 / 5 min; a class's typos never block the right code), adequate
    on a LAN. On the internet a distributed guesser could find live codes;
    consider longer codes or join-by-link. **(hosted)**

### Monitoring

14. Only `/api/health` and the journal exist. For a single classroom box that
    is enough (the instructor sees problems immediately). For hosted use, add
    uptime monitoring on `/api/health`, disk-space alerting, and log
    shipping. **(hosted)**

## Next steps

Planned work after 1.21.0. None of it blocks a classroom deployment; the
platform upgrades have dates attached, the features do not.

### Platform upgrades

1. **Node 24.** Node 22, which `install.sh` installs on the Pi (and CI
   tests on), reaches end of life on **2027-04-30**; Node 24 is LTS until
   2028-04-30. The move touches `install.sh` (NodeSource major), `update.sh`
   (its Node version check installs from NodeSource 22.x), the CI
   `node-version`, and the `engines` fields. better-sqlite3 should go from 11
   to its current major (13.x) at the same time, so a ready-made build exists
   for Node 24 on the Pi (arm64) instead of compiling on the device. Re-run
   the server suite, the 1.18.1 upgrade test and the load tests on the Pi
   afterwards. Do it well before April. (Node 26 has also been LTS since
   2026-10-28, until 2029-04-30, if you would rather skip a step.)
2. **React 19.** Dependabot has offered it (`react` and `react-dom` 19.x;
   the client is on 18.3). A contained upgrade (function components apart
   from `ErrorBoundary`, `createRoot`, a data router already, none of the
   APIs React 19 removes), but every screen should be checked in a browser
   afterwards: the participant lab and exam, both monitors, the template
   editor, sign-in and Admin, in light and dark.
3. **ESLint 10**, once eslint-plugin-react supports it
   ([jsx-eslint/eslint-plugin-react#3977](https://github.com/jsx-eslint/eslint-plugin-react/issues/3977);
   7.37.5 declares peer `eslint` up to ^9.7, and ESLint 10 makes `npm ci`
   fail). Then remove the ESLint ignore rule in `.github/dependabot.yml` and
   let the dev-tooling group update it.

### Features

4. **Live monitor updates.** Today the monitors poll every 5 s and a lab
   polls its status every 15 s. Pushing changes from the server (Server-Sent
   Events fit: one-way, same origin, already allowed by `connect-src 'self'`,
   one process so no message broker) would make **needs help**, breaks and
   progress feel instant and cut most of the polling load on the Pi in big
   classes. Keep polling as the fallback. An open stream must honour the
   kill switch: close it when the session ends or the seat is removed, just
   as `requireParticipant` refuses the next request today.
5. **Reports across classes.** Per template, over all its sessions: which
   checkpoints people get stuck on (attempts and wrong answers from
   `checkpoint_log`), average time per section (`section_times`), and hint
   and solution use. The data is already stored per participant; group it
   by the stable step ids (1.20.0) so classes that ran different template
   versions still line up. Respect any retention period you set (item 8).
6. **Markdown help inside the template editor.** The authoring reference is
   [TEMPLATE_GUIDE.md](TEMPLATE_GUIDE.md); a help panel in the editor with
   the syntax (placeholders, formulas, masks, checkpoints, images) and
   insertable examples would save switching to the docs.

## Go-live checklist

- [ ] `install.sh` run; `systemctl status vlabs caddy` both active
- [ ] Root certificate installed and fully trusted on every participant device
- [ ] Bootstrap password changed; named instructor accounts created
- [ ] `BACKUP_DIR` set to off-card storage; one restore rehearsed
- [ ] Pi has network time at boot (or an RTC); DHCP reservation set
- [ ] A dry run with two devices: join, complete a lab, take the sample exam,
      submit, mark, export
- [ ] The 1.20.0 load tests run on this Pi model (load/README.md); numbers
      recorded above
- [ ] `sudo apt install unattended-upgrades`; journald capped (DEPLOYMENT §1.7)
