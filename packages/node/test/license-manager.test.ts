import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ImportLicenseRequest,
  LicenseManager,
  type LicenseManagerOptions,
  type LicenseState,
} from "@seatify/node";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoredLicense } from "../src/stored-license.ts";
import { buildLicenseFile, testLicenseKey } from "./license-file-builder.ts";
import {
  checkOutAnswer,
  checkOutRefusedAnswer,
  day,
  expectState,
  expectUnverified,
  heartbeatAndProcessAnswer,
  heartbeatAnswer,
  hour,
  ManagerHarness,
  minute,
  notFoundAnswer,
  processAnswer,
  refusedAnswer,
  second,
  suspendedAnswer,
  testUser,
  trialAnswer,
  trialEndedAnswer,
  trialSuspendedAnswer,
  validAnswer,
} from "./manager-harness.ts";
import { testDevice, testNow, TestServer } from "./test-server.ts";

const licenseFile = buildLicenseFile();
const heartbeatFile = buildLicenseFile({ heartbeatRequired: true });
const processesFile = buildLicenseFile({ processesTracked: true });
const noProcessesFile = buildLicenseFile({ processesTracked: false });
const damagedFile = buildLicenseFile({ isDamaged: true });
const trialFile = buildLicenseFile({ licenseExpiresAt: "2027-01-29T08:00:00Z", trial: true });
const trialExpiresAt = new Date("2027-01-29T08:00:00Z");
const fileExpiresAt = new Date("2027-02-14T08:00:00Z");
const licenseKey = testLicenseKey;

const after = (date: Date, ms: number) => new Date(date.getTime() + ms);

let h: ManagerHarness;
beforeEach(() => {
  h = new ManagerHarness();
});
afterEach(() => h.close());

describe("the options", () => {
  const { maxClockSkewMs, ...options } = new TestServer("").options();
  const newManager = (changes: object) =>
    new LicenseManager({ ...options, productId: "prod000000000001", ...changes });

  test.each([
    ["no product ID", { productId: "" }, TypeError],
    ["an unknown algorithm", { licenseFileAlgorithm: "none" }, TypeError],
    ["an unknown key ID", { signingKeyId: "other" }, expect.objectContaining({ code: "invalidSigningKey" })],
    ["no time between two validations", { refreshIntervalMs: 0 }, RangeError],
    ["a wait that is not a number", { retryIntervalMs: Number.NaN }, RangeError],
  ])("%s is an error", (_, changes, error) => {
    expect(() => newManager(changes)).toThrow(error);
  });

  test("a request of the manager stops waiting after 15 seconds", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.delays["claim"] = hour;
    const result = h
      .manager()
      .activate({ licenseKey })
      .then(
        () => "activated",
        (error) => error.cause.name,
      );
    let ended = "";
    void result.then((name) => (ended = name));

    await h.advance(15 * second - 1);
    expect(ended).toBe("");
    await h.advance(1);
    expect(ended).toBe("TimeoutError");
  });
});

