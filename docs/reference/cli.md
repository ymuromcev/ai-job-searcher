# CLI reference

Reference for the AI Job Searcher CLI. Authoritative behavior lives in `engine/cli.js` and `engine/commands/*.js`; this document mirrors that surface.

## Overview

Single entry point:

```bash
node engine/cli.js <command> [flags]
```

Every command takes `--profile <id>`. The CLI does not run interactively — all inputs come from flags, files, and per-profile state on disk.

Commands:

| Command | Purpose |
| --- | --- |
| `scan` | Run discovery adapters, append fresh jobs to shared pool and per-profile pipeline. |
| `validate` | Pre-flight checks: TSV hygiene, company-cap, URL liveness, retro blocklist sweep. |
| `prepare` | Two-phase fresh-row triage: filter / URL / JD / salary, then commit fit + cover letter + Notion page. |
| `sync` | Pull from Notion into per-profile applications.tsv. Notion is source of truth for status. |
| `check` | Two-phase Gmail response polling (status updates + comments). |
| `answer` | Two-phase application Q&A reuse + push to Notion Application Q&A DB. |
| `indeed-prep` | Print Indeed scan playbook for a browser MCP. Phase 1 of the Indeed ingest flow. |
| `reclassify` | Re-run the email classifier across historical `OTHER` entries in `processed_messages.json` (30-day window). Dry-run by default. |
| `retro-tailor` | Re-tailor Strong rows already in `To Apply` whose resume predates the RFC-044 tailoring loop. Recon by default; `--apply --results-file` commits. |
| `apply` | Three-phase auto-apply on Greenhouse / Lever / Ashby: read forms + answer standard questions, (skill answers the rest), fill + submit + mark `Applied`. (RFC 068) |
| `submit-ready` | The submitter outside Claude: submits the rows of the night's ready manifests inside the profile's `apply_window`; started by launchd every 15 min. (RFC 069) |
| `questions` | The owner's questions queue: pull his Notion answers into the bot's standing answers, requeue the jobs they unblock, push the remaining blocking questions to Notion as "Waiting for answer". Dry-run by default. (RFC 070) |
| `companies-upsert` | Push relokant-sweep sweet-zone targets into the Notion Companies DB, two-way deduped (domain + name vs Notion / `data/companies.tsv` / relokant ledgers). Back-fills empty fields only; never writes `Tier`. Dry-run by default; `--apply` commits. (RFC 062) |

The dispatcher also runs deterministic pre-command hooks (BL-151 / RFC 054). Today both `scan` and `prepare` auto-trigger `sync --apply` before their main work runs, so downstream filters / cap counters / fit-eval read fresh Notion state. The sync command itself also archives engine-tailored CV/CL files for rows whose status moved past `To Apply` (Applied / Interview / Offer / Rejected / Closed / No Response). The pre-hook is suppressed by `--no-sync`; `scan --dry-run` also suppresses it for parity with the prior dry-run-never-mutates behaviour.

## Global flags

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. Profile id under `profiles/<id>/`. Matched against `^[a-z][a-z0-9_-]*$`. |
| `--dry-run` | boolean | false | Print planned changes without writing. |
| `--apply` | boolean | false | Commit mutations. Required by `sync` for any TSV write, by `validate` for retro-sweep archival, by `check` to mutate TSV + Notion, and by `answer --phase push`. No-op for `scan` (always writes; use `--dry-run` to preview). |
| `--verbose` | boolean | false | Verbose logging. With `--verbose`, secret values of length ≥ 6 are also masked in stdout. |
| `-h`, `--help` | boolean | false | Print help text and exit 0. |

The `--profile <id>` regex is applied by `engine/core/profile_loader.js` `validateId`. Path traversal is blocked: `profiles/<id>/` must resolve strictly inside the configured profiles dir.

Per-command flags: `--phase <pre|commit|search|push>`, `--results-file <path>`, `--batch <n>`, `--prepare`, `--since <iso>`, `--reprocess-since <iso>`, `--no-sync`, `--no-callout`, `--auto`, `--company <name>`, `--role <title>`, `--question <text>`. Each is documented under the command that consumes it.

## Commands

### scan

Synopsis: `node engine/cli.js scan --profile <id> [--dry-run] [--no-sync] [--verbose]`

Runs every discovery adapter declared in `profile.modules` (entries shaped as `discovery:<name>`). Reads the shared companies pool (`data/companies.tsv`), filters per-profile visibility (`profile` column), then per-profile whitelist/blacklist, runs each adapter, dedups against `data/jobs.tsv`, and applies `filter_rules` (title / company / location / geo). `company_cap` is **not** applied at scan time — it is an apply-time safeguard enforced inside `prepare --phase pre` (step 4) so that 50-500-role frontier AI labs still surface in `Inbox` and `prepare` decides which 3 are worth promoting to `To Apply`. Fresh accepted jobs are appended to `data/jobs.tsv` and to `profiles/<id>/applications.tsv` with `status: Inbox` (TSV-only staging — `prepare --phase commit` later transitions `Inbox → To Apply` or `Inbox → Archived`; see [RFC 014](../../rfc/014-status-split-new-vs-toapply.md)). Filter rejections are also appended to applications.tsv as `status: Archived` so the per-profile audit is complete; reasons go to `filter_rejections.log` (jsonl).

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--dry-run` | boolean | false | Skip TSV writes; report counts only. Suppresses the auto-sync pre-hook. |
| `--no-sync` | boolean | false | Skip the auto-sync pre-hook (BL-151 / RFC 054). |
| `--verbose` | boolean | false | Adapter-level warn lines + secret-redactor count. |

Outputs and side effects:

- Appends to `data/jobs.tsv` (shared pool).
- Appends to `profiles/<id>/applications.tsv` (`status: Inbox` for passed rows, `Archived` for filter-rejected).
- Appends to `profiles/<id>/filter_rejections.log` (one JSON object per line).
- Appends one line per discovery source to `profiles/<id>/.health/scan_runs.jsonl` (`{ts, source, found, error}`; secrets redacted; lines older than 60 days dropped on write). Feeds the board's sources tab. Skipped with `--dry-run`; a write failure only warns (`warn: could not write scan health log`), never fails the scan.
- BEFORE running, auto-triggers `sync --apply` (Notion → TSV pull + archive sweep) unless `--dry-run` or `--no-sync` (BL-151 / RFC 054).

Example:

```bash
node engine/cli.js scan --profile <id>
```

Common errors:

- `companies pool is empty at data/companies.tsv` — run `node engine/bin/seed_companies.js` first.
- `no targets after applying profile filters — nothing to scan` — every target was excluded by whitelist / blacklist / per-profile visibility.
- `warn: no adapter for source "<name>"` — entry in companies.tsv references an unregistered adapter.
- `warn: auto-sync failed` — non-fatal; usually missing `<ID>_NOTION_TOKEN` in env.

### add

Synopsis: `node engine/cli.js add --profile <id> --company <name> --title <title> --status <status> [--apply] [flags]`

Enters **one** job into the pipeline by hand — for vacancies that arrive outside the ATS scan: referrals, newsletters, recruiter email, applying straight on a company site. Creates the Notion page and the `applications.tsv` row in a single run, replacing the one-off scripts previously written per entry. See [RFC 063](../../rfc/063-manual-job-entry.md).

Manual rows deliberately skip `Inbox`. That status means "discovered, not yet evaluated by `prepare`" ([RFC 014](../../rfc/014-status-split-new-vs-toapply.md)), which a hand-entered row never is — the operator supplies the status because they already know it. `--status Inbox` is rejected.

Page creation goes through the same shared helper `prepare --phase commit` uses (`core/notion_job_page.pushJobPage`), so `add` is a second **caller**, not a second writer. The invariant is: all Notion job-page creation goes through `pushJobPage`; `prepare --phase commit` and `add` are its only callers.

Ordering is Notion first, TSV second — the inverse of `prepare`'s batch behaviour ([RFC 022](../../rfc/022-prepare-commit-atomic-notion.md)). `add` handles one row interactively, so a Notion failure writes nothing rather than leaving a row with an empty `notion_page_id`, which is not a valid state. `pushJobPage`'s dedup-by-key guard makes a retry safe.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--company <name>` | string | — | Required. Resolved against the Notion Companies DB; the page is created if absent. |
| `--title <title>` | string | — | Required. Stored verbatim; normalized only for duplicate comparison. |
| `--status <status>` | string | — | Required, no default. One of `To Apply`, `Applied`, `Interview`, `Offer`, `Rejected`, `No Response`, `Closed`, `Archived`. `Inbox` is rejected (TSV-only, RFC 014). |
| `--salary <range>` | string | — | `MIN` or `MIN-MAX`, whole dollars (`140000-185000`). Rendered as `$140-185K ($165K mid)`. |
| `--locations <list>` | string | — | Comma-separated (`Remote,United States`). |
| `--url <url>` | string | — | Job posting URL. |
| `--fit <score>` | string | — | One of `Strong`, `Medium`, `Weak`. Manual rows are not fit-evaluated; left empty when absent. |
| `--notes <text>` | string | — | Free text; lands in `fit_rationale` and the Notion `Notes` field. |
| `--applied-date <date>` | string | — | `YYYY-MM-DD`. |
| `--resume-ver <name>` | string | — | Resume archetype used for the application. |
| `--tier <S\|A\|B\|C>` | string | — | Writes `company_tiers["<company>"]` into `profile.json`. Never guessed when absent. |
| `--force` | boolean | false | Add despite detected duplicates. |
| `--apply` | boolean | false | Create the page and write the row. Without it, `add` is a dry-run. |

