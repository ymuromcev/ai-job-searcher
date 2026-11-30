const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const apps = require("./applications_tsv.js");

function tmp() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aijs-apps-")), "applications.tsv");
}

function fixtureJob(overrides = {}) {
  return {
    source: "greenhouse",
    jobId: "1",
    companyName: "Affirm",
    title: "Senior PM",
    url: "https://x/1",
    locations: ["SF"],
    team: "Product",
    postedAt: "2026-04-15",
    rawExtra: {},
    slug: "affirm",
    ...overrides,
  };
}

test("load returns empty when file missing", () => {
  const { apps: out } = apps.load("/tmp/does-not-exist-aijs-apps.tsv");
  assert.deepEqual(out, []);
});

test("appendNew adds previously-unseen jobs as 'Inbox' entries (default status, RFC 014)", () => {
  const result = apps.appendNew([], [fixtureJob(), fixtureJob({ jobId: "2", title: "Staff PM" })], {
    now: "2026-04-20T00:00:00Z",
  });
  assert.equal(result.apps.length, 2);
  assert.equal(result.fresh.length, 2);
  assert.equal(result.apps[0].key, "greenhouse:1");
  // RFC 014 (2026-05-04): TSV-only "Inbox" status for fresh-after-scan rows.
  // `prepare --phase commit decision=to_apply` later transitions these to
  // "To Apply" once URL-check / fit / CL all pass.
  assert.equal(result.apps[0].status, "Inbox");
  assert.equal(result.apps[0].notion_page_id, "");
  assert.equal(result.apps[0].createdAt, "2026-04-20T00:00:00Z");
});

test("appendNew skips duplicates by (source, jobId)", () => {
  const existing = [
    {
      key: "greenhouse:1",
      source: "greenhouse",
      jobId: "1",
      companyName: "X",
      title: "X",
      url: "x",
      status: "Applied",
      notion_page_id: "abc",
      resume_ver: "v1",
      cl_key: "k1",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-02",
    },
  ];
  const result = apps.appendNew(existing, [fixtureJob({ jobId: "1" }), fixtureJob({ jobId: "2" })]);
  assert.equal(result.fresh.length, 1);
  assert.equal(result.apps.length, 2);
  // existing entry must be preserved verbatim (status="Applied", not overwritten).
  assert.equal(result.apps[0].status, "Applied");
});

test("save + load round-trips entries", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  apps.save(file, built);
  const back = apps.load(file).apps;
  assert.equal(back.length, 1);
  assert.equal(back[0].companyName, "Affirm");
});

test("load throws on header mismatch", () => {
  const file = tmp();
  fs.writeFileSync(file, "wrong\theader\n");
  assert.throws(() => apps.load(file), /header mismatch/);
});

test("appendNew initializes salary_min/salary_max/cl_path as empty strings", () => {
  const r = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  assert.equal(r.apps[0].salary_min, "");
  assert.equal(r.apps[0].salary_max, "");
  assert.equal(r.apps[0].cl_path, "");
});

test("save + load round-trips v3 fields (salary_min, salary_max, cl_path) + v5 locations", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  built[0].salary_min = "140000";
  built[0].salary_max = "190000";
  built[0].cl_path = "Affirm_analyst_20260420";
  built[0].locations = ["San Francisco, CA"];
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.equal(back.apps[0].salary_min, "140000");
  assert.equal(back.apps[0].salary_max, "190000");
  assert.equal(back.apps[0].cl_path, "Affirm_analyst_20260420");
  assert.deepEqual(back.apps[0].locations, ["San Francisco, CA"]);
});