describe("start", () => {
  test("the state is loading before the start", () => {
    expectState(h.manager(), "loading");
  });

  test("without a stored license, the state is unlicensed", async () => {
    expectState(await h.startedManager(), "unlicensed");
    expect(h.paths).toEqual([]);
  });

  test("a valid stored file grants access without the network", async () => {
    await h.save({ licenseFile });
    h.goOffline();
    h.setClock(after(testNow, day));

    const { license } = expectState(await h.startedManager(), "licensed");

    expect(license).toMatchObject({
      licenseKey,
      user: testUser,
      name: "ATLAS Perpetual Desktop #0016",
      verifiedAt: testNow,
      licenseFileExpiresAt: fileExpiresAt,
    });
    expect(license.entitlements.map(({ code }) => code)).toEqual(["API_ACCESS", "AUDIT_LOG"]);
    expect((await h.stored()).latestSeenAt).toEqual(after(testNow, day));
  });

  test("a start from a valid file validates in the background", async () => {
    await h.save({ licenseFile });
    h.answers["validate"] = suspendedAnswer;
    h.delays["validate"] = second;

    const manager = await h.startedManager();

    expectState(manager, "licensed");
    await h.advance(2 * second);
    expect(expectState(manager, "refused").reason).toBe("suspended");
    expect(h.paths).toEqual(["validate"]);
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("a refusal has the license of the answer", async () => {
    await h.save();
    h.answers["validate"] = suspendedAnswer;

    expect(expectState(await h.startedManager(), "refused")).toMatchObject({
      reason: "suspended",
      license: {
        id: "lic00000000000001",
        status: "suspended",
        licenseKey,
        user: testUser,
        verifiedAt: testNow,
        licenseFileExpiresAt: null,
      },
    });
  });

  test("a refusal without a license has no license", async () => {
    await h.save();
    h.answers["validate"] = notFoundAnswer;

    expect(expectState(await h.startedManager(), "refused")).toMatchObject({
      reason: "license_not_found",
      license: null,
    });
  });

  test.each([
    ["suspended", suspendedAnswer],
    ["not found", notFoundAnswer],
    ["trial ended", trialEndedAnswer],
  ])("a start without a network shows the stored refusal: %s", async (_, answer) => {
    await h.save({ licenseFile });
    h.answers["validate"] = answer;
    const online = await h.startedManager();
    await h.advance(0);
    expect(online.state.grantsAccess).toBe(false);

    h.goOffline();
    const offline = await h.startedManager();

    expect(offline.state).toEqual(online.state);
  });

  test("a valid answer removes the stored refusal", async () => {
    await h.save();
    h.answers["validate"] = suspendedAnswer;
    const manager = await h.startedManager();
    expect((await h.stored()).refusal).not.toBeNull();

    h.answers["validate"] = validAnswer;
    await manager.refresh();

    expectState(manager, "licensed");
    expect((await h.stored()).refusal).toBeNull();
  });

  test("a copy over the process limit is never licensed, and its file stays", async () => {
    await h.save({ licenseFile, processHeartbeatIntervalMs: 300 * second });
    h.answers["validate"] = processAnswer;
    h.answers["processes/spawn"] = {
      ...processAnswer,
      valid: false,
      reason: "process_limit_reached",
    };
    const manager = h.manager();
    const states: LicenseState[] = [];
    manager.subscribe((state) => states.push(state));

    await manager.start();
    await h.advance(0);

    expect(expectState(manager, "refused").reason).toBe("process_limit_reached");
    expect(states.filter(({ grantsAccess }) => grantsAccess)).toEqual([]);
    expect(await h.stored()).toMatchObject({ refusal: null, licenseFile });

    h.goOffline();
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expect(expectState(manager, "refused").reason).toBe("process_limit_reached");
  });

  test("without an algorithm, the start validates online", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;

    expect(expectState(await h.startedManager(), "licensed").license).toMatchObject({
      name: "CIRRUS Team Floating Devices #0007",
      verifiedAt: testNow,
      licenseFileExpiresAt: null,
    });
    expect(h.paths).toEqual(["validate"]);
  });

  test("without a network and without a file, the state is unverified", async () => {
    await h.save();
    h.goOffline();

    expectUnverified(await h.startedManager(), "network");
  });

  test("a signal ends the wait of the start", async () => {
    await h.save();
    h.delays["validate"] = minute;
    const controller = new AbortController();
    const manager = h.manager();

    const start = manager.start({ signal: controller.signal });
    await h.advance(3 * second);
    expectState(manager, "loading");
    controller.abort();
    await start;

    expectUnverified(manager, "network");
  });

  test.each<[string, Date, Partial<StoredLicense>, string]>([
    ["an expired file", after(fileExpiresAt, second), {}, "licenseFileExpired"],
    ["a clock that moved back", testNow, { latestSeenAt: after(testNow, 7 * day) }, "clockMovedBack"],
  ])("%s without a network is unverified", async (_, now, changes, code) => {
    await h.save({ licenseFile, ...changes });
    h.goOffline();
    h.setClock(now);

    expectUnverified(await h.startedManager(), code);
  });

  test("a start with an expired file stores a new file", async () => {
    await h.save({ licenseFile });
    h.setClock(after(fileExpiresAt, second));
    const newFile = buildLicenseFile({
      issued: "2027-02-14T08:00:00Z",
      expiry: "2027-03-16T08:00:00Z",
    });
    h.answers["check-out"] = checkOutAnswer(newFile);

    const { license } = expectState(await h.startedManager(), "licensed");

    expect(h.paths).toEqual(["validate", "check-out"]);
    expect(license.licenseFileExpiresAt).toEqual(new Date("2027-03-16T08:00:00Z"));
    expect((await h.stored()).licenseFile).toBe(newFile);
  });

  test("a file that shows an expired license is refused without a network", async () => {
    await h.save({ licenseFile: buildLicenseFile({ licenseExpiresAt: "2027-01-01T00:00:00Z" }) });
    h.goOffline();

    expect(expectState(await h.startedManager(), "refused").reason).toBe("expired");
  });

  test.each([
    ["the policy gives no file", checkOutRefusedAnswer("offline_validation_not_enabled")],
    ["the check-out fails", undefined],
  ])("a damaged stored file is removed: %s", async (_, answer) => {
    await h.save({ licenseFile: damagedFile });
    h.answers["check-out"] = answer;

    const { license } = expectState(await h.startedManager(), "licensed");

    expect(license.licenseFileExpiresAt).toBeNull();
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("a damaged stored file is removed without a network", async () => {
    await h.save({ licenseFile: damagedFile });
    h.goOffline();

    expectUnverified(await h.startedManager(), "network");
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("a file stays when the device cannot be read", async () => {
    const file = buildLicenseFile({ fingerprint: testDevice.fingerprint });
    await h.save({ licenseFile: file });
    const error = new Error("The device has no serial number.");
    h.options.device = () => {
      throw error;
    };

    expect(expectState(await h.startedManager(), "unverified").error).toBe(error);
    expect((await h.stored()).licenseFile).toBe(file);
  });

  test("a store that cannot be read is its own state", async () => {
    await h.save({ licenseFile });
    h.store.failing.add("load");
    const manager = await h.startedManager();

    expect(expectState(manager, "storageUnavailable").error).toMatchObject({
      code: "storageUnavailable",
      cause: h.store.error,
    });

    h.store.failing.clear();
    await manager.start();
    expectState(manager, "licensed");
  });

  test.each<[string, Partial<StoredLicense>]>([
    ["heartbeats", { heartbeatIntervalMs: hour }],
    ["processes", { processHeartbeatIntervalMs: 300 * second }],
    ["both", { heartbeatIntervalMs: hour, processHeartbeatIntervalMs: 300 * second }],
  ])("a valid file grants no access without a network under %s", async (_, changes) => {
    await h.save({ licenseFile, ...changes });
    h.goOffline();

    const manager = await h.startedManager();
    expectUnverified(manager, "network");
    await h.advance(0);
    expectUnverified(manager, "network");
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expectUnverified(manager, "network");
  });
});

describe("activate", () => {
  test("an activation stores the key, the user and the file", async () => {
    const manager = h.manager();

    await manager.activate({ licenseKey: "  atlas-7ab34-bamj7-sb9h4-qxjtt\n", user: testUser });

    expect(expectState(manager, "licensed").license).toMatchObject({
      licenseKey,
      user: testUser,
      verifiedAt: testNow,
      licenseFileExpiresAt: fileExpiresAt,
    });
    expect(h.paths).toEqual(["claim", "check-out"]);
    expect(h.sentKeys).toEqual([licenseKey, licenseKey]);
    expect(await h.stored()).toEqual({
      licenseKey,
      user: testUser,
      latestSeenAt: testNow,
      licenseFile,
      heartbeatIntervalMs: null,
      processHeartbeatIntervalMs: null,
      trial: false,
      refusal: null,
      unknownFields: {},
    });
  });

  test("an activation opens an encrypted file for this device", async () => {
    h.options.licenseFileAlgorithm = "encrypted";
    const file = buildLicenseFile({
      algorithm: "encrypted",
      fingerprint: testDevice.fingerprint,
    });
    h.answers["check-out"] = checkOutAnswer(file);
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expect(expectState(manager, "licensed").license.licenseFileExpiresAt).toEqual(fileExpiresAt);
    expect((await h.stored()).licenseFile).toBe(file);
  });

  test.each<[string, () => void, object]>([
    [
      "the claim is refused",
      () => (h.answers["claim"] = suspendedAnswer),
      { code: "licenseRefused", reason: "suspended" },
    ],
    [
      "the check-out is refused",
      () => (h.answers["check-out"] = checkOutRefusedAnswer("suspended")),
      { code: "licenseRefused", reason: "suspended" },
    ],
    [
      "the algorithm is wrong",
      () => (h.options.licenseFileAlgorithm = "encrypted"),
      { code: "invalidLicenseFile" },
    ],
    ["there is no network", () => h.goOffline(), { code: "network" }],
    ["the store fails", () => h.store.failing.add("save"), { code: "storageUnavailable" }],
  ])("a failed activation keeps the state: %s", async (_, change, error) => {
    change();
    const manager = await h.startedManager();

    await expect(manager.activate({ licenseKey })).rejects.toMatchObject(error);

    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
    expect(manager.lastError).toBeNull();
  });

  test.each([
    ["the policy gives no file", checkOutRefusedAnswer("offline_validation_not_enabled")],
    ["the check-out fails", undefined],
  ])("an activation without a file is licensed: %s", async (_, answer) => {
    h.answers["check-out"] = answer;
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expect(expectState(manager, "licensed").license.licenseFileExpiresAt).toBeNull();
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("a manager without an algorithm checks out no file", async () => {
    h.options.licenseFileAlgorithm = undefined;
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expectState(manager, "licensed");
    expect(h.paths).toEqual(["claim"]);
  });

  test("the first answer corrects a clock that is behind, and the lease still runs", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.setClock(after(testNow, -3 * hour));
    h.answers["claim"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expectState(manager, "licensed");
    expect(await h.stored()).toMatchObject({
      heartbeatIntervalMs: hour,
      processHeartbeatIntervalMs: 300 * second,
    });
  });

  test("an activation over the process limit is refused without an error", async () => {
    h.answers["claim"] = processAnswer;
    h.answers["processes/spawn"] = {
      ...processAnswer,
      valid: false,
      reason: "process_limit_reached",
    };
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expect(expectState(manager, "refused").reason).toBe("process_limit_reached");
    expect((await h.stored()).licenseFile).toBe(licenseFile);
  });

  test("an activation of another key changes the stored license", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const manager = await h.startedManager();

    await manager.activate({ licenseKey: " other-key ", user: { externalRef: "user-7" } });

    expect(manager.storedLicenseKey).toBe("OTHER-KEY");
    expect(manager.storedUser).toEqual({ externalRef: "user-7" });
    expect((await h.stored()).licenseKey).toBe("OTHER-KEY");
  });

  test("a released device is activated again with the stored license", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    h.answers["validate"] = refusedAnswer("not_claimed");
    const manager = await h.startedManager();
    expect(expectState(manager, "refused").reason).toBe("not_claimed");

    await manager.activate({ licenseKey: manager.storedLicenseKey!, user: manager.storedUser });

    expectState(manager, "licensed");
    expect(h.paths).toEqual(["validate", "claim"]);
    expect((await h.stored()).user).toEqual(testUser);
  });
});

describe("refresh", () => {
  test.each([
    ["suspended", suspendedAnswer],
    ["license_not_found", notFoundAnswer],
    ["not_claimed", refusedAnswer("not_claimed")],
    ["device_required", refusedAnswer("device_required")],
    ["new_reason", refusedAnswer("new_reason")],
    ["suspended", { ...suspendedAnswer, limits: null }],
  ])("the refusal %s removes the file and keeps the key", async (reason, answer) => {
    await h.save({ licenseFile });
    const manager = await h.startedManager();
    await h.advance(0);
    h.answers["validate"] = answer;

    await manager.refresh();

    expect(expectState(manager, "refused").reason).toBe(reason);
    expect(await h.stored()).toMatchObject({ licenseKey, licenseFile: null });

    h.goOffline();
    await manager.start();
    expect(expectState(manager, "refused").reason).toBe(reason);
  });

  test("without a network, the license of the file stays", async () => {
    await h.save({ licenseFile });
    const manager = await h.startedManager();
    await h.advance(0);
    h.goOffline();

    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });

    expect(expectState(manager, "licensed").license.verifiedAt).toEqual(testNow);
  });

  test("without a network and without a file, the state is unverified", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const manager = await h.startedManager();
    expectState(manager, "licensed");
    h.goOffline();

    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });

    expectUnverified(manager, "network");
  });

  test("an answer without a valid signature is handled like a network error", async () => {
    await h.save({ licenseFile });
    h.answers["validate"] = suspendedAnswer;
    h.server.changeAnswer = ({ headers }) => headers.delete("Seatify-Signature");
    const manager = await h.startedManager();

    await expect(manager.refresh()).rejects.toMatchObject({ code: "invalidSignature" });

    expectState(manager, "licensed");
    expect((await h.stored()).licenseFile).toBe(licenseFile);
  });

  test("a failed check-out keeps the old file", async () => {
    await h.save({ licenseFile });
    h.answers["check-out"] = undefined;
    const manager = await h.startedManager();

    await manager.refresh();

    expect(expectState(manager, "licensed").license.licenseFileExpiresAt).toEqual(fileExpiresAt);
    expect((await h.stored()).licenseFile).toBe(licenseFile);
  });

  test("a refused check-out removes the file", async () => {
    await h.save({ licenseFile });
    h.answers["check-out"] = checkOutRefusedAnswer("suspended");
    const manager = await h.startedManager();

    await manager.refresh();

    expect(expectState(manager, "refused").reason).toBe("suspended");
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("the calls send no request without a stored license", async () => {
    const manager = h.manager();

    await manager.refresh();
    await manager.release();
    await manager.stop();

    expect(h.paths).toEqual([]);
  });

  test("a refresh that cannot be stored is its own state", async () => {
    await h.save({ licenseFile });
    const manager = await h.startedManager();
    await h.advance(0);
    h.store.failing.add("save");

    await expect(manager.refresh()).rejects.toMatchObject({ code: "storageUnavailable" });

    expectState(manager, "storageUnavailable");
    expect(manager.storedLicenseKey).toBeNull();
    expect(manager.storedUser).toBeNull();
  });
});

describe("the leases", () => {
  const notClaimed = { ...refusedAnswer("not_claimed"), heartbeat: heartbeatAnswer.heartbeat };

  test("a start from the file sends a heartbeat and spawns before it returns", async () => {
    await h.save({
      licenseFile,
      heartbeatIntervalMs: hour,
      processHeartbeatIntervalMs: 300 * second,
    });
    h.answers["validate"] = undefined;
    h.answers["heartbeat"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;

    expectState(await h.startedManager(), "licensed");
    expect(h.paths.slice(0, 2)).toEqual(["heartbeat", "processes/spawn"]);
  });

  test.each([
    ["with a network", heartbeatAnswer],
    ["without a network", undefined],
  ])("a license file with heartbeats needs a confirmed lease: %s", async (_, answer) => {
    await h.save({ licenseFile: heartbeatFile });
    h.answers = { heartbeat: answer };

    const manager = await h.startedManager();
    await h.advance(0);

    expectState(manager, answer ? "licensed" : "unverified");
    expect((await h.stored()).heartbeatIntervalMs).toBe(hour);

    await manager.stop();
    expect(h.paths.at(0)).toBe("heartbeat");
    expect(h.paths.at(-1)).toBe("release");
  });

  test.each([
    ["starts", licenseFile, heartbeatAnswer, heartbeatFile, "unverified"],
    ["stops", heartbeatFile, validAnswer, licenseFile, "licensed"],
  ] as const)(
    "a start without a network follows a policy that %s requiring heartbeats",
    async (_, oldFile, answer, newFile, type) => {
      await h.save({ licenseFile: oldFile });
      h.answers["validate"] = answer;
      h.answers["check-out"] = checkOutAnswer(newFile);
      h.answers["heartbeat"] =
        answer === heartbeatAnswer ? answer : refusedAnswer("heartbeat_not_required");
      const manager = await h.startedManager();
      await h.advance(0);
      expectState(manager, "licensed");
      expect((await h.stored()).licenseFile).toBe(newFile);
      await manager.stop();

      h.goOffline();
      expectState(await h.startedManager(), type);
    },
  );

  test.each([
    ["with a network", processAnswer],
    ["without a network", undefined],
  ])("a license file with processes needs a confirmed lease: %s", async (_, answer) => {
    await h.save({ licenseFile: processesFile });
    h.answers = { "processes/spawn": answer };

    const manager = await h.startedManager();
    await h.advance(0);

    expectState(manager, answer ? "licensed" : "unverified");
    expect((await h.stored()).processHeartbeatIntervalMs).toBe(300 * second);
    expect(h.paths[0]).toBe("processes/spawn");
  });

  test("a license file replaces the stored process interval", async () => {
    await h.save({ licenseFile: processesFile, processHeartbeatIntervalMs: day });
    h.goOffline();

    expectState(await h.startedManager(), "unverified");
    expect((await h.stored()).processHeartbeatIntervalMs).toBe(300 * second);
  });

  // A license keeps its own process limit after its policy stops tracking processes. A spawn is then refused,
  // so the limit must not make the manager wait for a lease.
  test("a license file with only a process limit grants access without a network", async () => {
    await h.save({ licenseFile: noProcessesFile });
    h.goOffline();

    const manager = await h.startedManager();
    await h.advance(0);

    expect(expectState(manager, "licensed").license.limits?.maxProcesses).toBe(1);
    expect(h.paths).toEqual(["validate"]);
  });

  test.each([
    ["starts", noProcessesFile, processAnswer, processesFile, "unverified"],
    ["starts, with an older file,", licenseFile, processAnswer, processesFile, "unverified"],
    ["stops", processesFile, validAnswer, noProcessesFile, "licensed"],
  ] as const)(
    "a start without a network follows a policy that %s tracking processes",
    async (_, oldFile, answer, newFile, type) => {
      await h.save({ licenseFile: oldFile });
      h.answers["validate"] = answer;
      h.answers["check-out"] = checkOutAnswer(newFile);
      h.answers["processes/spawn"] =
        answer === processAnswer ? answer : refusedAnswer("process_tracking_not_enabled");
      const manager = await h.startedManager();
      await h.advance(0);
      expectState(manager, "licensed");
      expect((await h.stored()).licenseFile).toBe(newFile);
      await manager.stop();

      h.goOffline();
      expectState(await h.startedManager(), type);
    },
  );

  test("a lease that ended is claimed again, and the process is spawned again", async () => {
    await h.save({
      licenseFile,
      heartbeatIntervalMs: hour,
      processHeartbeatIntervalMs: 300 * second,
    });
    h.answers["validate"] = undefined;
    h.answers["heartbeat"] = notClaimed;
    h.answers["claim"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;

    expectState(await h.startedManager(), "licensed");
    expect(h.paths.slice(0, 3)).toEqual(["heartbeat", "claim", "processes/spawn"]);
  });

  test("after a failed claim, no spawn is sent and the file stays", async () => {
    await h.save({
      licenseFile,
      heartbeatIntervalMs: hour,
      processHeartbeatIntervalMs: 300 * second,
    });
    h.answers = { heartbeat: { ...notClaimed, process_heartbeat: processAnswer.process_heartbeat } };

    const manager = await h.startedManager();

    expectUnverified(manager, "network");
    expect(h.paths.slice(0, 2)).toEqual(["heartbeat", "claim"]);
    expect(h.paths).not.toContain("processes/spawn");
    expect(await h.stored()).toMatchObject({ licenseFile, refusal: null });
  });

  test("a network failure keeps the access only until the lease ends", async () => {
    h.answers["claim"] = heartbeatAnswer;
    const manager = h.manager();
    await manager.activate({ licenseKey });
    h.goOffline();

    await h.advance(89 * minute);
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expectState(manager, "licensed");

    await h.advance(minute);
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expectUnverified(manager, "network");
  });

  test("the lease of a slow claim is measured from the time of sending", async () => {
    h.answers["claim"] = heartbeatAnswer;
    h.delays["claim"] = 10 * second;
    const manager = h.manager();
    const activation = manager.activate({ licenseKey });
    await h.advance(10 * second);
    await activation;
    h.goOffline();

    await h.advance(90 * minute - 11 * second);
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expectState(manager, "licensed");

    await h.advance(second);
    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });
    expectUnverified(manager, "network");
  });

  test("a validation after an ended lease claims again only under heartbeats", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    h.answers["validate"] = notClaimed;
    h.answers["claim"] = heartbeatAnswer;

    expectState(await h.startedManager(), "licensed");
    expect(h.paths).toEqual(["validate", "claim"]);

    h.answers["validate"] = refusedAnswer("not_claimed");
    const manager = await h.startedManager();
    expect(expectState(manager, "refused").reason).toBe("not_claimed");
    expect(h.paths).toEqual(["validate", "claim", "validate"]);
  });
});

describe("the time", () => {
  test.each([hour, -hour])("the signed date sets the latest seen time", async (offset) => {
    await h.save({ latestSeenAt: after(testNow, offset) });

    await h.startedManager();

    expect((await h.stored()).latestSeenAt).toEqual(testNow);
  });

  test("a clock that is set to the latest seen time before each start still uses up the file", async () => {
    await h.save({ licenseFile });
    h.goOffline();

    for (let run = 0; run < 3; run++) {
      h.setClock((await h.stored()).latestSeenAt);
      const manager = await h.startedManager();
      expectState(manager, "licensed");
      await h.advance(11 * day);
      await manager.stop();
    }

    h.setClock((await h.stored()).latestSeenAt);
    expectUnverified(await h.startedManager(), "licenseFileExpired");
  });

  test("a start with the clock of an earlier start is unverified", async () => {
    await h.save({ licenseFile });
    h.goOffline();
    const first = await h.startedManager();
    await h.advance(2 * hour);
    await first.stop();

    h.setClock(testNow);

    expectUnverified(await h.startedManager(), "clockMovedBack");
  });

  test("a clock that is set back during a run does not move the time back", async () => {
    await h.save({ licenseFile });
    h.goOffline();
    const manager = await h.startedManager();

    await h.advance(10 * minute);
    h.setClock(after(testNow, -day));
    await manager.stop();

    expect((await h.stored()).latestSeenAt).toEqual(after(testNow, 10 * minute));
  });
});

describe("subscribe", () => {
  test("a listener gets the current state and each new state", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const manager = h.manager();
    const types: string[] = [];
    const unsubscribe = manager.subscribe(({ type }) => types.push(type));
    expect(types).toEqual(["loading"]);

    await manager.start();
    await manager.refresh();
    await manager.release();
    expect(types).toEqual(["loading", "licensed", "unlicensed"]);

    unsubscribe();
    await manager.activate({ licenseKey });
    expect(types).toHaveLength(3);
  });

  test("an error of a listener does not stop the manager and the other listeners", async () => {
    const reported: unknown[] = [];
    vi.stubGlobal("queueMicrotask", (report: () => void) => {
      try {
        report();
      } catch (error) {
        reported.push(error);
      }
    });
    const error = new Error("The listener failed.");
    const manager = h.manager();
    const types: string[] = [];
    manager.subscribe(({ type }) => {
      if (type !== "loading") {
        throw error;
      }
    });
    manager.subscribe(({ type }) => types.push(type));

    await manager.start();
    vi.unstubAllGlobals();

    expect(types).toEqual(["loading", "unlicensed"]);
    expect(reported).toEqual([error]);
  });

  test("a listener that is removed by another listener gets no more states", async () => {
    const manager = h.manager();
    const types: string[] = [];
    let unsubscribe = () => {};
    manager.subscribe(({ type }) => type === "unlicensed" && unsubscribe());
    unsubscribe = manager.subscribe(({ type }) => types.push(type));

    await manager.start();

    expect(types).toEqual(["loading"]);
  });
});

