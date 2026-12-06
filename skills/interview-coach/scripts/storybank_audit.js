// storybank_audit.js — structure checks for stories in coaching_state.md.
//
// Pure functions over file text (BL-249, BL-250, BL-257). Three jobs:
//
//   1. Every story from S040 on carries a STAR card — Ситуация / Задача /
//      Действие / Результат / Вывод — above its say-aloud table. A story with
//      no measurable result is not a STAR story; it is marked
//      `**Тип:** подход, не STAR` and may only be used as an "if asked"
//      answer, never in the «Истории» block of a konspekt.
//   2. A card is checked for STAR shape (the candidate's definition, BL-257):
//      the situation is one or two sentences; the action is about half of
//      the story; the result is a number (percent, money, time, a count —
//      dates do not count) and that number is said aloud; a lesson is named;
//      the spoken story is in the first person and fits two minutes.
//   3. The «Последние роли» block (`^say-roles`) holds three roles, three
//      RU/EN rows each: whom you reported to, why you left, the 1–10 score.
//
// Stories S001–S039 predate the card and are grandfathered in the storybank:
// they are not required to have one, but a card, when present, must pass.
// A konspekt puts no card-less story into its «Истории» block
// (`auditStory(story, { requireCard: true })`, round_audit detector 16).
//
// Usage:  node storybank_audit.js <coaching_state.md>
// Exit 0 = clean, 1 = findings, 2 = usage error.

const CARD_REQUIRED_FROM = 40;
const CARD_FIELDS = ["Ситуация", "Задача", "Действие", "Результат"];
const LESSON_FIELD = "Вывод";
const SITUATION_MAX_SENTENCES = 2;
const ACTION_MIN_SHARE = 0.4;
const SAY_MIN_ROWS = 3;
// About two minutes of English read aloud at ~130 words a minute.
const SAY_MAX_WORDS = 260;
const MONTH_STEMS = "январ|феврал|март|апрел|ма[йяе]|июн|июл|август|сентябр|октябр|ноябр|декабр";
const MULTIPLIER_RE =
  /(?:вдвое|втрое|вчетверо|впятеро|вдесятеро|наполовину|в\s+(?:два|три|четыре|пять|десять|сто)\s+раза?|\btwice\b|\bhalf\b|\bdoubled?\b|\btripled?\b)/i;
const APPROACH_MARKER = /^\s*(?:[-*]\s*)?\*\*Тип:\*\*\s*подход,\s*не\s*STAR/im;
const ROLES_ANCHOR = "^say-roles";
const ROLES_REQUIRED = 3;
const ROLE_ROWS_REQUIRED = 3;

function finding(code, message, id = "") {
  return { code, message, id };
}

/** `#### S044 — title` blocks. Text runs to the next `####` / `##` heading. */
function parseStories(text) {
  const lines = String(text || "").split("\n");
  const stories = [];
  let current = null;
  for (const line of lines) {
    const head = /^####\s+(S\d+[a-z]?)\b\s*[—–-]?\s*(.*)$/.exec(line);
    if (head) {
      current = { id: head[1], title: head[2].trim(), lines: [line] };
      stories.push(current);
      continue;
    }
    if (/^#{1,4}\s/.test(line)) {
      current = null;
      continue;
    }
    if (current) current.lines.push(line);
  }
  return stories.map((s) => ({ id: s.id, title: s.title, body: s.lines.join("\n") }));
}

function storyNum(id) {
  return Number(String(id).replace(/\D/g, ""));
}

/** Card fields of one story body: { Ситуация: "…", … } (missing keys absent). */
function parseCard(body) {
  const card = {};
  for (const raw of String(body || "").split("\n")) {
    const m = /^\s*(?:[-*]\s*)?\*\*(Ситуация|Задача|Действие|Результат|Вывод):\*\*\s*(.*)$/.exec(
      raw
    );
    if (m) card[m[1]] = m[2].trim();
  }
  return card;
}

function isApproach(body) {
  return APPROACH_MARKER.test(String(body || ""));
}

