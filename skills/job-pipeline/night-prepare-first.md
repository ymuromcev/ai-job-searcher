# Night prepare-first — the nightly run for a candidate whose jobs are mostly applied by hand

For a profile whose employers mostly sit behind logins the bot never passes (Workday, iCIMS, Oracle, Indeed — BL-260, first profile `lilia`). One fixed pass instead of the [`night-apply.md`](night-apply.md) loop: scan, prepare one batch (her main tracks first), let the bot submit the few forms it can, and leave the rest as a **morning package** — each job a Notion page in `To Apply` with the link, the right resume and a cover letter — for the candidate to submit by hand in a couple of minutes. No top-up rounds: the night never burns the usage limit looking for forms the bot can submit.

The scheduled task prompt names the profile: **"Open `skills/job-pipeline/night-prepare-first.md` in the ai-job-searcher repo and execute it end to end for profile `<id>`."**

Everything in [`night-apply.md`](night-apply.md) → **Never — hard rules** applies here unchanged (no password / account / captcha, no fabrication, never `apply --phase submit`, never edit the TSV or `.env`, fast-forward git only). Nobody answers questions at night: decide, skip with a reason, finish.

**Every way out of the night, once it has started, goes through the finish step at the end** (`night finish` + the alarm), with the closest stop reason.

## Settings

| Name | Value |
| --- | --- |
| `REPO` | `/Users/ymuromcev/Desktop/Claude Code/ai-job-searcher` |
| `P` | the profile from the task prompt (`lilia`) |
| Batch | 1.5 × the profile's `apply_target` (`lilia`: 10 → 15), at most 20 |
| Order | the engine puts the profile's main tracks first (`filter_rules.prepare_priority.last_tracks` go last — Lilia: medical first, bridge jobs after) |
| Resumes | `tailor_resumes: false` in the profile → the payload has `tailoring: null`; workers skip tailoring and use the candidate's own resumes |
| Subagents | `night-row-worker` (BL-1270; `general-purpose` + `model: "sonnet"` only if the type is unknown), 10–15 per message |

Run every command as `cd "$REPO" && …`.

## Step 0 — git sync

`git fetch origin --quiet && git pull --ff-only 2>&1 | tail -3`; on failure continue and note `⚠️ git sync skipped: <reason>`.

## Step 1 — start

```
node engine/cli.js night --profile $P --phase start
```

Exit 3 → another night of this profile runs: stop, no finish. Other non-zero → stop, report stderr (no lock was taken, so no finish).

## Step 2 — Indeed refresh (only when Chrome is connected)

If the Claude in Chrome tools are available and a browser is connected, refresh `profiles/$P/.indeed-state/raw_indeed.json` by `~/.claude/scheduled-tasks/job-scan-lily/SKILL.md` → **Step 0.1** (keywords: `profile.json` → `discovery.indeed.keywords`). Reading Indeed search pages is fine; never open an apply form or sign in there. No Chrome, a captcha or a Cloudflare check → skip, note it once.

## Step 3 — scan

```
node engine/cli.js scan --profile $P
```

Non-zero → continue with what is in Inbox; note `scan_failed`. Keep `fresh jobs: N`.

## Step 4 — prepare one batch

1. `node engine/cli.js prepare --profile $P --phase pre --mode fresh --batch <batch> --no-sync` — **no** `--submittable-only`: the rows the bot cannot submit are the morning package. Retry once on failure; a second failure → go to the finish with `prepare_failed`.
2. `node engine/cli.js night --profile $P --phase prepare-fanout` → one `<payload path>\t<company> — <title>` line per row.
3. One worker per line, type `night-row-worker` (`general-purpose` + `model: "sonnet"` only if the type is unknown), prompt:
   > Read `skills/job-pipeline/references/night_row_worker.md` in the ai-job-searcher repo (`$REPO`) and follow it exactly for the row in `<payload path>`. Reply with the one JSON line it asks for.
4. `node engine/cli.js night --profile $P --phase prepare-collect` (exit 2 → nothing to commit, skip the commit). Once, you may re-run fanout for `invalid` / `missing` rows and collect again.
5. `node engine/cli.js prepare --profile $P --phase commit --results-file <results_file> --no-sync` — Notion pages, cover letters, rows → `To Apply`. A missing Notion token → note the env-var name (`LILIA_NOTION_TOKEN`), continue.

## Step 5 — one apply round (the forms the bot can submit)

Exactly [`night-apply.md`](night-apply.md) → **Round A**, steps 1–5, with `--profile $P` everywhere. Rows on an ATS the bot does not support are skipped by the engine (`no_company_form` / `unsupported_ats`) — they stay `To Apply` in Notion as the morning package. One round only; `apply --phase pre` failing twice → finish with `apply_failed`.

## Step 6 — finish and alarm (always, once)

```
node engine/cli.js night --profile $P --phase finish --stop-reason queue_empty
node engine/cli.js night --profile $P --phase alarm --consume
```

Use `prepare_failed` / `apply_failed` instead of `queue_empty` when that is what stopped the night. If the alarm printed a line, send exactly that line as one push notification (`PushNotification`; load with ToolSearch if deferred). The line already names the candidate (`alarm_label`); a low submitted count is normal for this profile and raises no alarm (`alarm_low_count: false`).

## Step 7 — morning message

One push notification (always, even on a quiet night), Russian, one or two lines:

`Лиля: ночь готова — подготовлено N (медицина M, подработка K); бот подаст сам S (с 02:00); ждут ручной подачи в Notion (To Apply): R.`

The submitter sends the bot's share after 02:00 and refreshes `profiles/$P/.health/morning-<date>.json` after the window; the real submitted count is there and in the 11:30 watchdog.

Then the session's final message: the same numbers plus scan / prepare / apply warnings (env-var names, failed steps), and the titles of the prepared jobs grouped medical / bridge. No questions.
