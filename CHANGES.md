# vLabs — change log

Newest entry at the bottom (1.21.0). The first section is the original code
review change set, kept for the record.

## 1.1.0 — code review change set

**No new npm dependencies were added anywhere**, so `package-lock.json` files
are untouched. Node **22** is now assumed everywhere (CI, Docker, `engines`).

## Decisions taken (from your answers)

| Question                                | Decision                                                                                                                                                                                            | Where                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Template edited during a live session   | **Frozen at launch.** Session monitor shows "v*N* available" with a **Push latest version** button (with a warning about reordering). Participants pick up a push within ~15 s via the status poll. | `sessions` snapshot columns, `POST /sessions/:id/push-template`, `SessionMonitor.jsx`, `Lab.jsx`               |
| Deleting a template with ended sessions | **Archive (hide) by default; restore possible; permanent delete allowed with a warning + typed confirmation**, refused while sessions are active. Sessions keep their own copy; audit survives.     | `templates.archived_at`, `DELETE /templates/:id[?permanent=1]`, `POST /templates/:id/restore`, `Templates.jsx` |
| Seat rejoin                             | **Name-only, unchanged.** Documented as a known trade-off in the README.                                                                                                                            | —                                                                                                              |
| Default seed password in production     | Refuse to **create** the bootstrap account with the default; existing deployments unaffected. New **Account → Change password** page; changing it revokes older tokens.                             | `index.js`, `PUT /auth/password`, `Account.jsx`                                                                |
| Expired-but-never-terminated sessions   | Swept to _ended_ 60 min after expiry (configurable) so codes recycle.                                                                                                                               | `lib/sessionLifecycle.js`                                                                                      |
| Content deterrents                      | Print-hiding CSS only; README wording corrected.                                                                                                                                                    | `styles.additions.css`                                                                                         |

## What changed, by finding

### High priority

1. **Compose placeholder secrets bypassed the prod guard** → `config.isWeakSecret` judges length (< 32) and placeholder markers; identical secrets also fatal. `docker-compose.yml` uses `${VAR:?required}` so it cannot start without real values.
2. **Default seed password** → fatal in production when the bootstrap account would be created; password-change endpoint + UI; `token_version` on instructors for revocation; portal banner until changed.
3. **Rate limiters keyed on the unverified bearer string** → keyed on the _verified_ identity (`identifyToken`); per-seat limiters mounted after `requireParticipant`; new per-IP join flood cap (300 / 5 min) alongside the failed-join cap (20 / 5 min); IPv6 /64 bucketing.
4. **Hard-coded `trust proxy: 1`** → `TRUST_PROXY` env (default off), warning in production when unset, documented.
5. **Template DELETE cascaded to sessions** → `sessions.template_id` nullable with `ON DELETE SET NULL` (table rebuild migration), archive-by-default.
6. **Sessions rendered from the live template** → per-session snapshot (`template_title/content/variables/template_version`), explicit push.
7. **`Lab.jsx` refetch loop on resume** → `useState(() => location.state || participantSession.get())`.

### Medium

- **Unknown placeholders** rejected at save time (server) with precise locations, and flagged live in the editor (client) via the shared `findUnknownPlaceholders`.
- **`/hint` reachability gate** — all participant actions now go through one `requireReachableStep`.
- **Markdown import/export** — fence-aware parser; multi-line hints; `\::` / `\|` escapes; `> placeholder:` directive; alternative answers; lossless round-trip with tests.
- **Three duplicated normalisers** → one `shared/template-schema.js` used by server validation, client importer and editor `coerce`.
- **Destructive ad-hoc migrations** → `PRAGMA user_version` runner (`MIGRATIONS[]` in `db/index.js`), legacy drop only ever runs once.
- **Expression language** — `pad`, `hex`, `floor`, `ceil`, `round`, `abs`, `mod`, `min`, `max`, `upper`, `lower`, `str`; div/mod-by-zero errors; length/depth caps; multi-answer checkpoints (`checkpoint.answers[]`).
- **Graceful shutdown** — `closeIdleConnections`, 8 s force timeout, `db.close()`; `keepAliveTimeout` 5 s; compose `init: true` + `stop_grace_period`.
- **Logging** — dependency-free structured logger (`lib/logger.js`), per-request lines (no bodies/tokens), lifecycle/audit events.
- **Health check** runs `SELECT 1` (503 on failure).
- **Expired sessions** swept (list/create + 10-min timer).
- **CSP** — `styleSrc 'self'` (no `unsafe-inline`), `baseUri 'none'`, `fontSrc 'self'`, `no-referrer`; DOMPurify strips `style`/form elements.
- **Accessibility** — pinch-zoom re-enabled; stepper is a `<nav>` of buttons with `aria-current="step"`; real `role=tab`/`aria-selected` in the editor; `role=alert` / live regions for errors; progress bars carry ARIA values; skip link.
- **Join** validates a stored session with `/status` instead of `/content`.
- **Prepared statements** hoisted to module scope in every route/middleware.
- **`requireInstructor`** no longer masks DB errors as 401.
- **`express.json` limit** 1 MB with a readable validator cap (900 kB) below it.
- **Prettier** config added; `format:check` in CI; **client tests** (`node:test`, no new deps); CI on Node 22 with `npm audit`, Docker build + smoke test; Dependabot.
- **README** rewritten (API, data model, config, upgrade notes, corrected deterrent wording, formula helpers).

### Not changed on purpose

- Seat rejoin stays name-only (your call).
- `client/src/styles.css` is untouched; new rules live in `styles.additions.css` (imported from `main.jsx`).
- `client/src/components/Icon.jsx`, `StepCard.jsx`, `HintBox.jsx`, `SolutionBox.jsx`, `ThemeToggle.jsx`, `ThemeContext.jsx`, `InstructorLogin.jsx`, `hooks/useInstructorApi.js`, `lib/datetime.js`, `server/src/lib/time.js`, `server/tests/time.test.js`, `server/package.json`, `.gitignore`, `.dockerignore` — unchanged.

## Manual steps after applying

1. `npm run format` once from the repo root (CI now enforces `format:check`; the
   new files follow the `.prettierrc` style but the untouched ones may not).
2. `npm run lint && npm test` from the repo root.
3. **Run `server/tests/api.test.js` locally.** The sandbox this change set was
   produced in has no package registry access, so the HTTP integration suite
   could not be executed there (it is syntax-checked and written against the
   same behaviour the passing unit tests cover). The templating and client
   format suites were run and pass (21/21 and 10/10).
4. Before deploying over an existing database: **back up the SQLite volume**.
   First boot runs migration 2 (sessions table rebuild + back-fill).
5. Set `JWT_INSTRUCTOR_SECRET`, `JWT_PARTICIPANT_SECRET`,
   `SEED_INSTRUCTOR_PASSWORD` and `TRUST_PROXY` in your deployment environment;
   compose will not start without the first three.

## API changes to be aware of

- `DELETE /api/templates/:id` now **archives**. Use `?permanent=1` to delete.
- `GET /api/templates` hides archived templates unless `?include_archived=1`; rows gain `archived_at`, `session_count`, `active_session_count`.
- `POST /api/sessions` returns `409` for an archived template; session objects gain `template_version`, `latest_template_version`, `update_available`; detail gains `template_exists`, `template_archived`.
- New: `POST /api/sessions/:id/push-template`, `POST /api/templates/:id/restore`, `GET /api/templates/functions`, `GET /api/auth/me`, `PUT /api/auth/password`.
- Participant `join`/`content`/`status` include `template_version`.
- Validation errors include `details: string[]`; instructor 401 may carry `code: "TOKEN_REVOKED"`.
- Templates may carry `checkpoint.answers: string[]` (alternatives).

## Deployment add-on (2026-10-01)

Added for the Raspberry Pi pilot and the later hosted deployment (see `DEPLOYMENT.md`):

- `SERVE_PLAIN_HTTP` (config/app/index): drops the CSP `upgrade-insecure-requests` directive and HSTS for TLS-less LAN pilots. Without it the app cannot load from `http://<lan-ip>` — browsers upgrade every `/api` call to HTTPS. Never enable on the internet.
- `deploy/docker-compose.prod.yml` — app + Caddy; TLS mode chosen by `CADDYFILE` (`Caddyfile.http` / `.internal` / `.public` / `.dns01`), `deploy/docker-compose.dns01.yml` + `deploy/caddy/Dockerfile.dns01` for DNS-01 certificates on a LAN, `deploy/.env.example`.
- `deploy/backup.sh` + `server/scripts/backup.js` — consistent online SQLite backups (backup API), pruned, copied out of the volume.
- `server/scripts/instructors.js` — `list` / `create` / `reset-password` (interim admin path; revokes tokens on reset).
- `deploy/pi/vlabs.service` — bare-metal systemd alternative.
- `.github/workflows/release.yml` — multi-arch (amd64 + arm64) image to GHCR so the Pi and the VPS run the same artefact.
- `Dockerfile` now copies `server/scripts/`; root `docker-compose.yml` and `.env.example` pass `SERVE_PLAIN_HTTP` through.