Duplicate detection runs before any write, in two layers: exact key, and same company + same normalized title on any non-archived row (catches the same posting re-entered on a different day, where the date-suffixed keys differ). Archived rows are ignored — re-adding a long-archived job is legitimate.

Outputs and side effects:

- Creates one page in the Notion Jobs Pipeline DB; creates the Company page if it does not exist.
- Appends one row to `profiles/<id>/applications.tsv` with `source: Manual` and key `manual:<company>_<title>_<YYYY-MM-DD>`.
- Backs up the TSV to `applications.tsv.pre-add-<company>-<date>` before writing.
- With `--tier`: writes `company_tiers` into `profiles/<id>/profile.json`.
- Prints the Notion page URL.

Example:

```bash
# dry-run first (default)
node engine/cli.js add --profile <id> \
  --company "LawnStarter" \
  --title "Senior Product Manager, Pricing & Monetization" \
  --status Interview \
  --salary 140000-185000 \
  --locations "Remote,United States"

# then write
node engine/cli.js add --profile <id> ... --apply
```

Common errors:

- `--status is required (one of: ...)` — no default exists; the status must be asserted.
- `status Inbox is TSV-only (RFC 014) ...` — use a real pipeline status.
- `refusing: N existing row(s) look like this job` — duplicate guard; inspect the printed rows, pass `--force` only if genuinely distinct.
- `error: Notion push failed — ...` — nothing was written; fix and re-run.
- `missing <ID>_NOTION_TOKEN in env` — add it to `.env`.

### validate

Synopsis: `node engine/cli.js validate --profile <id> [--dry-run] [--apply] [--dedup]`

Pre-flight pipeline checks. Default mode is dry-run; `--apply` is required to commit retro-sweep archives. Steps:

1. Load `applications.tsv` (and `data/jobs.tsv`); fail on parse errors.
2. `company_cap`: count active applications per company against `filter_rules.company_cap.max_active` (with overrides). Active statuses default to `Applied / To Apply / Interview / Offer`.
3. `url_liveness`: HEAD-ping each active row's `url` with bounded concurrency. SSRF-hardened: requires http(s), rejects loopback / link-local / private IPv4 and IPv6, no redirect follow, no GET fallback.
4. `retro_sweep`: re-apply `company_blocklist`, `title_blocklist`, `location_blocklist`, and `geo` policy to rows in `Inbox` or `To Apply`. Reports matches by default; with `--apply`, sets `status: Archived` and writes `updatedAt`.

`--dedup` is a standalone subtask (skips steps 2-4): collapse rows in `applications.tsv` that resolve to the same canonical key after stripping ATS prefixes recursively. Catches the legacy `lever:abc` ↔ `lever:lever:abc` collision pattern produced by the discovery key-prefix migration. Winner per group: row with `notion_page_id` → higher status (`Offer > Interview > Applied > To Apply > Inbox > No Response > Rejected > Closed > Archived`) → newer `updatedAt` → shorter key. Loser fields (`fit_score`, `cl_path`, `location`, etc.) are merged into the winner only when the winner's field is empty. Groups whose rows disagree on company or url path are flagged as **suspicious** and never auto-collapsed. Default: dry-run report. With `--apply`: rewrites TSV after backing up to `applications.tsv.pre-dedup-<timestamp>`.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--dry-run` | boolean | true (implicit) | Default mode. URL liveness is skipped under dry-run; retro-sweep matches are reported only. |
| `--apply` | boolean | false | Run URL liveness against the network and commit retro-sweep archival. With `--dedup`: rewrite TSV. |
| `--dedup` | boolean | false | Standalone: collapse legacy-prefix collisions in `applications.tsv`. Default report-only; with `--apply`, rewrites TSV after backup. |

Outputs and side effects:

- With `--apply` (no `--dedup`): rewrites `profiles/<id>/applications.tsv` for any row archived by retro-sweep.
- With `--dedup --apply`: rewrites `profiles/<id>/applications.tsv` (deduped) and writes `applications.tsv.pre-dedup-<timestamp>` backup beside it.

Example:

```bash
node engine/cli.js validate --profile <id> --apply
node engine/cli.js validate --profile <id> --dedup            # dry-run report
node engine/cli.js validate --profile <id> --dedup --apply    # rewrite TSV
```

Common errors:

- `error: profile not loaded` — `profiles/<id>/profile.json` missing or malformed.
- `company_cap: <n> violation(s)` — caps exceeded; tune `filter_rules.company_cap` or archive duplicates.
- `url_liveness: <n> URL(s) blocked by SSRF guard` — adapter emitted a private-network URL; report bug against the adapter.
- Exit 1 when any issue is reported and `--apply` was not passed.

### prepare

Synopsis: `node engine/cli.js prepare --profile <id> --phase <pre|commit> [--mode <fresh|topup>] [--batch <n>] [--need <k>] [--results-file <path>] [--dry-run] [--no-sync] [--submittable-only]`

Two-phase fresh-row triage. `--phase pre` enriches every fresh row (status `Inbox` or `To Apply` without `notion_page_id`) with URL-liveness, JD fetch, salary calc, and writes `prepare_context.json` for the `job-pipeline` skill to consume. `--phase commit` reads a SKILL-produced results file and, for every evaluated row, flips status to `To Apply`, generates the cover letter (when `clParagraphs` is present), pushes the Notion page, and back-fills `notion_page_id` / `salaryMin` / `salaryMax` / `clPath`. A legacy `decision` field on a row is tolerated — the engine logs one warning per run and ignores it.

`--phase pre` runs in one of two modes (BL-9 Step 4):

- `--mode fresh` (default) — runs the full filter / URL / JD / salary pipeline, persists the unconsumed (still-eligible) tail as `deferredQueue[]` keys on the context, and rewrites `prepare_context.json`.
- `--mode topup` — reads the existing `prepare_context.json`, pulls the next `--need K` keys from `deferredQueue`, re-validates them against the current TSV (drops committed / Weak / duplicate rows), URL-checks + JD-fetches, and **appends** new entries to `batch[]`. Use this after a SKILL run where Strong + Medium fell below `batchSize` so the next operator turn picks up where the last one left off without a fresh scan. Default `--need` is `batchSize - currentBatch.length` (the deficit). Errors out if `prepare_context.json` is missing.

