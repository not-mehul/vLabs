# vLabs 1.20.0 — consolidated release spec

Save as `docs/plans/RELEASE_1.20.md`. Work on one branch, `release/1.20`, and open one PR into `main`.

## Ground rules

- Read the code before changing it. This spec was written from the README, docs and PR descriptions, not the source; where it guesses at a name or shape, the code wins. Note every such divergence in the PR description.
- One commit per numbered item below, each with its own tests, so the PR can be reviewed and bisected item by item.
- New migrations continue from PR #49's migration 13 (so 14, 15, …). Every migration is forward-only and covered by an upgrade test from a schema-12 database.
- Keep CI green after every commit: `npm run lint`, `npm run format:check`, `npm test`, client build, `check:studio` (until item 14 replaces it), production smoke test, `npm audit --omit=dev` with zero high/critical.
- Finish with version `1.20.0` in all three `package.json` files, a `CHANGES.md` entry (with an "Upgrading" note listing migrations and API changes), and updated README, DEPLOYMENT, TEMPLATE_GUIDE, EXAM_GUIDE and PRODUCTION_READINESS.

## Part A — consolidate open PRs

1. **Bring in PR #49 (1.19.0 audit fixes).** Rebase branch `ccr-0821dea2-oqslwv` onto `main` (or cherry-pick its two commits), resolve conflicts, keep every regression test. Its CHANGES entry stays as 1.19.0 history under the 1.20.0 entry.
2. **Dependency upgrades**, one commit per row, in this order. After each: install, regenerate the lockfile, run the full suite.

| Order | Source PR | Upgrade | Known breakage to handle |
| --- | --- | --- | --- |
| a | #44 | client-minor group | none expected |
| b | #43 | dev-tooling group | fix any new lint/format findings |
| c | #50 | dotenv 16 → 18 | newer dotenv logs on load; pass `quiet: true` |
| d | #40 | bcryptjs 2.4.3 → 3.0.3 | import style; prove existing `$2a$` hashes still verify (test with a hash created by 2.4.3) |
| e | #39 | express-rate-limit 7 → 8 | IPv6 handling changed for custom `keyGenerator`s; use the library's `ipKeyGenerator` helper for IP keys and drop any hand-rolled /64 logic that duplicates it |
| f | #48 | marked 15 → 18 | renderer/extension API; re-run Markdown, DOMPurify and round-trip tests; snapshot-compare the rendered sample lab and exam |
| g | #45 + #47 | vite 6 → 8, @vitejs/plugin-react 4 → 6 | together; check the Node engine requirement against the Pi's Node 22 and CI |
| h | #41 | express 4 → 5 | path syntax (the SPA catch-all `*` route must become a named wildcard), async errors now reach the error handler (remove redundant wrappers only if tests prove equivalence), removed deprecated APIs |
| i | #46 | tailwindcss 3 → 4 | first check whether Tailwind is used at all; if not, remove it instead of upgrading |
| j | — | react-router 6 → 7 | see item 6 |

After merge, close PR #49 and the Dependabot PRs as superseded (Dependabot closes its own once the versions match).

## Part B — security and data integrity

3. **Instructor creation is admin-only.** Apply `requireAdmin` to `POST /api/auth/instructors`. Hide "Add an instructor" from non-admins in the portal, and remove the hidden link on the login page. The Pi CLI (`vlabs-cli.sh instructors create`) keeps working. Tests: non-admin gets `403 ADMIN_ONLY`; admin succeeds.

4. **Portal ↔ Studio `postMessage` bridge.** Item 14 removes the iframe and so the bridge. Once it is gone, set CSP `frame-ancestors 'none'`. If any `postMessage` code survives (e.g. in the offline Studio), every listener must check `event.origin === location.origin` and `event.source`, and validate the message against an allowlist of types and shapes. Test: a message from another origin or with an unknown type is ignored.

