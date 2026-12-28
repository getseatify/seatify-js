import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  checkLicenseFile,
  DistributionClient,
  type LicenseCheck,
  LicenseClient,
  type LicenseFileAlgorithm,
  type LicenseFileContents,
  type LicenseUser,
  openLicenseFile,
  SeatifyError,
} from "@seatify/node";
import { describe, expect, test, vi } from "vitest";
import { hardwareFingerprint } from "../src/device.ts";
import { ResponseVerifier } from "../src/response-verifier.ts";
import { SigningKeys } from "../src/signing-keys.ts";

interface VectorRequestBody {
  key: string;
  device: { fingerprint: string; hostname: string };
  user?: { external_ref: string; email: string };
  process?: { pid: string };
}

interface VectorRequest {
  method: string;
  url: string;
  publishable_key: string;
  license_key?: string | null;
  signing_key_id: string;
  nonce: string;
  body?: VectorRequestBody | null;
}

interface VectorResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

interface AnswerVector {
  description: string;
  request: VectorRequest;
  signing_keys: Record<string, string>;
  response: VectorResponse;
  expected: { error: string | null; signed_at: string | null };
}

interface RecordedVector {
  request: VectorRequest;
  signing_public_key: string;
  response: VectorResponse;
}

interface FingerprintVector {
  hardware_id: string;
  expected: { error: string | null; fingerprint: string | null };
}

interface LicenseFileVector {
  license_file: string;
  license_key: string;
  signing_keys: Record<string, string>;
  algorithm: LicenseFileAlgorithm;
  fingerprint: string | null;
  expected: { error: string | null; contents: { license: object } | null };
}

const vectorsUrl = new URL("../../../testdata/vectors/", import.meta.url);

function readVector<T>(folder: string, file: string): T {
  return JSON.parse(readFileSync(new URL(`${folder}/${file}`, vectorsUrl), "utf8"));
}

function vectorFiles(folder: string): string[] {
  return readdirSync(new URL(folder, vectorsUrl)).filter((file) => file.endsWith(".json"));
}

function newVectorClient(
  request: VectorRequest,
  signingKeys: Record<string, string>,
  response: VectorResponse,
): LicenseClient {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(
    request.nonce as ReturnType<typeof crypto.randomUUID>,
  );

  return new LicenseClient({
    publishableKey: request.publishable_key,
    signingKeyId: request.signing_key_id,
    signingKeys,
    baseUrl: new URL(request.url).origin,
    device: request.body?.device,
    omitPlatform: true,
    fetch: async (url, init) => {
      const headers = new Headers(init.headers);
      expect(url).toBe(request.url);
      expect(init.method).toBe(request.method);
      expect(headers.get("Seatify-Publishable-Key")).toBe(request.publishable_key);
      expect(headers.get("Seatify-Signing-Key")).toBe(request.signing_key_id);
      expect(headers.get("Seatify-Nonce")).toBe(request.nonce);
      expect(JSON.parse(init.body ?? "null")).toEqual(request.body ?? null);

      return new Response(response.body, { status: response.status, headers: response.headers });
    },
  });
}

describe("shared answers", () => {
  test.each(vectorFiles("answers"))("%s", async (file) => {
    const vector = readVector<AnswerVector>("answers", file);
    const ping = newVectorClient(vector.request, vector.signing_keys, vector.response).ping();

    if (vector.expected.error !== null) {
      await expect(ping).rejects.toMatchObject({ code: vector.expected.error });
      return;
    }
    expect((await ping).signedAt).toEqual(new Date(vector.expected.signed_at!));
  });
});

describe("recorded signatures", () => {
  test.each(vectorFiles("recorded").filter((file) => file.includes("-200")))("%s", (file) => {
    const { request, response, signing_public_key } = readVector<RecordedVector>("recorded", file);
    const signingKeys = new SigningKeys({ [request.signing_key_id]: signing_public_key });
    const verifier = new ResponseVerifier(signingKeys, 0);
    const sent = { method: request.method, url: new URL(request.url), nonce: request.nonce };
    const headers = new Headers(response.headers);
    const body = Buffer.from(response.body);

    expect(response.status).toBe(200);
    expect(verifier.verify(sent, headers, body).toUTCString()).toBe(response.headers["date"]);
    expect(() => verifier.verify({ ...sent, nonce: "other-nonce" }, headers, body)).toThrow(
      expect.objectContaining({ code: "invalidSignature" }),
    );
  });
});

