const test = require("node:test");
const assert = require("node:assert/strict");
const { orderByTrackPriority, buildIsLast } = require("./track_priority.js");

const RULES = {
  prepare_priority: { last_tracks: ["bridge"] },
  role_targets: {
    tracks: [
      { id: "lab", patterns: [{ pattern: "lab assistant" }, { pattern: "receptionist" }] },
      { id: "bridge", patterns: [{ pattern: "barista" }, { pattern: "spa receptionist" }] },
    ],
  },
};

test("orderByTrackPriority: bridge-only titles go last, order kept inside groups", () => {
  const rows = [
    { title: "Barista" },
    { title: "Lab Assistant I" },
    { title: "Shift Barista" },
    { title: "Patient Receptionist" },
  ];
  assert.deepEqual(
    orderByTrackPriority(rows, RULES).map((r) => r.title),
    ["Lab Assistant I", "Patient Receptionist", "Barista", "Shift Barista"]
  );
});

test("buildIsLast: a title that also matches a main track stays in front", () => {
  const isLast = buildIsLast(RULES);
  assert.equal(isLast("Spa Receptionist"), false);
  assert.equal(isLast("Barista"), true);
});

test("orderByTrackPriority: no prepare_priority block → order unchanged", () => {
  const rows = [{ title: "Barista" }, { title: "Lab Assistant" }];
  assert.deepEqual(orderByTrackPriority(rows, { role_targets: RULES.role_targets }), rows);
  assert.deepEqual(orderByTrackPriority(rows, null), rows);
});
