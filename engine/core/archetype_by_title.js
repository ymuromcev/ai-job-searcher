// Deterministic archetype pick by job title (BL-255).
//
// A resume version in resume_versions.json may declare
//   "title_patterns": { "include": ["program manager", ...], "exclude": ["technical program", ...] }
// When a job title contains any include pattern and no exclude pattern
// (case-insensitive substring), that version wins over whatever the LLM
// row worker picked. Used only on the archetype path — tailored resumes
// (Strong rows) are left alone.
//
// Pure: returns the matching version key or null. When several versions
// match, the first one in file order wins.

function normalize(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function list(v) {
  return Array.isArray(v) ? v.map(normalize).filter(Boolean) : [];
}

function pickArchetypeByTitle(title, versions) {
  const t = normalize(title);
  if (!t || !versions || typeof versions !== "object") return null;
  for (const [key, ver] of Object.entries(versions)) {
    const tp = ver && ver.title_patterns;
    if (!tp || typeof tp !== "object") continue;
    const include = list(tp.include);
    if (!include.length) continue;
    if (!include.some((p) => t.includes(p))) continue;
    if (list(tp.exclude).some((p) => t.includes(p))) continue;
    return key;
  }
  return null;
}

module.exports = { pickArchetypeByTitle };
