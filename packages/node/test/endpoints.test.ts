import { LicenseClient, type LicenseClientOptions, type RequestOptions } from "@seatify/node";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { type Signing, TestServer, testDevice, testNow } from "./test-server.ts";

const check = {
  valid: true,
  status: "active",
  expired: false,
  reason: null,
  license: {
    id: "lic00000000000001",
    name: "CIRRUS Team Floating Devices #0007",
    expires_at: "2026-12-20T00:00:00Z",
    activated_at: "2026-01-22T01:50:56Z",
  },
  entitlements: [
    { code: "API_ACCESS", name: "API Access" },
    { code: "EXPORT_4K", name: "4K Export" },
  ],
  limits: { max_devices: 50, max_seats: null, max_processes: 4 },
  device: { id: "dev00000000000001", expires_at: "2026-09-26T13:44:45.123456789Z" },
  heartbeat: { required: true, interval_seconds: 3600, grace_seconds: 1800 },
  process: null,
  process_heartbeat: { tracked: true, interval_seconds: 300, grace_seconds: null },
};
const notFound = {
  valid: false,
  status: null,
  expired: false,
  reason: "license_not_found",
  license: null,
  entitlements: [],
  limits: null,
  device: null,
  heartbeat: null,
  process: null,
  process_heartbeat: null,
};
const spawned = {
  ...check,
  entitlements: [],
  process: { id: "prc00000000000001", pid: "4242", expires_at: "2026-09-26T13:27:43.5Z" },
};
const trial = {
  ...check,
  license: { ...check.license, name: null, trial: true },
  key: "TRIAL-7AB34-BAMJ7-SB9H4-QXJTT",
};
const checkedOut = {
  valid: true,
  reason: null,
  certificate: "-----BEGIN SEATIFY LICENSE FILE-----\nZmlsZQ==\n-----END SEATIFY LICENSE FILE-----",
  issued: "2027-01-15T08:00:00Z",
  expires_at: "2027-02-14T08:00:00Z",
  ttl: 2_592_000,
};
const other = { fingerprint: "other" };