// BL-9: persist Claude's fit verdict so subsequent prepare runs can skip
// already-evaluated rows instead of re-paying the SKILL cost. Round-trip
// covers writes + reads of the four v4 columns.
test("save + load round-trips v4 fit fields (fit_score, fit_rationale, fit_evaluated_at, skip_reason)", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  built[0].fit_score = "Weak";
  built[0].fit_rationale = "Energy domain — outside PM core";
  built[0].fit_evaluated_at = "2026-05-05T14:17:47Z";
  built[0].skip_reason = "weak_fit";
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.equal(back.apps[0].fit_score, "Weak");
  assert.equal(back.apps[0].fit_rationale, "Energy domain — outside PM core");
  assert.equal(back.apps[0].fit_evaluated_at, "2026-05-05T14:17:47Z");
  assert.equal(back.apps[0].skip_reason, "weak_fit");
});

// RFC 038 / BL-93: persist the full multi-element locations[] array. Reader
// JSON-decodes the v5 cell; writer JSON-encodes it back. Round-trip must
// preserve every element.
test("v5: save + load round-trips multi-element locations array", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  built[0].locations = ["Remote (UK)", "United States", "New York, NY"];
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.deepEqual(back.apps[0].locations, ["Remote (UK)", "United States", "New York, NY"]);
});

test("v5: round-trips locations with commas, quotes, and unicode", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-04-20T00:00:00Z" });
  built[0].locations = ["Paris, France", 'Berlin, "Mitte"', "São Paulo, BR"];
  apps.save(file, built);
  const back = apps.load(file);
  assert.deepEqual(back.apps[0].locations, ["Paris, France", 'Berlin, "Mitte"', "São Paulo, BR"]);
});

test("v5: empty locations array round-trips as []", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob({ locations: [] })], {
    now: "2026-04-20T00:00:00Z",
  });
  apps.save(file, built);
  const back = apps.load(file);
  assert.deepEqual(back.apps[0].locations, []);
});

test("load auto-upgrades v1 files (12 cols) with empty v2+v3+v4+v5 fields", () => {
  const file = tmp();
  const v1Header = apps.HEADER_V1.join("\t");
  const v1Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${v1Header}\n${v1Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 1);
  assert.equal(back.apps.length, 1);
  assert.equal(back.apps[0].salary_min, "");
  assert.equal(back.apps[0].salary_max, "");
  assert.equal(back.apps[0].cl_path, "");
  assert.deepEqual(back.apps[0].locations, []);
  assert.equal(back.apps[0].fit_score, "");
  assert.equal(back.apps[0].fit_rationale, "");
  assert.equal(back.apps[0].fit_evaluated_at, "");
  assert.equal(back.apps[0].skip_reason, "");
  assert.equal(back.apps[0].status, "To Apply");
  assert.equal(back.apps[0].notion_page_id, "abc");

  // Re-saving promotes the file to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
});

test("load auto-upgrades v2 files (15 cols) with empty location and fit fields", () => {
  const file = tmp();
  const v2Header = apps.HEADER_V2.join("\t");
  const v2Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${v2Header}\n${v2Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 2);
  assert.equal(back.apps.length, 1);
  assert.deepEqual(back.apps[0].locations, []);
  assert.equal(back.apps[0].salary_min, "140000");
  assert.equal(back.apps[0].cl_path, "Affirm_analyst_20260420");
  assert.equal(back.apps[0].fit_score, "");
  assert.equal(back.apps[0].skip_reason, "");

  // Re-saving promotes to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
});

test("load auto-upgrades v3 files (16 cols) — `location` wraps to [location]", () => {
  const file = tmp();
  const v3Header = apps.HEADER_V3.join("\t");
  const v3Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "San Francisco, CA",
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${v3Header}\n${v3Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 3);
  assert.equal(back.apps.length, 1);
  assert.deepEqual(back.apps[0].locations, ["San Francisco, CA"]);
  assert.equal(back.apps[0].fit_score, "");
  assert.equal(back.apps[0].fit_rationale, "");
  assert.equal(back.apps[0].fit_evaluated_at, "");
  assert.equal(back.apps[0].skip_reason, "");

  // Re-saving promotes to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
});

