// BL-254: phone alarm for a night that did not run, failed, or submitted little.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildAlarm, shouldSend, alarmMarkerPath } = require("./night_alarm.js");

const NOW = new Date("2026-12-03T19:30:00.000Z"); // 11:30 PT

function run(day, over = {}) {
  return {
    started_at: `2026-${day}T10:08:00.000Z`,
    finished_at: `2026-${day}T10:30:00.000Z`,
    target: 30,
    submitted: 30,
    stop_reason: "target_reached",
    ...over,
  };
}

function morning(over = {}) {
  return {
    target: 30,
    submitted: { total: 30 },
    night_running: false,
    generated_at: "2026-12-03T19:05:00.000Z",
    why_text: null,
    ...over,
  };
}

test("normal night → no alarm", () => {
  const a = buildAlarm({ runs: [run("12-03")], morning: morning(), now: NOW });
  assert.equal(a.level, null);
  assert.equal(a.text, "");
});

test("no run tonight → red 'не запускались'", () => {
  const a = buildAlarm({ runs: [run("12-01")], morning: null, now: NOW });
  assert.equal(a.level, "red");
  assert.equal(a.code, "no_night");
  assert.match(a.text, /не запускались/);
  assert.doesNotMatch(a.text, /подряд/);
});

test("no run and an empty log → red", () => {
  assert.equal(buildAlarm({ runs: [], morning: null, now: NOW }).level, "red");
});

test("night still running (lock, no log line yet) → silent", () => {
  const a = buildAlarm({
    runs: [run("12-01")],
    morning: morning({ night_running: true }),
    now: NOW,
  });
  assert.equal(a.level, null);
});

test("apply_failed → red with reason and count, streak counted", () => {
  const runs = [
    run("12-01", { stop_reason: "apply_failed", submitted: 0 }),
    run("12-02", { stop_reason: "apply_failed", submitted: 0 }),
    run("12-03", { stop_reason: "apply_failed", submitted: 0 }),
  ];
  const a = buildAlarm({ runs, morning: morning({ submitted: { total: 0 } }), now: NOW });
  assert.equal(a.level, "red");
  assert.equal(a.code, "apply_failed");
  assert.equal(a.streak, 3);
  assert.equal(
    a.text,
    "🔴 Ночные отклики сорвались: сломалось чтение форм. Подано 0 из 30 (3-я ночь подряд)."
  );
});

test("first failed night → no streak suffix", () => {
  const runs = [run("12-02"), run("12-03", { stop_reason: "prepare_failed", submitted: 4 })];
  const a = buildAlarm({ runs, morning: null, now: NOW });
  assert.equal(a.level, "red");
  assert.equal(
    a.text,
    "🔴 Ночные отклики сорвались: сломалась подготовка вакансий. Подано 4 из 30."
  );
});

test("abandoned / unknown reason counts as failure", () => {
  assert.equal(
    buildAlarm({ runs: [run("12-03", { stop_reason: "abandoned" })], now: NOW }).level,
    "red"
  );
  assert.equal(
    buildAlarm({ runs: [run("12-03", { stop_reason: "weird" })], now: NOW }).level,
    "red"
  );
});

test("deadline with few submitted on the final report → orange", () => {
  const runs = [run("12-03", { stop_reason: "deadline", submitted: 2 })];
  const a = buildAlarm({
    runs,
    morning: morning({ submitted: { total: 5 }, why_text: "наступило время остановки" }),
    now: NOW,
  });
  assert.equal(a.level, "orange");
  assert.equal(a.text, "🟠 Ночные отклики: подано 5 из 30 — наступило время остановки.");
});

test("few submitted but morning report not final yet → silent", () => {
  const runs = [run("12-03", { stop_reason: "deadline", submitted: 2 })];
  const early = morning({ submitted: { total: 2 }, generated_at: "2026-12-03T10:20:00.000Z" });
  assert.equal(buildAlarm({ runs, morning: early, now: NOW }).level, null);
  assert.equal(buildAlarm({ runs, morning: null, now: NOW }).level, null);
});

test("10 of 30 is the floor → no alarm", () => {
  const runs = [run("12-03", { stop_reason: "deadline", submitted: 10 })];
  assert.equal(
    buildAlarm({ runs, morning: morning({ submitted: { total: 10 } }), now: NOW }).level,
    null
  );
});

test("shouldSend: once per level, red upgrades orange", () => {
  assert.equal(shouldSend("red", null), true);
  assert.equal(shouldSend("red", { level: "red" }), false);
  assert.equal(shouldSend("orange", { level: "red" }), false);
  assert.equal(shouldSend("red", { level: "orange" }), true);
  assert.equal(shouldSend(null, null), false);
});

test("alarmMarkerPath lives in .health", () => {
  assert.equal(alarmMarkerPath("/p", "2026-12-03"), "/p/.health/alarm-2026-12-03.json");
});
