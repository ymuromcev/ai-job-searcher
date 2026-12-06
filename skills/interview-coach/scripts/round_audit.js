// round_audit.js — detectors for interview-coach round files.
//
// Pure functions over file text. No filesystem access below the CLI section,
// so every detector is testable from a string fixture.
//
// A "round file" is profiles/<id>/interview-coach-state/rounds/<date>_<company>_<kind>.md
// A "cheat sheet" is the sibling file <same-base>_ШПАРГАЛКА.md
//
// Usage:
//   node round_audit.js <round-file> [cheat-sheet-file]
//   node round_audit.js <rounds-dir>
//
// Exit 0 = clean, 1 = findings, 2 = usage error.

const storybank = require("./storybank_audit.js");

const FREEZE_HOURS = 4;

// Markers are structural (headings and table column names), never prose, so a
// template that merely *mentions* a forbidden section does not trip a detector.
const FORBIDDEN_MARKERS = {
  // An exam round may not carry selling material: a company blurb, a fit map,
  // or a positioning / self-intro block. Both konspekt formats are listed —
  // the pre-2026-08-04 lettered schema and the story-centric skeleton that
  // replaced it (references/konspekt-skeleton.md) — because round files
  // written under either one are still on disk.
  exam: [
    "Компания за 60 секунд",
    "Карта соответствия",
    "Твоё позиционирование",
    "## 📖 Справка по компании",
    "## 🗣️ Вводные вопросы",
  ],
  // BL-253: no follow-on block on a recruiter screen (candidate, 2026-12-06).
  screening: ["## Программа", "Источник (раздел)", "**Дочитываешь сразу:**"],
  manager: ["## Программа", "Источник (раздел)"],
};

const DONE_STATUS = "отработан вслух";
const EMPTY_CELLS = ["", "—", "-", "–", "н/д", "tbd"];

const CASE_SECTION = "## Кейсы";

// A case apex is a decision someone owns. If the apex names the machinery
// instead, it is a *step* masquerading as a case ("посчитать стандартную
// ошибку" is not a case; "эксперимент закончился, что говорим команде" is).
// Deliberately narrow: only terms that are unambiguously apparatus.
const MACHINERY_MARKERS = [
  "p-value",
  "p‑value",
  "стандартную ошибку",
  "стандартной ошибки",
  "дисперси",
  "доверительн",
  "нормальност",
  "t-критери",
  "z-критери",
  "хи-квадрат",
];

function isEmptyCell(cell) {
  return EMPTY_CELLS.includes(
    String(cell || "")
      .trim()
      .toLowerCase()
  );
}

/** Parse the leading `---` frontmatter block. Returns {} when absent. */
function parseFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---/.exec(text || "");
  if (!match) return {};
  const out = {};
  let listKey = null;
  for (const raw of match[1].split("\n")) {
    const line = raw.replace(/\s+#.*$/, "");
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      out[listKey].push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value.trim() === "") {
      listKey = key;
      out[key] = [];
    } else {
      listKey = null;
      out[key] = unquote(value);
    }
  }
  return out;
}

function unquote(value) {
  return String(value)
    .trim()
    .replace(/^["'](.*)["']$/, "$1")
    .trim();
}

/**
 * Parse the first markdown table that appears after `heading`.
 * Returns an array of cell arrays, separator and header rows dropped.
 */
function parseTableAfter(text, heading) {
  const lines = String(text || "").split("\n");
  const start = lines.findIndex((l) => l.trim().startsWith(heading));
  if (start === -1) return [];
  const rows = [];
  let seenHeader = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line.startsWith("#")) break;
    if (!line.startsWith("|")) {
      if (rows.length || seenHeader) continue;
      continue;
    }
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (!seenHeader) {
      seenHeader = true;
      continue;
    }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === "")) continue;
    rows.push(cells);
  }
  return rows;
}

/** Curriculum rows: [#, тема, источник, прогонный кейс, статус]. */
function parseCurriculum(roundText) {
  return parseTableAfter(roundText, "## Программа")
    .map((cells) => ({
      num: cells[0] || "",
      topic: cells[1] || "",
      source: cells[2] || "",
      dataset: cells[3] || "",
      status: (cells[4] || "").toLowerCase(),
    }))
    .filter((row) => row.topic !== "" || row.num !== "");
}