Both modes write `stats.inboxExhausted: bool` to the context. The SKILL loop reads this to know when to stop iterating: `true` means no more fresh rows in TSV outside the current batch (excluding `duplicate`-flagged rows).

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--phase <pre\|commit>` | string | — | Required. Anything else exits 1. |
| `--mode <fresh\|topup>` | string | `fresh` | Used by `--phase pre`. `topup` appends to an existing context. Unknown mode → exit 1. `weak-fallback` was removed in RFC 034 (BL-80); passing it exits 1 with a migration hint. |
| `--batch <n>` | int | 30 | Used by `--phase pre --mode fresh`. Target alive rows after URL-check. The pre phase keeps pulling from the filter-passed pool until `--batch` rows are alive or the pool is exhausted. |
| `--need <k>` | int | deficit | Used by `--phase pre --mode topup`. Number of new alive entries to append. Default fills the deficit (`batchSize - len(currentBatch)`). |
| `--results-file <path>` | string | — | Required for `--phase commit`. JSON produced by the SKILL. |
| `--submittable-only` | bool | false | Used by `--phase pre --mode fresh`; the night passes it (BL-233). Rows the apply bot cannot submit — Ashby / Workday sources and companies whose form already showed a captcha — are left out of the batch and stay in Inbox, so no tokens are spent on them. The candidates are ordered by the profile's `filter_rules.prepare_priority.last_tracks` first (BL-260): rows of those role tracks only go after the main ones. |
| `--dry-run` | boolean | false | `pre`: skip writing `prepare_context.json`. `commit`: skip TSV write. |
| `--no-sync` | boolean | false | Skip the auto-sync pre-hook (BL-151 / RFC 054). |

Outputs and side effects:

- `--phase pre` writes `profiles/<id>/.skill-state/prepare_context.json` (alive rows + JDs + salary plan + filter context).
- `--phase commit` rewrites `profiles/<id>/applications.tsv`. May also write generated cover-letter / resume artifacts under `profiles/<id>/cover_letters/tailored/` and `resumes/tailored/` (the archive-eligible layout — BL-152 / RFC 054), and create Notion pages.

Example (autonomous loop driven by the SKILL — operator runs only `/job-pipeline prepare`):

```bash
# Iteration 1
node engine/cli.js prepare --profile <id> --phase pre --mode fresh --batch 30
# (SKILL judges; if Strong+Medium < 30 and !inboxExhausted)
# Iteration 2
node engine/cli.js prepare --profile <id> --phase pre --mode topup --need 18
# (SKILL judges new entries; iterations 3 likewise; loop ends when target met or inboxExhausted)
# Push all evaluated rows to Notion
node engine/cli.js prepare --profile <id> --phase commit --results-file profiles/<id>/.skill-state/results.json
```

> Since RFC 034 (BL-80), `prepare --phase commit` pushes every evaluated row to Notion as `To Apply` regardless of `fitScore`. The operator triages Strong / Medium / Weak in Notion. Legacy `results.json` files carrying a `decision` field are accepted (one warning logged per run) and the field is ignored.

Common errors:

- `error: --phase <pre|commit> is required` — missing or invalid `--phase`.
- `--phase commit requires --results-file <path>`.
- `results file invalid` — schema-validation failure against the SKILL contract (per-row `key`, optional `archetype` / `clParagraphs` / `salaryMin` / `salaryMax`).
- `error: --mode "weak-fallback" was removed in RFC 034 (BL-80)` — pass `--mode fresh` or `--mode topup`.

### sync

Synopsis: `node engine/cli.js sync --profile <id> [--dry-run] [--apply] [--no-callout]`

One-way pull from the per-profile Notion Jobs Pipeline DB into `applications.tsv`. Notion is source of truth for `status` and `notion_page_id`; both are reconciled by row `key` (or composite `source:jobId` when present). Push is intentionally absent — rows reach Notion only through `prepare`.

Under `--apply`, the command also archives engine-tailored CV/CL artifacts (BL-151 / RFC 054). Rows whose status moved past `To Apply` (`Applied` / `Interview` / `Offer` / `Rejected` / `Closed` / `No Response`) have their tailored DOCX/PDF moved from `resumes/tailored/` to `cv/archive/YYYY-MM/<basename>` and from `cover_letters/tailored/` to `cover_letters/archive/YYYY-MM/<basename>`. YYYY-MM is derived from the row's `updatedAt` (fallback `createdAt`, then `"unknown"`). TSV `resume_ver` / `cl_path` are rewritten to the new archive paths so Notion-linked file URLs keep resolving. Archetype paths (anything not under one of the three `tailored/` prefixes) are never moved.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--dry-run` | boolean | true (default mode) | Print pull plan without touching TSV. |
| `--apply` | boolean | false | Required to commit TSV updates and refresh the hub Inbox-callout block. |
| `--no-callout` | boolean | false | Suppress the "hub callout: not configured" hint when `notion.hub_layout.inbox_callout_block_id` is unset. |

Outputs and side effects:

- With `--apply`: rewrites `profiles/<id>/applications.tsv` for changed rows.
- With `--apply` and a configured `notion.hub_layout.inbox_callout_block_id`: updates the hub callout text to `Inbox: <n> | Updated: YYYY-MM-DD`.

Example:

```bash
node engine/cli.js sync --profile <id> --apply
```

Common errors:

- `error: profile.notion.jobs_pipeline_db_id is not configured`.
- `error: missing <ID>_NOTION_TOKEN in env`.
- `pull error: <message>` — Notion fetch failure; exits 1 even under dry-run.

### check

Synopsis: `node engine/cli.js check --profile <id> [--prepare | --apply | --auto] [--since <iso>] [--reprocess-since <iso>] [--dry-run] [--verbose]`

Two-phase Gmail response polling. Phase 1 (`--prepare`) builds Gmail batch queries and writes `check_context.json` for a Claude MCP session to fetch emails into `raw_emails.json`. Phase 3 (default invocation, with `--apply` to commit) reads `raw_emails.json`, classifies each message (rejection / interview invite / info request / recruiter outreach / LinkedIn alert), matches it to active TSV rows, and plans status transitions and Notion page comments. `--auto` runs the full loop in one process via the OAuth Gmail client.