// RFC 038: v4 (single-string `location`) wraps to [location] on read.
test("load auto-upgrades v4 files (20 cols) — `location` wraps to [location]", () => {
  const file = tmp();
  const v4Header = apps.HEADER_V4.join("\t");
  const v4Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "San Francisco, CA",
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
  ].join("\t");
  fs.writeFileSync(file, `${v4Header}\n${v4Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 4);
  assert.equal(back.apps.length, 1);
  assert.deepEqual(back.apps[0].locations, ["San Francisco, CA"]);
  assert.equal(back.apps[0].fit_score, "Strong");

  // Re-saving promotes to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
  assert.deepEqual(after.apps[0].locations, ["San Francisco, CA"]);
});

// v4 with empty location cell → empty array on read.
test("load auto-upgrades v4 with empty location → []", () => {
  const file = tmp();
  const v4Header = apps.HEADER_V4.join("\t");
  const v4Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "",
    "To Apply",
    "",
    "",
    "",
    "",
    "",
    "",
    "2026-01-01",
    "2026-01-02",
    "",
    "",
    "",
    "",
  ].join("\t");
  fs.writeFileSync(file, `${v4Header}\n${v4Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 4);
  assert.deepEqual(back.apps[0].locations, []);
});

test("appendNew copies full discovery locations[] array, falls back to []", () => {
  // Distinct titles so the post-G-4 fuzzy-dedup doesn't collapse them.
  const r = apps.appendNew(
    [],
    [
      fixtureJob({ jobId: "10", title: "Senior PM", locations: ["Remote", "NYC"] }),
      fixtureJob({ jobId: "11", title: "Staff PM", locations: [] }),
      fixtureJob({ jobId: "12", title: "Lead PM", locations: undefined }),
    ],
    { now: "2026-04-20T00:00:00Z" }
  );
  assert.deepEqual(r.apps[0].locations, ["Remote", "NYC"]);
  assert.deepEqual(r.apps[1].locations, []);
  assert.deepEqual(r.apps[2].locations, []);
});

// G-4: cross-platform fuzzy dedup. Same role posted on a different ATS than the
// row already in applications.tsv must be skipped, even with a different
// source:jobId. Catches post-migration drift between pool and applications.
test("appendNew skips fuzzy duplicates of existing apps (cross-platform GH→Lever)", () => {
  const existing = [
    {
      key: "greenhouse:gh-1",
      source: "greenhouse",
      jobId: "gh-1",
      companyName: "Stripe",
      title: "Senior PM",
      url: "https://boards.greenhouse.io/stripe/gh-1",
      status: "Applied",
      notion_page_id: "abc",
      resume_ver: "v1",
      cl_key: "k1",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-02",
    },
  ];
  const incoming = [
    fixtureJob({
      source: "lever",
      jobId: "lv-9",
      companyName: "Stripe, Inc.",
      title: "Senior PM",
      url: "https://jobs.lever.co/stripe/lv-9",
    }),
    fixtureJob({
      source: "lever",
      jobId: "lv-10",
      companyName: "Stripe",
      title: "Staff PM",
      url: "https://jobs.lever.co/stripe/lv-10",
    }),
  ];
  const r = apps.appendNew(existing, incoming, { now: "2026-04-20T00:00:00Z" });
  assert.equal(r.fresh.length, 1, "Senior PM cross-platform dup must be skipped");
  assert.equal(r.fresh[0].jobId, "lv-10");
  assert.equal(r.fuzzyDuplicates.length, 1);
  assert.equal(r.fuzzyDuplicates[0].key, "lever:lv-9");
});

