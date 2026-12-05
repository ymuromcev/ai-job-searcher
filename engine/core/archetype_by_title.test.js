const test = require("node:test");
const assert = require("node:assert/strict");
const { pickArchetypeByTitle } = require("./archetype_by_title");

const versions = {
  Growth: { title: "x" },
  ProgramManagement: {
    title_patterns: {
      include: ["program manager", "project manager"],
      exclude: ["technical program", "technical project"],
    },
  },
};

test("program manager title picks the program version", () => {
  assert.equal(
    pickArchetypeByTitle("Senior Program Manager, Supply Chain", versions),
    "ProgramManagement"
  );
  assert.equal(pickArchetypeByTitle("Sr. Project  Manager", versions), "ProgramManagement");
});

test("excluded and unrelated titles return null", () => {
  assert.equal(pickArchetypeByTitle("Senior Technical Program Manager", versions), null);
  assert.equal(pickArchetypeByTitle("Senior Product Manager", versions), null);
  assert.equal(pickArchetypeByTitle("", versions), null);
  assert.equal(pickArchetypeByTitle("Program Manager", null), null);
});

test("versions without title_patterns are ignored", () => {
  assert.equal(pickArchetypeByTitle("Program Manager", { A: {}, B: { title_patterns: {} } }), null);
});