## 1.2.0 — two run modes: Mac dev, Pi bare-metal (2026-10-01)

### Repair first

Commit `375f11c` ("Major code updates") replaced the tree with the review
archive above, which deliberately omitted files it listed as _unchanged_. 26
files the code still imports were therefore missing from the repository:
`server/package.json`, all three `package-lock.json`s, `.gitignore`,
`client/src/styles.css`, `Icon.jsx`, `StepCard.jsx`, `HintBox.jsx`,
`SolutionBox.jsx`, `ThemeToggle.jsx`, `ThemeContext.jsx`, `InstructorLogin.jsx`,
`useInstructorApi.js`, `datetime.js`, `server/src/lib/time.js`,
`server/tests/time.test.js` and the README screenshots. All restored verbatim
from `3167992`. (`.dockerignore` and `.prettierrc.json` were not restored —
Docker is gone and `.prettierrc` supersedes the JSON variant.)

### Removed

Docker is no longer a supported path: `Dockerfile`, `docker-compose.yml`,
`deploy/docker-compose.prod.yml`, `deploy/docker-compose.dns01.yml`,
`deploy/caddy/*`, `deploy/.env.example`, `deploy/backup.sh`,
`.github/workflows/release.yml` (GHCR images) and the Docker job in `ci.yml`.
Migrating an existing Docker database: copy `vlabs.sqlite` out of the
`vlabs-data` volume to `/var/lib/vlabs/vlabs.sqlite` before the first start.

### Mac — development

- Root `package.json`: `npm run setup` (installs root/server/client),
  `npm run dev`, `npm run build`, `npm start`; version 1.2.0; `engines` ≥ 22
  everywhere.
- `scripts/dev.js` — dependency-free launcher running `node --watch` (API) and
  Vite side by side with prefixed output; Ctrl-C stops both, one dying stops
  the other.