test("appendNew fuzzy-dedup does not over-match when company or title is missing", () => {
  // Feed adapters (remoteok) sometimes lack companyName — must not collide on
  // empty fuzzyKey.
  const existing = [
    {
      key: "remoteok:1",
      source: "remoteok",
      jobId: "1",
      companyName: "",
      title: "",
      url: "x",
      status: "To Apply",
      notion_page_id: "",
      resume_ver: "",
      cl_key: "",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  ];
  const r = apps.appendNew(
    existing,
    [fixtureJob({ source: "remoteok", jobId: "2", companyName: "", title: "" })],
    { now: "2026-04-20T00:00:00Z" }
  );
  assert.equal(r.fresh.length, 1);
  assert.equal(r.fuzzyDuplicates.length, 0);
});

// BL-12 (2026-05-06): makeKey strips ATS prefixes recursively so the legacy
// `lever:abc` ↔ `lever:lever:abc` collision can never land in TSV. Without
// this, a discovery-time prefix-migration bug or a re-scan against a partially
// migrated jobs.tsv could insert the same posting twice — once under the
// "raw" key and once under the doubly-prefixed key — and the only way to fix
// it was a manual `validate --dedup --apply`.
test("makeKey is idempotent against doubled ATS prefix (lever:abc vs lever:lever:abc)", () => {
  const k1 = apps.makeKey("lever", "abc");
  const k2 = apps.makeKey("lever", "lever:abc");
  const k3 = apps.makeKey("lever", "lever:lever:abc");
  assert.equal(k1, "lever:abc");
  assert.equal(k2, "lever:abc");
  assert.equal(k3, "lever:abc");
});

test("makeKey strips gh and ashby prefixes too (recognized ATS shortnames)", () => {
  assert.equal(apps.makeKey("greenhouse", "gh:42"), "greenhouse:42");
  assert.equal(apps.makeKey("ashby", "ashby:xyz-123"), "ashby:xyz-123");
});

test("makeKey preserves case of the surviving jobId (workday REQ-9991)", () => {
  // workday IDs are case-sensitive in the source ATS — must round-trip.
  assert.equal(apps.makeKey("workday", "REQ-9991"), "workday:REQ-9991");
  assert.equal(apps.makeKey("workday", "workday:REQ-9991"), "workday:REQ-9991");
  assert.equal(apps.makeKey("usajobs", "12345678"), "usajobs:12345678");
});

test("appendNew dedups when adapter returns the same id with and without prefix", () => {
  // Existing row was inserted under the canonical (stripped) key.
  const existing = [
    {
      key: "lever:abc",
      source: "lever",
      jobId: "abc",
      companyName: "Stripe",
      title: "PM",
      url: "https://jobs.lever.co/stripe/abc",
      status: "Applied",
      notion_page_id: "n1",
      resume_ver: "",
      cl_key: "",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-02",
    },
  ];
  // Same posting, but the discovery adapter handed back the prefixed jobId.
  // Without BL-12 this would insert a "lever:lever:abc" duplicate row.
  const incoming = [
    {
      source: "lever",
      jobId: "lever:abc",
      companyName: "Stripe",
      title: "PM",
      url: "https://jobs.lever.co/stripe/abc",
      locations: ["Remote"],
    },
  ];
  const r = apps.appendNew(existing, incoming, { now: "2026-04-20T00:00:00Z" });
  assert.equal(r.fresh.length, 0, "prefixed jobId must collapse onto the canonical key");
  assert.equal(r.apps.length, 1);
});

// --- RFC 059 / BL-169: v6 outreach columns --------------------------------

test("appendNew seeds the six v6 outreach defaults (hm_outreach_status='To do')", () => {
  const r = apps.appendNew([], [fixtureJob()], { now: "2026-06-03T00:00:00Z" });
  const a = r.apps[0];
  assert.equal(a.company_people_search_url, "");
  assert.equal(a.outreach_type, "");
  assert.equal(a.contact_name, "");
  assert.equal(a.contact_linkedin, "");
  assert.equal(a.hm_outreach_status, "To do");
  assert.equal(a.hm_outreach_date, "");
});

test("v6: save + load round-trips the six outreach fields", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-06-03T00:00:00Z" });
  built[0].company_people_search_url =
    "https://www.linkedin.com/search/results/people/?keywords=Affirm";
  built[0].outreach_type = "warm";
  built[0].contact_name = "Jane Doe";
  built[0].contact_linkedin = "https://www.linkedin.com/in/janedoe";
  built[0].hm_outreach_status = "dm_sent";
  built[0].hm_outreach_date = "2026-06-03";
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.equal(
    back.apps[0].company_people_search_url,
    "https://www.linkedin.com/search/results/people/?keywords=Affirm"
  );
  assert.equal(back.apps[0].outreach_type, "warm");
  assert.equal(back.apps[0].contact_name, "Jane Doe");
  assert.equal(back.apps[0].contact_linkedin, "https://www.linkedin.com/in/janedoe");
  assert.equal(back.apps[0].hm_outreach_status, "dm_sent");
  assert.equal(back.apps[0].hm_outreach_date, "2026-06-03");
});

