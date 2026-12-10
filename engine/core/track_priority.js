// BL-260: prepare a profile's main tracks before its second-priority ones.
//
// `filter_rules.prepare_priority = { "last_tracks": ["bridge"] }` — rows whose
// title matches a pattern of a listed role_targets track, and no pattern of
// any other track, go to the end of the prepare candidates (stable: the order
// inside each group is kept). Lilia: medical roles first, bridge jobs (food
// service, beauty retail) after them. No block → order unchanged.
//
// Pure: no I/O.

const { makeBoundaryRegex } = require("./filter_helpers.js");

function trackRegexes(track) {
  const pats = Array.isArray(track && track.patterns) ? track.patterns : [];
  return pats
    .map((p) => (p && typeof p === "object" ? p.pattern : p))
    .filter((p) => typeof p === "string" && p.trim())
    .map((p) => makeBoundaryRegex(p.trim()));
}

function buildIsLast(filterRules) {
  const cfg = filterRules && filterRules.prepare_priority;
  const last = new Set(Array.isArray(cfg && cfg.last_tracks) ? cfg.last_tracks : []);
  const tracks =
    filterRules && filterRules.role_targets && Array.isArray(filterRules.role_targets.tracks)
      ? filterRules.role_targets.tracks
      : [];
  if (!last.size || !tracks.length) return () => false;
  const lastRes = tracks.filter((t) => last.has(t.id)).flatMap(trackRegexes);
  const mainRes = tracks.filter((t) => !last.has(t.id)).flatMap(trackRegexes);
  if (!lastRes.length) return () => false;
  return (title) => {
    const t = String(title || "");
    return lastRes.some((re) => re.test(t)) && !mainRes.some((re) => re.test(t));
  };
}

function orderByTrackPriority(rows, filterRules) {
  const isLast = buildIsLast(filterRules);
  const first = [];
  const after = [];
  for (const r of rows || []) (isLast(r && r.title) ? after : first).push(r);
  return first.concat(after);
}

module.exports = { buildIsLast, orderByTrackPriority };