5. **Studio `.zip` import limits.** Accept only `template.json` and `images/<name>`. Reject entry names containing `..`, a leading `/` or `\`, or a drive letter. Caps: ≤ 200 entries, ≤ 3 MB per image (matches the server), ≤ 50 MB total uncompressed, and a compression-ratio guard (> 100:1 rejected). Read sizes from the central directory before inflating, and stop inflating when a cap is hit. Clear error messages in the UI. Tests with a crafted traversal zip, an oversize zip and a zip bomb.

6. **react-router advisories.** Upgrade to react-router v7 (`react-router` package; `react-router-dom` imports move). Keep every route and redirect working; add a test that a `navigate()` target containing a backslash or an absolute URL is refused by the app's own redirect guard.

7. **Stable ids survive Markdown.** Lab and exam Markdown write ids as directives: `> id: k3x9a2bq` directly under each `#` section heading, each `##` step heading and each exam item. The parsers keep them; missing or duplicate ids are still repaired by `assignItemIds` on save. Round-trip tests must now include ids. Push guard: when a push would match fewer than 50% of the session's ids, `POST /sessions/:id/push-template` returns `409 LOW_ID_OVERLAP` with the overlap figure, and proceeds only with `{ "allow_positional": true }`; the monitor shows a confirm dialog explaining answers may move. Update TEMPLATE_GUIDE and EXAM_GUIDE.

8. **Per-seat JSON columns are updated atomically.** Find every handler that reads a participant row, changes a JSON column (`completed_checkpoints`, `captured_values`, `checkpoint_log`, `section_times`, `hints_taken`, `revealed_solutions`, `answers`, `grades`) and writes it back. Each read-modify-write must run inside one `db.transaction()` with no `await` between read and write. Add a lint-able helper (e.g. `updateParticipant(id, fn)`) and use it everywhere. Test: fire 50 concurrent hint/checkpoint/answer requests for one seat and assert nothing is lost.

9. **Clock safety on a Pi without an RTC.**
   - systemd: the `vlabs` unit gets `After=time-sync.target` and `Wants=time-sync.target`; enable `systemd-time-wait-sync.service` in `install.sh` with a bounded timeout so a Pi with no network still boots.
   - Server: a `clockStatus()` check (on Linux, `timedatectl show -p NTPSynchronized --value`; elsewhere assume synced). `POST /sessions` returns `409 CLOCK_UNSYNCED` unless `{ "allow_unsynced_clock": true }`; the dashboard shows a banner while unsynced.
   - Jump detection: every 10 s compare the wall-clock delta with the `performance.now()` delta. On a jump larger than 60 s while sessions are active, shift each active session's `expires_at` (and open break start times) by the jump so remaining time is preserved, and log it. Tests with an injectable clock.

10. **`exam_answer_events` growth.** Server: the current answer is always written to `participants.answers`; a history row is inserted only when the value changed and either ≥ 30 s have passed since that seat's last event for that key, or the section changes, or the exam is submitted (manual or automatic). Respect the append-only triggers (skip inserts; never update rows). Client: see item 12. Test: 200 saves of one key within 30 s produce at most 2 rows; the final value is always in `answers` and in the last event at submit.

## Part C — stress scenarios

Add the k6 script from the review (`load/exam.js`), a join-storm script (`load/join-storm.js`) and `server/scripts/fsync-bench.mjs` to the repo, with a `load/README.md`. Add an event-loop-lag log line (every 10 s, p99 and max) controlled by `LOG_EVENT_LOOP=1`.

11. **100 joins in 60 s from one NAT'd IP.** Key the failed-join limiter on IP + submitted room code, so typos for a real room don't lock out other rooms and code-scanning across rooms is still capped per IP. Raise the total-join cap so 100 joins in 60 s from one IP pass (e.g. 300 per IP per minute). Add a per-room failed-attempt view on the monitor and an owner-only `POST /sessions/:id/reset-join-limits`. The join page shows "N attempts left" when close to the limit. Acceptance: `load/join-storm.js` (100 joins from one IP within 60 s, 20% with a mistyped code first) gives 100 successful seats, zero `429` for the correct code.

