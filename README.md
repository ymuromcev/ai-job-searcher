# AI Job Searcher

A personal AI agent for job search. One engine, many profiles. Built
on [Claude Code](https://www.anthropic.com/claude-code) + a plain
Node.js toolkit (no build step); all the AI lives behind the CLI.

[![tests](https://github.com/ymuromcev/ai-job-searcher/actions/workflows/test.yml/badge.svg)](https://github.com/ymuromcev/ai-job-searcher/actions/workflows/test.yml)
![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![license](https://img.shields.io/badge/license-MIT-blue)

## What it is

A job-search pipeline that scans ATS feeds and job boards, filters
roles against my preferences, drafts tailored cover letters, pushes
everything into Notion as a Kanban pipeline, and reads my Gmail to
move cards when recruiters reply.

I built it for myself. When a family member also needed a job search,
I rebuilt it so one codebase could serve multiple candidates without
code duplication.

## Evolution

It started as a single-user Python + AppleScript Frankenstein —
hardcoded to me, hardcoded to one Notion workspace. After ~1 month
of daily use and a clear picture of what actually mattered, I
rewrote it from scratch:

- **v1 (prototype)** — single-user, monolithic. Shipped fast, was
  good enough to land interviews, accumulated drift as fast as I
  shipped features.
- **v2 (this repo)** — engine cleanly split from profile data, so one
  deployment serves multiple candidates. Per-profile Notion DBs,
  per-profile resume archetypes, per-profile salary models.
  Onboarding a new candidate is a 15-minute conversation with Claude
  (the `onboard-profile` skill drives the questionnaire), not a day
  of copy-paste.

The old v1 codebases are not public — they predate the clean-slate
rewrite and carry personal data in their history.

## Architecture

```
engine/              shared code — no PII, no personal preferences
  modules/
    discovery/       ATS / board adapters (Greenhouse, Lever, Ashby,
                     SmartRecruiters, Workday, Oracle Recruiting Cloud,
                     NLX Jobsyn, iCIMS, CalCareers, USAJOBS, RemoteOK,
                     Indeed, Adzuna, The Muse, Walmart careers).
                     Auto-registered.
    generators/      Resume DOCX / PDF, cover letter PDF.
    tracking/        Gmail delegation (via Claude MCP, not OAuth-on-disk).
  core/              filter / dedup / validator / notion_sync /
                     company_resolver / salary_calc / url_check /
                     jd_cache / email_* / fit_prompt / profile_loader
  commands/          scan · prepare · sync · validate · check ·
                     answer · indeed-prep
  cli.js             dispatch + arg parse
profiles/
  _example/          template profile, synthetic data (committed)
  <id>/              personal profile (gitignored)
data/                shared master pool (jobs.tsv, companies.tsv) — gitignored
scripts/stage18/     onboarding wizard for new profiles
scripts/relokant/    dedup helper for the relokant sourcing sweep
skills/job-pipeline/ Claude skill that drives the flow
skills/relokant-sweep/ Claude skill — CIS-rooted company sourcing sweep
rfc/                 design docs (001-core split, 002-check, 004-onboarding)
```

**Mental model:** *Profile = data. Engine = service.* Anything in
`engine/` must work for any candidate; anything candidate-specific
lives in `profiles/<id>/`.

## Features

- **Scan** — Poll ~14 ATS / job-board adapters for roles at target
  companies. Dedup across profiles via shared `data/jobs.tsv`.
- **Filter** — Rule-driven (title / company / location blocklists,
  level caps, per-company active caps). Retroactive sweeps via
  `validate`.
- **Prepare** — Two-phase (pre / commit) with a human review gate.
  Assigns resume archetype, drafts cover letter with per-profile
  voice, computes a salary band from Tier × Level × cost-of-living.
  On commit, also emits a per-vacancy LinkedIn people-search URL for
  hiring-manager / warm-contact outreach (RFC 059).
- **Sync** — Pull against Notion (pull-only since 2026-05-04). Defaults
  to dry-run; `--apply` writes. Uses Notion SDK v5 (`dataSources.query`).
  Round-trips the operator-owned `Outreach` status back into the local
  ledger (RFC 059).
- **Check** — Reads Gmail replies via Claude MCP, classifies
  (rejection / interview invite / info request / recruiter
  outreach), updates Notion status and adds comments.
- **Master profile (for from-scratch tailoring)** — `node scripts/build_master_profile.js --profile <id>` consolidates
  `resume_versions.json` + a link to the STAR storybank into
  `profiles/<id>/master_profile.md` — a single-source profile a tailoring
  subagent reads when building a CV from scratch for a specific JD
  (rather than picking from the pre-built archetypes). Idempotent;
  schema in [RFC 043](rfc/043-master-profile-schema.md).
- **Onboarding skill** — `/onboard-profile` walks a new candidate
  through a six-block questionnaire in chat, writes their `intake.md`
  inside `profiles/<id>/`, then provisions `profile.json` /
  `filter_rules.json` / `resume_versions.json` / cover letter
  templates / per-profile Notion databases by invoking the Stage 18
  engine under the hood. Scripted onboarding (without Claude) remains
  available as a technical reference in `scripts/stage18/`.
- **Relokant sourcing sweep** — `/relokant-sweep` is a manual-launch
  Claude skill that sources a hard-to-find channel: CIS-rooted companies
  whose product+engineering team is still Russian-speaking, selling into
  US/EU, mid-size, not globalized. One run does web research over a
  rotating set of sources, classifies each company by a four-part
  "sweet-zone" test + soft US-viability signal, dedups against two
  per-profile ledgers (`ru_friendly_targets.tsv` already taken,
  `ru_friendly_rejects.tsv` already rejected) so it never re-researches
  the same company, appends new finds, and drafts founder outreach. The
  dedup is enforced on code (`scripts/relokant/sweep_dedup.js`), not on
  the model. Run it every 2–4 weeks; see
  [skills/relokant-sweep/SKILL.md](skills/relokant-sweep/SKILL.md) and
  [RFC 061](rfc/061-relokant-sourcing-process.md).

## What this tool does NOT do

Set expectations explicitly:

- **Doesn't apply everywhere.** Since RFC 068 the bot fills and submits
  forms itself on Greenhouse, Lever and Ashby (headless browser on your
  machine). It never creates accounts, enters passwords, solves captchas
  or uses LinkedIn Easy Apply; a form like that is skipped with a reason
  and counted in the morning report (see [Autonomy](#autonomy)).
- **Doesn't auto-reply to recruiters.** Email is read-only (Gmail
  OAuth scope `gmail.readonly`). `check` reads replies to update
  Notion status; the tool never sends mail.
- **Doesn't poll Gmail continuously.** Besides the once-a-morning mail
  check the submitter runs after the apply window (RFC 071), `check` runs only when invoked
  (or once-a-day on a cron in `--auto` mode if you wire it up). No
  background daemon, no realtime watcher.
- **Doesn't store credentials in the repo.** Tokens live in gitignored
  `.env`, namespaced per profile.
- **Doesn't share profile data across candidates.** Each
  `profiles/<id>/` is gitignored and isolated; the only shared state
  is the master jobs/companies pool in `data/`.

## Quick start

You don't need to clone the repo by hand. Open [Claude Code](https://claude.com/claude-code)
(desktop app, **Code** tab), point it at any folder, and in the chat
type one line:

```
install job-searcher from https://github.com/ymuromcev/ai-job-searcher
```

Claude will run `npx -y github:ymuromcev/ai-job-searcher install` for
you. The installer clones the tool into `~/.ai-job-searcher/`, installs
dependencies, runs the smoke tests, and wires three skills
(`onboard-profile`, `job-pipeline`, `interview-coach`) into your
`~/.claude/skills/` directory.

**Then close Claude Code and open it again** — Claude Code reads its
skills at session start, so a restart is required. After restart, in
any Claude Code chat:

```
/onboard-profile me
```

The [`onboard-profile`](skills/onboard-profile/SKILL.md) skill walks
you through six question blocks (identity, career + filters, resumes,
cover-letter voice, Notion, job sources), writes
`~/.ai-job-searcher/profiles/me/intake.md` as you answer, then
provisions your `profile.json`, generates filter rules and resume
archetypes, and creates two Notion databases — all in a single
conversation. End-to-end ~15 minutes for most people. The skill never
asks you to paste a token in chat — it points you at the `.env` file
and only verifies the variable name is present.

To **update** later (after a `git push` from this repo), run the same
install command again — it does `git pull` instead of clone, and your
profiles + tokens are untouched.

### Requirements

- macOS or Linux (Windows is not supported).
- Node 20+ (the installer checks and fails with a clear message if not).
- [Claude Code](https://claude.com/claude-code) (any recent version).

### For developers

If you are forking the engine or contributing code, the manual path is:

```bash
git clone https://github.com/ymuromcev/ai-job-searcher.git
cd ai-job-searcher
npm install
npm run setup-hooks          # installs the PII pre-commit guard
npm test                     # ~1000 tests, no network required
```

Note that this clones into the cwd, **not** into `~/.ai-job-searcher/`,
so Claude Code skills will not be wired up. Run `node scripts/install.js`
from inside the clone (or `npx -y github:ymuromcev/ai-job-searcher install`)
to wire the skills.

For scripted CI onboarding without a Claude session, see
[scripts/stage18/README.md](scripts/stage18/README.md) — fill
[`profiles/_example/intake.template.md`](profiles/_example/intake.template.md)
by hand and run `parse_intake.js` + `deploy_profile.js`. Day-to-day
pipeline use still requires Claude (the `prepare` step is AI-driven).

## Commands

```bash
node engine/cli.js <command> --profile <id> [flags]
```

| Command | Purpose |
|---|---|
| `scan` | Poll all configured ATS adapters; append new jobs to `data/jobs.tsv`. |
| `add` | Enter one job by hand — for vacancies arriving outside the scan (referrals, newsletters, recruiter email). Creates the Notion page + TSV row in one run, deduped. Dry-run by default; `--apply` writes. (RFC 063) |
| `validate` | Re-apply filter rules to the existing pool (catches retroactively-blocked jobs). |
| `prepare` | Two-phase: pre (assign archetype + draft cover letter) → commit (write artifacts). |
| `sync` | Push/pull against per-profile Notion DBs. Defaults to dry-run; `--apply` writes. |
| `check` | Read Gmail replies via Claude MCP and update Notion status. |
| `indeed-prep` | One-off helper for Indeed scraping prep (manual login flow). |
| `answer` | Generate or reuse application answers and push back to Notion Q&A DB. |
| `retro-tailor` | Re-tailor Strong rows currently in `To Apply` whose resume predates the RFC-044 tailoring loop. |
| `backfill-outreach-url` | One-shot: fill the LinkedIn people-search URL for existing `To Apply` / `Applied` rows that predate the RFC-059 outreach feature. Dry-run by default; `--apply` writes TSV + Notion. Idempotent. |
| `companies-upsert` | Push relokant-sweep sweet-zone targets into the Notion Companies DB, two-way deduped (domain + name vs Notion / `data/companies.tsv` / relokant ledgers). Back-fills empty fields only; never writes `Tier`. Dry-run by default; `--apply` writes. (RFC 062) |
| `apply` | Bot applications (RFC 068): `--phase pre` reads the forms and answers standard questions, the `job-pipeline` skill answers the rest with a truth check, `--phase submit` fills, submits and records the ATS confirmation. `--dry-run` stops before Submit. |
| `night` | Orchestration helpers for the unattended nightly run (lock, time budget, fan-out / collect, ready manifests for the submitter, run log, morning report) — see `skills/job-pipeline/night-apply.md` (and `night-prepare-first.md` for a candidate whose jobs are mostly applied by hand). |
| `submit-ready` | The submitter (RFC 069): submits the rows of the night's ready manifests inside the profile's `apply_window` (default 02:00–11:00); started by launchd every 15 min. See [Autonomy](#autonomy). |
| `questions` | The owner's questions queue (RFC 070): questions the bot could not answer wait in the Notion Application Q&A DB; answers the owner gives there become the bot's standing answers and the stuck jobs go back in the queue. Dry-run by default; `--apply` writes. |
| `board` | Local registry UI on 127.0.0.1: applications, manual to-do list, week, sources / apply sites, answer bank with ratings. |
| `report` | `--weekly` strategy review: funnel, sources, apply outcomes, nights, answer bank. |

`node engine/cli.js --help` prints the same list with full flag docs.

## Autonomy

The nightly bot decides and finishes on its own (RFC 069). Every night it
applies until the profile's target (`apply_target` in `profile.json`,
default 30 distinct jobs) or the stop time (`apply_stop_at`, default
11:00), Strong fits first, then Medium, then Weak. When the queue runs
dry it finds more companies on Greenhouse / Lever / Ashby and keeps going.

- **No step waits for the owner.** A question without an honest answer is
  left blank when optional; when required, the row is skipped with
  `no_honest_answer`. Captchas, login walls, bot checks and broken forms
  are skipped with a reason. Nothing goes to a «do by hand» queue.
- **Questions it could not answer wait for the owner, not the night**
  (RFC 070). Each one lands once in the Notion Application Q&A database
  as "Waiting for answer", listing the jobs that asked it. When the owner
  answers (Status "Answered") the next night takes the answer as a
  standing answer and re-applies to those jobs; "Skip such jobs" makes the
  bot skip every job that asks it. Nothing waits on him: unanswered
  questions only keep their jobs skipped.
- **Tailoring below the target does not hold a row back (BL-236).** If the
  rounds of resume tailoring end under the target coverage, the row is still
  submitted with the best draft (or the base resume when there is none); the
  note on the row says the coverage and that it went out below the threshold.
  Only a fact the candidate has not confirmed keeps a Strong row in Inbox. Weak
  rows carry a resume version like the rest; a Weak result without one goes
  back for another evaluation (at most 3 times a night).
- **Dead links and consent boxes (BL-236).** A posting whose link is
  confirmed dead (the browser saw "not found") becomes Closed in Notion and the
  TSV (Notion first), and pay below the floor becomes Archived — neither is
  re-checked every round; the morning report counts them once. Consent boxes
  to store and process the candidate's data (including the demographic survey)
  are ticked, also when they appear only after the form is filled: before a
  required_empty the bot reads the form again and answers the empty required
  fields from standing answers and deterministic rules (never a marketing
  opt-in, never a condition of the job), at most two passes, no new uploads.
- **The morning shows results, not questions:** submitted N (Strong /
  Medium / Weak), the list with confirmation status, one line of skip
  reasons, why it stopped below the target, and "re-submitted thanks to
  your answers: N · waiting for your answer: M" with the Notion link. It lives in
  `profiles/<id>/.health/morning-<date>.json`, on top of the board's first
  tab, and arrives as one macOS notification after the window closes.
- **A broken night reaches the phone (BL-254):** when the night did not
  start, stopped on a failure, or submitted under a third of the target,
  `night --phase alarm --consume` prints one line and the nightly session
  (right after finish) or a late-morning watchdog task sends it as a push; each
  alarm goes out once. A missing Playwright Chromium is reinstalled by
  `apply` itself.
- **Rule for every change to this project:** no proposal may depend on the
  owner's clicks or answers. If a design needs the owner in the loop, it is
  not done yet.

Claude prepares (scan, fit, tailoring, answers, truth review) and hands
each round over as a ready manifest; a deterministic submitter outside
Claude sends the forms. Install it once per profile on the Mac that runs
the night:

```bash
scripts/install_submitter.sh --profile <id> --dry-run    # print the LaunchAgent, change nothing
scripts/install_submitter.sh --profile <id>              # install (or reinstall)
scripts/install_submitter.sh --profile <id> --uninstall  # remove
```

It installs `~/Library/LaunchAgents/com.<user>.ai-job-searcher.submit-<id>.plist`
(every 15 min; a run missed while the Mac slept fires on wake) and logs to
`~/Library/Logs/ai-job-searcher/submit-<id>.log`. Outside `apply_window`
(default `02:00-11:00` local) the submitter does nothing.

## Discovery adapters

Sixteen adapters ship out of the box; enable them per profile in
`profile.json.modules`:

| Module | Source |
|---|---|
| `discovery:greenhouse` | Greenhouse-hosted careers pages |
| `discovery:lever` | Lever-hosted careers pages |
| `discovery:ashby` | Ashby-hosted careers pages |
| `discovery:smartrecruiters` | SmartRecruiters-hosted careers pages |
| `discovery:workable` | Workable-hosted careers pages (AI tier-2, Hugging Face etc.) |
| `discovery:workday` | Workday tenant feeds |
| `discovery:oracle_cloud` | Oracle Recruiting Cloud / Fusion HCM CE sites (multi-tenant via `siteUrl`) |
| `discovery:jobsyn` | NLX Jobsyn (Direct Employers Foundation; multi-tenant via `X-Origin` header) |
| `discovery:icims` | iCIMS-hosted boards (HTML; two modes: `icims-default` for direct `careers-{slug}.icims.com` and `talentbrew` for custom front-ends like CommonSpirit) |
| `discovery:remoteok` | RemoteOK public feed |
| `discovery:usajobs` | USAJOBS API (federal jobs; needs free API key) |
| `discovery:calcareers` | CalCareers (California state jobs) |
| `discovery:indeed` | Indeed (manual login prep via `indeed-prep`) |
| `discovery:adzuna` | Adzuna keyword-search aggregator (needs free app id + key) |
| `discovery:the_muse` | The Muse public listings API |
| `discovery:walmart` | careers.walmart.com (Walmart, Sam's Club, VIZIO) — keyword search, first page per query; its Workday tenant is closed (RFC 073) |

New adapters live under `engine/modules/discovery/` and auto-register
via `index.js`.

## Requirements

- Node 20+
- A Notion integration token per profile (the pipeline writes to
  per-profile databases it creates during onboarding)
- Claude Code for the end-to-end flow (the `job-pipeline` skill drives
  `prepare` → human-in-the-loop review → `sync`). The CLI itself
  runs without Claude for scan / validate / filter use cases.

## Secrets

All tokens live in a root `.env`, namespaced by profile id:

```
ME_NOTION_TOKEN=ntn_...
ME_USAJOBS_API_KEY=...
ME_USAJOBS_EMAIL=...
```

The prefix is stripped automatically when the CLI loads the profile,
so engine code just sees `NOTION_TOKEN`. Multiple profiles in one
`.env` don't collide.

`.env` is gitignored; a pre-commit hook (`.git-hooks/pre-commit`,
installed by `npm run setup-hooks`) scans diffs for common leak
patterns as backup.

## Development

```bash
npm test               # Node's built-in test runner, no framework
```

- Pure helpers are the default; side-effectful code lives in
  `commands/` and `scripts/`.
- Network calls go through `modules/discovery/_http.js#defaultFetch`
  (`ctx.fetchFn` in tests) — never `fetch` directly.
- Architectural changes go through an RFC under `rfc/` before code.
- PRs welcome but please open an issue to discuss direction first —
  this is a personal tool, not an open-source product.

See [CLAUDE.md](CLAUDE.md) for agent-facing rules and
[docs/architecture/overview.md](docs/architecture/overview.md) for the
longer "how this codebase thinks" note.

## License

[MIT](LICENSE) © 2026 Jared Moore

## Author

**Jared Moore** — Senior AI Product Manager. Bay Area.
Contact: [ymuromcev@gmail.com](mailto:ymuromcev@gmail.com)