describe("release and forget", () => {
  test.each([
    { released: true, reason: null },
    { released: false, reason: "not_claimed" },
    { released: false, reason: "license_not_found" },
    { released: false, reason: "release_not_allowed" },
  ])("the release answer $reason removes the stored license", async (answer) => {
    await h.save({ licenseFile });
    h.answers["release"] = answer;
    const manager = await h.startedManager();

    await manager.release();

    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
  });

  test.each([
    [
      "refused",
      { released: false, reason: "product_mismatch" },
      { code: "licenseRefused", reason: "product_mismatch" },
    ],
    ["no network", undefined, { code: "network" }],
  ])("a failed release keeps the license: %s", async (_, answer, error) => {
    await h.save({ licenseFile });
    h.answers["release"] = answer;
    const manager = await h.startedManager();

    await expect(manager.release()).rejects.toMatchObject(error);

    expectState(manager, "licensed");
    expect((await h.stored()).licenseKey).toBe(licenseKey);
  });

  test("a refused release sets the latest seen time", async () => {
    h.options.licenseFileAlgorithm = undefined;
    await h.save({ latestSeenAt: after(testNow, day) });
    h.answers["validate"] = undefined;
    h.answers["release"] = { released: false, reason: "product_mismatch" };
    const manager = await h.startedManager();

    await expect(manager.release()).rejects.toMatchObject({ code: "licenseRefused" });

    expect((await h.stored()).latestSeenAt).toEqual(testNow);
  });

  test("the release of a trial sends no request", async () => {
    await h.save({ trial: true, licenseFile: trialFile });
    h.goOffline();
    const manager = await h.startedManager();
    expectState(manager, "trial");

    await manager.release();

    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
    expect(h.paths).not.toContain("release");
  });

  test("forget removes the license without a request", async () => {
    await h.save({ licenseFile });
    const manager = await h.startedManager();
    await h.advance(0);

    await manager.forget();

    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
    expect(h.paths).toEqual(["validate", "check-out"]);
  });

  test("forget removes a stored license that cannot be read", async () => {
    h.store.value = '{"version":2,"license_key":"KEY"}';
    const manager = await h.startedManager();
    expectState(manager, "storageUnavailable");

    await manager.forget();

    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
    await manager.importLicense({ licenseKey, licenseFile });
    expectState(manager, "licensed");
  });

  test("forget that cannot delete is storageUnavailable", async () => {
    await h.save();
    h.store.failing.add("delete");
    const manager = h.manager();

    await expect(manager.forget()).rejects.toMatchObject({ code: "storageUnavailable" });

    expectState(manager, "storageUnavailable");
    expect((await h.stored()).licenseKey).toBe(licenseKey);
  });

  test.each<[LicenseState["type"], () => void]>([
    ["licensed", () => {}],
    ["unverified", () => h.goOffline()],
    ["trialEnded", () => (h.answers["validate"] = trialEndedAnswer)],
    ["refused", () => (h.answers["validate"] = refusedAnswer("not_claimed"))],
  ])("the stored license is known in the state %s", async (type, change) => {
    await h.save();
    change();
    const manager = h.manager();
    expect([manager.storedLicenseKey, manager.storedUser]).toEqual([null, null]);

    await manager.start();
    expectState(manager, type);
    expect([manager.storedLicenseKey, manager.storedUser]).toEqual([licenseKey, testUser]);

    await manager.forget();
    expect([manager.storedLicenseKey, manager.storedUser]).toEqual([null, null]);
  });
});

