// Night alarm (BL-254). Pure.
//
// Decides whether the owner must hear about tonight's apply run on his
// phone. The nightly Claude session (after `night --phase finish`) and the
// late-morning watchdog task call `night --phase alarm --consume`; whatever
// line it prints goes out as one push notification. A normal night prints
// nothing.
//
//   buildAlarm({ runs, morning, now, lock, finalReport })
//     runs        — parsed apply_runs.jsonl entries (night_runs_log.parseNightLines)
//     morning     — today's morning-<date>.json object or null
//     now         — Date
//     lock        — the night lock ({ started_at, deadline }) or null
//     finalReport — the morning report was written after the submit window
//                   closed (the count can no longer grow)
//   → { level: "red" | "orange" | null, code, text, streak }
//
// none   — a night holds the lock and is within its deadline + grace;
// red    — the lock outlived its deadline (the session died), no night
//          started in the last NIGHT_WINDOW_MS, or the night stopped on a
//          failure (apply_failed, prepare_failed, scan_failed, abandoned, …);
// orange — the night stopped normally but submitted under a third of the
//          target; judged only on the final morning report (the submitter
//          keeps sending until the window closes).
//
//   alarmMarkerPath(root, date) → profiles/<id>/.health/alarm-<date>.json
//   shouldSend(level, marker)   → false once this or a higher level went out

const path = require("path");
const { WHY_TEXT, HEALTH_DIR } = require("./morning_report.js");

// A run that started within this window before `now` counts as tonight's.
const NIGHT_WINDOW_MS = 20 * 60 * 60 * 1000;
const OK_REASONS = new Set(["target_reached", "deadline", "usage_budget", "queue_empty"]);
const LEVEL_RANK = { orange: 1, red: 2 };
// The night session needs a few minutes after its deadline to collect,
// commit and finish.
const LOCK_GRACE_MS = 45 * 60 * 1000;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function isFailure(run) {
  return !OK_REASONS.has(String((run && run.stop_reason) || "unknown"));
}

function lowFloor(target) {
  const t = num(target);
  return t > 0 ? Math.ceil(t / 3) : 0;
}

// A finished night that went wrong: stopped on a failure, or submitted nothing.
function isBadRun(run) {
  return isFailure(run) || num(run.submitted) === 0;
}

function sortedRuns(runs) {
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r && Number.isFinite(Date.parse(r.started_at)))
    .slice()
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
}

function trailingBad(runs) {
  let n = 0;
  for (let i = runs.length - 1; i >= 0 && isBadRun(runs[i]); i--) n++;
  return n;
}

function streakSuffix(n) {
  return n >= 2 ? ` (${n}-я ночь подряд)` : "";
}

function whyText(code) {
  return WHY_TEXT[code] || code;
}

const NONE = Object.freeze({ level: null, code: null, text: "", streak: 0 });

function buildAlarm({ runs, morning, now, lock, finalReport } = {}) {
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const list = sortedRuns(runs);

  if (lock && Number.isFinite(Date.parse(lock.started_at))) {
    const deadline = Date.parse(lock.deadline);
    if (!Number.isFinite(deadline) || nowMs <= deadline + LOCK_GRACE_MS) return NONE;
    return {
      level: "red",
      code: "hung",
      streak: 0,
      text: "🔴 Ночные отклики: ночная сессия не завершилась (оборвалась после старта).",
    };
  }

  const last = list[list.length - 1] || null;
  const lastMs = last ? Date.parse(last.started_at) : NaN;
  const tonight = last && lastMs <= nowMs && nowMs - lastMs <= NIGHT_WINDOW_MS ? last : null;
  const m = morning && typeof morning === "object" ? morning : null;

  if (!tonight) {
    // Nights that never started leave no log line, so no streak here.
    return {
      level: "red",
      code: "no_night",
      streak: 1,
      text: "🔴 Ночные отклики не запускались этой ночью. Проверь, что Mac не спал и приложение Claude открыто.",
    };
  }

  const goal = num((m && m.target) || tonight.target);
  const submitted = num(m && m.submitted ? m.submitted.total : tonight.submitted);
  const ofGoal = goal ? ` из ${goal}` : "";
  const streak = trailingBad(list);

  if (isFailure(tonight)) {
    return {
      level: "red",
      code: tonight.stop_reason,
      streak,
      text:
        `🔴 Ночные отклики сорвались: ${whyText(tonight.stop_reason)}. ` +
        `Подано ${submitted}${ofGoal}${streakSuffix(streak)}.`,
    };
  }

  if (m && finalReport && goal && submitted < lowFloor(goal)) {
    const why = m.why_text || whyText(tonight.stop_reason);
    return {
      level: "orange",
      code: "low_count",
      streak,
      text: `🟠 Ночные отклики: подано ${submitted}${ofGoal} — ${why}${streakSuffix(streak)}.`,
    };
  }
  return { ...NONE, streak };
}

function alarmMarkerPath(profileRoot, date) {
  return path.join(profileRoot, HEALTH_DIR, `alarm-${date}.json`);
}

function shouldSend(level, marker) {
  if (!LEVEL_RANK[level]) return false;
  const sent = (marker && LEVEL_RANK[marker.level]) || 0;
  return LEVEL_RANK[level] > sent;
}

module.exports = {
  buildAlarm,
  alarmMarkerPath,
  shouldSend,
  isFailure,
  lowFloor,
  OK_REASONS,
  NIGHT_WINDOW_MS,
};
