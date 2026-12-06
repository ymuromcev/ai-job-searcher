// Unit tests for the round-file detectors. One fixture per detector, plus a
// clean round that must produce zero findings.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const audit = require("./round_audit.js");

const CALL_AT = "2026-08-05T14:00:00-07:00";
const CALL_MS = Date.parse(CALL_AT);

const DEFAULT_CASES = `### K1 · малый — Тест на активации дал +2.1%, катим?

- Как понял, что прирост не шум? → интервал прироста не накрывает ноль \`[тема 1]\`
`;

function round({
  kind = "exam",
  status = "prep",
  curriculum,
  debts = "",
  datetime = CALL_AT,
  cases = DEFAULT_CASES,
} = {}) {
  const rows =
    curriculum === undefined
      ? "| 1   | «доверительные интервалы» | Wasserman 6.3 | CR 10% → 13% | отработан вслух |"
      : curriculum;
  return `---
kind: ${kind}
company: "Plata"
datetime: "${datetime}"
scope_source: "Plata_prep.docx"
sources:
  - "Wasserman, All of Statistics — ch. 6"
status: ${status}
---

# Plata — раунд

## Кейсы

${cases}

## Программа

| #   | Тема | Источник (раздел) | Прогонный кейс | Статус |
| --- | ---- | ----------------- | -------------- | ------ |
${rows}

## Долги

| id  | Дата | Долг | Почему всплыл | Закрыт |
| --- | ---- | ---- | ------------- | ------ |
${debts}
`;
}

const CLEAN_SHEET = `# Шпаргалка

## 1.1 Доверительный интервал · CI

- Триггер: эксперимент закончился, надо сказать — эффект это или шум.
- Определение: диапазон, накрывающий истинное значение с заданной вероятностью.
- Для меня: сколько ещё трафика нужно, чтобы поверить в прирост.
- Формула: h = z·√(p(1−p)/n) Вытекает из: SE доли и нормального приближения.
- 🗣️ Если спросят: «Интервал сужается как корень из n, поэтому вчетверо больше данных дают вдвое узкий интервал.»
`;

test("clean exam round with a matching cheat sheet produces no findings", () => {
  const findings = audit.auditRound({
    roundText: round(),
    cheatsheetText: CLEAN_SHEET,
    mtimeMs: CALL_MS - 30 * 3600 * 1000,
  });
  assert.deepEqual(findings, [], JSON.stringify(findings, null, 2));
});

test("frontmatter parses scalars and list values", () => {
  const fm = audit.parseFrontmatter(round());
  assert.equal(fm.kind, "exam");
  assert.equal(fm.company, "Plata");
  assert.equal(fm.status, "prep");
  assert.deepEqual(fm.sources, ["Wasserman, All of Statistics — ch. 6"]);
});

test("detector 1 — a topic with an empty source cell", () => {
  const text = round({
    curriculum: "| 2 | «статистические критерии» |  | CR 10% → 13% | не начат |",
  });
  const found = audit.detectMissingSource(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "missing-source");
  assert.match(found[0].message, /статистические критерии/);
});

test("detector 1 — an explicit «мой синтез» source is accepted", () => {
  const text = round({ curriculum: "| 2 | «риск-аппетит» | мой синтез | — | объяснён |" });
  assert.deepEqual(audit.detectMissingSource(text), []);
});

test("detector 2 — readiness claimed with an unfinished row", () => {
  const text = round({
    status: "ready",
    curriculum: "| 1 | «доверительные интервалы» | Wasserman 6.3 | CR | объяснён |",
  });
  const found = audit.detectUnstartedWhenReady(text);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /status: ready/);
});

test("detector 2 — silent while status is still prep", () => {
  const text = round({ curriculum: "| 1 | «интервалы» | Wasserman 6.3 | CR | не начат |" });
  assert.deepEqual(audit.detectUnstartedWhenReady(text), []);
});

test("detector 3 — an open debt is reported, a closed one is not", () => {
  const open = round({
    debts: "| D1 | 2026-07-27 | перекрытие интервалов | сказал «забудь» | — |",
  });
  assert.equal(audit.detectOpenDebts(open).length, 1);

  const closed = round({
    debts:
      "| D1 | 2026-07-27 | перекрытие интервалов | сказал «забудь» | 2026-07-28 — проговорено вслух |",
  });
  assert.deepEqual(audit.detectOpenDebts(closed), []);
});