describe("startTrial", () => {
  const startAnswer = (check: object) => ({ ...check, key: licenseKey });

  test("a trial start stores the key, the user and the file", async () => {
    h.answers["start-trial"] = startAnswer(trialAnswer);
    h.answers["check-out"] = checkOutAnswer(trialFile);
    const manager = h.manager();

    await manager.startTrial({ user: testUser });

    expect(expectState(manager, "trial").license).toMatchObject({
      licenseKey,
      expiresAt: trialExpiresAt,
      licenseFileExpiresAt: fileExpiresAt,
    });
    expect(h.paths).toEqual(["start-trial", "check-out"]);
    expect(await h.stored()).toMatchObject({ user: testUser, trial: true, licenseFile: trialFile });
  });

  test("a second trial start keeps the stored user", async () => {
    await h.save({ trial: true });
    h.answers["start-trial"] = startAnswer(trialAnswer);
    const manager = h.manager();

    await manager.startTrial();

    expect(expectState(manager, "trial").license.user).toEqual(testUser);
    expect((await h.stored()).user).toEqual(testUser);
  });

  test("an ended trial stores the key without a file", async () => {
    h.answers["start-trial"] = startAnswer(trialEndedAnswer);
    const manager = h.manager();

    await manager.startTrial({ user: testUser });

    expect(expectState(manager, "trialEnded").license).toMatchObject({
      status: "expired",
      expired: true,
      expiresAt: new Date("2027-01-01T00:00:00Z"),
      licenseFileExpiresAt: null,
    });
    expect(h.paths).toEqual(["start-trial"]);
    expect(await h.stored()).toMatchObject({ licenseKey, licenseFile: null, trial: true });
  });

  test("a suspended trial stores the key and is refused", async () => {
    h.answers["start-trial"] = startAnswer(trialSuspendedAnswer);
    const manager = h.manager();

    await manager.startTrial();

    expect(expectState(manager, "refused").reason).toBe("suspended");
    expect((await h.stored()).licenseKey).toBe(licenseKey);
  });

  test.each(["trial_not_enabled", "trial_limit_reached"])(
    "the refusal %s stores no license",
    async (reason) => {
      h.answers["start-trial"] = { ...notFoundAnswer, reason, key: null };
      const manager = await h.startedManager();

      await expect(manager.startTrial()).rejects.toMatchObject({ code: "licenseRefused", reason });

      expectState(manager, "unlicensed");
      expect(h.store.value).toBeNull();
    },
  );

  test("a trial start with a stored license that is not a trial fails", async () => {
    await h.save({ licenseFile });
    const manager = h.manager();

    await expect(manager.startTrial()).rejects.toMatchObject({ code: "licenseAlreadyStored" });

    expect(h.paths).toEqual([]);
    expectState(manager, "loading");
    expect((await h.stored()).licenseFile).toBe(licenseFile);
  });

  test("a start from a trial file is a trial without the network", async () => {
    await h.save({ licenseFile: trialFile });
    h.goOffline();

    expect(expectState(await h.startedManager(), "trial").license.expiresAt).toEqual(trialExpiresAt);
    expect((await h.stored()).trial).toBe(true);
  });

  test("a start without a network after the end of the trial is trialEnded", async () => {
    await h.save({ trial: true, licenseFile: trialFile });
    h.goOffline();
    h.setClock(after(trialExpiresAt, second));

    expect(expectState(await h.startedManager(), "trialEnded").license.status).toBe("expired");
  });

  test("a validation that answers expired ends the trial", async () => {
    await h.save({ trial: true, licenseFile: trialFile });
    h.answers["validate"] = trialAnswer;
    h.answers["check-out"] = checkOutAnswer(trialFile);
    const manager = await h.startedManager();
    await h.advance(0);
    expectState(manager, "trial");
    h.answers["validate"] = trialEndedAnswer;

    await manager.refresh();

    expect(expectState(manager, "trialEnded").license.licenseFileExpiresAt).toBeNull();
    expect(await h.stored()).toMatchObject({ licenseKey, licenseFile: null });
  });

  test("a check-out that answers expired ends the trial", async () => {
    await h.save({ trial: true, licenseFile: trialFile });
    h.answers["validate"] = trialAnswer;
    h.answers["check-out"] = checkOutRefusedAnswer("expired");
    const manager = await h.startedManager();

    await manager.refresh();

    expect(expectState(manager, "trialEnded").license).toMatchObject({
      status: "expired",
      expired: true,
      licenseFileExpiresAt: null,
    });
  });

  test("an activation of a paid key replaces the trial", async () => {
    await h.save({ trial: true });
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expectState(manager, "licensed");
    expect((await h.stored()).trial).toBe(false);
  });

  test("an activation of a trial key is a trial", async () => {
    h.answers["claim"] = trialAnswer;
    const manager = h.manager();

    await manager.activate({ licenseKey });

    expectState(manager, "trial");
    expect((await h.stored()).trial).toBe(true);
  });
});

