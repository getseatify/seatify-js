// This program runs in the main process of Electron, because Electron has its own cryptography and
// its own network code. It ends with the status 1 when a check fails. The program run.mjs starts it once for
// each module format.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "electron";
import originalFs from "original-fs";
import { checkEncryptedStore, checkEvents, checkWindows, startBeforeReady } from "./manager.mjs";

const answersUrl = new URL("../../../testdata/vectors/answers/", import.meta.url);
const licenseFilesUrl = new URL("../../../testdata/vectors/license-files/", import.meta.url);
const recordedUrl = new URL("../../../testdata/vectors/recorded/", import.meta.url);
const format = process.env.SEATIFY_TEST_CASE;
const seatify =
  format === "CommonJS"
    ? createRequire(import.meta.url)("@seatify/electron")
    : await import("@seatify/electron");

async function checkSharedAnswers({ LicenseClient }) {
  const files = readdirSync(answersUrl).filter((file) => file.endsWith(".json"));
  assert.notEqual(files.length, 0);

  for (const file of files) {
    const { request, response, signing_keys, expected } = JSON.parse(
      readFileSync(new URL(file, answersUrl), "utf8"),
    );
    const client = new LicenseClient({
      publishableKey: request.publishable_key,
      signingKeyId: request.signing_key_id,
      signingKeys: signing_keys,
      baseUrl: new URL(request.url).origin,
      fetch: async () => new Response(response.body, { headers: response.headers }),
    });

    const randomUUID = crypto.randomUUID;
    crypto.randomUUID = () => request.nonce;
    const result = await client.ping().then(
      () => null,
      (error) => error.code,
    );
    crypto.randomUUID = randomUUID;
    assert.equal(result, expected.error, file);
  }
}

async function checkSharedLicenseFiles({ openLicenseFile }) {
  const files = readdirSync(licenseFilesUrl).filter((file) => file.endsWith(".json"));
  assert.notEqual(files.length, 0);

  for (const file of files) {
    const vector = JSON.parse(readFileSync(new URL(file, licenseFilesUrl), "utf8"));
    const result = await openLicenseFile({
      licenseFile: vector.license_file,
      licenseKey: vector.license_key,
      signingKeys: vector.signing_keys,
      algorithm: vector.algorithm,
      device: () => {
        if (vector.fingerprint === null) {
          throw Object.assign(new Error(), { code: "fingerprintUnavailable" });
        }
        return { fingerprint: vector.fingerprint };
      },
    }).then(
      (contents) => contents.license.id,
      (error) => error.code,
    );
    assert.equal(result, vector.expected.error ?? vector.expected.contents.license.id, file);
  }
}