describe("recorded ping", () => {
  const recordedPing = (file: string) => {
    const vector = readVector<RecordedVector>("recorded", file);
    const signingKeys = { [vector.request.signing_key_id]: vector.signing_public_key };
    return newVectorClient(vector.request, signingKeys, vector.response).ping();
  };

  test("a valid answer has the product", async () => {
    expect((await recordedPing("ping-200.json")).product).toEqual({
      id: "y7gpv08uebd0aqsn",
      name: "Atlas Server",
      code: "ATLAS",
    });
  });

  test("an unknown signing key is an invalid request", async () => {
    await expect(recordedPing("ping-400-unknown-signing-key.json")).rejects.toMatchObject({
      code: "invalidRequest",
      message: "The request is not valid: The signing key is not known.",
      fields: {},
    });
  });

  test("an unknown publishable key is refused", async () => {
    await expect(recordedPing("ping-401.json")).rejects.toMatchObject({
      code: "invalidPublishableKey",
    });
  });
});

describe("shared fingerprints", () => {
  test.each(vectorFiles("fingerprints"))("%s", (file) => {
    const { hardware_id, expected } = readVector<FingerprintVector>("fingerprints", file);

    if (expected.error !== null) {
      expect(() => hardwareFingerprint(hardware_id)).toThrow(
        expect.objectContaining({ code: expected.error }),
      );
      return;
    }
    expect(hardwareFingerprint(hardware_id)).toBe(expected.fingerprint);
  });
});

function replay(file: string) {
  const { request, response, signing_public_key } = readVector<RecordedVector>(
    "recorded",
    `${file}.json`,
  );
  const signingKeys = { [request.signing_key_id]: signing_public_key };
  const { key, user, process } = request.body!;
  const licenseUser: LicenseUser | undefined = user && {
    externalRef: user.external_ref,
    email: user.email,
  };

  return {
    client: newVectorClient(request, signingKeys, response),
    licenseKey: key,
    user: licenseUser,
    processId: process?.pid,
  };
}

describe("recorded license checks", () => {
  const annual = "ATLAS Annual Subscription #0017";
  const floating = "CIRRUS Team Floating Devices #0007";
  type Recorded = ReturnType<typeof replay>;

  const claim = ({ client, ...request }: Recorded) => client.claim(request);
  const validate = ({ client, ...request }: Recorded) => client.validate(request);
  const heartbeat = ({ client, ...request }: Recorded) => client.heartbeat(request);
  const spawn = ({ client, ...request }: Recorded) => client.spawnProcess(request);
  const processHeartbeat = ({ client, ...request }: Recorded) => client.processHeartbeat(request);

  const cases: {
    file: string;
    call: (recorded: Recorded) => Promise<LicenseCheck>;
    reason?: string;
    status?: string;
    name?: string;
    hasDevice?: boolean;
    processId?: string;
  }[] = [
    { file: "claim-200", call: claim, status: "active", name: annual, hasDevice: true },
    { file: "validate-200", call: validate, status: "active", name: annual, hasDevice: true },
    { file: "validate-200-trial", call: validate, status: "active", hasDevice: true },
    { file: "validate-200-license-not-found", call: validate, reason: "license_not_found" },
    {
      file: "heartbeat-200-not-required",
      call: heartbeat,
      reason: "heartbeat_not_required",
      status: "active",
      name: annual,
    },
    {
      file: "spawn-200",
      call: spawn,
      status: "active",
      name: floating,
      hasDevice: true,
      processId: "1001",
    },
    {
      file: "spawn-200-process-limit-reached",
      call: spawn,
      reason: "process_limit_reached",
      status: "active",
      name: floating,
      hasDevice: true,
    },
    {
      file: "process-heartbeat-200",
      call: processHeartbeat,
      status: "active",
      name: floating,
      hasDevice: true,
      processId: "1001",
    },
    {
      file: "process-heartbeat-200-process-not-spawned",
      call: processHeartbeat,
      reason: "process_not_spawned",
      status: "active",
      name: floating,
      hasDevice: true,
    },
  ];

  test.each(cases)("$file", async ({ file, call, reason, status, name, hasDevice, processId }) => {
    const check = await call(replay(file));

    expect(check).toMatchObject({
      valid: reason === undefined,
      reason: reason ?? null,
      status: status ?? null,
    });
    expect(check.license?.name ?? undefined).toBe(name);
    expect(check.device !== null).toBe(hasDevice ?? false);
    expect(check.process?.processId).toBe(processId);
  });
});

