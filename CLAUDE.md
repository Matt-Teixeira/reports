# CLAUDE.md

> **PROD merged into `DEV_docker` again 2026-12-22** (`origin/PROD` at
> 20fbb9b, the work after cb2c438: System Activity pages v2 + the one-file
> app, report feedback, EDU-primary compressor state, GE CT / CV Insights
> viewers, report catalogue docs; orchestrator task S4). It needed a role
> widening — `users.roles` and the 13 `api.ge_ct_*`/`ge_cv_*` views; see
> *Least-privilege DB role*. **Re-run `db/setup-role.sql` on any database
> before deploying this code there**, or every System Activity page build
> fails on `activity-recipients.sql` and the CT/CV viewers fail on schema
> `api`. The views come from hhm_rpp_ge migrations 001–009; the script skips
> a missing one with a NOTICE, so re-run it after those land.
>
> **Status (S4 closed 2026-12-22):** merge `fb05ad1` pushed to `DEV_docker`.
> `db/setup-role.sql` applied to the **dev** DB (all 13 views granted, no
> NOTICEs; `reports_rw` password unchanged — fed the `.env` value via stdin,
> since `/root/reports_rw_pw` needs sudo; that file was not compared).
> Released by the owner as `fb05ad1` (`RELEASE_AT=2026-12-22T17:09:52Z`):
> release preflight 50 ok / 0 warnings, off-minute runs `he_level_value` and
> `sme_report --dry-run` both `skipped`/exit 0, logged SUCCESS. The
> orchestrator fast-forwarded `STAGING_docker` 7edae9c → fb05ad1.
> **Future (not pending):** the staging server `staging-acq-vm-1` does not
> exist yet (owner, 2026-12-22). When it has a database, that database needs,
> in order, `sql/sme_reports_config.sql` → hhm_rpp_ge migrations 001–009 →
> `db/setup-role.sql` (tracked in the orchestrator's BUILD.md). On dev the
> CT/CV viewers build but show every system "not reporting": the `api.ge_*`
> data ends 2026-12-03 because hhm_rpp_ge's insight stages are off on dev
> (`INSIGHT_*` flags, no `insight_writer` role) — enabling them is an owner
> decision via pg_manage_v2, not a reports fault.

> **DEV merged into `DEV_docker` 2026-10-19** (`origin/DEV` at cb2c438: SITE
> GROUP USERS / customer-users sections on fleet and customer summaries, and
> the Anomaly Report under `sme_reports/incident/`). It needed a role widening
> — site-group tables plus four more `users` columns; see *Least-privilege DB
> role* below. **Re-run `db/setup-role.sql` on any database before deploying
> this code there**, or every `sme_report` run fails on the identity query.

> **PROD application work merged in 2026-08-31.** `STAGING_docker` now carries
> both the fleet docker/release paradigm and the `PROD` branch's app code (109
> commits: the `sme_reports/` Magnet Health Brief engine, scoped and
> customer-scoped summaries, EDU environmental reporting, Chromium PDF
> rendering, zip batch delivery). See *The `sme_report` family* and *Rendering
> stack* below. **No schedule is installed on this host, by decision** — that
> is unchanged and now covers `sme_report` too.

> **Migrated to the fleet dev/release paradigm 2026-08-26** (spec:
> `data_acquisition/docs/migration_CLAUDE.md`, Part 1). Structure-only:
> **no schedule was installed, by decision** — see the warning below before
> running anything. The editable tree is the dev clone `~/apps/reports`;
> `/opt/apps/reports` is `build-release.sh` output (owned svc, wiped and
> replaced on every release — never edit it in place).