/** A result that names nothing: empty, a ⚠️ gap, or an explicit «нет». */
function resultIsMissing(value) {
  const v = String(value || "").trim();
  if (v === "") return true;
  if (v.includes("⚠️")) return true;
  // A bare «нет» / dash / «не записан» is a gap; «Нет жалоб, NPS +12» is a result.
  if (/^(нет|не записан|не указан|—|-|–|tbd|н\/д)[\s.,;:!]*$/i.test(v)) return true;
  return /^(нет|не записан|не указан)(\s|[.,;:])/i.test(v) && !/\d/.test(v);
}

/** Rows of the say-aloud table that ends at the `^say-sNNN` anchor: [{ ru, en }]. */
function sayRows(body) {
  const lines = String(body || "").split("\n");
  const at = lines.findIndex((l) => /\^say-s\d+[a-z]?\b/i.test(l));
  if (at === -1) return [];
  const raw = [];
  if (lines[at].trim().startsWith("|")) raw.push(lines[at].replace(/\s*\^say-s\d+[a-z]?\s*$/i, ""));
  for (let i = at - 1; i >= 0 && lines[i].trim().startsWith("|"); i -= 1) raw.unshift(lines[i]);
  const rows = raw
    .map((r) =>
      r
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim())
    )
    .filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c)));
  return rows.slice(1).map((cells) => ({ ru: cells[0] || "", en: cells[1] || "" }));
}

/** Text with dates, years, story / task ids and wiki links taken out. */
function stripNonMeasures(text) {
  const months = `(?<![а-яё])(?:${MONTH_STEMS})[а-яё]*`;
  return String(text || "")
    .replace(/\[\[[^\]]*\]\]/g, " ")
    .replace(/\b(?:S\d+[a-z]?|BL-\d+)\b/g, " ")
    .replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(new RegExp(`\\b\\d{1,2}\\s+${months}(?:\\s+\\d{4})?`, "gi"), " ")
    .replace(new RegExp(`${months}\\s+\\d{4}`, "gi"), " ")
    .replace(/\b(?:19|20)\d{2}\s*(?:год[а-яё]*|г\.)/gi, " ");
}

/** Numbers that measure something: dates and ids do not. "1 500" / "1,500" → "1500". */
function measureNumbers(text) {
  const cleaned = stripNonMeasures(text).replace(/(\d)[\s,](?=\d{3}\b)/g, "$1");
  return [...new Set((cleaned.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(",", ".")))];
}

/** A result is measurable when it names a number (not a date) or a multiple. */
function isMeasurable(text) {
  return measureNumbers(text).length > 0 || MULTIPLIER_RE.test(String(text || ""));
}