describe("importLicense", () => {
  test("an import with a valid file is licensed and validates in the background", async () => {
    h.delays["validate"] = second;
    const manager = h.manager();

    await manager.importLicense({
      licenseKey: "  atlas-7ab34-bamj7-sb9h4-qxjtt\n",
      user: testUser,
      licenseFile,
    });

    expect(expectState(manager, "licensed").license).toMatchObject({
      licenseKey,
      verifiedAt: testNow,
      licenseFileExpiresAt: fileExpiresAt,
    });
    expect(await h.stored()).toMatchObject({ user: testUser, licenseFile, latestSeenAt: testNow });
    await h.advance(2 * second);
    expect(h.paths).toEqual(["validate", "check-out"]);
  });

  test("an import without a network is licensed", async () => {
    h.options.licenseFileAlgorithm = "encrypted";
    h.goOffline();
    h.setClock(after(testNow, day));
    const manager = h.manager();

    await manager.importLicense({
      licenseKey,
      licenseFile: buildLicenseFile({
        algorithm: "encrypted",
        fingerprint: testDevice.fingerprint,
      }),
    });

    expectState(manager, "licensed");
    expect((await h.stored()).latestSeenAt).toEqual(after(testNow, day));
  });

  test("an import of a trial file is a trial", async () => {
    h.goOffline();
    const manager = h.manager();

    await manager.importLicense({ licenseKey, licenseFile: trialFile });

    expect(expectState(manager, "trial").license.expiresAt).toEqual(trialExpiresAt);
    expect((await h.stored()).trial).toBe(true);
  });

  test.each([
    ["with a network", heartbeatAnswer],
    ["without a network", undefined],
  ])("an import under heartbeats needs a confirmed lease: %s", async (_, answer) => {
    h.answers = { heartbeat: answer };
    h.delays["validate"] = second;
    const manager = h.manager();

    await manager.importLicense({
      licenseKey,
      licenseFile: heartbeatFile,
    });

    expectState(manager, answer ? "licensed" : "unverified");
    expect(h.paths[0]).toBe("heartbeat");
    expect((await h.stored()).heartbeatIntervalMs).toBe(hour);
  });

  test.each([
    ["with a network", processAnswer],
    ["without a network", undefined],
  ])("an import under processes needs a confirmed lease: %s", async (_, answer) => {
    h.answers = { "processes/spawn": answer };
    h.delays["validate"] = second;
    const manager = h.manager();

    await manager.importLicense({ licenseKey, licenseFile: processesFile });

    expectState(manager, answer ? "licensed" : "unverified");
    expect(h.paths[0]).toBe("processes/spawn");
    expect((await h.stored()).processHeartbeatIntervalMs).toBe(300 * second);
  });

  test.each<[string, Partial<ImportLicenseRequest>, () => void, string]>([
    [
      "a file of another device",
      { licenseFile: buildLicenseFile({ fingerprint: "other-device" }) },
      () => {},
      "invalidLicenseFile",
    ],
    ["another license key", { licenseKey: "OTHER-KEY" }, () => {}, "invalidLicenseFile"],
    [
      "no algorithm",
      {},
      () => (h.options.licenseFileAlgorithm = undefined),
      "invalidLicenseFile",
    ],
    [
      "an expired file",
      {},
      () => h.setClock(after(fileExpiresAt, second)),
      "licenseFileExpired",
    ],
    [
      "a clock that moved back",
      { latestSeenAt: after(testNow, 7 * day) },
      () => {},
      "clockMovedBack",
    ],
    [
      "an expired license",
      { licenseFile: buildLicenseFile({ licenseExpiresAt: "2027-01-01T00:00:00Z" }) },
      () => {},
      "licenseRefused",
    ],
    ["a store that cannot be saved", {}, () => h.store.failing.add("save"), "storageUnavailable"],
  ])("a failed import keeps the state: %s", async (_, request, change, code) => {
    change();
    const manager = h.manager();

    await expect(
      manager.importLicense({ licenseKey, licenseFile, ...request }),
    ).rejects.toMatchObject({ code });

    expectState(manager, "loading");
    expect(h.store.value).toBeNull();
    expect(h.paths).toEqual([]);
  });

  test("an import keeps a later latest seen time", async () => {
    h.goOffline();
    const latestSeenAt = after(testNow, 200 * second);

    await h.manager().importLicense({ licenseKey, licenseFile, latestSeenAt });

    expect((await h.stored()).latestSeenAt).toEqual(latestSeenAt);
  });

  test("an import fails when a license is stored", async () => {
    await h.save();
    const manager = h.manager();

    await expect(manager.importLicense({ licenseKey, licenseFile })).rejects.toMatchObject({
      code: "licenseAlreadyStored",
    });

    expectState(manager, "loading");
    expect((await h.stored()).licenseFile).toBeNull();
  });
});