test("detector 4 — a gap in debt ids means a deleted row", () => {
  const text = round({
    debts: [
      "| D1 | 2026-07-27 | долг один | … | 2026-07-28 — проговорено вслух |",
      "| D3 | 2026-07-28 | долг три | … | 2026-07-29 — проговорено вслух |",
    ].join("\n"),
  });
  const found = audit.detectDebtIdGap(text);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /D2/);
});

test("detector 4 — contiguous ids are clean", () => {
  const text = round({
    debts: [
      "| D1 | 2026-07-27 | долг один | … | 2026-07-28 — проговорено вслух |",
      "| D2 | 2026-07-28 | долг два | … | — |",
    ].join("\n"),
  });
  assert.deepEqual(audit.detectDebtIdGap(text), []);
});

test("detector 5 — a formula without «Вытекает из»", () => {
  const sheet = `## 1.1 Интервал · CI

- Определение: диапазон.
- Формула: h = z·√(p(1−p)/n)
- 🗣️ Если спросят: «Сужается как корень из n.»
`;
  const found = audit.detectFormulaWithoutDerivation(sheet);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "formula-without-derivation");
});

test("detector 6 — a cheat-sheet entry without a spoken line", () => {
  const sheet = `## 1.1 Интервал · CI

- Определение: диапазон.
- Формула: h = z·√(p(1−p)/n) Вытекает из: SE доли.
`;
  const found = audit.detectSpokenLineMissing(sheet);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /Если спросят/);
});

test("detector 7 — a curriculum topic with no cheat-sheet entry", () => {
  const text = round({
    curriculum: [
      "| 1 | «интервалы» | Wasserman 6.3 | CR | отработан вслух |",
      "| 2 | «критерии» | Wasserman 10.1 | CR | отработан вслух |",
    ].join("\n"),
  });
  const found = audit.detectTopicNotInCheatsheet(text, CLEAN_SHEET);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /критерии/);
});

test("detector 7 — a «служебное» row needs no cheat-sheet entry of its own", () => {
  const text = round({
    curriculum: [
      "| 1 | «интервалы» | Wasserman 6.3 | CR | отработан вслух |",
      "| 2 | «нотация суммирования» — служебное, внутри темы 1 | Wasserman 1.2 | CR | объяснён |",
    ].join("\n"),
  });
  assert.deepEqual(audit.detectTopicNotInCheatsheet(text, CLEAN_SHEET), []);
});

test("detector 8 — a selling section inside an exam round", () => {
  const text = round().replace(
    "# Plata — раунд",
    "# Plata — раунд\n\n## 🗣️ 5. Твоё позиционирование\n\nтекст"
  );
  const found = audit.detectForbiddenSection(text);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /запрещена/);
});

test("detector 8 — a story-centric konspekt section inside an exam round", () => {
  // The konspekt format changed on 2026-08-04; the detector has to catch
  // selling material written under the new skeleton, not only the old schema.
  const company = round().replace(
    "# Plata — раунд",
    "# Plata — раунд\n\n## 📖 Справка по компании\n\nтекст"
  );
  assert.equal(audit.detectForbiddenSection(company).length, 1);

  const intro = round().replace(
    "# Plata — раунд",
    "# Plata — раунд\n\n## 🗣️ Вводные вопросы\n\n### Q0. Что ты знаешь о нас"
  );
  assert.equal(audit.detectForbiddenSection(intro).length, 1);
});

test("detector 8 — an exam round that only mentions the words stays clean", () => {
  const text = round().replace(
    "# Plata — раунд",
    "# Plata — раунд\n\nСправка по компании лежит в конспекте под нанимающего, сюда не копируем."
  );
  assert.deepEqual(audit.detectForbiddenSection(text), []);
});

test("detector 8 — a curriculum table inside a screening round", () => {
  const text = round({ kind: "screening" });
  const codes = audit.detectForbiddenSection(text).map((f) => f.code);
  assert.ok(codes.includes("forbidden-section"));
});