function countWords(text) {
  return String(text || "")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function countSentences(text) {
  return String(text || "")
    .split(/[.!?…]+(?=\s|$)/)
    .filter((s) => /[\p{L}\p{N}]/u.test(s)).length;
}

function countMatches(text, re) {
  return (String(text || "").match(re) || []).length;
}

const EN_I = /\bI\b|\b(?:my|me|myself)\b/gi;
const EN_WE = /\b(?:we|our|ourselves)\b|\bus\b/gi;
const RU_I = /(?<![а-яё])(?:я|мне|меня|мной|сам)(?![а-яё])/gi;
const RU_WE = /(?<![а-яё])(?:мы|нам|нас|нами)(?![а-яё])/gi;

/**
 * STAR-shape findings for a complete card (BL-257). The card is the plan of
 * the spoken story, so its proportions stand for the story's; the table is
 * checked for what is actually said.
 */
function starShape(story, card) {
  const out = [];
  const id = story.id;
  const sentences = countSentences(card["Ситуация"]);
  if (sentences > SITUATION_MAX_SENTENCES) {
    out.push(
      finding(
        "star-situation-long",
        `${id}: «Ситуация» — ${sentences} предложения, нужно 1–2: где, какой проект, какая проблема.`,
        id
      )
    );
  }

  const words = CARD_FIELDS.map((f) => countWords(card[f]));
  const total = words.reduce((a, b) => a + b, 0);
  const share = total ? words[2] / total : 0;
  if (share < ACTION_MIN_SHARE) {
    out.push(
      finding(
        "star-action-thin",
        `${id}: «Действие» — ${Math.round(share * 100)}% карточки, нужно около половины: конкретные шаги, что кандидат сделал сам.`,
        id
      )
    );
  }

  const rows = sayRows(story.body);
  const spoken = rows.map((r) => `${r.ru} ${r.en}`).join(" ");
  const resultNums = measureNumbers(card["Результат"]);
  if (!isMeasurable(card["Результат"])) {
    out.push(
      finding(
        "star-result-unmeasured",
        `${id}: в «Результате» нет измеримого эффекта — цифры (проценты, деньги, сэкономленное время, количество); даты не в счёт. Цифру даёт кандидат: спроси его. Цифры нет — «Тип: подход, не STAR».`,
        id
      )
    );
  } else if (rows.length > 0 && resultNums.length > 0) {
    const said = new Set(measureNumbers(spoken));
    if (!resultNums.some((n) => said.has(n))) {
      out.push(
        finding(
          "star-result-unspoken",
          `${id}: цифра результата (${resultNums.join(", ")}) не звучит в таблице реплик — история кончается без результата.`,
          id
        )
      );
    }
  }

  if (resultIsMissing(card[LESSON_FIELD])) {
    out.push(
      finding(
        "star-no-lesson",
        `${id}: нет строки «**Вывод:**» — чему кандидата научил этот опыт. Вывод его, не Claude: спроси.`,
        id
      )
    );
  }

  if (rows.length > 0 && rows.length < SAY_MIN_ROWS) {
    out.push(
      finding(
        "star-too-short",
        `${id}: в таблице реплик ${rows.length} строки — на ситуацию, действие и результат места нет (нужно от ${SAY_MIN_ROWS}).`,
        id
      )
    );
  }
  const en = rows.map((r) => r.en).join(" ");
  const enWords = countWords(en);
  if (enWords > SAY_MAX_WORDS) {
    out.push(
      finding(
        "star-too-long",
        `${id}: английский текст истории — ${enWords} слов, дольше двух минут вслух (предел ${SAY_MAX_WORDS}).`,
        id
      )
    );
  }
  const ru = `${rows.map((r) => r.ru).join(" ")} ${card["Действие"]}`;
  const enI = countMatches(en, EN_I);
  const enWe = countMatches(en, EN_WE);
  const ruI = countMatches(ru, RU_I);
  const ruWe = countMatches(ru, RU_WE);
  if (enWe > enI || ruWe > ruI) {
    out.push(
      finding(
        "star-we",
        `${id}: «мы» звучит чаще, чем «я» (EN we/our ${enWe} против I/my ${enI}; RU мы/нас ${ruWe} против я/мне ${ruI}). Действие — от первого лица: что сделал сам.`,
        id
      )
    );
  }
  return out;
}

/**
 * Findings for one story block. `requireCard` judges a pre-S040 story too:
 * a konspekt's «Истории» block takes only stories with a card.
 */
function auditStory(story, { requireCard = false } = {}) {
  const out = [];
  const num = storyNum(story.id);
  const card = parseCard(story.body);
  const hasAnyField = Object.keys(card).length > 0;
  const approach = isApproach(story.body);
  const anchor = story.body.search(/\^say-s\d+/);

  if (approach) {
    const marker = story.body.search(APPROACH_MARKER);
    if (anchor !== -1 && marker > anchor) {
      out.push(
        finding(
          "card-after-anchor",
          `${story.id}: пометка «подход, не STAR» стоит под таблицей реплик. Карточка и пометка идут над say-aloud таблицей.`,
          story.id
        )
      );
    }
    return out;
  }

  if (!hasAnyField) {
    if (requireCard || num >= CARD_REQUIRED_FROM) {
      out.push(
        finding(
          "no-card",
          `${story.id}: нет карточки STAR (Ситуация / Задача / Действие / Результат) и нет пометки «Тип: подход, не STAR». История без карточки — описание «как устроено», не история.`,
          story.id
        )
      );
    }
    return out;
  }

  const missing = CARD_FIELDS.filter((f) => !card[f]);
  if (missing.length > 0) {
    out.push(
      finding(
        "card-incomplete",
        `${story.id}: в карточке не хватает полей: ${missing.join(", ")}.`,
        story.id
      )
    );
  } else if (resultIsMissing(card["Результат"])) {
    out.push(
      finding(
        "no-result",
        `${story.id}: у «Результата» нет цифры. Либо кандидат называет результат, либо история помечается «Тип: подход, не STAR» и уходит только в «если спросит».`,
        story.id
      )
    );
  } else {
    out.push(...starShape(story, card));
  }

  const firstField = story.body.search(/\*\*(Ситуация|Задача|Действие|Результат):\*\*/);
  if (anchor !== -1 && firstField > anchor) {
    out.push(
      finding(
        "card-after-anchor",
        `${story.id}: карточка стоит под таблицей реплик, а должна быть над ней.`,
        story.id
      )
    );
  }
  return out;
}

/** IDs (lower-case) of stories marked «подход, не STAR». */
function approachStoryIds(text) {
  return parseStories(text)
    .filter((s) => isApproach(s.body))
    .map((s) => s.id.toLowerCase());
}

// --- «Последние роли» ------------------------------------------------------

/** Text of the roles block: from its heading to the `^say-roles` anchor. */
function extractRolesBlock(text) {
  const lines = String(text || "").split("\n");
  const anchorIdx = lines.findIndex((l) => l.trim().endsWith(ROLES_ANCHOR));
  if (anchorIdx === -1) return "";
  let start = anchorIdx;
  while (start > 0 && !/^#{2,4}\s/.test(lines[start])) start -= 1;
  return lines.slice(start, anchorIdx + 1).join("\n");
}

/**
 * Roles of a block: each `**Name**` line opens a role; its table rows (outside
 * `>` "если спросит" quotes) are the role's lines.
 */
function parseRoles(blockText) {
  const roles = [];
  let current = null;
  let seenHeader = false;
  for (const raw of String(blockText || "").split("\n")) {
    const line = raw.trim();
    const name = /^\*\*([^*]+)\*\*\s*$/.exec(line);
    if (name && !/^Если/i.test(name[1].trim())) {
      current = { name: name[1].trim(), rows: [] };
      roles.push(current);
      seenHeader = false;
      continue;
    }
    if (!current || line.startsWith(">") || !line.startsWith("|")) continue;
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (!seenHeader) {
      seenHeader = true;
      continue;
    }
    current.rows.push(cells);
  }
  return roles;
}

/** Findings for a roles block (text from heading to anchor, or an inline section). */
function auditRoles(blockText, label = "Последние роли") {
  const roles = parseRoles(blockText);
  const out = [];
  if (roles.length < ROLES_REQUIRED) {
    out.push(
      finding(
        "roles-count",
        `${label}: ролей ${roles.length}, нужно ${ROLES_REQUIRED}. Выпавшая роль — не молчаливый пропуск: нет факта — ⚠️ и вопрос кандидату.`
      )
    );
  }
  for (const role of roles) {
    const filled = role.rows.filter((r) => r.length >= 2 && r[0] !== "" && r[1] !== "");
    if (filled.length < ROLE_ROWS_REQUIRED) {
      out.push(
        finding(
          "roles-rows",
          `${label}: у роли «${role.name}» ${filled.length} заполненных строк из ${ROLE_ROWS_REQUIRED} (кому подчинялся, почему ушёл, оценка 1–10; RU и EN в каждой).`
        )
      );
      continue;
    }
    const joined = filled.map((r) => r.join(" ")).join(" ");
    if (!/\d+(?:\.\d+)?\s*(?:из|of|out of|\/)\s*10/i.test(joined)) {
      out.push(
        finding(
          "roles-score",
          `${label}: у роли «${role.name}» нет оценки «N из 10» / «N out of 10».`
        )
      );
    }
    if (/⚠️/.test(joined)) {
      out.push(
        finding(
          "roles-gap",
          `${label}: у роли «${role.name}» остался ⚠️ — факт не получен у кандидата.`
        )
      );
    }
  }
  return out;
}

/** Findings for the whole storybank text. */
function auditStorybank(text) {
  const findings = [];
  for (const story of parseStories(text)) findings.push(...auditStory(story));
  const block = extractRolesBlock(text);
  if (block) findings.push(...auditRoles(block, "storybank ^say-roles"));
  return findings;
}

/** Ids of stories whose block text differs between two versions of the file. */
function changedStoryIds(beforeText, afterText) {
  const before = new Map(parseStories(beforeText).map((s) => [s.id, s.body]));
  return parseStories(afterText)
    .filter((s) => before.get(s.id) !== s.body)
    .map((s) => s.id);
}

/** Audit only what a write changes (used by the write hook). */
function auditChange(beforeText, afterText) {
  const changed = new Set(changedStoryIds(beforeText, afterText));
  const before = new Map(parseStories(beforeText).map((s) => [s.id, s]));
  const findings = [];
  for (const story of parseStories(afterText)) {
    if (!changed.has(story.id)) continue;
    const found = auditStory(story);
    const prev = before.get(story.id);
    // A defect the story already had is not blocked for an unrelated edit (a
    // typo, a ⚠️ line, a fact appended after the table: a new candidate fact
    // must land at once, rule 6). The write that adds a new story, or touches
    // its card or its say-aloud table, is judged in full.
    const hadBefore = new Set(prev ? auditStory(prev).map((f) => f.code) : []);
    const coreTouched =
      !prev ||
      JSON.stringify(parseCard(prev.body)) !== JSON.stringify(parseCard(story.body)) ||
      isApproach(prev.body) !== isApproach(story.body) ||
      JSON.stringify(sayRows(prev.body)) !== JSON.stringify(sayRows(story.body));
    for (const f of found) {
      if (!coreTouched && hadBefore.has(f.code)) continue;
      findings.push(f);
    }
  }
  const beforeRoles = extractRolesBlock(beforeText);
  const afterRoles = extractRolesBlock(afterText);
  if (beforeRoles && !afterRoles) {
    findings.push(
      finding(
        "roles-removed",
        "^say-roles: блок «Последние роли» удалён. Он меняется только по слову кандидата, правкой, не удалением."
      )
    );
  } else if (afterRoles && afterRoles !== beforeRoles) {
    findings.push(...auditRoles(afterRoles, "^say-roles"));
  }
  return findings;
}

function formatReport(findings, label = "storybank") {
  if (findings.length === 0) return `[storybank-audit] ${label}: чисто, находок нет.`;
  const lines = [`[storybank-audit] ${label}: ${findings.length} находок.`, ""];
  for (const f of findings) lines.push(`- (${f.code}) ${f.message}`);
  return lines.join("\n");
}

module.exports = {
  CARD_REQUIRED_FROM,
  CARD_FIELDS,
  LESSON_FIELD,
  SAY_MAX_WORDS,
  ROLES_ANCHOR,
  parseStories,
  parseCard,
  isApproach,
  resultIsMissing,
  sayRows,
  measureNumbers,
  isMeasurable,
  starShape,
  auditStory,
  approachStoryIds,
  extractRolesBlock,
  parseRoles,
  auditRoles,
  auditStorybank,
  changedStoryIds,
  auditChange,
  formatReport,
};

if (require.main === module) {
  const fs = require("fs");
  const path = require("path");
  const arg = process.argv[2];
  if (!arg) {
    process.stderr.write("usage: node storybank_audit.js <coaching_state.md>\n");
    process.exit(2);
  }
  const file = path.resolve(arg);
  if (!fs.existsSync(file)) {
    process.stderr.write(`not found: ${file}\n`);
    process.exit(2);
  }
  const findings = auditStorybank(fs.readFileSync(file, "utf8"));
  process.stdout.write(`${formatReport(findings, path.basename(file))}\n`);
  process.exit(findings.length === 0 ? 0 : 1);
}