Status mapping uses the unified status set: `To Apply / Applied / Interview / Offer / Rejected / Closed / No Response / Archived`. Rejections move to `Rejected`; interview invites move to `Interview`; info requests add a Notion comment without changing status. Rows in `Rejected / Closed / Archived / No Response` are skipped.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--prepare` | boolean | false | Phase 1: build batches, write `check_context.json`, print JSON to stdout. |
| `--apply` | boolean | false | Phase 3 commit. Without `--apply`, phase 3 runs in dry-run mode (plan only). |
| `--auto` | boolean | false | Single-process autonomous flow using IMAP + app-password (RFC 021). Requires `<ID>_GMAIL_USER` and `<ID>_GMAIL_APP_PASSWORD`. Generate the app-password at <https://myaccount.google.com/apppasswords> (requires 2FA). |
| `--since <iso>` | string | saved cursor | Override cursor. Clamped to a 30-day max window. |
| `--reprocess-since <iso>` | string | — | One-time recovery (RFC 056). Sets the cursor to `<iso>` **and** bypasses the `processed_messages.json` dedup for that window, re-matching fetched mail against the current active set. Status transitions are idempotent (terminal jobs are absent from the active set); `comment_only` actions are dropped to avoid duplicate comments. Use with `--auto`; dry-run unless `--apply`. |
| `--dry-run` | boolean | true for phase 3 default | Phase 1 honors it (skip context-file write). Phase 3 default is dry-run unless `--apply` is set. |
| `--verbose` | boolean | false | In `--auto`, prints per-batch Gmail-id counts to stderr. |

Outputs and side effects:

- `--prepare`: writes `profiles/<id>/.gmail-state/check_context.json`; prints batches JSON.
- `--apply` (or `--auto --apply`): updates `applications.tsv`; calls Notion `pages.update` for status transitions and `comments.create` for info requests; appends to `email_check_log.md`, `rejection_log.md`, `recruiter_leads.md`; rewrites `processed_messages.json` (cursor + ids).

Example:

```bash
node engine/cli.js check --profile <id> --prepare --since 2026-04-01T00:00:00Z
node engine/cli.js check --profile <id> --apply
```

Common errors:

- `raw_emails.json not found` — phase 3 invoked before the MCP session wrote the file.
- `gmail credentials missing for --auto` — namespaced `<ID>_GMAIL_USER` or `<ID>_GMAIL_APP_PASSWORD` env vars absent. Generate the app-password at <https://myaccount.google.com/apppasswords>.
- `error: notion update failed` — surfaced per row; exit 1 if any row failed.

### answer

Synopsis: `node engine/cli.js answer --profile <id> --phase <search|push> [...]`

Two-phase application-question reuse. `--phase search` looks up reusable answers in the per-profile Notion Application Q&A DB by company + role + question key and prints a JSON match report. `--phase push` reads a results file, writes a local markdown backup under `profiles/<id>/application_answers/`, then creates or updates a Notion page.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--phase <search\|push>` | string | — | Required. |
| `--company <name>` | string | — | Required for `--phase search`. |
| `--role <title>` | string | — | Required for `--phase search`. |
| `--question <text>` | string | — | Required for `--phase search`. One line. |
| `--results-file <path>` | string | — | Required for `--phase push`. JSON: `{company, role, question, answer, category?, notes?, existingPageId?}`. |
| `--apply` | boolean | false | The push phase commits the Notion call regardless of `--apply` (the side-effect is the whole point of `push`); `--apply` is reserved for parity with other commands. |

Outputs and side effects:

- `--phase search`: prints a JSON object with `key`, `exact`, `partials`, `schema.categories`, `category_suggestion`. Read-only.
- `--phase push`: writes `profiles/<id>/application_answers/<Company>_<role-slug>_<YYYYMMDD>.md` (next-available numeric suffix on collision); creates or updates a page in the Application Q&A DB.

Example:

```bash
node engine/cli.js answer --profile <id> --phase search \
  --company "Acme" --role "Senior PM" \
  --question "Why are you interested in this role?"

node engine/cli.js answer --profile <id> --phase push \
  --results-file /tmp/answer.json
```

Common errors:

- `--phase search requires --company, --role, and --question`.
- `--phase push requires --results-file <path>`.
- `profile "<id>" has no notion.application_qa_db_id configured`.
- `notion push failed: <message>. Local backup preserved at <path>` — the markdown backup is written before the Notion call so there is always a recoverable artifact on disk.

### apply

Synopsis: `node engine/cli.js apply --profile <id> --phase <pre|submit|open> [...]`