test("detector 8 — a follow-on block inside a screening konspekt", () => {
  const text =
    round({ kind: "screening" }) +
    "\n\n**Дочитываешь сразу:**\n\n| a | b |\n|---|---|\n| x | y |\n";
  const msgs = audit
    .detectForbiddenSection(text)
    .map((f) => f.message || f.text || JSON.stringify(f));
  assert.ok(msgs.some((m) => m.includes("Дочитываешь сразу")));
});

test("detector 8 — a follow-on block stays allowed in a manager round", () => {
  const text =
    round({ kind: "manager" }).replace(/## Программа[^\n]*|Источник \(раздел\)/g, "") +
    "\n\n**Дочитываешь сразу:**\n";
  const msgs = audit.detectForbiddenSection(text).map((f) => JSON.stringify(f));
  assert.ok(!msgs.some((m) => m.includes("Дочитываешь")));
});

test("detector 8 — unknown kind is silent (fail-open)", () => {
  const text = round({ kind: "whatever" });
  assert.deepEqual(audit.detectForbiddenSection(text), []);
});

test("detector 9 — a write inside the freeze window", () => {
  const text = round();
  const inside = audit.detectWriteAfterFreeze(text, CALL_MS - 2 * 3600 * 1000);
  assert.equal(inside.length, 1);
  assert.match(inside[0].message, /стоп-линии/);

  const outside = audit.detectWriteAfterFreeze(text, CALL_MS - 10 * 3600 * 1000);
  assert.deepEqual(outside, []);
});

test("detector 9 — missing datetime fails open", () => {
  const text = round({ datetime: "" });
  assert.deepEqual(audit.detectWriteAfterFreeze(text, CALL_MS), []);
});

test("parseCases reads the apex, the level and the unroll nodes", () => {
  const cases = audit.parseCases(round());
  assert.equal(cases.length, 1);
  assert.equal(cases[0].id, "K1");
  assert.equal(cases[0].level, "малый");
  assert.match(cases[0].apex, /катим\?$/);
  assert.equal(cases[0].nodes.length, 1);
  assert.equal(cases[0].nodes[0].isAnswer, true);
  assert.deepEqual(cases[0].nodes[0].topics, ["1"]);
});

test("detector 10 — a curriculum topic no case reaches", () => {
  const text = round({
    curriculum: [
      "| 1 | «интервалы» | Wasserman 6.3 | CR | отработан вслух |",
      "| 2 | «мощность и MDE» | Kohavi 17 | CR | не начат |",
    ].join("\n"),
  });
  const found = audit.detectTopicNotInAnyCase(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "topic-not-in-any-case");
  assert.match(found[0].message, /мощность и MDE/);
  assert.match(found[0].message, /Выкинуть нельзя/);
});

test("detector 10 — a «служебное» row needs no case of its own", () => {
  const text = round({
    curriculum: [
      "| 1 | «интервалы» | Wasserman 6.3 | CR | отработан вслух |",
      "| 2 | «нотация суммирования» — служебное, внутри темы 1 | Wasserman 1.2 | CR | объяснён |",
    ].join("\n"),
  });
  assert.deepEqual(audit.detectTopicNotInAnyCase(text), []);
});

test("detector 10 — a topic covered only at the big apex counts as covered", () => {
  const text = round({
    curriculum: [
      "| 1 | «интервалы» | Wasserman 6.3 | CR | отработан вслух |",
      "| 2 | «многократные сравнения» | Kohavi 17 | CR | отработан вслух |",
    ].join("\n"),
    cases: [
      DEFAULT_CASES,
      "### K2 · большой — Трафика на три теста, инициатив семь: что берём и как меряем",
      "",
      "- Почему нельзя взять все семь? → растёт шанс ложного «сработало» `[тема 2]`",
      "- Что уже закрыто ниже: `[K1]`",
    ].join("\n"),
  });
  assert.deepEqual(audit.detectTopicNotInAnyCase(text), []);
});

test("detector 10 — no case section is a finding only once readiness is claimed", () => {
  assert.deepEqual(audit.detectTopicNotInAnyCase(round({ cases: "" })), []);

  const ready = audit.detectTopicNotInAnyCase(round({ cases: "", status: "ready" }));
  assert.equal(ready.length, 1);
  assert.equal(ready[0].code, "no-cases");
});

test("detector 11 — an unroll node backed by nothing", () => {
  const text = round({
    cases: [
      "### K1 · малый — Тест на активации дал +2.1%, катим?",
      "",
      "- Как понял, что не шум? → интервал не накрывает ноль `[тема 1]`",
      "- А байесовский фактор что скажет? → он был бы выше порога",
    ].join("\n"),
  });
  const found = audit.detectCaseNodeWithoutSource(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "case-node-without-source");
  assert.match(found[0].message, /байесовский/);
});

test("detector 11 — «мой синтез» and a bare question are both accepted", () => {
  const text = round({
    cases: [
      "### K1 · малый — Тест на активации дал +2.1%, катим?",
      "",
      "- Как понял, что не шум? → интервал не накрывает ноль `[тема 1]`",
      "- Что скажем стейкхолдеру? → рамка «эффект есть, размер уточним» — мой синтез",
      "- Хватило ли объёма?",
    ].join("\n"),
  });
  assert.deepEqual(audit.detectCaseNodeWithoutSource(text), []);
});

test("detector 12 — an apex that names the apparatus is a step, not a case", () => {
  const text = round({
    cases: [
      "### K1 · малый — Посчитать стандартную ошибку для метрики активации",
      "",
      "- Как считается? → SE = √(p(1−p)/n) `[тема 1]`",
    ].join("\n"),
  });
  const found = audit.detectApexNamesMachinery(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "apex-names-machinery");
  assert.match(found[0].message, /цена ошибки/);
});

test("detector 12 — a decision apex passes even when its nodes are all machinery", () => {
  assert.deepEqual(audit.detectApexNamesMachinery(round()), []);
});

test("detector 13 — a definition with no situational trigger", () => {
  const sheet = `## 1.1 Интервал · CI

- Определение: диапазон.
- Формула: h = z·√(p(1−p)/n) Вытекает из: SE доли.
- 🗣️ Если спросят: «Сужается как корень из n.»
`;
  const found = audit.detectTriggerMissing(sheet);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "trigger-missing");
  assert.match(found[0].message, /Триггер/);
  assert.deepEqual(audit.detectTriggerMissing(CLEAN_SHEET), []);
});