**reports** is a Node.js run-once report mailer. Invoked as
`node index.js <report_family>`, it computes the current schedule slot
(`ccc-HH:mm` in America/New_York, e.g. `mon-08:00`), loads the subscriptions
for that family whose `alert.reports.email_schedule` marks that slot true,
builds per-user HTML reports from PostgreSQL queries (on this host, the
`dev` database on `dev-acq-vm-1`), and emails them via
Office 365 SMTP. One extra family, `monday`, is a read-only Monday.com board
query. A second, independent engine under `sme_reports/` serves the
`sme_report` family (see below) and does not touch the `alert.reports` schema
flow at all. Run-once by design — it does its slot's work and exits; production
would mean an external schedule, and **none is installed on this host**:
the app had never run here before the migration (zero historical
`util.app_run_logs` rows), and scheduling it is a separate, explicit owner
decision — running families at live dt slots emails real customers, and
the legacy schedule (if any) lives on the pre-migration production host,
not here. New schedules go in the shared svc crontab per the paradigm.

## ⚠️ Do not run report families at live dt slots on this box

`alert.reports` in this host's `dev` database holds real customer subscriptions
(heaviest: `mon-08:00`, 76 matches). A family invoked at a subscribed
half-hour mark sends real email. Safe invocations:

- any family at a **non-matching** minute → outcome `skipped`, exit 0, no
  email (this is the standard smoke test);
- `node index.js monday` → read-only board query, no email.

## The `sme_report` family (merged from PROD 2026-08-31)

A separate engine under `sme_reports/`, dispatched from `index.js` and graded by
the same `run_outcome/v1` contract as every other family:

```bash
# File / batch mode — a request JSON drives it
node index.js sme_report ./requests/<name>.json

# Scheduled (DB-config) mode — no file argument: matches the CURRENT slot
# against alert.sme_reports and fans out
node index.js sme_report
node index.js sme_report --slot mon-08:00   # a specific slot, off-cron
node index.js sme_report --config 3         # one config row by id
node index.js sme_report --dry-run          # force the no-send path
```

Argument parsing is strict and happens FIRST: a typo'd `--config` aborts rather
than falling through to the live slot batch, and an argument error exits **3**
(usage), not 1 — same grading as an unknown report family.

`alert.sme_reports` rows are inert until **both** gates open (`enabled=true`
AND `dry_run=false`). On this host it holds two rows (checked 2026-12-22;
last changed 2026-11-06), both `customer_summary` for C0051 with
`options: {"system_pages": true}`, `enabled=false`, `dry_run=false`:
row 1 at `fri-10:00` to three Avante addresses, row 2 at `fri-10:30` to six
customer-side addresses. The scheduled mode is a no-op until someone flips
`enabled` — **which alone would make row 1 send**. Row 2 is refused by the
System Activity pilot gate whatever its flags.

**System Activity pilot gate.** A run that emails activity pages (scheduled
`options.system_pages`, or one-off `--system-pages --email`) may address only
`PILOT_RECIPIENTS` in `sme_reports/incident/page_policy.js`, To and CC alike;
internal pages only ever go to `@avantehs.com`. It is checked on every config
row (dry ones too) and again at send time. Widening that list is the change
that lets pages reach customers — treat it as a recipients change, in review. Config rows are written by the
frontend; this app only reads them, and writes one
`alert.sme_report_sends` row per envelope recipient per delivery attempt.

## GE CT / CV Insights viewers (merged from PROD 2026-12-22)

`sme_reports/ct/` and `sme_reports/cv/` (shared page code in
`sme_reports/insights/`) build one-file Internal HTML viewers on demand:

```bash
docker compose run --rm app npm run report:ct   # -> sme_reports/out/Avante-GE-CT-Insights-Internal-<day>.html
docker compose run --rm app npm run report:cv
```