async function checkUpdate({ DistributionClient }) {
  const { request, response, signing_public_key } = JSON.parse(
    readFileSync(new URL("update-200.json", recordedUrl), "utf8"),
  );
  const client = new DistributionClient({
    productId: "y7gpv08uebd0aqsn",
    signingKeyId: request.signing_key_id,
    signingKeys: { [request.signing_key_id]: signing_public_key },
    baseUrl: "https://dist.seatify.test",
    fetch: async (url, init) => {
      assert.equal(url, request.url);
      assert.match(init.headers["User-Agent"], /^seatify-electron\//);
      return new Response(response.body, { headers: response.headers });
    },
  });

  const randomUUID = crypto.randomUUID;
  crypto.randomUUID = () => request.nonce;
  const { update } = await client.checkForUpdate({
    version: "1.0.0+build.7",
    licenseKey: request.license_key,
    platform: "darwin",
    arch: "arm64",
  });
  crypto.randomUUID = randomUUID;

  const file = fileURLToPath(new URL("update-200-artifact.bin", recordedUrl));
  await client.verify(update.artifact, file);
  await assert.rejects(client.verify(update.artifacts[1], file), { code: "invalidArtifact" });

  const folder = originalFs.mkdtempSync(path.join(tmpdir(), "seatify-"));
  const asarFile = path.join(folder, "update.asar");
  originalFs.copyFileSync(file, asarFile);
  await client.verify(update.artifact, asarFile);
  originalFs.rmSync(folder, { recursive: true });
}

const pingUnreachableAddress = ({ LicenseClient }) =>
  new LicenseClient({
    publishableKey: "sfy_pk_test",
    signingKeyId: "test",
    signingKeys: { test: "H191go886IAAznEPyOfPS90AWePb7/cseLHAxTud7wE=" },
    baseUrl: "http://127.0.0.1:1",
  }).ping();

async function checkDevice({ readSystemDevice }) {
  const { fingerprint } = await readSystemDevice();
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
}

async function checkRequestBody({ LicenseClient }) {
  const bodies = [];
  const server = createServer(async (request, response) => {
    assert.equal(request.headers["content-type"], "application/json");
    bodies.push(JSON.parse(Buffer.concat(await request.toArray()).toString()));
    response.writeHead(500).end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const client = new LicenseClient({
    publishableKey: "sfy_pk_test",
    signingKeyId: "test",
    signingKeys: { test: "H191go886IAAznEPyOfPS90AWePb7/cseLHAxTud7wE=" },
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    device: { fingerprint: "test-fingerprint", hostname: "Büro 🖥" },
  });
  await assert.rejects(client.validate({ licenseKey: "atlas-key" }), { code: "unexpectedStatus" });
  server.close();

  const { key, device } = bodies[0];
  assert.equal(key, "ATLAS-KEY");
  assert.equal(device.hostname, "Büro 🖥");
  assert.match(device.platform_version, /\d/);
  assert.match(device.arch, /^(amd64|arm64)$/);
}

async function checkNetwork({ LicenseClient }) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request);
    if (request.url === "/redirect/v1/ping") {
      response.writeHead(302, { Location: "/other" }).end();
    } else if (request.url === "/cached/v1/ping") {
      response.writeHead(500, { "Cache-Control": "max-age=60", "Set-Cookie": "a=b" }).end("{}");
    } else if (request.url === "/slow/v1/ping") {
      response.writeHead(200, { "Content-Length": "100" });
      response.write("{");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const ping = (path, timeoutMs) =>
    new LicenseClient({
      publishableKey: "sfy_pk_test",
      signingKeyId: "test",
      signingKeys: { test: "H191go886IAAznEPyOfPS90AWePb7/cseLHAxTud7wE=" },
      baseUrl: `http://127.0.0.1:${server.address().port}${path}`,
      timeoutMs,
    }).ping();

  await assert.rejects(ping("/cached"), { code: "unexpectedStatus", status: 500 });
  await assert.rejects(ping("/cached"), { code: "unexpectedStatus", status: 500 });
  assert.equal(requests.length, 2, "The second request came from the cache.");
  assert.equal(requests[1].headers.cookie, undefined);
  assert.match(requests[0].headers["user-agent"], /^seatify-electron\/\d+\.\d+\.\d+$/);

  await assert.rejects(ping("/redirect"), { code: "network" });
  assert.equal(requests.length, 3, "The redirect was followed.");

  await assert.rejects(
    ping("/slow", 200),
    (error) => error.code === "network" && error.cause.name === "TimeoutError",
  );

  server.closeAllConnections();
  server.close();
}

async function run(checkEarlyStart) {
  await app.whenReady();
  app.on("window-all-closed", () => {});
  await checkEarlyStart();
  await checkSharedAnswers(seatify);
  await checkSharedLicenseFiles(seatify);
  await checkUpdate(seatify);
  await checkDevice(seatify);
  await checkRequestBody(seatify);
  await checkNetwork(seatify);
  await checkEncryptedStore(seatify);
  await checkEvents(seatify);
  await checkWindows(seatify);
  console.log(`The ${format} build works in Electron ${process.versions.electron}.`);
}

function fail(error) {
  console.error(error);
  app.exit(1);
}

// Electron does not become ready while this file waits at its top level, so a client that waits for
// Electron here would never finish.
try {
  assert.equal(app.isReady(), false);
  await assert.rejects(pingUnreachableAddress(seatify), (error) => {
    assert.equal(error.code, "network");
    assert.match(error.cause.message, /when app is ready/);
    return true;
  });
  run(startBeforeReady(seatify)).then(() => app.exit(0), fail);
} catch (error) {
  fail(error);
}