describe("recorded trial starts", () => {
  const licenseKey = "TRIAL-HPXVK-WYZDZ-ZVS24-H36SD-Z4J8Z";

  test.each([
    { file: "start-trial-200", licenseKey, reason: null, trial: true },
    { file: "start-trial-200-again", licenseKey, reason: null, trial: true },
    {
      file: "start-trial-200-expired",
      licenseKey: "TRIAL-PA27T-S39ST-2827P-T7Z4W-A63PX",
      reason: "expired",
      trial: true,
    },
    {
      file: "start-trial-200-trial-not-enabled",
      licenseKey: null,
      reason: "trial_not_enabled",
      trial: undefined,
    },
  ])("$file", async ({ file, licenseKey, reason, trial }) => {
    const { client, user } = replay(file);
    const start = await client.startTrial({ user });

    expect(start).toMatchObject({ licenseKey, check: { valid: reason === null, reason } });
    expect(start.check.license?.trial).toBe(trial);
  });
});

test.each([
  { file: "release-200", reason: null },
  { file: "release-200-not-claimed", reason: "not_claimed" },
  { file: "release-200-release-not-allowed", reason: "release_not_allowed" },
])("recorded $file", async ({ file, reason }) => {
  const { client, licenseKey } = replay(file);

  expect(await client.release({ licenseKey })).toMatchObject({ released: reason === null, reason });
});

test.each([
  { file: "exit-200", reason: null },
  { file: "exit-200-process-not-spawned", reason: "process_not_spawned" },
])("recorded $file", async ({ file, reason }) => {
  const { client, licenseKey, processId } = replay(file);

  expect(await client.exitProcess({ licenseKey, processId })).toMatchObject({
    exited: reason === null,
    reason,
  });
});

// The contents are written as the JSON of the file again, so the test compares every value with the test
// data and does not use the reader of the SDK for the expected values.
function contentsJson({ meta, license, ...contents }: LicenseFileContents): object {
  const date = (value: Date | null) => value && value.toISOString().replace(".000Z", "Z");
  const seconds = (value: number | null) => value && value / 1000;

  return {
    meta: {
      issued: date(meta.issuedAt),
      expiry: date(meta.expiresAt),
      ttl: seconds(meta.ttlMs),
      scope: meta.scope && { fingerprint_hash: meta.scope.fingerprintHash },
    },
    license: {
      id: license.id,
      name: license.name,
      key_hash: license.keyHash,
      expires_at: date(license.expiresAt),
      activated_at: date(license.activatedAt),
      status: license.status,
      expired: license.expired,
      trial: license.trial,
    },
    limits: {
      max_devices: contents.limits.maxDevices,
      max_seats: contents.limits.maxSeats,
      max_processes: contents.limits.maxProcesses,
    },
    entitlements: contents.entitlements,
    heartbeat: {
      required: contents.heartbeat.required,
      interval_seconds: seconds(contents.heartbeat.intervalMs),
      grace_seconds: seconds(contents.heartbeat.graceMs),
    },
    ...(contents.processHeartbeat && {
      process_heartbeat: {
        tracked: contents.processHeartbeat.tracked,
        interval_seconds: seconds(contents.processHeartbeat.intervalMs),
        grace_seconds: seconds(contents.processHeartbeat.graceMs),
      },
    }),
    expiration: {
      strategy: contents.expiration.strategy,
      grace_period_seconds: seconds(contents.expiration.gracePeriodMs),
    },
  };
}

describe("shared license files", () => {
  test.each(vectorFiles("license-files"))("%s", async (file) => {
    const vector = readVector<LicenseFileVector>("license-files", file);
    const { fingerprint, expected } = vector;
    const opened = openLicenseFile({
      licenseFile: vector.license_file,
      licenseKey: vector.license_key,
      signingKeys: vector.signing_keys,
      algorithm: vector.algorithm,
      device: () => {
        if (fingerprint === null) {
          throw new SeatifyError("fingerprintUnavailable", "The test has no fingerprint.");
        }
        return { fingerprint };
      },
    });

    if (expected.error !== null) {
      await expect(opened).rejects.toMatchObject({ code: expected.error });
      return;
    }
    // The worked examples have no field trial, and the SDK must read it as false.
    const { license, ...contents } = expected.contents!;
    expect(contentsJson(await opened)).toEqual({ ...contents, license: { trial: false, ...license } });
  });
});