describe("lastError", () => {
  test("it is the error of the latest validation", async () => {
    await h.save({ licenseFile });
    h.goOffline();
    const manager = await h.startedManager();
    await h.advance(0);
    expect(manager.lastError).toMatchObject({ code: "network" });
    expectState(manager, "licensed");

    h.answers = { validate: validAnswer, "check-out": checkOutAnswer(licenseFile) };
    await manager.refresh();
    expect(manager.lastError).toBeNull();
  });

  test.each([
    ["no network", undefined, "network"],
    [
      "a file of another key",
      checkOutAnswer(buildLicenseFile({ licenseKey: "OTHER-KEY" })),
      "invalidLicenseFile",
    ],
  ])("it is the error of the check-out: %s", async (_, answer, code) => {
    await h.save();
    h.answers["check-out"] = answer;

    const manager = await h.startedManager();

    expectState(manager, "licensed");
    expect(manager.lastError).toMatchObject({ code });
  });

  test.each(["refresh", "release"] as const)("a refusal and a release clear it: %s", async (name) => {
    await h.save();
    h.goOffline();
    const manager = await h.startedManager();
    expect(manager.lastError).toMatchObject({ code: "network" });

    h.answers = { validate: suspendedAnswer, release: { released: true, reason: null } };
    await manager[name]();

    expect(manager.lastError).toBeNull();
  });
});