test("formatReport states the readiness rule when findings exist", () => {
  const report = audit.formatReport(
    [{ code: "open-debt", message: "долг D1 не закрыт" }],
    "round.md"
  );
  assert.match(report, /1 находок/);
  assert.match(report, /Готовность объявляет кандидат/);
  assert.match(audit.formatReport([], "round.md"), /чисто/);
});

// --- konspekt detectors (BL-249, BL-250) -----------------------------------

const BANK_ROLES = `#### ROLES — Последние роли
**Credit Mentor**

| 🇷🇺 | 🇬🇧 |
|---|---|
| Подчинялся основателям. | I reported to the founders. |
| Ушёл, когда закрыли. | I left when it closed. |
| Оценка 9 из 10. | A 9 out of 10. |

**Альфа-Банк**

| 🇷🇺 | 🇬🇧 |
|---|---|
| Подчинялся Head of Product. | I reported to the Head of Product. |
| Ушёл: переехал. | I left: I moved. |
| Оценка 9 из 10. | A 9 out of 10. |

**КРОК**

| 🇷🇺 | 🇬🇧 |
|---|---|
| Подчинялся Head of Product. | I reported to the Head of Product. |
| Ушёл: хотел строить продукт. | I left: wanted to build product. |
| Оценка 8 из 10. | An 8 out of 10. |
^say-roles
`;

const BANK_APPROACH = `#### S045 — Подход
**Тип:** подход, не STAR — результата нет.

| 🇷🇺 | 🇬🇧 |
|---|---|
| а | a |
^say-s045
`;

function konspekt({ kind = "screening", stories = "", roles = "" }) {
  return `---
kind: ${kind}
company: X
---

# X

## 🗣️ Вводные вопросы

### Q0. Что знаешь

## 🗣️ Истории

${stories}
${roles}

---

## 🗣️ Бюрократия
`;
}

test("screening konspekt without «Последние роли» is a finding", () => {
  const f = audit.detectRolesBlock(konspekt({}), BANK_ROLES);
  assert.equal(f[0].code, "roles-section-missing");
});