test("v6: header parses and detects as schemaVersion 6", () => {
  const file = tmp();
  const v6Header = apps.HEADER_V6.join("\t");
  const v6Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    '["San Francisco, CA"]',
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
    "https://www.linkedin.com/search/results/people/?keywords=Affirm",
    "cold",
    "Jane Doe",
    "https://www.linkedin.com/in/janedoe",
    "connected",
    "2026-06-02",
  ].join("\t");
  fs.writeFileSync(file, `${v6Header}\n${v6Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 6);
  assert.equal(back.apps.length, 1);
  assert.deepEqual(back.apps[0].locations, ["San Francisco, CA"]);
  assert.equal(back.apps[0].fit_score, "Strong");
  assert.equal(back.apps[0].outreach_type, "cold");
  assert.equal(back.apps[0].contact_name, "Jane Doe");
  assert.equal(back.apps[0].hm_outreach_status, "connected");
  assert.equal(back.apps[0].hm_outreach_date, "2026-06-02");
});

// Auto-upgrade: a v5 file (20 cols) loads with the six v6 defaults, and the
// next save() rewrites it as v6.
test("load auto-upgrades v5 files (20 cols) with the six v6 outreach defaults", () => {
  const file = tmp();
  const v5Header = apps.HEADER_V5.join("\t");
  const v5Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    '["San Francisco, CA"]',
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
  ].join("\t");
  fs.writeFileSync(file, `${v5Header}\n${v5Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 5);
  assert.equal(back.apps.length, 1);
  // v5 fields intact
  assert.deepEqual(back.apps[0].locations, ["San Francisco, CA"]);
  assert.equal(back.apps[0].fit_score, "Strong");
  // v6 defaults seeded
  assert.equal(back.apps[0].company_people_search_url, "");
  assert.equal(back.apps[0].outreach_type, "");
  assert.equal(back.apps[0].contact_name, "");
  assert.equal(back.apps[0].contact_linkedin, "");
  assert.equal(back.apps[0].hm_outreach_status, "To do");
  assert.equal(back.apps[0].hm_outreach_date, "");

  // Re-saving promotes the file to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
  assert.equal(after.apps[0].hm_outreach_status, "To do");
  assert.deepEqual(after.apps[0].locations, ["San Francisco, CA"]);
});

// Older upgrade paths (v1) must also seed the v6 outreach defaults.
test("load auto-upgrades v1 files with the v6 outreach defaults too", () => {
  const file = tmp();
  const v1Header = apps.HEADER_V1.join("\t");
  const v1Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "To Apply",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${v1Header}\n${v1Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 1);
  assert.equal(back.apps[0].hm_outreach_status, "To do");
  assert.equal(back.apps[0].company_people_search_url, "");

  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
});

// --- RFC 059 amendment / BL-187: v7 applied_date column -------------------

test("appendNew seeds the v7 applied_date default (empty)", () => {
  const r = apps.appendNew([], [fixtureJob()], { now: "2026-06-03T00:00:00Z" });
  assert.equal(r.apps[0].applied_date, "");
});