/** Debt rows: [id, дата, долг, почему, закрыт]. */
function parseDebts(roundText) {
  return parseTableAfter(roundText, "## Долги")
    .map((cells) => ({
      id: (cells[0] || "").trim(),
      date: cells[1] || "",
      debt: cells[2] || "",
      why: cells[3] || "",
      closed: cells[4] || "",
    }))
    .filter((row) => row.id !== "" || row.debt !== "");
}

/** Text between an H2 heading and the next H2. `###` stays inside. */
function extractSection(text, heading) {
  const lines = String(text || "").split("\n");
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start === -1) return "";
  const out = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

/** Topic references inside a node: `[тема 4]`, `[тема 2, 5]`. */
function topicRefs(text) {
  const out = [];
  const re = /\[\s*тем[аы]\s+([\d,\s]+)\]/gi;
  let m;
  while ((m = re.exec(String(text || "")))) {
    for (const part of m[1].split(",")) {
      const n = part.trim();
      if (n) out.push(n);
    }
  }
  return out;
}

/** Case references inside a node: `[K1]` — a node already closed lower down. */
function caseRefs(text) {
  const out = [];
  const re = /\[\s*(K\d+)\s*\]/gi;
  let m;
  while ((m = re.exec(String(text || "")))) out.push(m[1].toUpperCase());
  return out;
}

/**
 * Parse the `## Кейсы` section: one `### <id> · <уровень> — <вершина>` per
 * pyramid, then the unroll as nested bullets. A bullet counts as a teaching
 * node only when it states an answer (`→`); a bare question is scaffolding.
 */
function parseCases(roundText) {
  const section = extractSection(roundText, CASE_SECTION);
  if (!section.trim()) return [];
  const cases = [];
  let current = null;
  for (const raw of section.split("\n")) {
    const head = /^###\s+(\S+)\s*·\s*([^—–-]+?)\s*[—–-]\s*(.*)$/.exec(raw.trim());
    if (head) {
      current = {
        id: head[1].trim(),
        level: head[2].trim().toLowerCase(),
        apex: head[3].trim(),
        nodes: [],
      };
      cases.push(current);
      continue;
    }
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(raw);
    if (!bullet || !current) continue;
    const text = bullet[2].trim();
    current.nodes.push({
      depth: Math.floor(bullet[1].length / 2),
      text,
      isAnswer: text.includes("→"),
      topics: topicRefs(text),
      cases: caseRefs(text),
      synthesis: /мой синтез/i.test(text),
    });
  }
  return cases;
}