const endpoints: {
  path: string;
  answer: object;
  sendsDetails?: boolean;
  hasKey?: boolean;
  hasProcess?: boolean;
  call: (
    client: LicenseClient,
    device?: { fingerprint: string },
    options?: RequestOptions,
  ) => Promise<unknown>;
}[] = [
  {
    path: "/v1/licenses/claim",
    answer: check,
    sendsDetails: true,
    hasKey: true,
    call: (client, device, options) => client.claim({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/licenses/validate",
    answer: check,
    sendsDetails: true,
    hasKey: true,
    call: (client, device, options) => client.validate({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/licenses/heartbeat",
    answer: check,
    sendsDetails: true,
    hasKey: true,
    call: (client, device, options) => client.heartbeat({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/licenses/release",
    answer: { released: true, reason: null },
    hasKey: true,
    call: (client, device, options) => client.release({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/licenses/check-out",
    answer: checkedOut,
    sendsDetails: true,
    hasKey: true,
    call: (client, device, options) => client.checkOut({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/licenses/start-trial",
    answer: trial,
    sendsDetails: true,
    call: (client, device, options) => client.startTrial(device && { device }, options),
  },
  {
    path: "/v1/processes/spawn",
    answer: spawned,
    hasKey: true,
    hasProcess: true,
    call: (client, device, options) =>
      client.spawnProcess({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/processes/heartbeat",
    answer: spawned,
    hasKey: true,
    hasProcess: true,
    call: (client, device, options) =>
      client.processHeartbeat({ licenseKey: "ATLAS-KEY", device }, options),
  },
  {
    path: "/v1/processes/exit",
    answer: { exited: true, reason: null },
    hasKey: true,
    hasProcess: true,
    call: (client, device, options) =>
      client.exitProcess({ licenseKey: "ATLAS-KEY", device }, options),
  },
];

function newServer(answer: object, changeSigning?: (signing: Signing) => void): TestServer {
  const server = new TestServer(JSON.stringify(answer));
  server.changeSigning = changeSigning ?? server.changeSigning;
  return server;
}

function newClient(server: TestServer, options?: Partial<LicenseClientOptions>): LicenseClient {
  return new LicenseClient({ ...server.options(), ...options });
}

function sentBody(server: TestServer): unknown {
  return JSON.parse(server.requests[0]!.init.body!);
}

beforeEach(() => {
  vi.useFakeTimers({ now: testNow });
  return () => vi.useRealTimers();
});

describe.each(endpoints)("$path", ({ path, answer, sendsDetails, hasKey, hasProcess, call }) => {
  const expectedBody = (device: object) => ({
    ...(hasKey && { key: "ATLAS-KEY" }),
    device,
    ...(hasProcess && { process: { pid: String(process.pid) } }),
  });

  test("posts the key and the device of the client", async () => {
    const server = newServer(answer);
    await call(newClient(server));

    const request = server.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url.pathname).toBe(path);
    expect(request.headers.get("Content-Type")).toBe("application/json");
    expect(request.headers.get("Seatify-Publishable-Key")).toBe("sfy_pk_test");
    expect(sentBody(server)).toEqual(expectedBody(testDevice));
  });

  test("sends the device of the request", async () => {
    const server = newServer(answer);
    await call(newClient(server), other);

    expect(sentBody(server)).toEqual(expectedBody(other));
  });

  test("sends the device of a function", async () => {
    const server = newServer(answer);
    await call(newClient(server, { device: async () => other }));

    expect(sentBody(server)).toEqual(expectedBody(other));
  });

  test("an error of the function reaches the caller, and no request is sent", async () => {
    const server = newServer(answer);
    const failure = new Error("The device cannot be read.");
    const device = () => {
      throw failure;
    };

    await expect(call(newClient(server, { device }))).rejects.toBe(failure);
    expect(server.requests).toHaveLength(0);
  });

  test("sends the application only where Seatify stores it", async () => {
    const server = newServer(answer);
    await call(newClient(server, { appVersion: "2.4.1", appBuild: "812" }));

    expect(sentBody(server)).toEqual({
      ...expectedBody(testDevice),
      ...(sendsDetails && { app: { version: "2.4.1", build: "812" } }),
    });
  });

  test("sends the platform only where Seatify stores it", async () => {
    const server = newServer(answer);
    await call(newClient(server, { omitPlatform: false }));

    const { device } = sentBody(server) as { device: { platform?: string; arch?: string } };
    expect(device.platform !== undefined).toBe(sendsDetails ?? false);
    expect(device.arch !== undefined).toBe(sendsDetails ?? false);
  });

  test("the application can end the request", async () => {
    const server = newServer(answer);

    await expect(
      call(newClient(server), undefined, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "network" });
    expect(server.requests).toHaveLength(0);
  });

  test("the answer of another path is refused", async () => {
    const server = newServer(answer, (signing) => {
      signing.target = "/v1/licenses/other";
    });

    await expect(call(newClient(server))).rejects.toMatchObject({ code: "invalidSignature" });
  });

  test("an answer without its required fields cannot be read", async () => {
    await expect(call(newClient(newServer({})))).rejects.toMatchObject({ code: "unreadableAnswer" });
  });
});

describe("the license check", () => {
  const validate = (answer: object) =>
    newClient(newServer(answer)).validate({ licenseKey: "ATLAS-KEY" });

  test("a valid answer has every value", async () => {
    expect(await validate(check)).toEqual({
      valid: true,
      status: "active",
      expired: false,
      reason: null,
      license: {
        id: "lic00000000000001",
        name: "CIRRUS Team Floating Devices #0007",
        expiresAt: new Date("2026-12-20T00:00:00Z"),
        activatedAt: new Date("2026-01-22T01:50:56Z"),
        trial: false,
      },
      entitlements: check.entitlements,
      limits: { maxDevices: 50, maxSeats: null, maxProcesses: 4 },
      device: { id: "dev00000000000001", expiresAt: new Date("2026-09-26T13:44:45.123Z") },
      heartbeat: { required: true, intervalMs: 3_600_000, graceMs: 1_800_000 },
      process: null,
      processHeartbeat: { tracked: true, intervalMs: 300_000, graceMs: null },
      signedAt: testNow,
    });
  });

  test("the answer to an unknown key has only the reason", async () => {
    expect(await validate(notFound)).toEqual({
      valid: false,
      status: null,
      expired: false,
      reason: "license_not_found",
      license: null,
      entitlements: [],
      limits: null,
      device: null,
      heartbeat: null,
      process: null,
      processHeartbeat: null,
      signedAt: testNow,
    });
  });

  test("a new status, a new reason and a new field do not fail", async () => {
    const answer = { ...check, valid: false, status: "archived", reason: "archived", color: "red" };

    expect(await validate(answer)).toMatchObject({
      valid: false,
      status: "archived",
      reason: "archived",
    });
  });

  test.each([
    ["no valid", { valid: undefined }],
    ["valid as a text", { valid: "true" }],
    ["no expired", { expired: undefined }],
    ["a reason that is a number", { reason: 1 }],
    ["no license ID", { license: { ...check.license, id: undefined } }],
    ["a license that is an array", { license: [] }],
    ["no entitlements", { entitlements: undefined }],
    ["an entitlement without a code", { entitlements: [{ name: "API Access" }] }],
    ["a limit that is a text", { limits: { ...check.limits, max_devices: "50" } }],
    ["no device ID", { device: { expires_at: null } }],
    ["no heartbeat required", { heartbeat: { interval_seconds: 3600 } }],
    ["no process tracked", { process_heartbeat: { interval_seconds: 300 } }],
    ["a process without its lease", { process: { id: "prc00000000000001", pid: "4242" } }],
    ["another date format", { license: { ...check.license, expires_at: "20 December 2026" } }],
    ["a date without a time zone", { license: { ...check.license, expires_at: "2026-12-20T00:00:00" } }],
    ["a date that does not exist", { license: { ...check.license, expires_at: "2026-13-20T00:00:00Z" } }],
  ])("an answer with %s cannot be read", async (_, change) => {
    await expect(validate({ ...check, ...change })).rejects.toMatchObject({
      code: "unreadableAnswer",
    });
  });

  test("a spawn has the process", async () => {
    const { process } = await newClient(newServer(spawned)).spawnProcess({ licenseKey: "ATLAS-KEY" });

    expect(process).toEqual({
      id: "prc00000000000001",
      processId: "4242",
      expiresAt: new Date("2026-09-26T13:27:43.500Z"),
    });
  });
});

test.each([" atlas-key\n", "\u00a0ATLAS-KEY\u0085"])("the license key %j is changed", async (licenseKey) => {
  const server = newServer(check);
  await newClient(server).claim({ licenseKey });

  expect(sentBody(server)).toMatchObject({ key: "ATLAS-KEY" });
});

test("a claim and a trial start send the user with the fields that are set", async () => {
  const user = { externalRef: "user-42", email: "ada@example.com", lastName: "Lovelace" };
  const expected = { external_ref: "user-42", email: "ada@example.com", last_name: "Lovelace" };

  const claimServer = newServer(check);
  await newClient(claimServer).claim({ licenseKey: "ATLAS-KEY", user });
  expect(sentBody(claimServer)).toEqual({ key: "ATLAS-KEY", device: testDevice, user: expected });

  const trialServer = newServer(trial);
  await newClient(trialServer).startTrial({ user });
  expect(sentBody(trialServer)).toEqual({ device: testDevice, user: expected });
});

test("the process ID of the request is sent", async () => {
  const server = newServer(spawned);
  await newClient(server).spawnProcess({ licenseKey: "ATLAS-KEY", processId: "worker-1" });

  expect(sentBody(server)).toMatchObject({ process: { pid: "worker-1" } });
});

describe("a trial start", () => {
  const startTrial = (answer: object) => newClient(newServer(answer)).startTrial();

  test("a running trial has the key and the check", async () => {
    expect(await startTrial(trial)).toMatchObject({
      licenseKey: "TRIAL-7AB34-BAMJ7-SB9H4-QXJTT",
      check: { valid: true, license: { trial: true }, signedAt: testNow },
    });
  });

  test("a running trial without a key cannot be read", async () => {
    await expect(startTrial({ ...trial, key: null })).rejects.toMatchObject({
      code: "unreadableAnswer",
    });
  });

  test("an ended trial has the key and the reason", async () => {
    const answer = { ...trial, valid: false, status: "expired", expired: true, reason: "expired" };

    expect(await startTrial(answer)).toMatchObject({
      licenseKey: "TRIAL-7AB34-BAMJ7-SB9H4-QXJTT",
      check: { valid: false, reason: "expired" },
    });
  });

  test("a refused start has no key", async () => {
    const answer = { ...notFound, reason: "trial_limit_reached", key: null };

    expect(await startTrial(answer)).toMatchObject({
      licenseKey: null,
      check: { valid: false, reason: "trial_limit_reached", license: null },
    });
  });
});

test("a refused release and a refused exit have the reason", async () => {
  const release = newClient(newServer({ released: false, reason: "not_claimed" }));
  expect(await release.release({ licenseKey: "ATLAS-KEY" })).toEqual({
    released: false,
    reason: "not_claimed",
    signedAt: testNow,
  });

  const exit = newClient(newServer({ exited: false, reason: "process_not_spawned" }));
  expect(await exit.exitProcess({ licenseKey: "ATLAS-KEY" })).toEqual({
    exited: false,
    reason: "process_not_spawned",
    signedAt: testNow,
  });
});

describe("a check-out", () => {
  const checkOut = (answer: object) =>
    newClient(newServer(answer)).checkOut({ licenseKey: "ATLAS-KEY" });

  test("a valid answer has the license file", async () => {
    expect(await checkOut(checkedOut)).toEqual({
      valid: true,
      reason: null,
      licenseFile: checkedOut.certificate,
      issuedAt: new Date("2027-01-15T08:00:00Z"),
      expiresAt: new Date("2027-02-14T08:00:00Z"),
      ttlMs: 2_592_000_000,
      signedAt: testNow,
    });
  });

  test("a refused check-out has only the reason", async () => {
    const answer = { valid: false, reason: "not_claimed", certificate: null, ttl: null };

    expect(await checkOut(answer)).toEqual({
      valid: false,
      reason: "not_claimed",
      licenseFile: null,
      issuedAt: null,
      expiresAt: null,
      ttlMs: null,
      signedAt: testNow,
    });
  });

  test.each(["certificate", "issued", "expires_at", "ttl"])(
    "a valid answer without the field %s cannot be read",
    async (field) => {
      await expect(checkOut({ ...checkedOut, [field]: null })).rejects.toMatchObject({
        code: "unreadableAnswer",
      });
    },
  );
});