describe("the order of the calls", () => {
  test("calls run one at a time in their order", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const manager = await h.startedManager();
    h.delays["validate"] = second;

    const calls = [manager.refresh(), manager.refresh(), manager.release()];
    await h.advance(second / 2);
    expect(h.paths).toEqual(["validate", "validate"]);
    await h.advance(2 * second);
    await Promise.all(calls);

    expect(h.paths).toEqual(["validate", "validate", "validate", "release"]);
    expectState(manager, "unlicensed");
  });

  test("a signal ends the wait for another call, and the later calls keep their order", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const manager = await h.startedManager();
    h.delays["validate"] = 10 * second;
    const refresh = manager.refresh();
    const controller = new AbortController();
    const canceled = expect(manager.release({ signal: controller.signal })).rejects.toMatchObject({
      code: "network",
    });
    const release = manager.release();

    controller.abort();
    await canceled;
    expect(h.paths).toEqual(["validate", "validate"]);

    await h.advance(10 * second);
    await Promise.all([refresh, release]);
    expect(h.paths).toEqual(["validate", "validate", "release"]);
  });
});

describe("stop", () => {
  test("a stop releases the device under heartbeats, and the next start claims it again", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.answers["claim"] = heartbeatAnswer;
    const manager = h.manager();
    await manager.activate({ licenseKey });

    await manager.stop();

    expect(h.paths).toEqual(["claim", "release"]);
    expectState(manager, "licensed");
    expect((await h.stored()).licenseKey).toBe(licenseKey);

    h.answers["validate"] = {
      ...refusedAnswer("not_claimed"),
      heartbeat: heartbeatAnswer.heartbeat,
    };
    await manager.start();
    expectState(manager, "licensed");
    expect(h.paths).toEqual(["claim", "release", "validate", "claim"]);
  });

  test("a stop reports the exit of the process", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.answers["claim"] = processAnswer;
    h.answers["processes/spawn"] = processAnswer;
    h.answers["processes/exit"] = { exited: true, reason: null };
    const manager = h.manager();
    await manager.activate({ licenseKey });

    await manager.stop();

    expect(h.paths).toEqual(["claim", "processes/spawn", "processes/exit"]);
  });

  test("a stop lets the validation in the background finish", async () => {
    await h.save({ licenseFile });
    h.answers["validate"] = suspendedAnswer;
    h.delays["validate"] = second;
    const manager = await h.startedManager();

    const stop = manager.stop();
    await h.advance(second);
    await stop;

    expect(await h.stored()).toMatchObject({
      licenseFile: null,
      refusal: { reason: "suspended" },
    });
  });

  test("a stop ends a validation that takes too long", async () => {
    await h.save({ licenseFile });
    h.delays["validate"] = minute;
    const manager = await h.startedManager();
    let hasStopped = false;

    void manager.stop().then(() => (hasStopped = true));
    await h.advance(2 * second - 1);
    expect(hasStopped).toBe(false);
    await h.advance(1);
    expect(hasStopped).toBe(true);

    expectState(manager, "licensed");
    expect(manager.lastError).toBeNull();
    expect((await h.stored()).latestSeenAt).toEqual(after(testNow, 2 * second));
  });

  test("a stop that gives up its wait still ends the later validation", async () => {
    await h.save({ licenseFile });
    h.options.store = {
      load: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5 * second));
        return h.store.load();
      },
      save: (value) => h.store.save(value),
      delete: () => h.store.delete(),
    };
    const manager = h.manager();
    const start = manager.start();

    const stop = manager.stop();
    await h.advance(3 * second);
    await stop;
    expectState(manager, "loading");
    await h.advance(hour);
    await start;

    expectState(manager, "licensed");
    expect(h.paths).toEqual([]);
  });
});

