// The quit of an application must wait for the last request of the license manager. The program run.mjs starts this
// file once for each case.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { LicenseManager } from "@seatify/electron";
import { app, BrowserWindow } from "electron";

const testCase = process.env.SEATIFY_TEST_CASE;
const events = [];
let quitAt;

const stored = JSON.stringify({
  version: 1,
  license_key: "ATLAS-KEY",
  latest_seen_at: "2026-01-01T00:00:00Z",
  heartbeat_seconds: 3600,
});
const manager = new LicenseManager({
  productId: "prod_1",
  publishableKey: "sfy_pk_test",
  signingKeyId: "test",
  signingKeys: { test: "H191go886IAAznEPyOfPS90AWePb7/cseLHAxTud7wE=" },
  store: { load: () => (testCase === "unlicensed" ? null : stored), save: () => {}, delete: () => {} },
  fetch: async (url) => {
    const { pathname } = new URL(url);
    if (pathname !== "/v1/licenses/release") {
      throw new TypeError("The test has no network.");
    }
    events.push("release");
    await (testCase === "hangs" ? new Promise(() => {}) : sleep(300));
    events.push("released");
    return new Response("{}", { status: 500 });
  },
});

app.on("window-all-closed", () => {});
app.on("quit", (_, exitCode) => {
  const quitMs = performance.now() - quitAt;
  try {
    assert.equal(exitCode, 0);
    // A slow runner needs some time to close the window. A quit without a request must only end well before the
    // limit of two seconds.
    const [expected, shortestMs, longestMs] = {
      answers: [["release", "released"], 300, 1_500],
      hangs: [["release"], 1_900, 3_000],
      stopped: [["release", "released"], 0, 1_000],
      unlicensed: [[], 0, 1_000],
    }[testCase];
    assert.deepEqual(events, expected);
    assert.ok(quitMs >= shortestMs && quitMs <= longestMs, `The quit took ${quitMs} ms.`);
    console.log(`The quit took ${Math.round(quitMs)} ms.`);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
});

app.whenReady().then(async () => {
  await manager.start();
  assert.equal(manager.state.type, testCase === "unlicensed" ? "unlicensed" : "unverified");
  new BrowserWindow({ show: false });
  if (testCase === "stopped") {
    await manager.stop();
  }

  quitAt = performance.now();
  app.quit();
  if (testCase !== "unlicensed") {
    // The user can quit again while the application waits.
    setTimeout(() => app.quit(), 100);
  }
});