test("screening konspekt with the transclusion and a full storybank block is clean", () => {
  const text = konspekt({ roles: "### 6. Последние роли\n\n![[coaching_state#^say-roles]]\n" });
  assert.deepEqual(audit.detectRolesBlock(text, BANK_ROLES), []);
});

test("roles re-assembled in the konspekt are flagged: not transcluded and short", () => {
  const roles = `### 6. Последние роли

**Credit Mentor**

| 🇷🇺 | 🇬🇧 |
|---|---|
| Подчинялся основателям. | I reported to the founders. |
| Оценка 9 из 10. | A 9 out of 10. |
`;
  const codes = audit.detectRolesBlock(konspekt({ roles }), BANK_ROLES).map((f) => f.code);
  assert.ok(codes.includes("roles-not-transcluded"));
  assert.ok(codes.includes("roles-count"));
  assert.ok(codes.includes("roles-rows"));
});

test("transclusion into a storybank without the block is flagged", () => {
  const text = konspekt({ roles: "### 6. Последние роли\n\n![[coaching_state#^say-roles]]\n" });
  assert.equal(audit.detectRolesBlock(text, "#### S001 — x\n")[0].code, "roles-block-missing");
});

test("manager and exam konspekts do not need the roles section", () => {
  assert.deepEqual(audit.detectRolesBlock(konspekt({ kind: "manager" }), BANK_ROLES), []);
  assert.deepEqual(audit.detectRolesBlock(konspekt({ kind: "exam" }), BANK_ROLES), []);
});

test("a round-state file (no spoken sections) is not a konspekt", () => {
  const state = "---\nkind: screening\n---\n\n# X\n\n## Покрытие\n";
  assert.deepEqual(audit.detectRolesBlock(state, BANK_ROLES), []);
});

test("an approach story transcluded into «Истории» is flagged", () => {
  const text = konspekt({ stories: "### 1. Подход\n\n![[coaching_state#^say-s045]]\n" });
  const f = audit.detectApproachInStories(text, BANK_APPROACH);
  assert.equal(f[0].code, "approach-in-stories");
});

test("an approach story kept in «если спросит» is fine", () => {
  const text = konspekt({
    stories: "### 1. Другая\n\n> **Если спросит**\n>\n> ![[coaching_state#^say-s045]]\n",
  });
  // quoted transclusion is still inside the Истории section: only unquoted ones count
  assert.deepEqual(audit.detectApproachInStories(text, BANK_APPROACH).length, 0);
});

// --- 16. story-not-star (BL-257) -------------------------------------------

const BANK_STAR = `#### S044 — Автоответчик
**Карточка STAR**
- **Ситуация:** Клиенты писали ночью и ждали ответа часами.
- **Задача:** Отвечать за минуты.
- **Действие:** Собрал автоответчик: модель пишет черновик, код проверяет цены и решает, что уходит клиенту.
- **Результат:** 82 проверки из 82.
- **Вывод:** Модели можно доверить текст, но не решение.

| 🇷🇺 | 🇬🇧 |
|---|---|
| Ночью клиенты ждали часами. | At night clients waited for hours. |
| Я собрал автоответчик. | I built an auto-reply. |
| Он прошёл 82 проверки из 82. | It passed 82 checks out of 82. |
^say-s044

#### S012 — Старая
**Контекст.** Без карточки.

| 🇷🇺 | 🇬🇧 |
|---|---|
| а | a |
^say-s012
`;

test("a STAR story in «Истории» passes, a card-less legacy one is flagged", () => {
  const ok = konspekt({ stories: "### 1. A\n\n![[coaching_state#^say-s044]]\n" });
  assert.deepEqual(audit.detectStoryNotStar(ok, BANK_STAR), []);
  const legacy = konspekt({ stories: "### 1. B\n\n![[coaching_state#^say-s012]]\n" });
  const f = audit.detectStoryNotStar(legacy, BANK_STAR);
  assert.equal(f[0].code, "story-not-star");
  assert.match(f[0].message, /S012.*no-card/);
});

test("a non-STAR story under «если спросит» is not judged", () => {
  const text = konspekt({
    stories: "### 1. A\n\n![[coaching_state#^say-s044]]\n\n> ![[coaching_state#^say-s012]]\n",
  });
  assert.deepEqual(audit.detectStoryNotStar(text, BANK_STAR), []);
});