describe("two copies of the application", () => {
  test("a copy does not write back a license that another copy released", async () => {
    await h.save({ licenseFile });
    const running = await h.startedManager();
    const other = await h.startedManager();
    await h.advance(0);

    await other.release();
    await h.advance(hour);
    await running.refresh();
    await running.stop();

    expect(h.store.value).toBeNull();
  });

  test("a copy does not replace a license that another copy activated", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    const running = await h.startedManager();
    const other = await h.startedManager();

    await other.activate({ licenseKey: "OTHER-KEY" });
    await h.advance(hour);
    await running.refresh();
    await running.stop();

    expect((await h.stored()).licenseKey).toBe("OTHER-KEY");
  });

  test("a copy without a network keeps a refusal that another copy stored", async () => {
    await h.save({ licenseFile });
    const running = await h.startedManager();
    const other = await h.startedManager();
    await h.advance(0);
    h.answers["validate"] = suspendedAnswer;
    await other.refresh();

    h.goOffline();
    await h.advance(hour);
    await expect(running.refresh()).rejects.toMatchObject({ code: "network" });
    await running.stop();

    expect(await h.stored()).toMatchObject({
      licenseFile: null,
      refusal: { reason: "suspended" },
    });
  });
});

test("the manager stores the license in the folder of the options", async () => {
  vi.useRealTimers();
  const folder = await mkdtemp(path.join(tmpdir(), "seatify-"));
  const storeDir = path.join(folder, "service");
  const options: Partial<LicenseManagerOptions> = { store: undefined, storeDir };
  h.options = options;

  await h.manager().activate({ licenseKey });

  expect(await readdir(storeDir)).toEqual(["license.prod000000000001.json"]);
  await rm(folder, { recursive: true });
});

test("the manager runs from its start until its stop", async () => {
  const manager = h.manager();
  expect(manager.isRunning).toBe(false);

  await manager.start();
  expect(manager.isRunning).toBe(true);

  await manager.stop();
  expect(manager.isRunning).toBe(false);
});

describe("the headers for an updater", () => {
  test("they have the stored license key and the fingerprint", async () => {
    await h.save();
    h.options.device = () => ({ fingerprint: " device-1\n", hostname: "Anna's Mac" });
    const manager = await h.startedManager();

    expect(await manager.updateHeaders()).toEqual({
      "Seatify-License-Key": testLicenseKey,
      "Seatify-Device-Fingerprint": "device-1",
    });
  });

  test("a fingerprint that cannot be read is left out", async () => {
    await h.save();
    h.options.device = () => {
      throw new Error("The test has no device.");
    };
    const manager = await h.startedManager();

    expect(await manager.updateHeaders()).toEqual({ "Seatify-License-Key": testLicenseKey });
  });

  test("they are empty without a stored license", async () => {
    const manager = await h.startedManager();

    expect(await manager.updateHeaders()).toEqual({});
  });
});