describe("recorded check-outs", () => {
  test.each<{ file: string; algorithm: LicenseFileAlgorithm; trial: boolean }>([
    { file: "check-out-200-plain", algorithm: "plain", trial: false },
    { file: "check-out-200-encrypted", algorithm: "encrypted", trial: false },
    { file: "check-out-200-trial", algorithm: "plain", trial: true },
  ])("$file", async ({ file, algorithm, trial }) => {
    const { client, licenseKey } = replay(file);
    const { request, signing_public_key } = readVector<RecordedVector>("recorded", `${file}.json`);
    const checkOut = await client.checkOut({ licenseKey });
    expect(checkOut).toMatchObject({ valid: true, reason: null });

    const contents = await openLicenseFile({
      licenseFile: checkOut.licenseFile!,
      licenseKey,
      signingKeys: { [request.signing_key_id]: signing_public_key },
      algorithm,
      device: request.body!.device,
    });

    expect(contents.license.trial).toBe(trial);
    expect(contents.meta.scope).not.toBeNull();
    expect(contents.meta).toMatchObject({
      issuedAt: checkOut.issuedAt,
      expiresAt: checkOut.expiresAt,
      ttlMs: checkOut.ttlMs,
    });
    expect(checkLicenseFile(contents, { now: checkOut.signedAt }).valid).toBe(true);
  });

  test.each([
    { file: "check-out-200-not-claimed", reason: "not_claimed" },
    {
      file: "check-out-200-offline-validation-not-enabled",
      reason: "offline_validation_not_enabled",
    },
  ])("$file", async ({ file, reason }) => {
    const { client, licenseKey } = replay(file);

    expect(await client.checkOut({ licenseKey })).toMatchObject({
      valid: false,
      reason,
      licenseFile: null,
    });
  });
});

describe("recorded update checks", () => {
  const checkForUpdate = (file: string, version: string, productId = "y7gpv08uebd0aqsn") => {
    const vector = readVector<RecordedVector>("recorded", `${file}.json`);
    const { request, response } = vector;
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      request.nonce as ReturnType<typeof crypto.randomUUID>,
    );
    const client = new DistributionClient({
      productId,
      signingKeyId: request.signing_key_id,
      signingKeys: { [request.signing_key_id]: vector.signing_public_key },
      baseUrl: "https://dist.seatify.test",
      fetch: async (url, init) => {
        const headers = new Headers(init.headers);
        expect(url).toBe(request.url);
        expect(init.method).toBe(request.method);
        expect(headers.get("Seatify-License-Key")).toBe(request.license_key ?? null);
        expect(headers.get("Seatify-Publishable-Key")).toBeNull();

        return new Response(response.body, { status: response.status, headers: response.headers });
      },
    });
    const licenseKey = request.license_key ?? undefined;

    return {
      client,
      check: client.checkForUpdate({ version, licenseKey, platform: "darwin", arch: "arm64" }),
    };
  };

  test("update-200", async () => {
    const { client, check } = checkForUpdate("update-200", "1.0.0+build.7");
    const { valid, current, update } = await check;
    expect({ valid, current }).toEqual({ valid: true, current: "1.0.0+build.7" });
    expect(update).toMatchObject({ version: "1.2.0", artifact: { arch: "universal" } });
    expect(update!.artifacts).toHaveLength(3);

    const file = fileURLToPath(new URL("recorded/update-200-artifact.bin", vectorsUrl));
    await client.verify(update!.artifact!, file);
    await expect(client.verify(update!.artifacts[1]!, file)).rejects.toMatchObject({
      code: "invalidArtifact",
    });
  });

  test("update-200-no-update", async () => {
    expect(await checkForUpdate("update-200-no-update", "99.0.0").check).toMatchObject({
      valid: true,
      reason: null,
      current: "99.0.0",
      update: null,
    });
  });

  test("update-200-product-mismatch", async () => {
    expect(await checkForUpdate("update-200-product-mismatch", "1.0.0").check).toMatchObject({
      valid: false,
      reason: "product_mismatch",
      update: null,
    });
  });

  test("update-401", async () => {
    await expect(checkForUpdate("update-401", "1.0.0").check).rejects.toMatchObject({
      code: "invalidLicenseKey",
    });
  });

  test("update-404", async () => {
    const { check } = checkForUpdate("update-404", "1.0.0", "zzzzzzzzzzzzzzzz");
    await expect(check).rejects.toMatchObject({ code: "productNotFound" });
  });
});