Standalone CLIs, **not** `index.js` families: no email, no schedule, no
`run_outcome` event, no run log. They open their own connection
(`sme_reports/ct/db.js`): the app's `PGHOST`/`PGUSER`/… credentials and
`utils/db/pg-ssl.js` TLS, but every session is
`default_transaction_read_only=on` and `open()` refuses otherwise. PROD read
the legacy `PG_HOST`/`PG_PW` names; the docker port deliberately has **no
fallback** to them — in this `.env` they exist only in the commented
PROD-Azure block. They read only the 13 `api.ge_*` views (never `insight.*`),
`config.acquisition`/`config.log` and `public.systems/sites/customers`.
Tests are DB-free: `node --test sme_reports/{ct,cv,insights}/test/*.test.js`,
`node sme_reports/dev/check_ct.js`, `check_cv.js`. The `.json.gz` fixtures are
prod telemetry with real SME system ids; customer and site names are
placeholders.

**PDF archiving is deliberately disabled** (owner decision 2026-08-31). No
copies of delivered PDFs or history sidecars are written to disk. Four sites
carry an `ARCHIVE-DISABLED` marker — two in `sme_reports/index.js`, two in
`sme_reports/run_scheduled.js`; restoring is an uncomment, not a rewrite. One
consequence to know: `alert.sme_report_sends.document` now records the `out/`
scratch basename rather than an attempt-unique archived name, and `out/` is
overwrite-by-design.

## Rendering stack — lives in the IMAGE, not the tree

`sme_reports` renders every PDF with headless Chromium and zips batches with
the Info-ZIP binary. All of it is baked into the image:

- **Chromium** — installed at build time via
  `npx puppeteer@${PUPPETEER_VERSION} browsers install chrome`, so the browser
  always matches the npm pin. `PUPPETEER_EXECUTABLE_PATH` is set by the image;
  leave it unset in `.env`. `build.sh` passes `PUPPETEER_SKIP_DOWNLOAD=true` so
  the ~170 MB browser never lands in the tree, where `build-release.sh` would
  mirror it into `/opt/apps` on every release.
- **`zip`** — `sme_reports/output/fresh_zip.js` shells out to the real binary.
  Batches over 4 PDFs are bundled automatically.
- **`fonts-liberation`** — not cosmetic. `render/assets/charw8.js` holds
  per-character pixel widths measured in Chromium for the Helvetica/Arial
  stack; without a metric-compatible face, Chromium substitutes and every
  computed column width is silently wrong.

`preflight-check.sh` probes all three for real (launches and closes a browser)
rather than checking for their presence.

## Run outcome contract (run_outcome/v1) — keep

Every run ends with a terminal `run_outcome` INFO event and an honest exit
code: `0` success/skipped, `1` failed, `2` partial or self-log persistence
failure, `3` usage error. **ops-dashboard and incident-engine consume this**
(status derives from `warn_error_logs`; the outcome event is INFO on
purpose). Never regress to exit-0-on-failure, and never let the outcome event
land in `warn_error_logs`. (The `index.js` comments citing "DESIGN.md" refer
to the fleet audit docs in `data_acquisition` — this repo has no DESIGN.md.)

Other strengths to preserve through the migration:

- **Fail-closed TLS** in `utils/db/pg-pool.js` (`PG_SSLMODE=verify-full`,
  missing CA throws) — this app is the fleet's reference copy.