test("v7: save + load round-trips the applied_date anchor", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-06-03T00:00:00Z" });
  built[0].status = "Applied";
  built[0].applied_date = "2026-06-03";
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.equal(back.apps[0].status, "Applied");
  assert.equal(back.apps[0].applied_date, "2026-06-03");
});

test("v7: header parses and detects as schemaVersion 7", () => {
  const file = tmp();
  const v7Header = apps.HEADER_V7.join("\t");
  const v7Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    '["San Francisco, CA"]',
    "Applied",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
    "https://www.linkedin.com/search/results/people/?keywords=Affirm",
    "cold",
    "Jane Doe",
    "https://www.linkedin.com/in/janedoe",
    "To do",
    "",
    "2026-06-03",
  ].join("\t");
  fs.writeFileSync(file, `${v7Header}\n${v7Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 7);
  assert.equal(back.apps.length, 1);
  assert.equal(back.apps[0].status, "Applied");
  assert.equal(back.apps[0].applied_date, "2026-06-03");
  // v6 outreach fields still intact under v7.
  assert.equal(back.apps[0].outreach_type, "cold");
  assert.equal(back.apps[0].hm_outreach_status, "To do");
});

// Auto-upgrade: a v6 file (26 cols, no applied_date) loads with the v7 default
// (applied_date="") and the next save() rewrites it as v7.
test("load auto-upgrades v6 files (26 cols) with the v7 applied_date default", () => {
  const file = tmp();
  const v6Header = apps.HEADER_V6.join("\t");
  const v6Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    '["San Francisco, CA"]',
    "Applied",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
    "https://www.linkedin.com/search/results/people/?keywords=Affirm",
    "cold",
    "Jane Doe",
    "https://www.linkedin.com/in/janedoe",
    "To do",
    "2026-06-02",
  ].join("\t");
  fs.writeFileSync(file, `${v6Header}\n${v6Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 6);
  assert.equal(back.apps.length, 1);
  // v6 fields intact.
  assert.equal(back.apps[0].status, "Applied");
  assert.equal(back.apps[0].hm_outreach_status, "To do");
  assert.equal(back.apps[0].hm_outreach_date, "2026-06-02");
  // v7 default seeded.
  assert.equal(back.apps[0].applied_date, "");

  // Re-saving promotes the file to v7.
  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
  assert.equal(after.apps[0].applied_date, "");
  assert.equal(after.apps[0].hm_outreach_date, "2026-06-02");
});

// Older upgrade paths (v1) must also seed the v7 applied_date default.
test("load auto-upgrades v1 files with the v7 applied_date default too", () => {
  const file = tmp();
  const v1Header = apps.HEADER_V1.join("\t");
  const v1Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "Applied",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${v1Header}\n${v1Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 1);
  assert.equal(back.apps[0].applied_date, "");

  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
  assert.equal(after.apps[0].applied_date, "");
});

// RFC 038: decodeLocations defensive fallback — a hand-edited v5 cell that
// lost its JSON brackets should not crash the loader; we wrap the literal as
// a single-element array.
test("decodeLocations falls back to [cell] on non-JSON v5 cell (defensive)", () => {
  assert.deepEqual(apps.decodeLocations(""), []);
  assert.deepEqual(apps.decodeLocations("[]"), []);
  assert.deepEqual(apps.decodeLocations('["a","b"]'), ["a", "b"]);
  // hand-edited single value without brackets:
  assert.deepEqual(apps.decodeLocations("Remote"), ["Remote"]);
  // malformed JSON also defensive-wraps:
  assert.deepEqual(apps.decodeLocations('["a",'), ['["a",']);
});

// --- RFC 068: v8 apply-tracking columns -----------------------------------

test("appendNew seeds the three v8 apply defaults (empty)", () => {
  const r = apps.appendNew([], [fixtureJob()], { now: "2026-10-21T00:00:00Z" });
  assert.equal(r.apps[0].applied_by, "");
  assert.equal(r.apps[0].apply_state, "");
  assert.equal(r.apps[0].apply_note, "");
});