12. **100 seats autosaving long answers.**
    - Client: debounce saves at 1.5 s idle with a 10 s max wait; never more than one request in flight per seat (coalesce while waiting); flush on `blur`, `visibilitychange` (hidden) and `pagehide` (`fetch` with `keepalive`); retry with backoff; show "Saved / Saving / Offline – will retry".
    - Offline tolerance: queue unsent answers in IndexedDB (per session + seat) and replay on reconnect, oldest first; server ignores a replayed value older than the stored one (send a client timestamp and a per-key sequence number).
    - Server/storage: make SQLite durability configurable (`DB_SYNCHRONOUS=FULL|NORMAL`, WAL either way). Run `fsync-bench.mjs` and the k6 exam test on a Pi 4 and a Pi 5 with SD storage, both settings, and put the numbers in PRODUCTION_READINESS. Default to `NORMAL` only if FULL misses the targets; document the trade-off (NORMAL can lose the last moments of writes on power loss, never corrupts).
    - Acceptance on a Pi, 100 seats + 3 monitors for 10 min: answer save p95 < 300 ms, p99 < 1 s; monitor p95 < 800 ms; zero 5xx; event-loop lag p99 < 200 ms.

## Part D — bug fix

13. **Time on optional sections is missing from the instructor view.** Find where section time is aggregated for the monitor, section drawer, participant drawer and exports (labs and exams). Optional sections must stay out of *progress* but their time must be counted and shown: per-participant time per section, section averages/median/fastest/slowest in the section drawer, total time, and the CSV/JSON exports. Label optional sections "Optional" in those views. Tests for a lab and an exam where a participant opens, works in and clears an optional section.

## Part E — features

14. **Edit a participant's name after they join.** Owner-only `PUT /api/sessions/:id/participants/:pid/name` with `{ first_name, last_name }`, labs and exams, active or ended sessions.
    - Same validation and NFC normalisation as join; recompute `name_key`; `409 NAME_IN_USE` if another seat in the session has it.
    - Seat number and progress are unchanged. Formulas using `first_name`/`last_name` (e.g. `USERNAME`) re-resolve: the participant's page reloads via `/participant/status` (add a `name_version` or include the name, as `seat_number` already is).
    - Exam device binding is unchanged. Labs: rejoin works with the new name, not the old one.
    - Log the change (old → new, instructor, time) in the participant's activity, and show it in exports.
    - UI: "Edit name" in the lab and exam participant drawers, hidden on read-only monitors.
    - Tests: rename, clash, formula re-resolution, rejoin by new name, non-owner `403`.

15. **Template Studio becomes native to the portal.** Replace the iframe in `TemplateEditor.jsx` with React pages and components that use the portal's router, auth (`useInstructorApi`), design system (`styles.css`, `Icon.jsx`, light/dark theme) and API client directly.
    - Port every Studio capability: lab and exam editing, variables panel and live per-seat preview, validation audit, image library, History with revert, import (.zip/.md/.json) and export, sample templates, keyboard shortcut save, archived-template restore banner, `expected_version` conflict handling, unsaved-changes guard on navigation.
    - Keep all rules in `shared/` (no copies in the UI). Remove the CSP-safe handler interpreter and the bridge once nothing uses them.
    - Offline Studio: keep it, built from the same React code as a separate Vite entry that bundles to one self-contained HTML file (`docs/vlabs_template_studio.html`), with a local storage adapter in place of the API. `check:studio` becomes "offline build matches sources". If keeping it would delay the release, say so in the PR and propose dropping it.
    - Code-split the editor so participants never download it.
    - Tests: component tests for the editor state (load, edit, validate, save, conflict, revert) and the existing Studio parity tests rewritten against the new modules. Update screenshots.

## PR description checklist

- Items 1–15, each: what changed, tests added, anything that diverged from this spec.
- Migrations added and what each does; rollback note (restore the pre-update backup).
- API changes: new endpoints, new error codes (`LOW_ID_OVERLAP`, `CLOCK_UNSYNCED`, `NAME_IN_USE`), changed behaviour.
- Load-test numbers from a real Pi for items 11 and 12.
- Manual checks done in a browser: participant lab and exam, monitor, native editor, offline Studio, light and dark.