- **Least-privilege DB role** `reports_rw` (INSERT-not-SELECT on
  `util.app_run_logs` by design; provisioned by `db/setup-role.sql` with the
  root-only `/root/reports_rw_pw` password file — see the setup doc,
  "DATABASE ROLES"). Widened 2026-08-31 for `sme_reports`: `INSERT` on
  `alert.sme_report_sends` **plus `USAGE` on its sequence** (BIGSERIAL —
  `nextval` in a DEFAULT runs as the inserting role, so the INSERT fails
  without it), and **column-level** `SELECT` on exactly four columns of
  `public.users`. Widened again 2026-10-19 (DEV merge, site groups):
  `SELECT` on `public.site_groups`, `site_group_sites`, `user_site_groups`,
  and four more `users` columns (`first_name`, `last_name`,
  `last_logged_in`, `system_list_config`) — eight in all.
  `get-system-identity.sql` joins the site-group tables for every system, so
  **without these grants every `sme_report` run fails**. Widened a third
  time 2026-12-22 (second PROD merge, owner decision): `users.roles` (nine
  columns — the System Activity staff scrub, `activity-recipients.sql`) and
  `USAGE` on schema `api` plus `SELECT` on exactly the 13 `api.ge_ct_*` /
  `api.ge_cv_*` views (the CT/CV viewers; owner-privileged views, so nothing
  in `insight`). `hhm_credentials`, the users columns
  `phone_number`/`notify_sms`/`alert_list_config`, `api.hca_odata`,
  `api.request_history` and the rest of `public` stay unreachable.
  **Run `sql/sme_reports_config.sql` BEFORE `db/setup-role.sql`** — the grants
  name those tables directly and the script is non-transactional (DB-03).
  The script also now sweeps `archive_*` schemas on every run: odd-jobs'
  partition archiver moves granted partitions out of `alert`/`edu`/`mag`, and
  ACLs follow the table, which had left the fail-closed audit aborting on
  stale grants.
- **No-default build ARGs** (host identity must come from `.env` or the build
  fails) and the **baked entrypoint** (`docker/entrypoint.sh` COPY'd into the
  image).

## Development & release workflow

```bash
# Dev — from the dev clone (~/apps/reports), as yourself
bash preflight-check.sh                 # expect ZERO warnings
bash build.sh                           # in-tree npm install + image reports:<you>
RUN_USER=<you> docker compose run --rm app node index.js <family>   # avoid :00/:30!

# Release — mirrors the clean tree to /opt/apps/reports as reports:svc
bash build-release.sh                   # refuses a dirty tree; stamps RELEASE_SHA + RELEASE_AT

# Run the released copy — from /opt/apps/reports, RUN_USER omitted (svc)
cd /opt/apps/reports && docker compose run --rm app node index.js <family>
```

Logs: dev runs land in `./utils/logger/logs/` (gitignored); release runs in
`/opt/run-logs/reports/` (svc:docker). Read with `cat <file> | python3 -m
json.tool` — never open a run log in an editor.

## Docker / build / release (fleet paradigm — landed 2026-08-26)

The Part 1 pattern, adapted; each item verified at cutover:

- [x] `entrypoint.sh` repairs the log dir while root (only-if-root-owned)
- [x] image `reports:${USER_ID}` (`#RELEASE:USER_ID=svc` → `reports:svc`);
      `IMAGE_TAG` retired
- [x] `build.sh` — in-tree `npm install` as the host user + compose build;
      shared `/opt/resources/node_mod_cache/reports` mount retired
- [x] `build-release.sh` — clean-tree guard above the wipe, `#RELEASE:`
      transforms, `RELEASE_SHA` + `RELEASE_AT` stamp into the deployed `.env`
      (`RELEASE_AT` added 2026-10-28, fleet change — data_acquisition 2edd63a;
      preflight warns when a release `.env` has `RELEASE_SHA` but no or a
      malformed `RELEASE_AT`)
- [x] boot provenance — `env_note` (USER_ID, LOGGER_MODE,
      RELEASE_SHA|`dev-tree`, report family) + boot console line
- [x] logger on the fleet `LOG_DIR` pattern — constant in-container path,
      `${LOG_DIR:-./utils/logger/logs}` mount that fails safe to the dev path
      (pre-migration logger fails UNSAFE: unknown `RUN_ENV` falls through to
      `/opt/run-logs/reports`)
- [x] SIGTERM/SIGINT flush-once handlers (kill test PASSED 2026-08-26: SIGTERM mid-run -> run_outcome failed, E_SIGNAL, exit 1, both sinks flushed)
- [x] `preflight-check.sh` — authenticated PG as `reports_rw` from a sibling
      container (verify-full, real CA path); Monday.com authenticated `me`
      query; Outlook presence-only (decision 2026-08-26, Acumatica
      precedent — an SMTP AUTH probe logs into production O365)