- `server/src/config.js` now loads **`<repo>/.env`** explicitly (not the
  cwd's), so the same file works from the root, from `server/`, and is
  irrelevant under systemd (real env wins). New `HOST` (default `127.0.0.1`).
- `server/src/index.js` listens on `config.host`; prints a dev hint to open
  the Vite URL.
- `client/vite.config.js` proxies to `127.0.0.1:4000` (not `localhost`, which
  Node 22 may resolve to `::1`).
- `.env.example` rewritten for the two modes; `eslint.config.js` lints
  `scripts/`.

### Raspberry Pi — bare metal + systemd + Caddy (internal CA)

`deploy/pi/`:

- `install.sh` — idempotent one-shot: Node 22, Caddy, Avahi; `vlabs` system
  user; `/etc/vlabs/vlabs.env` with generated secrets and first-login
  password; `npm ci` + `vite build` as the admin user; renders and validates
  the Caddyfile; installs/enables the units; health-waits; publishes the root
  cert. Prompts or env vars (`VLABS_HOSTNAME`, `VLABS_EXTRA_ADDRESSES`, …).
- `vlabs.service` — Node on `127.0.0.1:4000`, `EnvironmentFile=/etc/vlabs/vlabs.env`,
  `StateDirectory=vlabs`, `ProtectSystem=strict`, empty capability set,
  `TimeoutStopSec=15` (matches the 8 s graceful shutdown), `Wants=caddy.service`.
- `Caddyfile.template` — `https://<name>.local[, https://<ip>…]` with
  `tls internal`, health-checked `reverse_proxy 127.0.0.1:4000`, rotated
  access log; an explicit `http://` site that serves `/vlabs-root.crt` and
  308-redirects everything else to HTTPS.
- `export-root-cert.sh` — copies Caddy's root to `/srv/vlabs-public` and the
  cwd, prints the fingerprint and per-platform install steps.
- `update.sh [ref]` — backup → fast-forward pull → install → build → refresh
  units → restart → health check, with automatic code rollback on failure.
- `backup.sh` + `vlabs-backup.service` / `.timer` — nightly 02:30 consistent
  snapshot (persistent timer), optional `BACKUP_DIR` off-device copy.
- `vlabs-cli.sh` — runs `server/scripts/{instructors,backup}.js` as the
  service user with the production env (so it hits the real DB).

CI gained a `production-smoke` job (prod deps, `NODE_ENV=production`, real
secrets, `/api/health` + served SPA) and a `systemd-analyze verify` of the
units. Docs: README quick start / hosting / configuration / deployment
sections and DEPLOYMENT.md Part 1 rewritten; Part 2 adjusted to reuse the
same scripts on a VPS with a public Caddy site block.

## 1.3.0 — info steps, participant-name variables, pattern checkpoints (2026-10-01)

### Informational steps

- New step type `info` alongside `desk` and `computer`: title + Markdown body
  only. The shared normaliser strips hints, solution and checkpoint, so an
  info step can never block progress; the renderer tags it `type: 'info'`.
- Editor: third **Info** chip; hint/solution/checkpoint panels hide for info
  steps. Participant card: neutral "Read" tile with a dashed accent.
- Markdown: `## [info] Title`.

### Participant names as variables

- Built-in placeholders `{{ FIRST_NAME }}`, `{{ LAST_NAME }}`, `{{ FULL_NAME }}`
  and formula identifiers `first_name`, `last_name` (strings), all reserved as
  variable names.
- New pure helpers `slug(s)` (lower-case letters/digits only) and
  `initials(s)` — e.g. `USERNAME = slug(first_name) + '.' + slug(last_name)`.
- `resolveVariables(variables, seat, { firstName, lastName, captured })`;
  every participant route passes the registered names. Validation evaluates
  formulas for a sample participant. The instructor preview accepts
  `first_name` / `last_name` (defaults "Sample Participant").

### Pattern checkpoints + captured values

- Checkpoints gain `mode: 'exact' | 'pattern'`. Pattern checkpoints carry a
  **mask** instead of answers: `9` digit, `A`/`a` letter (upper/lower on
  output), `X`/`x` letter-or-digit, `?` any visible character, `*` anything
  (max 3), `\c` literal; other letters/digits are required literals;
  punctuation/whitespace are optional separators restored in the canonical
  value. `compileMask` / `matchMask` / `maskExample` live in the shared schema
  so the editor shows a live example. No regex is ever authored or executed.
- Any checkpoint may `capture: NAME`. On success the canonical value (mask
  form for patterns, the resolved authored answer for exact ones) is stored in
  a new `participants.captured_values` JSON column (migration 3) and injected
  as `{{ NAME }}` into every later step, hint, solution, prompt and exact
  answer. Captures never shadow variables/built-ins and are placeholders only
  (not formula identifiers).
- Order-aware validation: `findUnknownPlaceholders` now walks fields in
  reading order and flags a capture used before its checkpoint (`early: true`;
  the editor banner and the save error say so). Capture names must be valid
  identifiers, not reserved/helper names, not declared variables, and unique.
- Rendered checkpoints ship `mode` so the client can phrase a format error;
  the mask, like answers, never leaves the server.
- Monitor: one column per captured variable (`capture_names` on the session
  detail); CSV/JSON export: one `captured` key/column per variable.
- Markdown: `> checkpoint: prompt` (no `::`) + `> pattern: MASK`, and
  `> capture: NAME` on any checkpoint. Lossless round-trip tested.

### Sample lab

The seeded template and the editor's downloadable sample now open with an
info step greeting `{{ FIRST_NAME }}`, ask for the switch serial via a
`XXXX.XXXX.XXXX` pattern checkpoint captured as `SERIAL`, and reference it in
later steps. Existing databases keep their old copy of the sample.

### Tests

`server/tests/templating.test.js` +6 (names, captures, masks, pattern
matching, info steps, validation rules), `server/tests/api.test.js` updated
for the new seed flow plus an end-to-end pattern → capture → later-step test,
`client/tests/templateFormat.test.js` +2.

### Docs

- `docs/TEMPLATE_GUIDE.md` — the complete authoring reference (model,
  Markdown syntax, rules, formulas, masks, captures, delivery behaviour,
  limits, error catalogue, checklist, four validated example templates, JSON
  format). Linked from the README.
- Mask fix found while validating the guide's examples: an **escaped**
  character (`\.`, `\/`) is now a _required_ literal; previously escaping
  only disabled wildcard meaning and the punctuation stayed optional, so
  `*\/pull\/*` accepted `…/pulls/42`.

## 1.4.0 — images, instructor monitor overhaul, completion fix (2026-10-02)

### Image library

- New instance-wide library: `POST /api/images?name=…` (raw body, type
  sniffed from magic bytes — PNG/JPEG/GIF/WebP ≤ 3 MB; HTML/SVG rejected),
  `GET /api/images` (list), `GET /api/images/:id/references`,
  `DELETE /api/images/:id` (409 while a template or active session uses it).
  Served publicly at `GET /api/images/<random id>/<name>`, cacheable;
  replacing a name issues a new id. Blobs live in SQLite (`images` table) so
  backups carry them.
- Markdown references images **by file name**: `![alt](rack.png)` (folders
  ignored, case-insensitive). `injectImages` rewrites references to URLs at
  render time, after placeholders — so `![b](bench-{{ SEAT_ID }}.png)` picks a
  per-seat file. The name → URL map rides on the context under a Symbol.
- Validation refuses to save a template that references an image missing
  from the library (location reported). Editor: **Settings → Images** panel
  (upload/drag-drop, thumbnails, copy-snippet, delete with reference check),
  a missing-images banner after `.md` import with **Upload missing**, and
  import lands on Settings when images are needed.
- Client sanitiser drops `<img>` sources other than `/api/images/…` and
  `data:image/…` (shown as "(unavailable)" instead of a broken icon).

### Instructor monitor

- **Where everyone is**: one card per section (seats here / seats past, step
  and checkpoint counts) plus a Complete card, replacing the bar list.
- Participant table reduced to **# · Participant · Section (with title) ·
  Progress · Time on section · Status**; rows still colour slow (8 min) /
  stuck (15 min) / complete; click (or Enter) opens a **slide-over** with
  totals, time per section (bars), every checkpoint with the accepted answer
  and all wrong attempts as typed, hints opened, solutions revealed and
  captured values. Live-refreshes every 5 s; Esc / scrim closes.
- New `GET /api/sessions/:id/participants/:pid`; session detail gains
  `complete_count`, per-section `checkpoint_count` / `seats_past`; export gains
  `complete`, `completed_at`, `wrong_attempts`, `section_seconds`.

### Tracking + completion fix

- `participants.checkpoint_log` records every attempt (`{k, a, ok, at}`,
  capped at 200; re-submitting a cleared checkpoint is idempotent and not
  logged). `section_times` accumulates seconds per section when the
  participant moves; the open visit is added live.
- **Bug fixed:** a participant who cleared everything but kept reviewing was
  shown as still on the last section. `completed_at` is now set server-side
  the moment the manual is cleared (last checkpoint, or opening a
  checkpoint-free final section); status becomes _Complete_, the clock
  freezes (total time = joined → completed, later visits not accumulated),
  "time on section" shows —. `finished_at` still records pressing Finish.
  `/content` and `/status` expose `completed` alongside `finished`.
- Migration 4 (additive): `images` table; `participants.checkpoint_log`,
  `section_times`, `completed_at` (back-filled from `finished_at`).

### UI consistency + laptop / iPad pass

Reviewed every screen against a laptop (1280–1440) and iPad (1024 landscape,
768–834 portrait) and made the stylesheet responsive and touch-friendly:

- Breakpoints 1024 / 900 / 820 / 640 / 480 replace the single 800 px rule:
  editor preview stacks below 1024; secondary table columns hide in priority
  order (`col--lg` / `col--md` / `col--sm`) and every table sits in a
  horizontally scrolling `.table-wrap`; primary nav drops to its own row on
  tablets; monitor stats become a 2×2 grid with actions below; drawer goes
  full-width with safe-area padding; checkpoint input + Unlock, section nav,
  hint/variable rows and the create-session row stack on narrow widths.
- `@media (pointer: coarse)`: 44 px buttons (40/36 for sm/xs), 44 px icon
  buttons, taller chips/tabs/hint toggles/stepper nodes, 16 px inputs and
  textareas (no iOS focus zoom), hover styles neutralised.
- Base: `-webkit-text-size-adjust`, `touch-action: manipulation`, tap
  highlight off, `overscroll-behavior`, safe-area insets on headers/content,
  `prefers-reduced-motion`, consistent `min-height` on buttons/inputs, a
  real chevron on `<select>`, shared `--panel-pad` so panels/cards/editor
  sections/stat rows line up, fluid `clamp()` headings, banner colours bound
  to the theme's brand variable (they were hard-coded to light-mode blue).
- Drawer locks background scroll (`body.has-drawer`); section cards use a
  quieter accent for "seats here".

### Exports

- JSON export now includes a `sections[]` / `checkpoints[]` index, and per
  participant `section_times[]` (seconds per section with titles),
  `checkpoints[]` (cleared, accepted answer as typed, attempt count, every
  wrong attempt with timestamp), `hints_opened[]`, `solutions_revealed_list[]`,
  plus a flat chronological `attempts[]` log across the class.
- Participant CSV (`<session>-participants.csv`) adds `status`, one
  `time_s<N>_<title>` column per section, and per checkpoint
  `cp_<s.i>_cleared / _answer / _attempts / _wrong`, plus readable
  `hints_opened` and `solutions_revealed_list` columns — built from the
  export's own index so every row has the same shape.
- New **Attempts CSV** button (`<session>-attempts.csv`): one row per
  checkpoint submission, correct and incorrect, in time order.

### Pi: bare-IP access + install guard

- `deploy/pi/render-caddy.sh` renders the Caddyfile for `<hostname>.local`,
  every IPv4 the Pi currently holds and any extras, and reloads Caddy; the
  installer uses it, so `https://<pi-ip>` works on devices without mDNS.
- `install.sh`/`update.sh` refuse to (re)start the unit unless
  `server/node_modules/express` is readable by the `vlabs` user (the
  `ERR_MODULE_NOT_FOUND` restart loop), printing the fix.

- `deploy/pi/uninstall.sh` fully reverses the installer (keeps a final DB
  snapshot in `/root`; `--purge` also removes Caddy + Node). Installer now
  re-owns `/var/log/caddy` and `/var/lib/caddy` explicitly (a rerun after a
  teardown left them root-owned and Caddy could not open its access log).

### Favicon + home-screen polish

- Original app mark (the header's gradient tile + chevron) as
  `client/public/favicon.svg`, `favicon.ico` (16/32/48), `apple-touch-icon.png`
  (180), `icon-192/512.png`, a maskable 512 and `manifest.webmanifest`
  (standalone display, brand theme colour). `index.html` links them, sets
  light/dark `theme-color`, `color-scheme`, `viewport-fit=cover` (safe-area
  insets) and the `apple-mobile-web-app-*` metas so "Add to Home Screen" on a
  classroom iPad opens vLabs full-screen.
- Static cache policy: only content-hashed `/assets/*` are immutable; root
  files (icons, manifest) get a 1-hour TTL.

### Docs

`docs/TEMPLATE_GUIDE.md`: new **Links** and **Images** sections (syntax,
rules, per-seat images, portability), completion semantics, limits, error
catalogue and checklist updated. README: highlights, API, data model,
upgrade notes.

## 1.5.0 — exams, instructor accounts, Template Studio look (2026-10-16)

### Fixes

- **Password changes could be lost on a Pi reboot.** better-sqlite3 is built
  with `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1`, so every start after the first ran
  WAL mode with `synchronous=NORMAL`: commits were not fsynced until the next
  checkpoint (≈1000 pages — days on a quiet Pi). Pulling the power rolled back
  recent writes such as a password change. Now `synchronous=FULL`, plus a WAL
  checkpoint after every instructor-account write. The start-up "default
  password" warning now reads the database (it used to print after every
  restart from the env var alone, which looked like the change had been lost),
  and `must_change_password` means "still on a temporary password"
  (`password_changed_at IS NULL`).
- Seat-number pill in the monitor table was misaligned: `.seat-num`
  (`inline-grid`) sat on the `<td>` itself and took it out of table layout. It
  is now a span inside a centred `.col--seat` cell.
- The lab checkpoint input had no field styling (rendered as a browser
  default box).

### Instructor accounts

- New **Instructors** page: list, add (generated one-time temporary password
  or a chosen one), reset a colleague's password (signs them out everywhere),
  remove (their sessions move to you; you can't remove yourself).
- Unlinked **`/instructor/add`** page, reached by URL or a discreet link under
  the sign-in form: an existing instructor's username + password authorise the
  new account, so the page grants nothing by itself. Rate-limited like login.
- API: `GET/POST /auth/instructors`, `POST /auth/instructors/:id/reset-password`,
  `DELETE /auth/instructors/:id`.

### Labs

- Templates are written in **vLabs Template Studio** and imported (`.zip`
  package with images, `.md`, `.json`). The portal's lab editor is now a
  minimal typo editor: every text field is editable, structure is read-only;
  find-in-steps filter, preview, images and change history kept. The lab
  template format and its parser are unchanged.
- **Progress**: a section counts as done once the participant has moved past
  it, and reviewing it never shows it as in progress again. The monitor places
  seats by their _furthest_ section (time on section = time on that section);
  the exact section being viewed is shown only in the participant drawer.
- **Optional / wrap-up sections** (title contains optional, bonus, extra
  credit, stretch, wrap up…) are excluded from progress and completion
  (`shared/lab-progress.js`); tagged in the stepper and the monitor.
- **Hints**: every hint label is listed in a hints panel with a viewed
  counter; open any, in any order. The solution still needs every hint opened.

### Examination mode (new)

- New template kind `exam` with its own schema (`shared/exam-schema.js`) and
  Markdown format (`shared/exam-format.js`): single choice, select-all,
  true/false, short answer (auto-graded against accepted answers, else by
  hand) and long answer (by hand). Pluggable question-type registry.
- Participant exam page: all questions available, autosave, review page with
  unanswered list, submit lock; correct answers and scores never sent.
- Exam monitor: per-question stats (click to mark every response to a
  question), per-participant scores (provisional while marking is pending),
  participant drawer with options/expected/response/history and
  Correct / Incorrect / Clear marks. Exports: results CSV, answer key CSV,
  answer-log CSV, JSON.
- Exam editor in the portal (sections, questions, options, correct answers,
  points; Markdown/JSON import/export; participant-view preview). A sample
  exam is seeded on fresh installs. Guide: `docs/EXAM_GUIDE.md`.
- Migration 5: `templates.kind`, `sessions.kind`, `participants.answers`,
  `answer_log`, `grades`, `submitted_at`.

### Look and feel

- UI restyled to match vLabs Template Studio: slate neutrals, indigo accent,
  Studio dark surfaces, Inter + JetBrains Mono (self-hosted; Poppins removed),
  tighter radii, slate-900 / indigo primary actions, refreshed favicon and app
  icons. New client dependencies: `@fontsource/inter`,
  `@fontsource/jetbrains-mono`, `jszip` (lazy-loaded, only for `.zip` import).

### Upgrading

`deploy/pi/update.sh` as usual — migration 5 runs on start. Existing labs keep
working unchanged; give optional / wrap-up sections a title that says so if
they should not count towards progress.

## 1.5.1 — production readiness audit (2026-10-16)

Full audit of architecture, security, data safety and operations; report in
[docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md). Fixes:

- **Dependencies**: `npm audit fix` (non-breaking) — server had a critical
  (proxy-addr IP spoofing) and a high (compression DoS) advisory that would
  also have failed CI's audit step.
- **Exam seats are device-bound**: joining an exam hands out a resume key;
  rejoining that name without it is refused (`SEAT_TAKEN`). Instructor **Move
  to another device** releases the seat and signs the old device out
  (`SEAT_RELEASED`, participant `token_version`).
- **Exam answer history** moved from a JSON column rewritten on every
  autosave to an append-only `exam_answer_events` table (SD-card wear;
  migration 6 copies existing history).
- **Instructor seat actions**: remove a participant (labs and exams), reopen a
  submitted exam, move an exam seat to another device.
- **Template saves** carry `expected_version`; a save over a colleague's newer
  version is refused (`VERSION_CONFLICT`) instead of discarding it.
- **Countdowns** correct for device clock skew (`server_time` in status,
  content, exam and session detail).
- **Exam autosave**: typed answers awaiting the debounce are flushed with
  `fetch(keepalive)` when the tab is hidden or closed.
- **Error boundary** around the app (no more blank page on a render error).
- **Ops**: added the missing `vlabs-caddy-refresh.service` (boot-time
  certificate IP refresh) to install/update/uninstall and CI; empty
  `CORS_ORIGINS` now means none; presence writes throttled to one per 10 s per
  seat; mutating participant handlers re-read the row before writing; CI also
  runs on `smarty/**` pushes.
- Docs: deployment runbook (instructor accounts, exam day, troubleshooting),
  exam guide, README API.

## 1.6.0 — time allocated per section, class breaks, gated exams

### Time allocated per section (labs and exams)

- A section may declare the **minutes allocated** to it: `> minutes: N` under
  the `#` heading (lab and exam Markdown), `"minutes": N` in JSON, the minutes
  box in Template Studio's section header, or the field under each section in
  the portal's lab / exam editor. Whole minutes 1–600; optional.
- The allocation decides when a participant is spending too long. The monitor
  judges time on the furthest section against it: amber from 80 %, red over
  100 %. Sections without one keep the old 8 / 15 min thresholds. The time
  column reads _spent / allocated_.
- **Average time per section**: the section cards show the allocation and the
  average time of the participants who completed the section. The average is
  marked final once everyone has moved on. It is in the JSON export too
  (`minutes`, `avg_seconds`, `completed_count`, `avg_final`).
- Backward compatible: the lab Markdown parser is unchanged except for this
  one directive, which sits where text under `#` was always discarded. Older
  vLabs and Studio versions ignore it. Templates without it behave as before.

### Class breaks

- **Start break / End break** on the session monitor
  (`POST /sessions/:id/break`). Break time is excluded from every
  section-time figure, including visits that straddle a break and
  participants who join mid-break. Counters resume for everyone when the
  break ends. Participants see a banner. The session countdown is not
  paused. Ending a session ends a running break. Stored as intervals in
  `sessions.breaks` (**migration 7**).

### Exams

- **Sections unlock like a lab's**: a section opens once every question
  before it is answered. Locked sections are not sent and cannot be answered
  (`403`). Participants navigate freely up to the furthest section reached.
- **No review after submitting**: once handed in, the exam API returns no
  questions and no answers, only the answered count.
- Exams are timed per section like labs (`POST /participant/exam/progress`).
  Submitting stops the clock. The monitor gains _Where everyone got to_,
  per-participant section and time against the allocation, and time per
  section in the drawer. Results CSV adds `furthest_section` and
  `time_s<N>_…` columns.

### Upgrading

`deploy/pi/update.sh` as usual — migration 7 runs on start. Running sessions
continue; add `> minutes:` to templates (or set it in the editor) when you
want allocation-based alerts.

## 1.7.0 — exams in Template Studio, section details in the monitor

### Template Studio writes exams

- **New → New Exam** (and **Examples → E. Network Fundamentals Quiz**) puts
  the Studio in exam mode. You get parts with time allocated, and questions of
  every vLabs type (multiple choice, select all, true/false, short and long
  answer) with points and correct answers. The image library and Markdown
  toolbar work as for labs. Lab-only tools (variables, lineage, tokens) are
  hidden.
- Exam outline, search and validation use vLabs' own wording. The
  **Participant Preview** lets you answer the exam, **Check my answers**
  (graded exactly as the server grades) and **Show answer key**.
- **Export** writes the vLabs exam format: `.zip` package (exam + images),
  `.md` (now with `kind: exam` in the front matter) or `.json`
  (`"kind": "exam"`). **Import** reads exams as well as labs. Lab authoring is
  unchanged.
- The Studio carries its own copy of the exam format (a DOM-free script
  block). `client/tests/studioExamParity.test.js` checks that copy against
  the app's modules, so the two cannot drift apart unnoticed.

### vLabs imports Studio exams

- **Templates → Import** (was _Import lab_) accepts a lab or an exam, as
  `.zip`, `.md` or `.json`. Exams are recognised by `kind: exam` or by their
  question types. A package's images are uploaded, and the exam opens in the
  exam editor ready to save. The exam editor's own Import accepts Studio
  `.zip` packages too. Each editor refuses the other kind with a clear
  message.
- Lab parsing is unchanged. Exam Markdown without the new `kind: exam` line
  still imports.

### Monitor: Sections panel and section details

- _Where everyone got to_ is now **Sections**. The cards show only the basics:
  participants on the section, how many completed it, and whether it is
  optional.
- **Click a section** for its details in a side panel, as for participants:
  - time allocated, plus average (_so far_ or _final_), median, fastest and
    slowest times
  - how many took longer than allocated, and how many still on it are nearing
    or over
  - who is on it, who completed it (with their times) and who has not reached
    it; click anyone to open their details
  - labs: per step, hints opened, solutions revealed, and checkpoint results
    with the most common wrong answers
  - exams: the section's questions with answered, correct and to-mark counts;
    click one to mark it
- New endpoint `GET /api/sessions/:id/sections/:index`.

### Upgrading

`deploy/pi/update.sh` as usual. No migration.

## 1.8.0 — the Pi follows you to any network

- **Plug the Pi into a new network and vLabs adapts on its own**, with no
  reboot and no command. `vlabs-caddy-refresh` used to run once at boot; it
  is now a small watcher (`deploy/pi/watch-network.sh`). Whenever the Pi's
  IPv4 addresses change (new network, Wi-Fi switch, new DHCP lease, cable
  pulled) it re-renders the Caddy site list a few seconds later. New addresses
  get certificates from the internal CA, so trusted devices need nothing, and
  stale addresses are dropped. Caddy reloads only when something changed.
- The session monitor shows **where to join** under the room code, e.g.
  _Join at vlabs.local · 10.0.0.23_. It updates when the Pi moves.
  `render-caddy.sh` writes `/run/vlabs-net/addresses.json`, and the new
  instructor endpoint `GET /api/server/addresses` serves it.
- The name Avahi actually publishes is included. If the name is taken on the
  new network, Avahi renames the Pi (`vlabs-2.local`); that name works, and
  the monitor shows it.
- `render-caddy.sh` serialises concurrent runs (`flock`) and only prints
  Caddy's validation log when validation fails.
- Verified with the real Caddy (2.10) and the vLabs server: an address added
  to the interface was served over HTTPS (verified against Caddy's root
  certificate) a few seconds later, with no restart. Removing it dropped it
  from Caddy and from the portal.

### Upgrading

`deploy/pi/update.sh` installs and restarts the watcher. No migration. Wi-Fi
networks still need their password once (`nmcli device wifi connect …`).
NetworkManager then rejoins any remembered network on its own (DEPLOYMENT.md
§1.2a).

## 1.9.0 — checklist sections, submit section, lab authoring, session lengths

- **Instructions & checklist sections in exams** (`# [info] Title`, JSON
  `"type": "info"`). A section of instructions (Markdown, images) and a
  checklist the participant ticks off before the next section unlocks, for
  practical work such as "cable the bench, then have your instructor check
  it". Completion is the participant's own: nothing for the instructor to
  approve in vLabs (checkoffs stay on your own grading sheet). Ticks are saved
  like answers under `"<section>.t<item>"` keys, show in the answer log, and
  are never graded. Supported in the exam editor, Template Studio (builder,
  outline, preview, validation, export) and the Markdown/JSON formats.
- **The submit step is part of the exam** (`# [submit] Title`, JSON
  `"type": "submit"`): always the last section, exactly once. Rename it, add
  text above the button, and choose **Show a review first** (answered count,
  links to unanswered questions and unfinished checklists) or a plain
  **Submit** button (`> review: false`). Exams without one (older templates
  and imports) get the default _Review and submit_; sessions launched before
  this release show it as before.
- **Participant exam UI.** The selected option of a multiple-choice or
  select-all question keeps its highlighted border while the pointer is
  over it (the hover style used to hide the option just clicked). The
  per-question "Saved ✓" is gone (it read as "correct"); one save indicator
  sits in the header instead, as a cloud: _Saving…_, _Saved_, _Not saved,
  retrying_. The confirmation after submitting now reads _Exam completed:
  your exam is complete and your answers have been recorded_ (no answer
  count, no mention of results).
- **New lab** in the portal (**Templates → New lab**), alongside New exam
  and Import (still the main route). The lab editor now changes structure
  too: add, remove and reorder sections and steps, change step types, add
  and remove hints, solutions, checkpoints (exact or pattern, accepted
  answers, capture) and variables. A checkpoint left without an answer is
  flagged before saving.
- **Session length defaults to 8 hours for labs and 1 hour for exams**
  (server default when the launcher sends none, and the launcher follows the
  chosen template's kind until you change it). Lengths are typed as **hours
  and minutes**: the launcher's **Runs for**, section time allocations in the
  lab and exam editors, and Template Studio's section headers. Storage stays
  in minutes.

### Upgrading

`deploy/pi/update.sh` as usual. No migration: existing exam templates gain
the default submit section the next time they are opened and saved, and
running sessions keep working unchanged.

## 1.10.0 — informational steps, minutes per section, exam UI tidy-up

- **"Instructions & checklist" is now "Informational"** everywhere (exam
  editor, Template Studio, guides), and its **+ Informational** button comes
  before **+ Questions**. `# [informational] Title` works as well as
  `# [info] Title`.
- **Informational sections have steps**, like a lab section. Each step has a
  title, instructions and its own checklist, and participants see one step
  at a time (_Step 2 of 3_): **Next step** opens once the step's items are
  ticked, and the next section once every item is. In Markdown `## Step
title` starts a step inside an `# [info]` section; in JSON a section
  carries `"steps": [{ "title", "body", "tasks" }]`. Checklist keys stay
  `"<section>.t<item>"`, items numbered across the steps, so 1.9.0 sections
  (`body` + `tasks` on the section) read as one step with the same keys, in
  templates, imports and running sessions alike.
- **Fixed: unticking a checklist item no longer lets the participant carry
  on.** Ticking every item opened the next section, but unticking one left
  it open. Now an unticked item locks every section after it again (on the
  page at once, and on the server, which refuses answers there) until it is
  ticked once more. Clearing a question's answer still does not re-lock.
- **Section time allocations are minutes again** in the exam and lab editors
  and Template Studio. Hours and minutes are only for a session's length
  (**Runs for** on the launcher).
- **Submit section:** the participant page shows only the template's text
  (the built-in "Once submitted your answers are final…" paragraph is gone),
  and the button says **Submit**.

### Upgrading

`deploy/pi/update.sh` as usual. No migration.

## 1.11.0 — tokens and saved answers in exams

- **Fixed: an informational section opened on its last step.** A section
  whose first steps have no checklist (e.g. a briefing) counted those steps
  as done and skipped straight to the last one. Sections now open on their
  first step, and **Previous** from the next section returns to the last.
- **Exams have tokens, like labs.** `{{ SEAT_ID }}`, `{{ FIRST_NAME }}`,
  `{{ LAST_NAME }}`, `{{ FULL_NAME }}` and the exam's own per-seat
  **variables** (`STORE = 100 + seat`) resolve in every section title, step,
  checklist item, prompt, option and accepted answer, for each participant.
  Grading uses each seat's own accepted answers. Unknown names are rejected
  on save. Exam editor: a **Variables** panel and a seat number on the
  preview. Markdown: `variables:` in the front matter. JSON: top-level
  `"variables"`.
- **Saved answers.** A short-answer question can save the participant's
  answer as a variable (`> capture: NAME`, JSON `"capture"`) for every later
  section to show or accept, like a lab checkpoint capture. Using it in its
  own section or earlier is an error. Changing the answer updates later
  sections.
- **Template Studio** exams get the Variables view, the Token button and
  picker (with saved answers), per-seat preview with the seat and name
  inputs, and the same validation.

### Upgrading

`deploy/pi/update.sh` as usual. No migration: sessions already store
variables, and exams without any behave as before.

## 1.12.0 — sections of mixed steps and questions; pattern answers

- **Sections mix steps and questions.** A section is no longer either
  informational or questions: it is a list of items, and each item declares
  its type: **Informational**, **Checklist**, **Multiple choice**, **Select
  all that apply**, **True / false**, **Short answer** or **Long answer**.
  Participants see a section a page at a time: every step starts a page and
  the questions after it join that page (_Page 1 of 3_, **Next page**). A
  section unlocks the next once its questions are answered and its
  checklists ticked.
- **Short answers match exactly or by a pattern**, like lab checkpoints:
  accepted answers (case and spacing ignored), or a mask such as
  `XXXX.XXXX.XXXX` that any fitting answer passes. A pattern answer is saved
  in the mask's canonical form when it is captured. Short answers can also
  have a placeholder in their box. The mask, like the answers, is never sent
  to participants.
- **Markdown**: `## [info] Title` and `## [checklist] Title` items go in any
  section beside questions; `> pattern:` and `> placeholder:` on short
  answers. **JSON**: sections hold `"items"`, each with a `"type"`.
- **Old templates keep working.** `# [info]` sections in Markdown, and
  `questions` / `info` sections in JSON, stored templates and sessions
  already running, are read as items with the same answer keys. Saving an
  exam writes the new shape.
- **Exam editor, Template Studio and exam guide** updated to match: an
  **Add:** row with every item type, a type menu on each item, exact /
  pattern answers with a live example, and the Studio preview pages and
  self-check grade patterns like vLabs.
- **Dead code removed**: unused helpers in the exam schema, the image store
  and the countdown hook, and the old section-type styles.

### Upgrading

`deploy/pi/update.sh` as usual. No migration: stored exams and running
sessions are read in either shape.

## 1.13.0 — exam seats from a lab

- **An exam can take its seats from a lab session.** When you launch an
  exam, choose **Seats from:** one of your lab sessions (running or ended).
  Anyone who joins the exam under the same name as in that lab gets their
  lab seat number, and so the same per-seat values (`STORE = 100 + seat`).
  Anyone not in the lab gets the next number above the lab's highest seat,
  so they never take a seat someone from the lab still needs. Leaving it on
  **Join order** works as before.
- **Change seat** in the exam monitor's participant panel gives someone
  another seat number: for a typo in their name, or two students with the
  same name. It is refused when the number is taken. Their exam and marking
  switch to the new seat's values at once, and their page reloads within
  about 15 seconds; answers already given are kept.
- The exam monitor shows which lab the seats come from, and tags anyone
  **not in lab** or on a different seat than in the lab (**lab #N**).

### Upgrading

`deploy/pi/update.sh` as usual. Migration 8 adds one column to sessions
(`seat_source_session_id`); existing sessions keep join-order seats.

## 1.13.1 — exam progress fixes

- **Fixed: sections with nothing to answer showed as done before anyone
  opened them.** The section bar at the top of the participant's exam
  ticked off an informational section as soon as it unlocked. A section is
  now ticked only once the participant has opened it and answered or ticked
  everything in it. The server lists the sections each seat has opened
  (`visited_sections`), so this survives a reload.
- **No confirmation pop-up on Submit.** The submit section already lists
  unanswered questions and unfinished checklists, with the template's own
  submit text, so the browser pop-up asking to confirm was removed.

### Upgrading

`deploy/pi/update.sh` as usual. No migration.

## 1.14.0 — one page per exam section

- **Each exam section is one page.** A section's steps and questions are
  now shown one below the other on a single page, and **Next** moves to the
  next section. Steps no longer start a new page, so there is no more
  _Page 1 of 3_, **Next page** or **Previous page**. Links in the review
  open the section and scroll to the question or the first box left to tick.
- The Template Studio's participant preview and the exam guide match.

### Instructor portal

- **Session monitor controls** sit in one bar under the stats: time left
  with **+30 min**, then **Start break** on its own, and on the right a
  single **Download** menu (Results CSV, Answer key, Answer log, JSON for
  exams; Participants CSV, Attempts CSV, JSON for labs) followed by **End
  session** (or **Delete** once it has ended).
- The exam monitor's **Questions** table only appears when the exam has
  hand-marked questions; otherwise there is nothing to mark there.
- **Clicking a row opens it** in Sessions and Templates; the separate view
  and edit buttons are gone (export, delete and archive stay on the row).
- **Admin** replaces the Account and Instructors pages: your password and
  the instructor accounts on one page. The old addresses redirect to it.
- Password fields (sign in, Admin, adding an instructor) have a **show
  password** toggle.

### Upgrading

`deploy/pi/update.sh` as usual. No migration; templates and running
sessions are unchanged.

## 1.14.1 — instructor portal touch-ups

- **Row lines no longer break** in Templates, Sessions and the Admin
  instructor list. When another cell wrapped (a template description, a
  long date), the actions cell's bottom border stopped short of the row's.
- **Sessions list:** the JSON download is gone. Every export, JSON
  included, is under **Download** on the session's monitor.
- **Admin layout:** **Your password** and **Add an instructor** sit side
  by side at the same height, and the instructor list runs full width below
  them. Its password and added columns now use the same text style.

### Upgrading

`deploy/pi/update.sh` as usual. No migration.

## 1.15.0 — Template Studio is the template editor; exam progress, admin account

Two change sets were merged as 1.15.0; both are listed here.

### Template Studio

- **vLabs Template Studio replaces the portal's lab and exam editors.**
  Opening a template, **New lab** or **New exam** edits it in the Studio
  inside the portal. **Save** (or Ctrl+S) stores a new version, images go to
  the portal's library, **History** lists every version with revert, and an
  archived template can be restored from the banner. Unsaved changes are
  flagged and a leave warns first.
- **The offline Studio stays.** **Templates → Offline Studio** downloads it
  as one file (also `docs/vlabs_template_studio.html`) that now works with no
  network at all: styles, fonts, icons and libraries are inside it, nothing
  is loaded from the web. Import its `.zip`, `.md` or `.json` as before.
- **One Studio, vLabs' own rules.** Both are built from `client/studio/` and
  read, write, check and grade through the same shared modules vLabs saves
  with (`shared/`). The Studio's own copy of the lab rules and formula engine
  is gone (formulas no longer run through `new Function`), and the
  Validation Audit ends with vLabs' save check, so **Ready to save** means
  vLabs will accept it. A `.zip` with both `template.json` and `template.md`
  now reads the JSON, as the portal does.
- **Exams and labs work alike in the Studio.** Exams now have the
  **Lineage Matrix** (where each variable and saved answer is used, and
  answers used before they are saved), a **Preview** beside each item, and
  **Progressive Gating** in the participant preview (a section opens once
  every question before it is answered and every checklist ticked, as
  vLabs does). Exam sections are called sections, as in the portal.
- **Documents in the offline Studio.** It keeps every template you work on
  in the browser, images included, under **Documents**; **New**, an example
  or an import starts a new document and the one you had stays listed.
  **Save to file** (Ctrl+S) writes a `.zip` package to disk (back to the same
  file where the browser allows), **Open file** reads one in. When the
  browser will not store a document the header says **Not saved** and a
  message says so, instead of images silently going missing. A draft from an
  older Studio becomes the first document.
- **Images:** SVG is refused everywhere in the Studio, as vLabs refuses it
  (a package's SVG files are left out with a message). The mock image
  generator, which made SVGs, is gone, as are the blank lab / blank exam
  entries duplicated under **Examples** (they are under **New**).
- In the portal the Studio hides what needs the open internet or its own
  storage: AI Polish (kept in the offline Studio), its theme switch (it
  follows the portal's), **Documents** and **New** (use **New lab** / **New
  exam**).
- **Fixed: the sample exam on a fresh install had no variables,** so its
  `{{ SUBNET }}` step could not be saved unchanged.
- Security: the portal's CSP still allows no inline scripts or `eval`; the
  Studio's buttons run through a small interpreter instead of inline
  handlers. `frame-ancestors` is now `'self'` so the portal can frame it.

### Exams, checkpoints and accounts

- **Exams track progress like labs.** The exam monitor gains a **Progress**
  column and an **Avg progress** figure. A section counts as completed once
  the participant has opened it, answered every question in it and ticked
  every checklist item. Before, a section only counted once they moved past
  it, and **Answered** (questions only) was the closest thing to progress.
  The submit section is no longer counted in the **Section** column (it read
  _3 / 3_ on the last questions section of a two-section exam; it now reads
  _2 / 2_, and _Submit_ on the submit section). Submitting completes only
  the submit section, and clearing an answer makes its section incomplete
  again (nothing locks).
- **Fixed: optional sections showed as completed.** Once a participant
  finished a lab or submitted an exam, the **Sections** panel and section
  details counted them as having completed every section, including
  optional or wrap-up sections they never opened. An optional section now
  counts only once that participant has opened it and cleared its
  checkpoints. Exam sections whose title marks them optional are left out
  of progress, as in labs.
- **Unlock a checkpoint for a stuck participant** (labs). In the
  participant panel, the checkpoint they have reached has **Unlock for this
  participant**. It is marked as cleared by you (_unlocked by instructor_),
  their page moves on within about 15 seconds, and clearing the last one
  completes the lab as usual. A pattern checkpoint that saves the answer as
  a variable asks you for the value, since later steps show it.
  Participants can never skip a checkpoint themselves.
- **Admin account.** Only the bootstrap `instructor` account (or the oldest
  account if it has been removed) can reset another instructor's password
  or remove an account. Everyone can still add accounts and change their
  own password. The Admin page tags the admin and hides those buttons from
  everyone else.

### Upgrading

`deploy/pi/update.sh` as usual. No migration. `npm run build` (client) also
builds the Studio; CI checks that the committed offline file is current.

## 1.16.0 — part marks, exams handed in at the end, lab seats, duplicate

- **Part marks and marker comments** (exams). Next to **Correct /
  Incorrect** a points box gives part of a question's points (0 up to its
  points, in halves); the response shows _Partial · 2.5/5 pts_ and the score
  adds it. **Add a comment** keeps a marker's note on any response; it is in
  the export and the results CSV (`q<N>_comment`), never shown to
  participants. The results CSV's result column can now read _partial_.
- **Exams are handed in when the session ends.** **End session**, or the
  sweep about an hour after a session runs out, hands in every exam not yet
  submitted, as it stands: answers are kept and the section clock stops at
  the end time. Before, those stayed _in progress_ for good. The monitor
  shows them as _Time up_; the export and results CSV have
  `auto_submitted`. The participant's closed screen says their answers were
  handed in.
- **Seats from and Change seat for labs.** A lab can be launched with
  **Seats from** an earlier lab session (day two of a multi-day lab), so
  each student keeps their seat number and values. **Change seat** is now
  in the lab participant panel too; their manual and checkpoint answers
  switch to the new seat at once (their page reloads on the next status
  poll) and cleared checkpoints stay cleared.
- **Duplicate a template.** A copy button on the Templates page (labs and
  exams, archived ones too) makes a new template titled _… (copy)_ with
  the same content and variables and its own change history.

### Upgrading

`deploy/pi/update.sh` as usual. Migration 9 adds `participants.auto_submitted`
(runs on start).

## 1.17.0 — optional flag, shared monitors, stable ids

- **Optional is a box, not a word in the title.** Lab and exam sections have
  an **Optional** checkbox in the Studio (Markdown `> optional: true` under
  the `#` heading; JSON `"optional": true`). An optional section is left out
  of progress and isn't needed to finish, as before. Before, a title
  containing _wrap up_, _bonus_, _optional_, _stretch_ or _extra credit_
  made a section optional, so renaming one could quietly change progress.
  Upgrading ticks the box on every section those words used to mark, in
  templates and running sessions, so nothing changes on day one; after
  that only the box counts.
- **Watch a colleague's session.** The Sessions page lists _Other
  instructors' sessions_, and any instructor can open their monitor, read
  only: no ending, extending, breaks, pushes, marking, seat changes or
  unlocks (the server answers `403 NOT_SESSION_OWNER`). A banner says whose
  session it is.
- **Push latest version moves work with it.** Every section, step and exam
  item now carries a hidden stable id, given on save and kept by the Studio
  (copies get new ones). When you push an update into a running session,
  each participant's cleared checkpoints, hints, solutions, answers, marks,
  comments, answer history and section times move to wherever their
  section or item now is. Before, they were matched by position, so adding
  or reordering questions in a live exam misfiled answers. Work on deleted
  items is dropped. Ids aren't written to Markdown: a template re-imported
  from Markdown gets new ids and the next push matches by position, as
  before.

### Upgrading

`deploy/pi/update.sh` as usual. Migrations 10 (optional flags from titles)
and 11 (ids on every template, and on sessions running a template's
current version) run on start.

## 1.18.0 — clean-up

- **Replacing an image names the templates it changes.** Uploading an image
  whose name is already in the library now lists the other templates that
  use it before you confirm, so you can cancel and rename your file instead
  of changing someone else's lab.
- **One way to write accepted answers.** A lab checkpoint's accepted
  answers now go on their own `> accept: a | b` line, the same line an
  exam's short answer uses; `> pattern:`, `> placeholder:`, `> capture:`,
  `> minutes:` and `> optional:` were already shared. Exports and the
  Studio's examples write the new form. Files with the one-line
  `> checkpoint: prompt :: a | b` form still import.
- **Same limits for the same things.** Labs and exams both allow 100
  sections (exams allowed 50) and 20 accepted answers (a lab checkpoint
  allowed its answer and 10 alternatives; now its answer and 19).
- **The unlinked add-instructor page is gone.** `/instructor/add`, which
  created an account on any instructor's password without signing in, is
  removed, and `POST /auth/instructors` now needs a signed-in instructor.
  Add instructors from **Admin → Add an instructor** or with the Pi's
  `vlabs-cli.sh`.
- **Exams from before 1.12.0 are rewritten on upgrade.** Exam sections saved
  in the old shape (typed _questions_ and _info_ sections) are rewritten as
  sections of items, in templates and running sessions, with every answer
  and tick kept. The app reads only the current shape from now on, and
  Markdown or JSON files exported before 1.12.0 no longer import (export
  them again from 1.12.0 or later first).

### Upgrading

`deploy/pi/update.sh` as usual. Migration 12 (old exam sections rewritten)
runs on start.

## 1.18.1 — production clean-up

No change to what instructors or participants do; this release removes
what the earlier releases left behind.

- **Dead code removed.** The styles of the portal's old lab, exam and image
  editors (replaced by the Studio in 1.15.0) are gone, and the extra
  stylesheet is folded into `client/src/styles.css`, about 660 lines
  lighter. Unused helpers went too: a file reader, a rate-limiter alias,
  two icons, the old rows form of the participants CSV export and five
  unused names in the Studio.
- **Docs match the app.** The README's data model (schema 12), content
  shape, test list, upgrade notes and project layout are current; the
  guides name the Studio's views (**Image Library**, **Variables &
  Formulas**, **Validation Audit**) instead of the old editor's;
  [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) is rewritten
  for this release; DEPLOYMENT §2.5 drops the work already done (admin
  account, password resets in the portal). The command-line tool and
  `.env.example` point at **Admin**, not the old Account page.
- **Screenshots** of the current portal, Studio and participant views
  replace the 1.5.0 ones; three that no page used are removed.
- **Change log:** the two 1.15.0 entries from parallel change sets are one
  entry.

### Upgrading

`deploy/pi/update.sh` as usual. No migration.

## 1.19.0 — audit fixes

The fixes from the [codebase audit](docs/CODEBASE_AUDIT.md), with a test
for each (`server/tests/robustness.test.js`).

- **A formula that fails for one seat can no longer break that seat.**
  Saving used to evaluate formulas for seat 1 only, so `10 / (seat - 2)`
  saved and then failed participant #2's every page load (and silently
  dropped every variable from that seat's exam, grading correct answers
  wrong). Saving now evaluates every formula for seats 1–100 and names the
  seat it fails for. A seat moved past 100 by hand where a formula still
  fails shows `⟨error:NAME⟩` for that value; the page and the other
  variables still work. The Studio's audit runs the same check (it had its
  own, for seats 1, 24 and 100).
- **The admin account is stored, not worked out.** The admin used to be
  "the account named `SEED_INSTRUCTOR_USERNAME`", so changing that setting
  after install let any instructor create an account under the new name and
  take the role. Migration 13 flags the current admin; the setting is only
  read when the first account is created.
- **Image names with a bare `%`** (`![chart](50%-done.png)`) are a
  validation message instead of an internal server error on save.
- **"Still in use" checks for images match whole file names** (`a.png` is
  not used by a template showing `rack-a.png`) and count archived templates,
  so deleting an image can no longer break a template you restore later.
- **A database from a newer release is refused.** An older vLabs started on
  a database a newer one had migrated now stops with a clear message instead
  of running on a schema it does not know. `update.sh` restores the backup it
  took when a failed update had already migrated the database, keeping the
  migrated file beside it.
- **Lighter monitors.** The session and exam monitors grade each participant
  once per refresh (they did it two or three times), the grade-by-question
  view grades only its question, and every live view stops polling while its
  tab is hidden and never overlaps its own requests.
- **History without snapshots.** A template's history lists what each
  version changed (worked out on the server) without sending every full
  snapshot; **Revert** fetches the one version it needs.
- **Smaller fixes:** an instructor unlocking a checkpoint that saves its
  answer kept it lower-cased (`rack-7-a` for `Rack-7-A`); formula text is
  capped at 1000 characters (composing formulas could build a 256 MB
  string); an unusable numeric setting such as `MIN_PASSWORD_LENGTH=abc` no
  longer turns into "any password is long enough", it falls back to its
  default with a warning; names typed with combining accents join the same
  seat as precomposed ones; participant tokens last 12 h past the session's
  expiry instead of 12 h past the join; library images have their own rate
  limit, so a class behind one NAT opening an image-heavy section is not
  throttled; IPv6 rate-limit buckets are the real /64 for compressed
  addresses; template saves and their history entries, and ending a session
  with its open break, are written together; one corrupt JSON column no
  longer breaks a monitor.
- **AI Polish is removed from the offline Studio.** It sent template text
  and an API key to outside services, offered only retired models, and kept
  the key in the browser's storage. Opening the new Studio clears those
  stored settings; the settings dialog (which held them) is gone, and the
  theme switch stays in the header.
- **Dead code and duplication removed.** The unused `POST
/api/templates/:id/preview` and `GET /api/templates/functions` endpoints
  (the Studio previews by itself), unused helpers (`checkpointAnswer`,
  `isCorrectAnswer`, `parseJsonTemplate`, a second `countSteps`, an unused
  config field and image re-export), the `participants.answer_log` column
  (empty since 1.5.1; migration 13 drops it), a duplicate `submitted_count`
  in the exam monitor's data, and stale comments. About a dozen copies of a
  "read this JSON column safely" helper are one (`server/src/lib/json.js`);
  the lab and exam routes share their presence, no-store and re-read
  helpers; the portal and the command-line tool share the account rules;
  the portal and the server share timestamp parsing.
- **Dependencies:** `body-parser` 1.20.9 (high-severity advisory).

### Upgrading

`deploy/pi/update.sh` as usual. Migration 13 runs on start: it flags the
admin account, brings stored name keys to one Unicode form and drops the
unused `answer_log` column. Rolling back to 1.18.x afterwards needs the
database backup taken before the update (`update.sh` restores it if this
update fails to start).

API changes for scripts that call vLabs directly: `GET
/api/templates/:id/audit` entries carry `changes` and `has_snapshot` instead
of `snapshot` (fetch one with `GET /api/templates/:id/audit/:entryId`); the
exam monitor's `submitted_count` is `complete_count`; `POST
/api/templates/:id/preview` and `GET /api/templates/functions` are gone.

## 1.20.0 — consolidated release

One release that folds in the open pull requests, fixes the security and
data-integrity findings, prepares for 100-seat classes on a Pi, and moves the
template editor into the portal. Plan: [docs/plans/RELEASE_1.20.md](docs/plans/RELEASE_1.20.md).
The 1.19.0 audit fixes below (PR #49) are part of it.

- **Template editor native to the portal.** Labs and exams are edited in
  React views of the portal itself — Content, Variables (each formula's value
  for a chosen seat), Preview (the manual or exam as that seat sees it, with
  checkpoints and grading working), Audit (the server's validators as you
  type) and Images — with undo/redo, Ctrl/⌘+S, History with revert, a choice
  when a colleague saved first, and a question before leaving unsaved work.
  Import takes a `.zip` package, `.md`, `.json` or a sample; Export writes
  the same. The framed vLabs Template Studio, its message bridge and the
  offline Studio file are gone (Studio packages still import); nothing
  frames vLabs any more (`frame-ancestors 'none'`).
- **Instructor accounts are created by the admin only** (`403 ADMIN_ONLY`
  for anyone else); the Pi's command-line tool still works.
- **Safer `.zip` imports**: only `template.json` and `images/<name>` are
  read; traversal names, more than 200 entries, images over 3 MB, more than
  50 MB unpacked and zip bombs are refused before anything is inflated.
- **Stable ids in Markdown** (`> id:` under each heading), so a template
  edited as Markdown pushes into a running session without moving anyone's
  work; a push that would keep fewer than half of a session's ids asks
  first (`409 LOW_ID_OVERLAP`).
- **No lost updates from one seat**: every change to a seat's progress,
  answers or marks is one transaction from read to write.
- **Clock safety on a Pi without an RTC**: waits for network time at boot,
  warns and asks before launching on an unsynchronised clock
  (`409 CLOCK_UNSYNCED`), and shifts running sessions when the clock jumps.
- **A class of 100 joins at once from one network**: failed joins are
  limited per network and room (the monitor lists them; the owner can
  reset them), codes that are not live rooms per network, and every join
  at 300 a minute; the join page says how many attempts are left.
- **Exam autosave for 100 seats**: debounced, one request at a time per
  seat, kept on the device while offline and replayed in order (a late copy
  never overwrites a newer answer), shown as Saved / Saving… / Offline –
  will retry. The answer history keeps a snapshot at most every 30 s plus the
  handed-in value. `DB_SYNCHRONOUS=FULL|NORMAL` (FULL by default).
- **Time in optional sections is counted** in the monitor, the drawers,
  section statistics, total time and exports, and labelled Optional.
- **Edit name**: the session's owner can correct a participant's name in
  the lab and exam drawers; seat and progress stay, formulas using the name
  follow it, and the change is logged and exported.
- **Load tests** (`load/`), `server/scripts/fsync-bench.mjs` and an
  event-loop log line (`LOG_EVENT_LOOP=1`).
- **Dependencies**: Express 5, express-rate-limit 8, bcryptjs 3, dotenv 18,
  marked 18, Vite 8 with @vitejs/plugin-react 6, react-router 7 (clears its
  advisories; the sign-in return path also has its own redirect guard),
  dev tooling (ESLint stays on 9 until eslint-plugin-react supports 10); Tailwind, JSZip and the Studio's build tooling removed.

### Upgrading

`deploy/pi/update.sh` as usual. It now upgrades Node from NodeSource first
if it is older than 22.12 (Vite 8 needs it), and enables the boot-time wait
for network time.

Migrations run on start: **14** adds `participants.answer_meta` (the order
stamp of each exam autosave), **15** adds `participants.name_log` (name
corrections). (13, from 1.19.0, flags the admin, normalises name keys and
drops `answer_log`.) Rolling back to 1.19.x needs the database backup taken
before the update (`update.sh` restores it if this update fails to start).

API changes for scripts that call vLabs directly:

- New: `PUT /api/sessions/:id/participants/:pid/name`,
  `POST /api/sessions/:id/reset-join-limits`, `GET /api/server/clock`.
- New error codes: `LOW_ID_OVERLAP` (push; retry with
  `{ "allow_positional": true }`), `CLOCK_UNSYNCED` (launch; retry with
  `{ "allow_unsynced_clock": true }`), `NAME_IN_USE`, `JOIN_LIMIT`.
- Changed: `POST /api/auth/instructors` is admin-only; failed joins carry
  `attempts_left`; exam autosaves accept `seq`, `client_at`, `device` and
  answer `ignored: true` for a stale save, with their own limit (300 a
  minute per seat); `/participant/status` carries `first_name` and
  `last_name`; session detail carries `join_failures`; participant views and
  exports carry `name_changes`; export section indexes carry `optional`, and
  the CSV time column of an optional section ends in `_optional`.
- New settings: `DB_SYNCHRONOUS`, `CLOCK_SYNC_CHECK`, `LOG_EVENT_LOOP`.

## 1.21.0 — break message, Call instructor, sections open at the top

- **Break message.** **Start break** asks for a message (prefilled with the
  last one), shown at the top of every lab still in progress, e.g. _Lunch
  break. We start again at 1:00 PM._ Participants can dismiss it; **On
  break** in their header shows it again. **Edit message** changes it during
  the break and shows it again to everyone. Leave it empty for the standard
  notice. Stored on the break (`sessions.breaks[].message`); no migration.
- **Call instructor** (labs). A button in the participant's header puts them
  in a **needs help** panel at the top of the lab monitor, longest wait
  first, with the section they are on and how long they have waited.
  **Mark helped** clears it (the session's owner); pressing the button again
  cancels it. A new request plays a short chime (**Sound on/off**) and shows
  the count in the tab title. The participants table tags them **needs
  help**. Migration 16 adds `participants.help_requested_at`.
- **Fixed: a new section could open part-way down the page.** Next,
  Previous and the stepper started a smooth scroll before the new section
  was on the page; the change in page height could stop it. Sections (labs
  and exams) now open at the top every time, and focus moves to the
  section's title.

### Upgrading

`deploy/pi/update.sh` as usual. Migration 16 runs on start.

API: `POST /sessions/:id/break` takes an optional `message`, and with
`on: true` during a break changes it; session detail adds `break_message`
and `last_break_message`; lab participants add `help_requested_at` and
`help_waiting_seconds`. New: `POST /participant/help`, `DELETE
/sessions/:id/participants/:pid/help`. `/participant/content` and
`/participant/status` add `break_message`, `break_started_at` and
`help_requested_at`.

### Dependencies (after 1.21.0)

- Dev tooling back on **ESLint 9**. The dev-tooling group update (PR #59)
  moved ESLint and `@eslint/js` to 10, but eslint-plugin-react 7.37.5 (its
  latest) only supports ESLint up to 9, so `npm ci` failed and the lint job
  went red on `main`. The root `package.json` and lockfile are the 1.21.0
  ones again; Dependabot now skips major ESLint updates until
  eslint-plugin-react supports 10. App dependencies are unchanged.
- CI: `actions/checkout` and `actions/setup-node` v4 → v7. The v4 actions
  target Node 20, which GitHub has deprecated on its runners (every job
  warned); v7 runs on Node 24. The jobs' own Node stays 22, as on the Pi.

## 1.22.0 — the Verkada Command look, live updates, reports, Node 24

The production-readiness next steps from 1.21.0, plus a new look.

### The Verkada Command look

- **Design tokens from Verkada Command.** Colours (light and dark), spacing
  and rounding are Command's own values: a grey page with white cards on it,
  the Brand 600 blue (`#0285c8`) for primary actions and selection, Command's
  neutral and slate scales for text and dividers, and its green / yellow /
  red status colours. Cards are flat (no shadows); only menus, drawers and
  dialogs float.
- **Poppins** replaces Inter: the Verkada brand's alternate to TT Norms
  (which Command uses and which is licensed). `@fontsource/poppins` replaces
  `@fontsource/inter` in the client.
- **Instructor portal: Command's icon rail.** The top bar is replaced by a
  rail on the left (Sessions, Templates, Admin; dark mode, sign out and the
  account at the foot). Labels appear as blue pill tooltips; the active
  section is a filled blue circle. On phones the rail is a bar across the
  top.
- **Command controls everywhere:** pill buttons and fields (40 px, semibold),
  circular icon buttons, status pills with a coloured dot, sentence-case
  table headers on a light band, pill tags and segmented controls, flat
  stat rows, Command's overlay behind drawers, a thinner (1.5 px) icon
  stroke, and new icons (people, document, cog, chart).
- Participant pages follow: a white lab header, a dark seat badge, flat
  cards, sentence-case section eyebrows. The favicon, app icons, manifest and
  browser theme colours use the Command blue and greys.

### New

- **Live updates.** Monitors and participant devices hold a Server-Sent
  Events stream (`GET /api/sessions/:id/events`,
  `GET /api/participant/events`) and refetch the moment something changes:
  a join, a checkpoint, a help call, an autosave (monitors); a break, a
  pushed version, an extension, an answered help call, the end of the
  session (devices). A participant's own actions reach the monitors only,
  so a full class autosaving never wakes each other's devices. Polling stays
  as a safety net: monitors every 30 s (5 s without the stream), devices
  every 60 s (15 s). Streams carry no data, re-check access on every change
  and every 10 s (ending with the REST code, e.g. `SESSION_ENDED`), send the
  token in the Authorization header (never in a URL), are capped at 4 per
  seat or instructor, and close on shutdown. The Pi's Caddyfile no longer
  compresses them (a compressor buffers events).
- **Reports across classes.** `GET /api/templates/:id/report` and a report
  page (chart button on the Templates list): every class run from a lab
  template, matched across versions by stable step ids — where people get
  stuck (wrong answers, instructor unlocks, never got past), time per
  section (average, median, against the allocation), hint and solution use,
  completion rate and median time to complete. Aggregates only: no names or
  answers. Exams are not covered yet (`409 REPORT_LAB_ONLY`).
- **Writing help in the template editor.** A Help button opens a drawer with
  the Markdown a body understands, the built-in placeholders, formula
  identifiers and every function (with worked examples), checkpoint values
  and formats, saving an answer, and images, each with a snippet to copy.
  Built from the same lists the server validates with (tested).

### Platform

- **Node 24 LTS** (Node 22 reaches end of life on 2027-04-30). `install.sh`
  installs NodeSource 24.x; `update.sh` moves an older Pi to Node 24 before
  installing (one-way: a later rollback runs the older vLabs on Node 24). CI
  runs on Node 24; `engines` is `>=24`.
- **better-sqlite3 13** (from 11): N-API, with prebuilt binaries in the
  package (Pi arm64 included); same API.
- **React 19.3** (from 18.3). The client used none of the removed APIs.
- **ESLint stays on 9:** eslint-plugin-react 7.37.5 is still its latest
  release and does not support ESLint 10 (checked 2026-12-15).

### Upgrading

`deploy/pi/update.sh` as usual: it upgrades the Pi to Node 24 first, then
installs (better-sqlite3 13 comes prebuilt), builds and restarts, and the
Caddy refresh re-renders the Caddyfile. No migration (schema 16).

Developers: run `npm install` in the root, `server/` and `client/` (new and
upgraded packages) and commit the three lockfiles; Node 24 is required.