/** Cheat-sheet sections split on `## ` headings. */
function parseCheatsheetSections(cheatsheetText) {
  const parts = String(cheatsheetText || "").split(/^## /m);
  return parts
    .slice(1)
    .map((chunk) => {
      const nl = chunk.indexOf("\n");
      const heading = (nl === -1 ? chunk : chunk.slice(0, nl)).trim();
      const body = nl === -1 ? "" : chunk.slice(nl + 1);
      const num = /^(\d+)\./.exec(heading);
      return { heading, body, topicNum: num ? num[1] : null };
    })
    .filter((s) => s.heading !== "");
}

function finding(code, message) {
  return { code, message };
}

// --- detectors -------------------------------------------------------------

/** 1. A taught-able topic with no pinned source. */
function detectMissingSource(roundText) {
  return parseCurriculum(roundText)
    .filter((row) => row.topic !== "" && isEmptyCell(row.source))
    .map((row) =>
      finding(
        "missing-source",
        `строка ${row.num || "?"} «${row.topic}» — пустая ячейка «Источник». Тема не подкреплена: приколоти раздел учебника или напиши «мой синтез».`
      )
    );
}

/** 2. Readiness claimed while rows are unfinished. */
function detectUnstartedWhenReady(roundText) {
  const fm = parseFrontmatter(roundText);
  if (String(fm.status || "").trim() !== "ready") return [];
  return parseCurriculum(roundText)
    .filter((row) => row.topic !== "" && row.status !== DONE_STATUS)
    .map((row) =>
      finding(
        "unstarted-when-ready",
        `status: ready, но строка ${row.num || "?"} «${row.topic}» в статусе «${row.status || "пусто"}». Готовность — дробь по таблице, не оценка на глаз.`
      )
    );
}

/** 3. Debts still open. */
function detectOpenDebts(roundText) {
  return parseDebts(roundText)
    .filter((row) => row.debt !== "" && isEmptyCell(row.closed))
    .map((row) =>
      finding(
        "open-debt",
        `долг ${row.id || "?"} «${row.debt}» не закрыт (дата + «проговорено вслух»).`
      )
    );
}

/** 4. A gap in debt ids means a row was deleted. */
function detectDebtIdGap(roundText) {
  const ids = parseDebts(roundText)
    .map((row) => /^D(\d+)$/i.exec(row.id))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  if (ids.length === 0) return [];
  const max = Math.max(...ids);
  const present = new Set(ids);
  const missing = [];
  for (let i = 1; i <= max; i += 1) if (!present.has(i)) missing.push(`D${i}`);
  if (missing.length === 0) return [];
  return [
    finding(
      "debt-id-gap",
      `пропуск в нумерации долгов: ${missing.join(", ")}. Строку долга удалять нельзя — ей проставляется «Закрыт».`
    ),
  ];
}

/** 5. A formula the candidate cannot re-derive. */
function detectFormulaWithoutDerivation(cheatsheetText) {
  const out = [];
  String(cheatsheetText || "")
    .split("\n")
    .forEach((line, idx) => {
      if (!/^\s*[-*]\s*Формула:/.test(line)) return;
      if (line.includes("Вытекает из:")) return;
      out.push(
        finding(
          "formula-without-derivation",
          `шпаргалка, строка ${idx + 1}: «Формула:» без «Вытекает из:».`
        )
      );
    });
  return out;
}

/** 6. A cheat-sheet entry with no ready spoken line. */
function detectSpokenLineMissing(cheatsheetText) {
  return parseCheatsheetSections(cheatsheetText)
    .filter((s) => /Определение:/.test(s.body) && !/Если спросят:/.test(s.body))
    .map((s) =>
      finding("spoken-line-missing", `шпаргалка «${s.heading}» — нет строки «🗣️ Если спросят:».`)
    );
}

/**
 * 7. A curriculum topic with no cheat-sheet entry (tied by leading number).
 *
 * A `служебное` row is exempt, same as in detector 10: a topic with no
 * standalone applied meaning gets taught inside its parent's descent and has
 * no standalone sheet entry either. Demanding one would just produce a fake.
 */
function detectTopicNotInCheatsheet(roundText, cheatsheetText) {
  const covered = new Set(
    parseCheatsheetSections(cheatsheetText)
      .map((s) => s.topicNum)
      .filter(Boolean)
  );
  return parseCurriculum(roundText)
    .filter(
      (row) =>
        row.topic !== "" &&
        row.num !== "" &&
        !/служебн/i.test(row.topic) &&
        !covered.has(String(row.num).trim())
    )
    .map((row) =>
      finding(
        "topic-not-in-cheatsheet",
        `строка ${row.num} «${row.topic}» не покрыта ни одной записью шпаргалки (нужен раздел «## ${row.num}.N …»).`
      )
    );
}

/** 8. A section that this kind of round is not allowed to contain. */
function detectForbiddenSection(roundText) {
  const fm = parseFrontmatter(roundText);
  const kind = String(fm.kind || "").trim();
  const markers = FORBIDDEN_MARKERS[kind];
  if (!markers) return [];
  return markers
    .filter((marker) => roundText.includes(marker))
    .map((marker) =>
      finding("forbidden-section", `kind: ${kind} — секция «${marker}» запрещена в этом флоу.`)
    );
}

/** 9. The file was written inside the freeze window. */
function detectWriteAfterFreeze(roundText, mtimeMs) {
  const fm = parseFrontmatter(roundText);
  const when = Date.parse(fm.datetime || "");
  if (Number.isNaN(when) || !mtimeMs) return [];
  const freezeStart = when - FREEZE_HOURS * 3600 * 1000;
  if (mtimeMs <= freezeStart) return [];
  return [
    finding(
      "write-after-freeze",
      `файл изменён внутри стоп-линии T−${FREEZE_HOURS}h (звонок ${fm.datetime}). Новый материал так близко к звонку не учится.`
    ),
  ];
}

/**
 * 10. A curriculum topic that no case reaches.
 *
 * This is the check that keeps a case-driven *order* from silently becoming a
 * case-driven *scope*. Coverage is counted across every level at once — a
 * topic whose applied meaning only exists at the big apex (multiple
 * comparisons, peeking) is covered by being referenced there, and must not be
 * given a fake small case to satisfy a per-level count.
 *
 * Two allowed fixes, both visible in the file: extend a case with another
 * decision, or mark the row `служебное` (taught inside another topic's
 * descent). Dropping the row is never one of them.
 */
function detectTopicNotInAnyCase(roundText) {
  const cases = parseCases(roundText);
  const rows = parseCurriculum(roundText).filter((row) => row.topic !== "" && row.num !== "");
  if (rows.length === 0) return [];
  if (cases.length === 0) {
    // Mid-prep the curriculum legitimately exists before the cases do; only a
    // readiness claim makes their absence a finding.
    const fm = parseFrontmatter(roundText);
    if (String(fm.status || "").trim() !== "ready") return [];
    return [
      finding(
        "no-cases",
        `status: ready, но секции «${CASE_SECTION}» нет. Программа без кейсов — это обучение снизу вверх, ровно то, что не применяется под нагрузкой.`
      ),
    ];
  }
  const covered = new Set();
  for (const c of cases) for (const n of c.nodes) for (const t of n.topics) covered.add(t);
  return rows
    .filter((row) => !/служебн/i.test(row.topic) && !covered.has(String(row.num).trim()))
    .map((row) =>
      finding(
        "topic-not-in-any-case",
        `строка ${row.num} «${row.topic}» не появилась ни в одном кейсе. Либо расширь кейс ещё одним решением, либо помечай тему «служебное» с указанием родителя. Выкинуть нельзя.`
      )
    );
}

/** 11. A node that teaches something no curriculum row backs. */
function detectCaseNodeWithoutSource(roundText) {
  const out = [];
  for (const c of parseCases(roundText)) {
    for (const n of c.nodes) {
      if (!n.isAnswer) continue;
      if (n.topics.length || n.cases.length || n.synthesis) continue;
      out.push(
        finding(
          "case-node-without-source",
          `кейс ${c.id}: узел «${n.text}» без ссылки на тему и без пометки «мой синтез» — примитив приплетён не из источника.`
        )
      );
    }
  }
  return out;
}

/** 12. An apex that names the apparatus is a step, not a case. */
function detectApexNamesMachinery(roundText) {
  return parseCases(roundText)
    .filter((c) => {
      const apex = c.apex.toLowerCase();
      return MACHINERY_MARKERS.some((marker) => apex.includes(marker));
    })
    .map((c) =>
      finding(
        "apex-names-machinery",
        `кейс ${c.id}: вершина «${c.apex}» называет инструмент, а не решение. Кейс заканчивается решением, у которого есть владелец и цена ошибки, и формулируется без упоминания статистики.`
      )
    );
}

/**
 * 13. A cheat-sheet entry with a definition but no situational trigger.
 *
 * The sheet has to be indexable the way the interview queries it — by
 * situation. A definition with no trigger is the "knowledge from the other
 * side" this flow exists to prevent, committed to paper.
 */
function detectTriggerMissing(cheatsheetText) {
  return parseCheatsheetSections(cheatsheetText)
    .filter((s) => /Определение:/.test(s.body) && !/Триггер:/.test(s.body))
    .map((s) =>
      finding(
        "trigger-missing",
        `шпаргалка «${s.heading}» — нет строки «Триггер:» (ситуация, в которой за этим тянешься). Определение без ситуации не находится под нагрузкой.`
      )
    );
}

// --- konspekt detectors (BL-249, BL-250) -------------------------------------

const STORIES_HEADING = "## 🗣️ Истории";
const ROLES_HEADING_RE = /^#{2,4}\s.*Последние роли.*$/m;
const ROLES_TRANSCLUSION_RE = /!\[\[coaching_state#\^say-roles\]\]/;

/** A konspekt (as opposed to a round-state file) has the spoken sections. */
function isKonspekt(text) {
  return String(text || "").includes(STORIES_HEADING) || /^## 🗣️ Вводные вопросы/m.test(text);
}

/** Text of the «Истории» block: up to the next H2. */
function storiesSection(text) {
  return extractSection(text, STORIES_HEADING);
}

/** Text from a roles heading to the next heading of the same or higher level. */
function rolesSection(text) {
  const m = ROLES_HEADING_RE.exec(String(text || ""));
  if (!m) return null;
  const level = /^(#+)/.exec(m[0])[1].length;
  const rest = String(text)
    .slice(m.index + m[0].length)
    .split("\n");
  const out = [];
  for (const line of rest) {
    const h = /^(#+)\s/.exec(line);
    if (h && h[1].length <= level) break;
    if (/^---\s*$/.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

/** 14. A story marked «подход, не STAR» sitting in the «Истории» block. */
function detectApproachInStories(roundText, storybankText = "") {
  if (!isKonspekt(roundText) || !storybankText) return [];
  const approach = new Set(storybank.approachStoryIds(storybankText));
  if (approach.size === 0) return [];
  const out = [];
  const re = /!\[\[coaching_state#\^say-(s\d+)\]\]/i;
  const section = storiesSection(roundText);
  for (const line of section.split("\n")) {
    // A transclusion inside a `>` quote is an "if asked" block: that is where
    // an approach story belongs.
    if (line.trim().startsWith(">")) continue;
    const m = re.exec(line);
    if (m && approach.has(m[1].toLowerCase())) {
      out.push(
        finding(
          "approach-in-stories",
          `${m[1].toUpperCase()} помечена «подход, не STAR» (нет результата), но стоит в блоке «Истории». Ей место в «если спросит» как ответ про подход.`
        )
      );
    }
  }
  return out;
}

/**
 * 16. A story in the «Истории» block that is not a STAR story by its card
 * (BL-257): no card — legacy stories included — or a card that fails the
 * STAR shape. An "if asked" (`>`) transclusion is not judged; approach
 * stories are detector 14's.
 */
function detectStoryNotStar(roundText, storybankText = "") {
  if (!isKonspekt(roundText) || !storybankText) return [];
  const bank = new Map(storybank.parseStories(storybankText).map((s) => [s.id.toLowerCase(), s]));
  const re = /!\[\[coaching_state#\^say-(s\d+[a-z]?)\]\]/i;
  const seen = new Set();
  const out = [];
  for (const line of storiesSection(roundText).split("\n")) {
    if (line.trim().startsWith(">")) continue;
    const m = re.exec(line);
    if (!m) continue;
    const id = m[1].toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const story = bank.get(id);
    if (!story || storybank.isApproach(story.body)) continue;
    const problems = storybank.auditStory(story, { requireCard: true });
    if (problems.length === 0) continue;
    out.push(
      finding(
        "story-not-star",
        `${m[1].toUpperCase()} в блоке «Истории» — не STAR-история: ${problems
          .map((p) => p.code)
          .join(
            ", "
          )}. Довести в storybank (недостающие факты — вопросом кандидату) или перенести в «если спросит».`
      )
    );
  }
  return out;
}

/**
 * 15. A recruiter screen without the three last roles, or with them
 * re-assembled instead of transcluded from the storybank block.
 * manager / panel / exam konspekts do not need the section.
 */
function detectRolesBlock(roundText, storybankText = "") {
  const fm = parseFrontmatter(roundText);
  if (String(fm.kind || "").trim() !== "screening" || !isKonspekt(roundText)) return [];
  const section = rolesSection(roundText);
  if (section === null) {
    return [
      finding(
        "roles-section-missing",
        "kind: screening — нет раздела «Последние роли». Рекрутёрский скрин всегда проверяет три последних места: кому подчинялся, почему ушёл, оценка 1–10. Вставь блок `![[coaching_state#^say-roles]]`."
      ),
    ];
  }
  const out = [];
  if (!ROLES_TRANSCLUSION_RE.test(section)) {
    out.push(
      finding(
        "roles-not-transcluded",
        "«Последние роли» собраны в конспекте заново. Блок живёт в storybank и вставляется как есть: `![[coaching_state#^say-roles]]`, без пересборки."
      )
    );
    out.push(...storybank.auditRoles(section, "«Последние роли» в конспекте"));
    return out;
  }
  if (storybankText) {
    const block = storybank.extractRolesBlock(storybankText);
    if (!block) {
      out.push(
        finding(
          "roles-block-missing",
          "в storybank нет блока `^say-roles`: трансклюзия в конспекте ведёт в пустоту."
        )
      );
    } else {
      out.push(...storybank.auditRoles(block, "storybank ^say-roles"));
    }
  }
  return out;
}

/** Run every detector. `cheatsheetText` and `mtimeMs` are optional. */
function auditRound({ roundText, cheatsheetText = "", mtimeMs = 0, storybankText = "" }) {
  return [
    ...detectMissingSource(roundText),
    ...detectUnstartedWhenReady(roundText),
    ...detectOpenDebts(roundText),
    ...detectDebtIdGap(roundText),
    ...detectFormulaWithoutDerivation(cheatsheetText),
    ...detectSpokenLineMissing(cheatsheetText),
    ...detectTopicNotInCheatsheet(roundText, cheatsheetText),
    ...detectForbiddenSection(roundText),
    ...detectWriteAfterFreeze(roundText, mtimeMs),
    ...detectTopicNotInAnyCase(roundText),
    ...detectCaseNodeWithoutSource(roundText),
    ...detectApexNamesMachinery(roundText),
    ...detectTriggerMissing(cheatsheetText),
    ...detectApproachInStories(roundText, storybankText),
    ...detectRolesBlock(roundText, storybankText),
    ...detectStoryNotStar(roundText, storybankText),
  ];
}

/** Human-readable report. */
function formatReport(findings, label = "раунд") {
  if (findings.length === 0) return `[round-audit] ${label}: чисто, находок нет.`;
  const lines = [`[round-audit] ${label}: ${findings.length} находок.`, ""];
  for (const f of findings) lines.push(`- (${f.code}) ${f.message}`);
  lines.push(
    "",
    "Готовность объявляет кандидат. Пока список не пуст — слова «готов» и «100%» не произносим."
  );
  return lines.join("\n");
}

module.exports = {
  FREEZE_HOURS,
  CASE_SECTION,
  parseFrontmatter,
  parseTableAfter,
  parseCurriculum,
  parseDebts,
  parseCheatsheetSections,
  extractSection,
  topicRefs,
  caseRefs,
  parseCases,
  detectMissingSource,
  detectUnstartedWhenReady,
  detectOpenDebts,
  detectDebtIdGap,
  detectFormulaWithoutDerivation,
  detectSpokenLineMissing,
  detectTopicNotInCheatsheet,
  detectForbiddenSection,
  detectWriteAfterFreeze,
  detectTopicNotInAnyCase,
  detectCaseNodeWithoutSource,
  detectApexNamesMachinery,
  detectTriggerMissing,
  detectApproachInStories,
  detectRolesBlock,
  detectStoryNotStar,
  auditRound,
  formatReport,
};

// --- CLI -------------------------------------------------------------------

if (require.main === module) {
  const fs = require("fs");
  const path = require("path");

  const args = process.argv.slice(2);
  if (args.length === 0) {
    process.stderr.write("usage: node round_audit.js <round-file|rounds-dir> [cheat-sheet-file]\n");
    process.exit(2);
  }

  const target = path.resolve(args[0]);
  if (!fs.existsSync(target)) {
    process.stderr.write(`not found: ${target}\n`);
    process.exit(2);
  }

  const roundFiles = fs.statSync(target).isDirectory()
    ? fs
        .readdirSync(target)
        .filter((f) => /_(exam|manager|screening)\.md$/.test(f) || /-screen\.md$/.test(f))
        .map((f) => path.join(target, f))
    : [target];

  if (roundFiles.length === 0) {
    process.stdout.write(`[round-audit] в ${target} нет файлов раунда.\n`);
    process.exit(0);
  }

  let total = 0;
  for (const file of roundFiles) {
    const roundText = fs.readFileSync(file, "utf8");
    const explicit = args[1] ? path.resolve(args[1]) : null;
    const sibling = file.replace(/\.md$/, "_ШПАРГАЛКА.md");
    const sheet = explicit || (fs.existsSync(sibling) ? sibling : null);
    const cheatsheetText = sheet && fs.existsSync(sheet) ? fs.readFileSync(sheet, "utf8") : "";
    const bankCandidates = [
      path.join(path.dirname(file), "coaching_state.md"),
      path.join(path.dirname(file), "..", "coaching_state.md"),
    ];
    const bankFile = bankCandidates.find((c) => fs.existsSync(c));
    const findings = auditRound({
      roundText,
      cheatsheetText,
      mtimeMs: fs.statSync(file).mtimeMs,
      storybankText: bankFile ? fs.readFileSync(bankFile, "utf8") : "",
    });
    total += findings.length;
    process.stdout.write(`${formatReport(findings, path.basename(file))}\n\n`);
  }
  process.exit(total === 0 ? 0 : 1);
}
