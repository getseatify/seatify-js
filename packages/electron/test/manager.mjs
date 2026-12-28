import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, net, powerMonitor } from "electron";

const recordedUrl = new URL("../../../testdata/vectors/recorded/", import.meta.url);
const claim = JSON.parse(readFileSync(new URL("claim-200.json", recordedUrl), "utf8"));
const licenseKey = claim.request.body.key;

const options = {
  productId: "prod_1",
  publishableKey: claim.request.publishable_key,
  signingKeyId: claim.request.signing_key_id,
  signingKeys: { [claim.request.signing_key_id]: claim.signing_public_key },
  baseUrl: "https://license.seatify.test",
};

const noNetwork = async () => {
  throw new TypeError("The test has no network.");
};

// The signature of the recorded answer covers the nonce of its request.
async function withRecordedNonce(work) {
  const { randomUUID } = crypto;
  crypto.randomUUID = () => claim.request.nonce;
  try {
    return await work();
  } finally {
    crypto.randomUUID = randomUUID;
  }
}
const answerClaim = async () =>
  new Response(claim.response.body, { headers: claim.response.headers });

async function waitFor(condition, message) {
  const deadline = performance.now() + 10_000;
  while (!(await condition())) {
    assert.ok(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Electron must not be ready when this function is called. */
export function startBeforeReady({ LicenseManager }) {
  const manager = new LicenseManager({ ...options, fetch: noNetwork });
  const started = manager.start();
  const userData = path.join(app.getPath("userData"), "changed");
  app.setPath("userData", userData);

  return async () => {
    await started;
    assert.equal(manager.state.type, "unlicensed");
    await withRecordedNonce(() =>
      new LicenseManager({ ...options, fetch: answerClaim }).activate({
        licenseKey,
      }),
    );
    assert.deepEqual(readdirSync(path.join(userData, "seatify")), ["license.prod_1.json"]);
  };
}

export async function checkEncryptedStore({ LicenseManager }) {
  const storeDir = mkdtempSync(path.join(tmpdir(), "seatify-"));
  const file = path.join(storeDir, "license.prod_1.json");
  const newManager = (fetch) => new LicenseManager({ ...options, storeDir, fetch });

  const bodies = [];
  const manager = newManager(async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return answerClaim();
  });
  await manager.start();
  await withRecordedNonce(() => manager.activate({ licenseKey }));
  assert.equal(manager.state.type, "licensed");
  assert.equal(bodies[0].app.version, app.getVersion());
  await manager.stop();

  const content = readFileSync(file, "utf8");
  const encrypted = Buffer.from(JSON.parse(content).encrypted, "base64");
  assert.ok(encrypted.length > licenseKey.length);
  assert.ok(!encrypted.includes(licenseKey), "The license key is readable.");

  const next = newManager(noNetwork);
  await next.start();
  assert.equal(next.state.type, "unverified");
  assert.equal(next.storedLicenseKey, licenseKey);
  assert.equal((await next.updateHeaders())["Seatify-License-Key"], licenseKey);
  await next.stop();

  for (const damaged of ["{}", "", JSON.stringify({ encrypted: "djEwYWJj" })]) {
    writeFileSync(file, damaged);
    const broken = newManager(answerClaim);
    await broken.start();
    assert.equal(broken.state.type, "storageUnavailable", damaged);
    await withRecordedNonce(() => broken.activate({ licenseKey }));
    assert.equal(broken.state.type, "licensed");
    await broken.stop();
  }

  await next.forget();
  assert.deepEqual(readdirSync(storeDir), []);
  rmSync(storeDir, { recursive: true });
}

// A pending trial start sends its request again for each of these events.
export async function checkEvents({ LicenseManager }) {
  let requests = 0;
  let failure;
  const manager = new LicenseManager({
    ...options,
    store: { load: () => null, save: () => {}, delete: () => {} },
    fetch: async (_, init) => {
      requests += 1;
      assert.match(init.headers["User-Agent"], /^seatify-electron\//);
      if (failure) {
        throw failure;
      }
      return noNetwork();
    },
  });
  const { isOnline } = net;
  net.isOnline = () => false;
  await manager.start();
  await assert.rejects(manager.startTrial(), { code: "network" });
  assert.equal(requests, 1);

  powerMonitor.emit("resume");
  await waitFor(() => requests === 2, "The wake of the device sent no request.");
  app.emit(process.platform === "darwin" ? "did-become-active" : "browser-window-focus");
  await waitFor(() => requests === 3, "The return of the user sent no request.");
  net.isOnline = () => true;
  await waitFor(() => requests === 4, "The return of the network sent no request.");

  // After a wake, the network can change while Electron reports the device as online the whole time.
  failure = new Error("net::ERR_NETWORK_CHANGED");
  powerMonitor.emit("resume");
  await waitFor(() => requests === 5, "The wake of the device sent no request.");
  failure = undefined;
  await waitFor(() => requests === 6, "The change of the network sent no request.");

  net.isOnline = isOnline;
  await manager.stop();
  powerMonitor.emit("resume");
  assert.equal(requests, 6);
}

async function openWindow(webPreferences) {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: fileURLToPath(import.meta.resolve("@seatify/electron/preload-script")),
      ...webPreferences,
    },
  });
  await window.loadURL("data:text/html,<title>Test</title>");
  const run = (code) => window.webContents.executeJavaScript(code);
  await run("window.states = []; window.end = seatify.subscribe((state) => states.push(state)); 0");

  return { window, run };
}