test("v8: header appends applied_by / apply_state / apply_note after applied_date", () => {
  assert.deepEqual(apps.HEADER_V8.slice(0, apps.HEADER_V7.length), apps.HEADER_V7);
  assert.deepEqual(apps.HEADER_V8.slice(apps.HEADER_V7.length), [
    "applied_by",
    "apply_state",
    "apply_note",
  ]);
  assert.deepEqual(apps.HEADER, apps.HEADER_V8);
});

test("v8: save + load round-trips the apply columns", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-10-21T00:00:00Z" });
  built[0].status = "Applied";
  built[0].applied_date = "2026-10-21";
  built[0].applied_by = "bot";
  built[0].apply_state = "submitted";
  built[0].apply_note = ".apply-state/shots/greenhouse_1.png";
  apps.save(file, built);

  const raw = fs.readFileSync(file, "utf8").split("\n");
  assert.equal(raw[0], apps.HEADER_V8.join("\t"));

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 8);
  assert.equal(back.apps[0].applied_date, "2026-10-21");
  assert.equal(back.apps[0].applied_by, "bot");
  assert.equal(back.apps[0].apply_state, "submitted");
  assert.equal(back.apps[0].apply_note, ".apply-state/shots/greenhouse_1.png");
  assert.deepEqual(back.apps[0].locations, ["SF"]);
});

test("v8: apply_note with tabs/newlines is flattened to one line", () => {
  const file = tmp();
  const { apps: built } = apps.appendNew([], [fixtureJob()], { now: "2026-10-21T00:00:00Z" });
  built[0].apply_state = "manual";
  built[0].apply_note = "captcha\ton\nlogin page";
  apps.save(file, built);
  const back = apps.load(file);
  assert.equal(back.apps[0].apply_state, "manual");
  assert.equal(back.apps[0].apply_note, "captcha on login page");
});

test("load auto-upgrades v7 files (27 cols) with the v8 apply defaults, re-saves as v8", () => {
  const file = tmp();
  const v7Header = apps.HEADER_V7.join("\t");
  const v7Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    '["San Francisco, CA"]',
    "Applied",
    "abc",
    "Risk_Fraud",
    "cl_key1",
    "140000",
    "190000",
    "Affirm_analyst_20260420",
    "2026-01-01",
    "2026-01-02",
    "Strong",
    "Great fit",
    "2026-05-05T00:00:00Z",
    "",
    "",
    "",
    "",
    "",
    "To do",
    "",
    "2026-06-03",
  ].join("\t");
  fs.writeFileSync(file, `${v7Header}\n${v7Row}\n`);

  const back = apps.load(file);
  assert.equal(back.schemaVersion, 7);
  assert.equal(back.apps[0].applied_date, "2026-06-03");
  assert.equal(back.apps[0].applied_by, "");
  assert.equal(back.apps[0].apply_state, "");
  assert.equal(back.apps[0].apply_note, "");

  apps.save(file, back.apps);
  const after = apps.load(file);
  assert.equal(after.schemaVersion, 8);
  assert.equal(after.apps[0].applied_date, "2026-06-03");
  assert.equal(after.apps[0].fit_score, "Strong");
  assert.equal(after.apps[0].applied_by, "");
  assert.equal(after.apps[0].apply_state, "");
  assert.equal(after.apps[0].apply_note, "");
});

test("load seeds the v8 apply defaults on v1 files too", () => {
  const file = tmp();
  const v1Row = [
    "greenhouse:1",
    "greenhouse",
    "1",
    "Affirm",
    "PM",
    "https://x/1",
    "Applied",
    "",
    "",
    "",
    "2026-01-01",
    "2026-01-02",
  ].join("\t");
  fs.writeFileSync(file, `${apps.HEADER_V1.join("\t")}\n${v1Row}\n`);
  const back = apps.load(file);
  assert.equal(back.apps[0].applied_by, "");
  assert.equal(back.apps[0].apply_state, "");
  assert.equal(back.apps[0].apply_note, "");
});

