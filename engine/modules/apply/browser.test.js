// BL-254: the bot reinstalls a missing Chromium instead of failing the night.
// No real browser or download — status and installer are injected.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const { ensureBrowser, launchOptions, headlessFor } = require("./browser.js");

const OK = { ok: true, executablePath: "/x/chrome" };
const MISSING = {
  ok: false,
  reason: "Playwright Chromium not found at /x/chrome — run: npx playwright install chromium",
};

test("ensureBrowser: browser present → no install", () => {
  let installs = 0;
  const r = ensureBrowser({ browserStatus: () => OK, installChromium: () => installs++ });
  assert.equal(r.ok, true);
  assert.equal(r.installed, false);
  assert.equal(installs, 0);
});

test("ensureBrowser: browser missing → installs once and succeeds", () => {
  let installs = 0;
  const statuses = [MISSING, OK];
  const r = ensureBrowser({
    browserStatus: () => statuses.shift(),
    installChromium: () => installs++,
  });
  assert.equal(r.ok, true);
  assert.equal(r.installed, true);
  assert.equal(installs, 1);
});

test("ensureBrowser: install throws → not ok, reason names both problems", () => {
  const r = ensureBrowser({
    browserStatus: () => MISSING,
    installChromium: () => {
      throw new Error("network down\nstack…");
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /Chromium not found/);
  assert.match(r.reason, /reinstall failed: network down$/);
});

test("ensureBrowser: the installer's last stderr line is the reason", () => {
  const r = ensureBrowser({
    browserStatus: () => MISSING,
    installChromium: () => {
      const e = new Error("Command failed: node cli.js install chromium");
      e.stderr = "Downloading…\nError: getaddrinfo ENOTFOUND cdn.playwright.dev\n";
      throw e;
    },
  });
  assert.match(r.reason, /reinstall failed: Error: getaddrinfo ENOTFOUND cdn\.playwright\.dev$/);
});

test("ensureBrowser: still missing after install → not ok", () => {
  const r = ensureBrowser({ browserStatus: () => MISSING, installChromium: () => {} });
  assert.equal(r.ok, false);
});

test("ensureBrowser: no playwright-core package → no download attempt", () => {
  let installs = 0;
  const r = ensureBrowser({
    browserStatus: () => ({ ok: false, reason: "playwright-core is not installed (npm ci)" }),
    installChromium: () => installs++,
  });
  assert.equal(r.ok, false);
  assert.equal(installs, 0);
});

test("smoke: launch options stay on Playwright's own Chromium", () => {
  assert.deepEqual(launchOptions({ headless: true }), { headless: true });
  assert.equal(headlessFor("ashby"), false);
  assert.equal(headlessFor(null), true);
});