/** The process must have no manager yet when this function is called. */
export async function checkEarlyWindow({ LicenseManager }) {
  const { window, run } = await openWindow();
  await waitFor(() => run("states.length === 1"), "The window got no state.");
  assert.deepEqual(await run("states"), [{ type: "loading", grantsAccess: false }]);
  assert.equal((await run("seatify.refresh()")).error.code, null);

  const manager = new LicenseManager({
    ...options,
    store: { load: () => null, save: () => {}, delete: () => {} },
    fetch: noNetwork,
  });
  await manager.start();
  await waitFor(() => run('states.at(-1).type === "unlicensed"'), "The window got no new state.");
  await manager.stop();
  window.destroy();
}

export async function checkWindows({ LicenseManager }) {
  const server = createServer((_, response) => {
    response.writeHead(429, { "Retry-After": "7" }).end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  let fetch = noNetwork;
  const newManager = (changes) =>
    new LicenseManager({
      ...options,
      store: { load: () => null, save: () => {}, delete: () => {} },
      fetch: (url, init) => fetch(url, init),
      ...changes,
    });
  const manager = newManager();
  const { window, run } = await openWindow();

  await waitFor(() => run("states.length === 1"), "The window got no state.");
  assert.deepEqual(await run("states"), [{ type: "loading", grantsAccess: false }]);
  await manager.start();
  assert.deepEqual(await run("seatify.getState()"), { type: "unlicensed", grantsAccess: false });

  assert.deepEqual(await run('seatify.activate({ licenseKey: "KEY" })'), {
    error: { code: "network", message: "The API cannot be reached." },
  });
  assert.equal((await run("seatify.activate()")).error.code, null);
  assert.equal((await run("seatify.startTrial()")).error.code, "network");
  assert.deepEqual(await run("seatify.refresh()"), { error: null });
  fetch = () => net.fetch(`http://127.0.0.1:${server.address().port}`);
  const { error } = await run('seatify.activate({ licenseKey: "KEY" })');
  assert.deepEqual([error.code, error.retryAfterMs], ["rateLimited", 7000]);

  fetch = answerClaim;
  assert.deepEqual(
    await withRecordedNonce(() =>
      run(`seatify.activate({ licenseKey: "${licenseKey}", user: { externalRef: "user-42" } })`),
    ),
    { error: null },
  );
  assert.deepEqual(manager.storedUser, { externalRef: "user-42" });
  await waitFor(() => run("states.length === 3"), "The window did not get each state.");
  const state = await run("states.at(-1)");
  assert.equal(state.type, "licensed");
  assert.equal(state.license.name, "ATLAS Annual Subscription #0017");
  assert.ok(state.license.expiresAt instanceof Date);
  assert.ok(!JSON.stringify(state).includes(licenseKey), "The window got the license key.");
  assert.ok(!("user" in state.license));

  await run("end(); 0");
  fetch = noNetwork;
  await manager.forget();
  assert.equal((await run("seatify.getState()")).type, "unlicensed");
  assert.equal(await run("states.length"), 3);
  await manager.stop();

  // A new manager of the same product replaces the old one, also in an open window.
  await run("end = seatify.subscribe((state) => states.push(state)); 0");
  const next = newManager({ showLicenseKeyInWindows: true });
  fetch = answerClaim;
  await withRecordedNonce(() => next.activate({ licenseKey }));
  await waitFor(() => run('states.at(-1).type === "licensed"'), "The new manager sent no state.");
  assert.equal((await run("states.at(-1)")).license.licenseKey, licenseKey);
  await next.stop();

  window.destroy();
  fetch = noNetwork;
  await next.forget();
  server.close();
}