test("v8: allowed-value enums cover the RFC 068 contract", () => {
  assert.deepEqual([...apps.APPLIED_BY_VALUES], ["", "bot", "manual", "legacy_bot"]);
  assert.deepEqual(
    [...apps.APPLY_STATE_VALUES],
    ["", "queued", "manual", "failed", "submitted", "skipped"]
  );
  assert.deepEqual(apps.applyStateDefaults(), { applied_by: "", apply_state: "", apply_note: "" });
});

test("decodeLocations unwraps a CSV-quoted JSON cell", () => {
  assert.deepEqual(apps.decodeLocations('"[""San Francisco, CA""]"'), ["San Francisco, CA"]);
  assert.deepEqual(apps.decodeLocations('"[""Remote"",""Austin, TX""]"'), ["Remote", "Austin, TX"]);
});

// BL-225: a spreadsheet round-trip left CSV-quoted JSON *inside* an already
// parsed array — the element itself is the encoded array.
test("decodeLocations unwraps CSV-quoted JSON elements inside the array", () => {
  assert.deepEqual(apps.decodeLocations(JSON.stringify(['"[""San Francisco, CA""]"'])), [
    "San Francisco, CA",
  ]);
  assert.deepEqual(apps.decodeLocations(JSON.stringify(['"[""US""]"'])), ["US"]);
  assert.deepEqual(
    apps.decodeLocations(JSON.stringify(['"[""Remote"",""United States""]"', "Austin, TX"])),
    ["Remote", "United States", "Austin, TX"]
  );
  // Plain JSON array as an element.
  assert.deepEqual(apps.decodeLocations(JSON.stringify(['["Boston, MA"]'])), ["Boston, MA"]);
  // Empty encoded element contributes nothing.
  assert.deepEqual(apps.decodeLocations(JSON.stringify(['"[]"', "Remote"])), ["Remote"]);
});

test("decodeLocations unwraps nested encodings recursively, bounded", () => {
  const level1 = JSON.stringify(["Seattle, WA"]);
  const level2 = JSON.stringify([level1]);
  const level3 = JSON.stringify([level2]);
  assert.deepEqual(apps.decodeLocations(JSON.stringify([level3])), ["Seattle, WA"]);
  // Past the depth bound the remaining encoding is kept verbatim (no throw).
  const level4 = JSON.stringify([level3]);
  const out = apps.decodeLocations(JSON.stringify([level4]));
  assert.equal(out.length, 1);
  assert.ok(out[0].startsWith("["));
});

test("decodeLocations leaves bracket-looking non-JSON elements alone", () => {
  assert.deepEqual(apps.decodeLocations(JSON.stringify(["[Remote", "3 Locations"])), [
    "[Remote",
    "3 Locations",
  ]);
  assert.deepEqual(apps.decodeLocations(JSON.stringify(["[not json]"])), ["[not json]"]);
});

test("decodeLocations: CSV-quoted elements round-trip clean through encode", () => {
  const decoded = apps.decodeLocations(JSON.stringify(['"[""San Francisco, CA""]"']));
  assert.equal(apps.encodeLocations(decoded), '["San Francisco, CA"]');
});

test("appendNew: walmart requisitions with one title are separate rows", () => {
  const { appendNew } = require("./applications_tsv.js");
  const j = (source, jobId) => ({
    source,
    jobId,
    companyName: "Walmart",
    title: "Senior PM",
    url: "u",
  });
  const first = appendNew([], [j("walmart", "R-1"), j("walmart", "R-2")]);
  assert.equal(first.fresh.length, 2);
  assert.equal(appendNew(first.apps, [j("walmart", "R-2"), j("adzuna", "9")]).fresh.length, 0);
});