The bot fills and submits application forms (RFC 068). `--phase pre` builds the queue (`To Apply`, Strong/Medium, empty `applied_date`, not `submitted`/`failed`/`manual`, within the company cap, newest first), resolves aggregator links to the ATS form, opens each form in headless Playwright Chromium, reads its fields and answers the standard ones (identity, `apply_defaults.json`, salary rule, answer bank). The owner's ratings from the board's «Банк ответов» tab (`profiles/<id>/.answers/ratings.json`) shape the bank: an answer rated 1–2 is never reused; when several answers match, the higher rated wins, then the newer (unrated counts as 3); an unreadable ratings file skips the bank for the run. The `job-pipeline` skill (mode `apply`) answers the rest and writes the answers file. `--phase submit` fills, attaches resume + cover letter, runs the pre-submit check, re-checks `applied_date`, clicks Submit and waits for the ATS confirmation. When Greenhouse holds the application for an emailed security code, the bot reads the code from the apply mailbox (`<ID>_APPLY_GMAIL_USER` / `<ID>_APPLY_GMAIL_APP_PASSWORD`, only mail from Greenhouse about this company sent after the click, up to 5 minutes), types it in and presses Submit again (owner decision 2026-10-21). `--phase open --key <key>` is for the human: it reads the live form, opens a visible browser window with it filled from the answers the night runs wrote (`.apply-state/rounds/*/answers/`, newest wins), leaves the captcha and the Submit click to the human, types an emailed security code in for them, and marks the row Applied (`applied_by=manual`) when the confirmation appears; it waits up to 30 minutes and leaves the row as it was if the window is closed first. The board's «Открыть заполненной» button runs it.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--phase <pre\|submit\|open>` | string | — | Required. |
| `--key <key>` | string | — | Required for `--phase open`: the job key (e.g. `greenhouse:6101858004`). |
| `--limit <N>` | integer | — | `pre`: cap the queue at N jobs after gating. |
| `--answers-file <path>` | string | — | Required for `--phase submit`. JSON: `{"answers":[{key, label, answer, bank_page_id}]}`, or a directory of such files (one per job — the night run's `answers/` folder; an empty directory is valid). |
| `--concurrency <N>` | integer | 4 | Parallel browser contexts; at most one open form per ATS tenant. |
| `--deadline <ISO>` | string | — | `submit`: open no new form after this time. Jobs not started stay `queued` for the next run (outcome `skipped`, reason `deadline`). |
| `--dry-run` | boolean | false | `pre`: no TSV writes. `submit`: everything except the Submit click; keeps a screenshot of the filled form. |

Outputs and side effects:

- `--phase pre`: writes `profiles/<id>/.apply-state/apply_context.json` (per job: form schema, resolved answers, `unanswered[]`) and a stamped `.apply-state/apply_pre-<ts>.json` (keys queued / manual / skipped by this run — read by `night`; `bank_used` lists which bank answer went into which form — the board's reuse count). Sets `apply_state=queued` on carried jobs and `apply_state=manual` + `apply_note=<reason>` (`unsupported_ats:<host>`, `unresolved_url:<host>`, `no_application_url`, `captcha`, `login_required`, `resume_missing`, …) on the rest. Rows found by the Greenhouse / Lever / Ashby scanners go straight to the form built from the job id + the board slug in `data/companies.tsv` (Greenhouse: the hosted `embed/job_app?for=<slug>&token=<id>` form, which renders even when the board redirects to a custom careers site); other rows follow redirects, with a headless-browser retry for aggregators (Adzuna) that refuse plain fetch. Postings the ATS reports as gone (Greenhouse / Lever posting API 404, or a "no longer open" page) get `status=Closed` + `apply_note=job_closed` (Notion status `Closed` too) — they are not left for the human. `--dry-run` writes neither.
- `--phase submit`: success → `status=Applied`, `applied_date`, `applied_by=bot`, `apply_state=submitted`, `apply_note=<screenshot path>`, Notion status `Applied`. No confirmation → `apply_state=failed` (never retried). Captcha / login / unexpected screen → `manual`; an emailed security code that does not arrive, has no field, or is refused → `manual` with `email_code_missing` / `email_code_field_missing` / `email_code_rejected` (no apply mailbox configured → `email_verification`). Screenshots in `profiles/<id>/.apply-state/shots/`; run summary in `.apply-state/apply_results-<ts>.json`.

Example:

```bash
node engine/cli.js apply --profile <id> --phase pre --limit 20
node engine/cli.js apply --profile <id> --phase submit \
  --answers-file profiles/<id>/.apply-state/answers-20261021_020000.json --dry-run
```

Common errors:

- `--phase <pre|submit|open> is required for the apply command`.
- `--phase open requires --key <job key>`.
- `--phase submit requires --answers-file <path>`.
- `apply_context.json not found — run apply --phase pre first`.
- `Playwright Chromium not found … run: npx playwright install chromium`.

### indeed-prep

Synopsis: `node engine/cli.js indeed-prep --profile <id> [--dry-run]`

Phase 1 of the Indeed ingest flow. Reads the per-profile Indeed config (keywords, location, radius, fromage, filter blockers, batch hint), constructs scan URLs and a viewjob template, and prints a JSON payload that drives a Claude browser MCP session. Scaffolds an empty `raw_indeed.json` in the profile's Indeed state dir if it is missing.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--dry-run` | boolean | false | Skip directory creation and `raw_indeed.json` scaffolding. |

Outputs and side effects:

- Prints a JSON payload (`profile_id`, `generated_at`, `ingest_file`, `scan_urls`, `extraction_snippet`, `viewjob_template`, `filters`, `instructions`).
- Without `--dry-run`: creates the Indeed state dir if absent and writes `raw_indeed.json` with `[]` if absent (never overwrites).

Example:

```bash
node engine/cli.js indeed-prep --profile <id>
```

Common errors:

- `error: indeed config not found` — profile lacks the Indeed adapter config block.

### reclassify

Synopsis: `node engine/cli.js reclassify --profile <id> [--since <iso>] [--limit <n>] [--apply] [--notion] [--verbose]`

Re-evaluates historical `OTHER` entries in `profiles/<id>/.gmail-state/processed_messages.json` through the current classifier (RFC 028 / BL-44). After classifier widening (e.g. for ATS multi-step interview invites), future `check` ticks catch the new patterns, but entries already persisted as `OTHER` are never re-judged. `reclassify` closes that gap: re-fetch each `OTHER` message body over IMAP (sharing the same app-password transport as `check --auto`), classify again, and report what changed. Window is 30 days (anything older is already pruned from `processed_messages.json`). Dry-run by default — `--apply` rewrites the JSON state, `--apply --notion` additionally walks each reclassified row interactively and updates the matching Notion page (status + bot comment).

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--since <iso>` | string | — | Only consider `OTHER` entries with `date >= ISO`. Clamped to a 30-day max window. |
| `--limit <n>` | int | — | Cap entries per run. Useful for smoke / staged dry-runs. |
| `--apply` | boolean | false | Rewrite `processed_messages.json` with new classifier types. Without it the command prints the plan only. |
| `--notion` | boolean | false | With `--apply`: interactive per-row prompt to update the matching Notion page status and add a bot comment. Rows in a terminal status (`Inbox`, `Rejected`, `Closed`, `Archived`, `No Response`) default the prompt to `N` — operator must explicitly type `y` to overwrite. Accepts `y`, `n`, `skip-all`, `quit`. |
| `--verbose` | boolean | false | Print per-id IMAP fetch progress to stderr and log `unchanged` rows alongside the reclassified ones. |

Outputs and side effects:

- Always prints a per-row report (`OTHER → <NewType>` with classifier evidence) and a summary line (`scanned · reclassified · unchanged · errors`).
- `--apply`: writes a timestamped backup `processed_messages.json.<iso>.bak` next to the state file, then rewrites `processed_messages.json` with the new types. `last_check` is intentionally **not** bumped — `reclassify` is not a check tick.
- `--apply --notion`: per accepted row, calls Notion `pages.update` for the proposed status transition and `comments.create` for a bot comment crediting BL-44. Type → status map: `INTERVIEW_INVITE → Interview`, `REJECTION → Rejected`, `POSITION_CLOSED → Closed`. `INFO_REQUEST` and `ACKNOWLEDGMENT` leave the page status alone (comment only).
- Partial Notion failures (status moved, comment failed) are surfaced loudly on stderr with both `page <id>` and `source <messageId>` so the operator can grep for recovery.

Example:

```bash
# Dry-run: see what the current classifier would change in the last 30 days
node engine/cli.js reclassify --profile <id>

# Smoke first 5 entries since a specific date
node engine/cli.js reclassify --profile <id> --since 2026-04-15T00:00:00Z --limit 5

# Commit JSON state only
node engine/cli.js reclassify --profile <id> --apply

# Commit JSON state + walk Notion updates interactively
node engine/cli.js reclassify --profile <id> --apply --notion
```

Common errors:

- `gmail credentials missing` — namespaced `<ID>_GMAIL_USER` or `<ID>_GMAIL_APP_PASSWORD` env vars absent. Same credentials as `check --auto`; generate the app-password at <https://myaccount.google.com/apppasswords>.
- `error: IMAP batch fetch failed after retries` — transient IMAP failures retry with exponential backoff (up to 5 attempts); this surfaces only when the whole batch fails. Re-run later.
- `error: missing <ID>_NOTION_TOKEN — Notion updates skipped` — `--apply --notion` was requested but no Notion token is configured. The JSON state has already been written; rerun with `--notion` once the token is set.

### retro-tailor

Synopsis: `node engine/cli.js retro-tailor --profile <id> [--dry-run] [--apply] [--results-file <path>] [--batch <n>] [--since <iso>]`

Re-tailors Strong rows currently in `To Apply` whose resume was generated before the RFC-044 Strong-fit tailoring loop existed. Detection signal: TSV `resume_ver` does not start with `resumes/tailored/`. Two phases:

- **Recon (default)**: scan TSV, identify candidates, pre-fetch JDs (cache-aware), write `profiles/<id>/retro_tailor_context.json` with per-row JD payloads. The SKILL session reads this context and drives the same Step 6.5 tailoring loop the regular `prepare` pipeline uses, in batches of 5 with operator confirmation between batches.
- **Commit (`--apply --results-file <path>`)**: read SKILL-produced results.json, generate tailored DOCX + PDF, update TSV `resume_ver`, update existing Notion page's `Resume Version` field via `pages.update`. Cover letter is **not** regenerated.

Prerequisite: run `node engine/cli.js sync --profile <id> --apply` first so the TSV reflects current Notion statuses (rows that moved to Applied/Rejected/Closed are excluded automatically).

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--dry-run` | boolean | false | Recon-only mode without writing `retro_tailor_context.json`. Without `--apply`, recon already runs read-only mutations except for the context file; `--dry-run` suppresses that single write. |
| `--apply` | boolean | false | Switches to commit phase. Requires `--results-file`. |
| `--results-file <path>` | string | — | Required with `--apply`. SKILL-produced JSON with per-row tailor fields (`tailoredResume`, `tailorCoverage`, `tailorEscalated`, `tailorEscalationReason`, `tailorEscalationDetail`) plus `notionPageId`. |
| `--batch <n>` | int | 30 | Cap candidate count per recon. Token-budget control for large backlogs. |
| `--since <iso>` | string | — | Recon only. Skip candidates whose `updatedAt` (or `createdAt` fallback) is older than the given `YYYY-MM-DD`. |

Outputs and side effects:

- Recon: writes `profiles/<id>/retro_tailor_context.json` (overwritten per run). Prints scanned / strong-to-apply / already-tailored / candidates counts; JD-fetch ok/failed; deferred count when above `--batch`.
- Commit: per row — generates DOCX at `profiles/<id>/resumes/tailored/<CompanySlug>_<roleSlug>_<YYYYMMDD>.docx` plus PDF (canonical for TSV / Notion). Updates TSV `resume_ver` only AFTER the Notion update succeeds (rollback semantics: on Notion failure, files on disk stay but TSV stays pointing at the old archetype value).
- Escalated rows accumulate into `profiles/<id>/.tailor-state/retro-escalations-<unix-ts>.md` (separate filename prefix from regular prepare-commit escalations).

Example:

```bash
# Recon: see what would get re-tailored
node engine/cli.js retro-tailor --profile <id>

# Limit to rows updated in the last week, cap at 5 per run
node engine/cli.js retro-tailor --profile <id> --since 2026-05-19 --batch 5

# Commit (after the SKILL session writes results.json)
node engine/cli.js retro-tailor --profile <id> --apply --results-file ./results.json
```

Common errors:

- `error: --results-file <path> is required for --apply` — commit phase needs the SKILL output. Run recon first; the SKILL session reads `retro_tailor_context.json` and writes results to disk.
- `warn: <key> status is "Applied" — skipped. Did you sync since recon?` — TSV moved between recon and commit. Re-run `sync --apply`, then re-run recon to refresh the candidate set.
- `warn: <ID>_NOTION_TOKEN missing — Notion updates skipped` — `.env` is missing the per-profile Notion token. DOCX/PDF were generated on disk, but TSV `resume_ver` was not updated. Fix `.env` and re-run.

### board

Synopsis: `node engine/cli.js board --profile <id> [--no-open] [--port <n>]`

Opens the registry page (RFC 068 §8). A small `node:http` server on `127.0.0.1` serves static files from `engine/ui/board/` and JSON from `GET /api/registry`, `GET /api/week`, `GET /api/sources` and `GET /api/bank`; every request re-reads `applications.tsv` (and the scan health log and the nightly run log `.health/apply_runs.jsonl`). The page is a plain wireframe with five tabs: applications (search, filter by status and by who applied, sortable columns), rows to finish by hand (`apply_state` `manual` / `failed`, with the reason and a link to the form), the weekly numbers, job sources / application sites with a health status, and the answer bank («Банк ответов», BL-225).

The answer bank tab lists every bank answer newest first: question, answer (collapsed to three lines, expandable), company, role, category, source (the apply bot's truth-checked answers vs the owner's own, from the answer's notes), date, how many jobs the bot filled with it (counted from `apply_pre-*.json`, so only from BL-225 U7 on), and a 1–5 star rating; filters "без оценки" / "бот" / "все" and a text search. The bank comes from the Notion answers DB when the profile has a token and `notion.application_qa_db_id`, else from the local backup `profiles/<id>/application_answers/*.md`; it is cached in memory for a minute («Обновить» re-reads it). When Notion fails the tab shows the local backup with a one-line notice. A click on a star is saved at once by `POST /api/rating` (JSON `{id, rating}`, rating 1–5 or `null` to clear; same token / Host / Origin checks; only ids present in the bank) into `profiles/<id>/.answers/ratings.json` (atomic write). Ratings are the only thing the board writes itself — it never writes the TSV or Notion. On «Доделать руками» each job has an «Открыть заполненной» button: `POST /api/open` (JSON `{key}`, same checks; only a key on that list) starts `apply --phase open --key <key>` as a separate process (output in `profiles/<id>/.apply-state/open.log`), which opens the filled form in a visible window and marks the job Applied once the owner submits it. `apply --phase pre` reads the same file (see `apply`).

Security: random token in the URL (`?k=`, also accepted as the `X-Board-Token` header), exact `Host` / `Origin` checks against the loopback host and port, loopback-only peers, strict CSP. Page text from the TSV is rendered with `textContent` only.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--no-open` | boolean | false | Print the URL without opening the browser. Otherwise macOS `open <url>` (Linux: `xdg-open`). |
| `--port <n>` | int | 0 | Port to listen on. `0` picks any free port. |

Outputs and side effects:

- Prints `board for <id>: http://127.0.0.1:<port>/?k=<token>` and serves until closed.
- Writes a lock file (`pid`, `port`, `token`; mode 600) at `~/Library/Application Support/ai-job-searcher/state/<id>/board.lock` (override the state dir with `AI_JOB_SEARCHER_STATE_DIR`). A second launch finds the live server through the lock and prints / opens its URL instead of starting another one. A lock left by a dead process is removed.
- Shuts down after 30 minutes without requests, on `POST /api/quit` (the page's close button), or on Ctrl-C; removes its lock on exit.
- Writes `profiles/<id>/.answers/ratings.json` when the owner rates an answer; starts `apply --phase open` on «Открыть заполненной» (that process writes the TSV row and Notion status when the job is submitted).
- The lazy auto-Dead / auto-No-Response sweeps that run before other commands are skipped for `board`.

Example:

```bash
node engine/cli.js board --profile <id>
node engine/cli.js board --profile <id> --no-open --port 8765
```

Common errors:

- `error: --port must be an integer 0..65535` — fix the flag value.
- `error: cannot listen on 127.0.0.1:<port>: EADDRINUSE` — the port is taken; omit the flag to pick a free one.
- The page shows a load error carrying an `applications.tsv` parse message — run `validate` to see the bad row.

### report

Synopsis: `node engine/cli.js report --profile <id> --weekly [--out <dir>]`

Writes the weekly review page (RFC 068 §10): applied / responses / interviews / rejections / response rate for the 7 days ending today and cumulative, broken down by fit score, resume archetype, source, ATS host, geo bucket (CA / remote / other), posting age at apply time (`applied_date − createdAt`: 0–3, 4–14, 15–30, 31+ days) and who applied, plus the top reasons rows are waiting for a manual application, and one row per nightly run of the week from `.health/apply_runs.jsonl` (see `night`). The summary table also has one line for the apply bot's answers saved to the bank — added this week and in total, with how many are rated / unrated and the average rating (bank from Notion or the local backup, best-effort; ratings from `profiles/<id>/.answers/ratings.json`). The same numbers are on the board's weekly tab.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--weekly` | boolean | false | Required. The only report kind so far. |
| `--out <dir>` | string | see below | Output directory. Default: `$AI_JOB_SEARCHER_DATA_DIR/reports`, else `data/reports` in the repo. |

Outputs and side effects:

- Writes a self-contained HTML page `weekly-<YYYY-MM-DD>.html` (no scripts, no network) and prints its path. Re-running on the same day overwrites that day's page.
- Read-only on `applications.tsv`; the lazy sweeps are skipped.

Example:

```bash
node engine/cli.js report --profile <id> --weekly --out ~/reports
```

Common errors:

- `error: report needs a kind; the only one so far is --weekly`.

### night

Synopsis: `node engine/cli.js night --profile <id> --phase <start|check|prepare-fanout|prepare-collect|apply-fanout|ready|wait|finish> [...]`

The deterministic rails of the unattended nightly run (RFC 068 §9 / §11, BL-225). The runbook `skills/job-pipeline/night-apply.md` calls it between the `scan` / `prepare` / `apply` steps; Claude does the LLM work in between. `night` writes only its own files — never `applications.tsv`, never Notion — so the lazy sweeps are skipped for it.

Phases:

- `start` — takes the per-profile lock, stamps the start time, computes the deadline (next local stop time, at most `--max-hours` away), prints the apply-ready backlog and one JSON line (`started_at`, `deadline`, `target`, `apply_ready`). Target and stop time: `--target` / `--stop-at`, else the profile's `apply_target` / `apply_stop_at` (`profile.json`), else 30 / `11:00` (RFC 069). Another live night → exit 3, nothing touched. A lock left by a night that died (older than its deadline + 1 h) is closed as `abandoned` in the run log and replaced.
- `check` — one JSON line: `step` (`prepare` with `prepare_batch`; `apply`; `wait` — rows in unfinished ready manifests cover the gap; `topup` — nothing left to prepare or apply, add companies; or `stop` with `reason`: `deadline`, `target_reached`), `minutes_left`, `submitted_tonight` (distinct jobs), `pending_submit`, `need`, `apply_ready`, `apply_fresh` (rows no apply pre has looked at tonight), `prepare_target`, `inbox_exhausted` (tonight's last prepare found nothing and no Inbox row was added after it), `scanned_since_prepare`. Exit 0 for every step but stop, 2 for stop.
- `prepare-fanout` — splits `prepare_context.json` into `profiles/<id>/.prepare-state/rows/`: `memory.md` (shared memory blob), `jd/<row>.md` (JD body), `payloads/<row>.json` (one row's subagent input, pipeline-fit-evaluator contract plus tailoring paths, `result_path` and `tailor_dir`). One rolling folder: a topup keeps the rows already judged; files of rows no longer in the batch are pruned. Prints a JSON header and one `<payload path>\t<company> — <title>` line per row that has no result yet.
- `prepare-collect` — reads `results/<row>.json`, validates each against what `prepare --phase commit` accepts (fit score, rationale, 4 cover-letter paragraphs + `clKey` + a known `resumeVer` for Strong/Medium, `tailoredResume` or an escalation reason for Strong, tier letter), writes `profiles/<id>/prepare_results_<YYYYMMDD_HHMMSS>.json` with `companyTiers`, and lists missing / invalid rows (they stay in Inbox; an invalid result file is removed so the next fan-out re-issues the row). Exit 2 when nothing is committable.
- `apply-fanout` — splits `.apply-state/apply_context.json` into `.apply-state/rounds/<stamp>/jobs/<job>.json` for jobs with open questions (each names its `draft_path`, `review_path`, `answers_path`, `bank_dir`) and creates the `answers/` directory that `apply --phase submit --answers-file` reads.
- `ready` — ends an apply round (RFC 069 §1): copies `.apply-state/apply_context.json` to `.apply-state/rounds/<stamp>/apply_context.json` and writes the ready manifest `.apply-state/ready/<stamp>.json` (`stamp`, `answers_dir`, `deadline` — the night's, `rows` — the context's job keys, `created_at`) through a temp file + rename. Once per context: a manifest for the same stamp in `ready/`, `ready/claimed/` or `ready/done/` is never written again. A context without jobs writes nothing.
- `wait` — blocks until no ready manifest is left (the submitter finished them), `--minutes` pass (default 9) or the deadline comes; prints `waited_minutes` and `pending_submit`.
- `finish` — appends one JSON line to `profiles/<id>/.health/apply_runs.jsonl` (`started_at`, `finished_at`, `target`, `scanned`, `prepared`, `strong`, `medium`, `weak`, `queued`, `submitted`, `manual`, `failed`, `deferred`, `apply_rounds`, `stop_reason`), writes the morning report `profiles/<id>/.health/morning-<date>.json` (submitted split Strong / Medium / Weak, the list with confirmation status, skip reasons with counts, why it stopped below the target) and releases the lock. Counts are recomputed from the TSV and the `.apply-state` files written since the start, never passed in. The weekly report and the board's weekly tab show the run lines as «Ночные запуски»; the board's first tab shows the newest morning report.
- `alarm` (BL-254) — prints one line for a phone push when tonight's run did not start, stopped on a failure (`apply_failed`, `prepare_failed`, `scan_failed`, `abandoned`, any reason other than `target_reached` / `deadline` / `usage_budget` / `queue_empty`), or — on the final morning report — submitted under a third of the target; adds «(N-я ночь подряд)» for a streak. Prints nothing for a normal night or one still running. Needs no lock.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--phase <...>` | string | — | Required. One of the phases above. |
| `--target <N>` | integer | profile `apply_target`, else 30 | `start`: distinct jobs to submit tonight. |
| `--stop-at <HH:MM>` | string | profile `apply_stop_at`, else 11:00 | `start`: local time after which no new work starts. |
| `--max-hours <N>` | number | 14 | `start`: hard cap on the run length. |
| `--minutes <N>` | number | 9 | `wait`: longest wait for the submitter. |
| `--stop-reason <text>` | string | `unspecified` | `finish`: why the night ended (`deadline`, `target_reached`, `usage_budget`, `scan_failed`, `prepare_failed`, `apply_failed`, …). |
| `--consume` | boolean | false | `alarm`: record the printed line in `profiles/<id>/.health/alarm-<date>.json`; the same or a lower alarm is not printed again that date. Profile `alarm_label` prefixes the line; `alarm_low_count: false` drops the low-count (orange) alarm. |

Outputs and side effects:

- Lock: `~/Library/Application Support/ai-job-searcher/state/<id>/night.lock` (override the state dir with `AI_JOB_SEARCHER_STATE_DIR`).
- Run log: `profiles/<id>/.health/apply_runs.jsonl`, lines older than 180 days dropped on write.

Example:

```bash
node engine/cli.js night --profile <id> --phase start
node engine/cli.js night --profile <id> --phase check
node engine/cli.js night --profile <id> --phase ready
node engine/cli.js night --profile <id> --phase finish --stop-reason deadline
node engine/cli.js night --profile <id> --phase alarm --consume
```

Common errors:

- `night already running for <id> since … — this run stops here` (exit 3).
- `no night in progress for <id> — run night --phase start first`.
- `prepare_context.json missing or has no batch — run prepare --phase pre first`.

### submit-ready

Synopsis: `node engine/cli.js submit-ready --profile <id> [--concurrency <N>]`

The submitter outside Claude (RFC 069 §2, BL-225). launchd starts it every 15 minutes (`scripts/install_submitter.sh --profile <id>`); it is safe to start by hand at any time and next to a running night.

- Outside the profile's `apply_window` (`profile.json`, default `02:00-11:00` local, may wrap midnight) it submits nothing.
- One submitter per profile: `~/Library/Application Support/ai-job-searcher/state/<id>/submit.lock` (a second start exits 0 with "another submitter is running"; a lock whose process is gone, or older than 6 h, is taken over). It never takes or waits for `night.lock`.
- Takes the manifests in `.apply-state/ready/` in stamp order; each is claimed by an atomic rename into `ready/claimed/`, so only one run submits it. A claimed manifest left by a run that died is taken first.
- Runs the `apply --phase submit` code in process on the manifest's rows only, reading the round snapshot `rounds/<stamp>/apply_context.json`, with `--answers-file <answers_dir>` and `--deadline` = the earlier of the manifest deadline and the window close. Per-row guards (`applied_date`, `apply_state=submitted`, the `submitting:` mark) keep a row from being sent twice.
- Moves each manifest to `ready/done/<stamp>.json` with `outcome` (`submitted` + `result_file`, `expired` — past its deadline, rows stay queued; `no_jobs`; `invalid`; `submit_failed` after 3 failed runs — a failed run puts the manifest back for the next start).
- On its first start after the window closes it rewrites `profiles/<id>/.health/morning-<date>.json` and sends one macOS notification for that date (`osascript`; marker `morning-<date>.notified`). While a night still holds its lock it waits up to an hour after the close.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--concurrency <N>` | integer | 4 | Parallel browser contexts for the submit run. |

Example:

```bash
node engine/cli.js submit-ready --profile <id>
scripts/install_submitter.sh --profile <id> --dry-run
```

Common errors:

- `invalid apply_window "<text>" — expected HH:MM-HH:MM (local time)`.

### companies

Synopsis: `node engine/cli.js companies add --profile <id> --ats <greenhouse|lever|ashby> --slug <slug> [--name <company>]`

Adds a company's Greenhouse / Lever / Ashby board to `data/companies.tsv` so the next `scan` reads it (RFC 069 §6 — the night's volume top-up). The board is fetched once through the same discovery adapter `scan` uses: an HTTP error or an unexpected body is `invalid`; a valid board with no open jobs is still added. Dedup is on (ATS, slug). The new row is visible to this profile only; an existing row owned by another profile gets this profile added to its `profile` list. Writes go through `engine/core/companies.js` under a lock file, so parallel subagents never lose each other's rows. No cap on the number of companies. Never writes `applications.tsv` or Notion, so the lazy sweeps are skipped.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--ats <greenhouse\|lever\|ashby>` | string | — | Required. The board's ATS. |
| `--slug <slug>` | string | — | Required. Board slug (`boards.greenhouse.io/<slug>`, `jobs.lever.co/<slug>`, `jobs.ashbyhq.com/<slug>`). |
| `--name <company>` | string | from the slug | Company name as the scan will show it. |
| `--from-file <tsv>` | string | — | Instead of `--ats` / `--slug`: one board per line, `ats<TAB>slug<TAB>name`. Every line is validated (ATS in the set, slug `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`); a bad line is reported as `{"result":"invalid","line":N}` and the rest still run. The night's top-up writes the subagents' web-found lines to such a file, so untrusted text never reaches a shell command. Exit 0 unless the file cannot be read. |

Output: one JSON line, `{"result":"added"|"exists"|"invalid","ats","slug","name","jobs"}` (`error` on invalid, `shared_with_profile` when an existing row was shared). Exit 0 for added / exists, 1 for invalid or bad arguments.

Example:

```bash
node engine/cli.js companies add --profile <id> --ats lever --slug acme-synthetic --name "Acme Synthetic"
```

### requeue

Synopsis: `node engine/cli.js requeue --profile <id> --since <YYYY-MM-DD> [--apply]`

One-off repair for bot submissions that never really went out (RFC 069 §8: October 2026 Ashby forms submitted with required radios empty). A row goes back to the apply queue when it was a bot / recorded submit (`apply_state=submitted` or `applied_by=bot`), was applied on or after `--since`, is still `Applied` / `No Response`, has no "thank you for applying" mail for the company in the apply mailbox since the application day, has a record in the apply results files (`.apply-state/apply_results-*.json`) none of which shows the ATS's confirmation page (a row with no record is kept), and the job is not closed (posting-API check; Ashby has none and counts as open). Requeue sets status `To Apply`, clears `applied_date` / `applied_by`, sets `apply_state=queued`, `apply_note=requeued:<date>`, and moves the Notion page back to `To Apply` first (sync is pull-only — a page left at Applied would undo the requeue). A row whose Notion update fails is left as is.

Rows the old bot left to a human also go back to the queue. These are rows with `apply_state=manual` or `failed`, status still `To Apply`, and touched on or after `--since`. RFC 069 has no manual queue: the new bot either applies to them or skips them with a reason. A row stays as it is when a confirmation mail for it is in the apply mailbox, or when its results record shows the ATS's confirmation page. Requeue sets `apply_state=queued` and `apply_note=requeued:<date>`. Notion is not touched, because the page already says `To Apply`.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--since <YYYY-MM-DD>` | string | — | Required. Bot submissions applied on/after this date. |
| `--apply` | boolean | false | Write TSV + Notion. Default is a dry run that prints the list (requeue / confirmed / closed / kept). |

Requires the apply mailbox (`<ID>_APPLY_GMAIL_USER`, `<ID>_APPLY_GMAIL_APP_PASSWORD`); without it the command refuses. `--apply` also needs `<ID>_NOTION_TOKEN` when any row has a Notion page.

Example:

```bash
node engine/cli.js requeue --profile <id> --since 2026-10-20
node engine/cli.js requeue --profile <id> --since 2026-10-20 --apply
```

### questions

Synopsis: `node engine/cli.js questions --profile <id> [--phase <pull|requeue|push>] [--apply]`

The owner's questions queue (RFC 070, BL-231). Rows the night skipped as `no_honest_answer` name their blocking required questions in `apply_note`; this command keeps those questions in the Notion Application Q&A database for the owner to answer, and puts the rows back in the apply queue once he has. Without `--phase` it runs all three steps, in this order:

- **pull** — Q&A entries with Status `Answered` and a non-empty Answer become `standing_answers` in `profiles/<id>/apply_defaults.json`; entries with Status `Skip such jobs` become `skip_questions`. Both are tagged `notion_page_id` and replaced on every pull; the owner's own (untagged) entries are never touched. The merged file must pass `validate`'s apply_defaults check before it is written.
- **requeue** — a row skipped as `no_honest_answer` (still `To Apply`, never applied, not an Ashby form) whose every blocking question now has a standing answer gets `apply_state=queued`, `apply_note=requeued:<date> answers`. A row with a skip-rule question stays skipped, `apply_note=no_honest_answer: owner_skip: <questions>`. Written under the TSV lock; a row changed since the plan is left alone. Requeued keys are kept in `.apply-state/questions.json` for the morning report.
- **push** — the remaining blocking questions, one entry per distinct question (the company's name is normalized to `<company>`, so the same question across companies is one entry listing every job), go to the Q&A database as `Waiting for answer` with `Question key`, `Jobs` (company — title — URL per line), `Company`, `Role` and `Category`. The `Status` / `Question key` / `Jobs` properties and the status options are added to the database first when missing. A waiting entry already there gets its job list updated; `Answered` / `Skip such jobs` entries are never touched or duplicated. "Prove you are human" and "certify that no AI was used" questions are never pushed.

`apply --phase pre` uses the result: a form question whose normalized text equals a standing answer's is filled with it (`source: "standing"`), and a form that asks a skip-rule question is skipped as `no_honest_answer: owner_skip: <question>`. The night runs `questions --apply` after its scan (`skills/job-pipeline/night-apply.md`), and `submit-ready` runs it once after the submit window, before the morning report.

Flags:

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--profile <id>` | string | — | Required. |
| `--phase <pull\|requeue\|push>` | string | all three | Run one step only. |
| `--apply` | boolean | false | Write `apply_defaults.json`, the TSV, Notion and `.apply-state/questions.json`. Default is a dry run that reads Notion and prints the plan. |

Needs `<ID>_NOTION_TOKEN` and `profile.notion.application_qa_db_id` for pull / push; without them those steps are skipped and requeue runs on the standing answers already on disk. Optional `profile.notion.application_qa_waiting_view_url`: the "Waiting for answer" view the morning report links (default: the database).

Example:

```bash
node engine/cli.js questions --profile <id>
node engine/cli.js questions --profile <id> --apply
node engine/cli.js questions --profile <id> --phase push
```

## Environment variables

Secrets are loaded by `engine/core/profile_loader.loadSecrets(profileId, env)`. Per-profile namespacing: each variable is prefixed by the uppercased profile id followed by `_`. Other profiles' secrets are never read by the running command.

| Variable | Required by | Notes |
| --- | --- | --- |
| `<ID>_NOTION_TOKEN` | `sync`, `prepare --phase commit`, `check --apply`, `answer`, `questions`, the `scan → sync` hook | Internal Notion integration token. |
| `<ID>_USAJOBS_API_KEY` | USAJOBS adapter (when `discovery:usajobs` is enabled) | Free key from usajobs.gov. |
| `<ID>_USAJOBS_EMAIL` | USAJOBS adapter | Contact email registered with the API key. |
| `<ID>_GMAIL_USER` | `check --auto` | Gmail address the IMAP login should use. |
| `<ID>_GMAIL_APP_PASSWORD` | `check --auto` | Gmail app-password (16 chars, generated at <https://myaccount.google.com/apppasswords>). |

The supported `check` paths are `check --prepare` + `check --apply` (MCP-driven) and `check --auto` (single-process IMAP, when configured per RFC 021).

The CLI loads `.env` via `dotenv` only when invoked as a binary; tests inject `env` explicitly through `runCli({ env })`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. |
| 1 | Generic error. Examples: missing required flag, profile load failure, adapter failure, retro-sweep matches without `--apply`, Notion mutation error. |
| 2 | Configuration / schema error. Reserved; today the CLI primarily uses 0 / 1. `night` uses 2 for "stop" (`check`) and "nothing to commit" (`prepare-collect`). |
| 3 | `night --phase start`: another night holds the lock. |

`--verbose` causes uncaught errors to print their stack trace alongside the message.

## See also

- [Architecture overview](../architecture/overview.md)
- [TSV schema](tsv-schema.md)
- [Notion schema](notion-schema.md)
- [Onboarding a new profile](../runbooks/new-profile.md)
- [Adding a discovery adapter](../runbooks/adding-adapter.md)
- [RFC 002 — `check` command](../../rfc/002-check-command.md)
- [RFC 014 — Status split (Inbox vs To Apply)](../../rfc/014-status-split-new-vs-toapply.md)
- [RFC 009 — `application-answers` command](../../rfc/009-application-answers-command.md)