- [x] `uuid` declared in package.json (today it is an undeclared transitive
      dep required by `index.js` and `utils/logger/log.js`)

Cutover verified 2026-08-26: dev round-trip (skipped/exit 0, dev-tree log,
production dir untouched), guard negative test (dirty tree refused, DEST
untouched), kill test (E_SIGNAL, exit 1, both sinks flushed), release
round-trip (`reports-log.svc.*` in /opt/run-logs/reports, DB row
`282a60d|svc|skipped`), zero preflight warnings in both copies, zero
dev↔release drift. The retired `aux:staging` image and the orphaned
`/opt/resources/node_mod_cache/reports` cache dir await post-cutover
cleanup (owner sign-off).

## Known warts (kept deliberately — decided 2026-08-26)

- **`TWILIO_*` keys in `.env` are dead.** No twilio dependency and no twilio
  code anywhere in the repo. Kept per the keep-and-document default; do not
  build on them.
- **Commented `## PROD AZURE` block in `.env`.** Legacy Azure PROD `PG_*`
  values, commented out. `pg-pool.js` falls back `PGHOST || PG_HOST` (etc.),
  so *uncommenting* that block would silently point the app at Azure PROD —
  leave it commented; it exists only as an operator reference.
- **Password rotation.** There is no rotation script in the fleet;
  `/opt/resources/scripts/rotate-envs-20260817.sh`, from an earlier server (it
  is not present on `dev-acq-vm-1`), is not part of the server runbook. `reports_rw` rotates through `/root/reports_rw_pw` +
  `db/setup-role.sql` (server runbook 3.8 and 4.0.3); rotating the `postgres`
  password never touches this `.env`.
- **`utils/` museum.** `utils/db/sql/` still carries SQL for other apps
  (alert-processor, mmb-rpp, odd-jobs, aws-ff, preflight-check) and
  `utils/vpn|units|config-processor|sh` are unused here. **Note:** the live
  queries for this app live under BOTH `utils/db/sql/reports/` and
  `utils/db/sql/alert-notify/` (`index.js` imports both groups) — do not
  prune `alert-notify` as "another app's". Cleanup is deferred post-cutover
  per the fleet default; requires per-item sign-off.

## Environment variables

`APP_NAME`, `LOGGER_MODE` (+`#RELEASE:LOGGER_MODE=log`), `LOG_DIR`
(+`#RELEASE:LOG_DIR=/opt/run-logs/reports`), `USER_ID`
(+`#RELEASE:USER_ID=svc`), `PGHOST`, `PGPORT`, `PGUSER` (`reports_rw`),
`PGPASSWORD`, `PGDATABASE`, `PG_SSLMODE` (`verify-full`), `PG_SSL_PATH`,
`OUTLOOK_USER`, `OUTLOOK_PW`, `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID`,
host-identity args (`DOCKER_GID`, `UID_0..2`). Optional, both with working
fallbacks: `PUPPETEER_EXECUTABLE_PATH` (set by the image — leave unset) and
`SME_REPORT_AUTHOR` (PDF byline, defaults to "Remote Solutions"). `RELEASE_SHA` and
`RELEASE_AT` (UTC, `YYYY-MM-DDTHH:MM:SSZ`, for the orchestrator's release-drift view;
not logged in the boot `env_note`) are injected by `build-release.sh` into the deployed
`.env` only — never set them by hand; a dev `.env` has neither.
Retired 2026-08-26: `LOGGER`/`RUN_ENV` (→ `LOGGER_MODE`/`LOG_DIR`),
`IMAGE_TAG` (→ `USER_ID` tag), `RUN_USER` in `.env` (entrypoint defaults to
svc; dev runs pass it on the command line).

**This `.env` is the only copy of `OUTLOOK_PW` and `MONDAY_API_TOKEN`
anywhere on this host.** It is backed up outside `/opt/apps` before any
release wipe; keep that backup current if these credentials change.
