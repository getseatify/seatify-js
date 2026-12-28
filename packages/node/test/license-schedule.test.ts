import type { LicenseManager, LicenseReason } from "@seatify/node";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildLicenseFile, testLicenseKey as licenseKey } from "./license-file-builder.ts";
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
  matchingAnswer,
  minute,
  notClaimedAnswer,
  notFoundAnswer,
  processAnswer,
  processLimitAnswer,
  refusedAnswer,
  second,
  suspendedAnswer,
  testUser,
  trialAnswer,
  trialEndedAnswer,
  validAnswer,
} from "./manager-harness.ts";
import { testNow } from "./test-server.ts";

const licenseFile = buildLicenseFile();
const heartbeatFile = buildLicenseFile({ heartbeatRequired: true });
const processesFile = buildLicenseFile({ processesTracked: true });
const noProcessesFile = buildLicenseFile({ processesTracked: false });
const encryptedFile = buildLicenseFile({ algorithm: "encrypted" });
const trialExpiresAt = "2027-01-29T08:00:00Z";
const trialFile = buildLicenseFile({ trial: true, licenseExpiresAt: trialExpiresAt });

const soon = 30 * minute;
const soonText = "2027-01-15T08:30:00Z";

const matchingLicense = matchingAnswer.license as object;
const withLicense = (answer: object, changes: object) => ({
  ...answer,
  license: { ...matchingLicense, ...changes },
});
const expiringAnswer = withLicense(matchingAnswer, { expires_at: soonText });
const expiredAnswer = {
  ...withLicense(refusedAnswer("expired"), { expires_at: soonText }),
  status: "expired",
  expired: true,
};
const matchingHeartbeatAnswer = { ...matchingAnswer, heartbeat: heartbeatAnswer.heartbeat };
const matchingProcessAnswer = {
  ...matchingAnswer,
  process_heartbeat: processAnswer.process_heartbeat,
};
const trialStart = { ...trialAnswer, key: licenseKey };
const trialLimitAnswer = { ...notFoundAnswer, reason: "trial_limit_reached", key: null };

let h: ManagerHarness;
beforeEach(() => {
  h = new ManagerHarness();
});
afterEach(() => h.close());

const trackedLicense = {
  licenseFile,
  heartbeatIntervalMs: hour,
  processHeartbeatIntervalMs: 300 * second,
};
const trackedStart = ["heartbeat 0", "processes/spawn 0", "validate 0", "check-out 0"];

function answerTracked(): void {
  Object.assign(h.answers, {
    claim: heartbeatAndProcessAnswer,
    validate: heartbeatAndProcessAnswer,
    heartbeat: heartbeatAndProcessAnswer,
    "processes/spawn": heartbeatAndProcessAnswer,
    "processes/heartbeat": heartbeatAndProcessAnswer,
    "processes/exit": { exited: true, reason: null },
  });
}

function answerHeartbeats(): void {
  Object.assign(h.answers, {
    claim: heartbeatAnswer,
    validate: heartbeatAnswer,
    heartbeat: heartbeatAnswer,
  });
}

function endLeases(): void {
  Object.assign(h.answers, {
    heartbeat: notClaimedAnswer,
    "processes/heartbeat": notClaimedAnswer,
    "processes/spawn": notClaimedAnswer,
  });
}

const expectRefused = (manager: LicenseManager, reason: LicenseReason) =>
  expect(expectState(manager, "refused").reason).toBe(reason);

describe("the times of the work", () => {
  test("each heartbeat is sent a tenth of its interval early, and at most a minute early", async () => {
    answerTracked();
    await h.save(trackedLicense);
    await h.startedManager();

    await h.waitUntil(9 * minute);
    expect(h.requests).toEqual([
      ...trackedStart,
      "processes/heartbeat 270",
      "processes/heartbeat 540",
    ]);

    await h.waitUntil(59 * minute);
    expect(h.requests.filter((request) => request.startsWith("heartbeat"))).toEqual([
      "heartbeat 0",
      "heartbeat 3540",
    ]);
  });

  // The new time of the device ends the license file, and the schedule notices it within an hour.
  test("the schedule reads the clock at least once an hour", async () => {
    const licenseExpiresAt = "2027-01-20T00:00:00Z";
    await h.save({ licenseFile: buildLicenseFile({ licenseExpiresAt }) });
    h.answers["validate"] = withLicense(matchingAnswer, { expires_at: licenseExpiresAt });
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.goOffline();

    h.setClock(new Date(testNow.getTime() + 10 * day));
    await h.waitUntil(hour);

    expect(h.requests).toEqual(["validate 0", "validate 3600"]);
    expectRefused(manager, "expired");
  });

  test("the latest seen time is stored while the application runs", async () => {
    await h.save({ licenseFile });
    h.answers["validate"] = matchingAnswer;
    await h.startedManager();

    await h.waitUntil(5 * hour);

    expect((await h.stored()).latestSeenAt).toEqual(new Date(testNow.getTime() + 5 * hour));
  });

  test("work that became due while the device slept runs within a minute after the wake", async () => {
    answerHeartbeats();
    h.options.licenseFileAlgorithm = undefined;
    await h.save({ heartbeatIntervalMs: hour });
    await h.startedManager();
    await h.waitUntil(90 * second);

    h.sleep(8 * hour);
    await h.waitUntil(8 * hour + 2 * minute);

    expect(h.requests).toEqual(["validate 0", "heartbeat 0", "heartbeat 28920"]);
  });

  test("the license is validated again after the refresh interval", async () => {
    h.options = { retryIntervalMs: 10 * minute };
    await h.save();
    const manager = await h.startedManager();
    await h.waitUntil(7 * day);
    expect(h.requests).toEqual(["validate 0", "validate 604800"]);

    h.goOffline();
    await h.waitUntil(14 * day + 10 * minute);

    expect(h.requests.slice(2)).toEqual(["validate 1209600", "validate 1210200"]);
    expectUnverified(manager, "network");
  });

  test("the intervals of the options are used", async () => {
    h.options = { refreshIntervalMs: 20 * second, retryIntervalMs: 5 * second };
    await h.save();
    await h.startedManager();
    await h.waitUntil(20 * second);
    h.goOffline();

    await h.waitUntil(45 * second);

    expect(h.requests).toEqual(["validate 0", "validate 20", "validate 40", "validate 45"]);
  });
});

describe("the expiry of a license", () => {
  test("a running trial ends at its expiry without a request", async () => {
    const file = buildLicenseFile({ trial: true, licenseExpiresAt: soonText });
    await h.save({ licenseFile: file, trial: true });
    h.answers["validate"] = withLicense(trialAnswer, { expires_at: soonText, trial: true });
    h.answers["check-out"] = checkOutAnswer(file);
    const manager = await h.startedManager();
    await h.waitUntil(soon - second);
    expectState(manager, "trial");

    await h.waitUntil(soon);

    expect(expectState(manager, "trialEnded").license).toMatchObject({
      status: "expired",
      expired: true,
    });
    expect(h.paths).toEqual(["validate", "check-out"]);

    h.answers["validate"] = trialEndedAnswer;
    await manager.refresh();
    expectState(manager, "trialEnded");
  });

  test("a running license is validated again at its expiry", async () => {
    await h.save({ licenseFile: buildLicenseFile({ licenseExpiresAt: soonText }) });
    h.answers["validate"] = expiringAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(soon - second);
    expectState(manager, "licensed");

    h.answers["validate"] = expiredAnswer;
    await h.waitUntil(soon);

    expectRefused(manager, "expired");
    expect(h.requests).toEqual(["validate 0", "validate 1800"]);
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("without a network, a running license ends at the end of its grace period", async () => {
    await h.save({
      licenseFile: buildLicenseFile({ licenseExpiresAt: soonText, gracePeriodSeconds: 1200 }),
    });
    h.answers["validate"] = expiringAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(soon - second);
    h.goOffline();

    await h.waitUntil(soon + 20 * minute - second);
    expect(expectState(manager, "licensed").license.status).toBe("grace");

    await h.waitUntil(soon + 20 * minute);
    expectRefused(manager, "expired");
  });

  test("a license that keeps access is validated once at its expiry", async () => {
    await h.save({
      licenseFile: buildLicenseFile({ licenseExpiresAt: soonText, strategy: "keep_access" }),
    });
    h.answers["validate"] = expiringAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(soon - second);

    h.answers["validate"] = { ...expiringAnswer, status: "expired", expired: true };
    await h.waitUntil(soon + 5 * hour);

    expect(expectState(manager, "licensed").license).toMatchObject({
      status: "expired",
      expired: true,
    });
    expect(h.requests).toEqual(["validate 0", "validate 1800"]);
  });

  test("a grace period of unknown length is validated again after the retry interval", async () => {
    h.options = { retryIntervalMs: 10 * minute };
    await h.save();
    h.answers["validate"] = {
      ...withLicense(validAnswer, { expires_at: "2027-01-15T07:00:00Z" }),
      status: "grace",
    };
    const manager = await h.startedManager();
    expect(expectState(manager, "licensed").license.status).toBe("grace");

    await h.waitUntil(15 * minute);
    h.answers["validate"] = expiredAnswer;
    await h.waitUntil(20 * minute);

    expectRefused(manager, "expired");
    expect(h.requests).toEqual(["validate 0", "validate 600", "validate 1200"]);
  });
});

describe("the retries", () => {
  test("a failed heartbeat is sent again after a quarter of the interval", async () => {
    await h.save({ licenseFile, heartbeatIntervalMs: hour });
    h.goOffline();
    const manager = await h.startedManager();
    await h.waitUntil(14 * minute);
    expectUnverified(manager, "network");

    h.answers["heartbeat"] = heartbeatAnswer;
    await h.waitUntil(15 * minute);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["heartbeat 0", "validate 0", "heartbeat 900"]);
  });

  test("a refresh without a network sends no heartbeat and no spawn", async () => {
    answerTracked();
    await h.save(trackedLicense);
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.goOffline();

    await expect(manager.refresh()).rejects.toMatchObject({ code: "network" });

    expectState(manager, "licensed");
    expect(h.requests).toEqual([...trackedStart, "validate 60"]);
  });

  test("a heartbeat that is due waits when the validation has no network", async () => {
    h.options.refreshIntervalMs = 59 * minute;
    answerHeartbeats();
    await h.save({ licenseFile, heartbeatIntervalMs: hour });
    await h.startedManager();
    await h.waitUntil(minute);
    h.goOffline();

    await h.waitUntil(75 * minute);

    expect(h.requests).toEqual([
      "heartbeat 0",
      "validate 0",
      "check-out 0",
      "validate 3540",
      "heartbeat 4440",
    ]);
  });

  test("heartbeats begin when a refresh shows that the policy requires them", async () => {
    h.options.licenseFileAlgorithm = undefined;
    answerHeartbeats();
    h.answers["validate"] = validAnswer;
    await h.save();
    const manager = await h.startedManager();
    await h.waitUntil(minute);

    h.answers["validate"] = heartbeatAnswer;
    await manager.refresh();
    await h.waitUntil(hour);

    expect(h.requests).toEqual(["validate 0", "validate 60", "heartbeat 60", "heartbeat 3600"]);
  });

  test.each<[string, string, (manager: LicenseManager) => Promise<void>, string]>([
    ["an activation", licenseFile, (manager) => manager.activate({ licenseKey }), "claim 0"],
    ["a trial start", trialFile, (manager) => manager.startTrial(), "start-trial 0"],
    ["a start", licenseFile, (manager) => h.save().then(() => manager.start()), "validate 0"],
  ])("a failed check-out is tried again after the retry interval: %s", async (_, file, begin, request) => {
    h.options.retryIntervalMs = 10 * minute;
    h.answers["start-trial"] = trialStart;
    h.answers["validate"] = file === trialFile ? trialAnswer : validAnswer;
    h.answers["check-out"] = undefined;
    await begin(h.manager());
    h.answers["check-out"] = checkOutAnswer(file);

    await h.waitUntil(hour);

    expect(h.requests).toEqual([request, "check-out 0", "validate 600", "check-out 600"]);
    expect((await h.stored()).licenseFile).toBe(file);
  });

  test("a policy without license files is not checked out again after the retry interval", async () => {
    h.options.retryIntervalMs = 10 * minute;
    await h.save();
    h.answers["check-out"] = checkOutRefusedAnswer("offline_validation_not_enabled");
    await h.startedManager();

    await h.waitUntil(5 * hour);

    expect(h.paths).toEqual(["validate", "check-out"]);
  });

  // A new check-out gives the same file, so it must not run at each retry.
  test("a file of another algorithm is not checked out again soon", async () => {
    await h.save();
    h.answers["check-out"] = checkOutAnswer(encryptedFile);
    const manager = await h.startedManager();

    await h.waitUntil(6 * day);

    expectState(manager, "licensed");
    expect(manager.lastError).toMatchObject({ code: "invalidLicenseFile" });
    expect(h.paths).toEqual(["validate", "check-out"]);
  });

  test("a file that cannot be renewed is tried again when it expires", async () => {
    await h.save({
      licenseFile: buildLicenseFile({
        issued: "2027-01-14T10:00:00Z",
        expiry: "2027-01-15T10:00:00Z",
      }),
    });
    h.answers["validate"] = matchingAnswer;
    h.answers["check-out"] = checkOutAnswer(encryptedFile);
    await h.startedManager();

    await h.waitUntil(2 * hour);

    expect(h.requests).toEqual(["validate 0", "check-out 0", "validate 7200", "check-out 7200"]);
  });

  // An application often limits the time of its start. The validation then still finishes.
  test("the validation runs in the background when the signal of a call ends", async () => {
    h.options.licenseFileAlgorithm = undefined;
    await h.save();
    h.delays["validate"] = 5 * second;
    const controller = new AbortController();
    const manager = h.manager();

    const start = manager.start({ signal: controller.signal });
    await h.waitUntil(3 * second);
    controller.abort();
    await start;
    expectUnverified(manager, "network");
    await h.waitUntil(8 * second);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["validate 0", "validate 3"]);
  });

  test("without a network, the refresh is tried again when the file expires", async () => {
    await h.save({
      licenseFile: buildLicenseFile({ issued: "2027-01-14T08:00:00Z", expiry: soonText }),
    });
    h.goOffline();
    const manager = await h.startedManager();

    await h.waitUntil(soon);
    expectState(manager, "licensed");
    await h.waitUntil(soon + second);

    expectUnverified(manager, "licenseFileExpired");
  });
});

describe("too many requests", () => {
  test("a validation is sent again after Retry-After", async () => {
    h.options.licenseFileAlgorithm = undefined;
    await h.save();
    h.limits["validate"] = "7200";
    const manager = await h.startedManager();
    expectUnverified(manager, "rateLimited");
    await h.waitUntil(hour);

    delete h.limits["validate"];
    await h.waitUntil(2 * hour);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["validate 0", "validate 7200"]);
  });

  test("a validation is not sent early at the expiry of the license", async () => {
    await h.save({
      licenseFile: buildLicenseFile({ licenseExpiresAt: soonText, gracePeriodSeconds: 18_000 }),
    });
    h.limits["validate"] = "7200";
    const manager = await h.startedManager();

    await h.waitUntil(2 * hour);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["validate 0", "validate 7200"]);
  });

  test("a long Retry-After does not keep the access after the end of the file", async () => {
    await h.save({ licenseFile: buildLicenseFile({ expiry: "2027-01-15T18:00:00Z" }) });
    h.limits["validate"] = "999999999";
    const manager = await h.startedManager();
    expectState(manager, "licensed");

    await h.waitUntil(day);

    expectUnverified(manager, "licenseFileExpired");
    expect(h.requests).toEqual(["validate 0", "validate 86400"]);
  });

  test("a heartbeat is sent again after Retry-After", async () => {
    await h.save({ licenseFile, heartbeatIntervalMs: hour });
    h.answers = { heartbeat: heartbeatAnswer };
    h.limits["heartbeat"] = "7000";
    const manager = await h.startedManager();
    await h.waitUntil(hour);

    delete h.limits["heartbeat"];
    await h.waitUntil(7000 * second);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["heartbeat 0", "validate 0", "validate 3600", "heartbeat 7000"]);
  });

  test("a heartbeat that waits past the end of its lease ends the lease", async () => {
    answerHeartbeats();
    await h.save({ licenseFile, heartbeatIntervalMs: hour });
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.limits["heartbeat"] = "7200";

    await h.waitUntil(90 * minute - second);
    expectState(manager, "licensed");
    await h.waitUntil(90 * minute);

    expectUnverified(manager, "rateLimited");
    expect(h.requests).toEqual(["heartbeat 0", "validate 0", "check-out 0", "heartbeat 3540"]);
  });

  test("the lease of a slow claim is measured from the time of sending", async () => {
    h.options = { timeoutMs: hour };
    h.answers["claim"] = heartbeatAnswer;
    h.limits["heartbeat"] = "72000";
    h.delays["claim"] = 10 * minute;
    const manager = h.manager();
    const activation = manager.activate({ licenseKey });
    await h.waitUntil(10 * minute);
    await activation;

    await h.waitUntil(90 * minute - second);
    expectState(manager, "licensed");
    await h.waitUntil(90 * minute);

    expectUnverified(manager, "rateLimited");
  });
});

describe("a pending trial start", () => {
  async function startTrialOffline(): Promise<LicenseManager> {
    const manager = await h.startedManager();
    h.answers["start-trial"] = undefined;
    await expect(manager.startTrial({ user: testUser })).rejects.toMatchObject({ code: "network" });
    expectState(manager, "unlicensed");
    expect(manager.trialStartPending).toBe(true);
    h.answers["start-trial"] = trialStart;
    h.answers["check-out"] = checkOutAnswer(trialFile);
    return manager;
  }

  test("it is sent again after the retry interval", async () => {
    h.options.retryIntervalMs = 10 * minute;
    const manager = await startTrialOffline();
    h.answers["start-trial"] = undefined;
    await h.waitUntil(15 * minute);
    expect(manager.trialStartPending).toBe(true);

    h.answers["start-trial"] = trialStart;
    await h.waitUntil(20 * minute);

    expectState(manager, "trial");
    expect(h.requests).toEqual([
      "start-trial 0",
      "start-trial 600",
      "start-trial 1200",
      "check-out 1200",
    ]);
    expect(manager.trialStartPending).toBe(false);
    expect(manager.storedUser).toEqual(testUser);
  });

  test("it stays pending while the next try runs", async () => {
    const manager = await startTrialOffline();
    h.delays["start-trial"] = 5 * second;

    await h.waitUntil(hour + second);

    expect(manager.trialStartPending).toBe(true);
  });

  test("a refusal ends it", async () => {
    const manager = await startTrialOffline();
    h.answers["start-trial"] = trialLimitAnswer;

    await h.waitUntil(10 * hour);

    expect(manager.trialStartPending).toBe(false);
    expectState(manager, "unlicensed");
    expect(h.store.value).toBeNull();
    expect(h.requests).toEqual(["start-trial 0", "start-trial 3600"]);
  });

  test("a refused trial start is not pending", async () => {
    h.answers["start-trial"] = trialLimitAnswer;
    const manager = await h.startedManager();

    await expect(manager.startTrial()).rejects.toMatchObject({ reason: "trial_limit_reached" });

    expect(manager.trialStartPending).toBe(false);
  });

  test.each([
    ["7200", 2 * hour],
    ["999999999", day],
  ])("it waits for the Retry-After %s", async (retryAfter, ms) => {
    h.limits["start-trial"] = retryAfter;
    const manager = await h.startedManager();
    await expect(manager.startTrial()).rejects.toMatchObject({ code: "rateLimited" });
    expect(manager.trialStartPending).toBe(true);

    await h.waitUntil(ms);

    expect(h.requests).toEqual(["start-trial 0", `start-trial ${ms / second}`]);
  });

  test.each<[string, (manager: LicenseManager) => Promise<void>]>([
    ["forget", (manager) => manager.forget()],
    ["release", (manager) => manager.release()],
    ["stop", (manager) => manager.stop()],
    ["activate", (manager) => manager.activate({ licenseKey })],
    ["importLicense", (manager) => manager.importLicense({ licenseKey, licenseFile: "" })],
  ])("the call %s ends it", async (_, call) => {
    h.answers["claim"] = undefined;
    const manager = await startTrialOffline();

    await call(manager).catch(() => {});
    await h.waitUntil(10 * hour);

    expect(manager.trialStartPending).toBe(false);
    expectState(manager, "unlicensed");
    expect(h.paths.filter((path) => path === "start-trial")).toHaveLength(1);
  });

  test("a trial start that the application cancels is not pending", async () => {
    h.answers["start-trial"] = trialStart;
    h.delays["start-trial"] = 10 * second;
    const manager = await h.startedManager();
    const controller = new AbortController();
    const canceled = expect(
      manager.startTrial({}, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "network" });

    await h.waitUntil(second);
    controller.abort();
    await canceled;
    await h.waitUntil(10 * hour);

    expect(manager.trialStartPending).toBe(false);
    expect(h.paths).toEqual(["start-trial"]);
  });

  test("a trial start whose time limit ended is sent again immediately", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.answers["start-trial"] = trialStart;
    h.delays["start-trial"] = 5 * second;
    const manager = await h.startedManager();
    const controller = new AbortController();
    const ended = expect(
      manager.startTrial({}, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "network" });

    await h.waitUntil(3 * second);
    // The fake timers do not control AbortSignal.timeout, which gives the same reason.
    controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    await ended;
    expect(manager.trialStartPending).toBe(true);
    await h.waitUntil(8 * second);

    expectState(manager, "trial");
    expect(h.requests).toEqual(["start-trial 0", "start-trial 3"]);
  });
});

describe("the return of the network", () => {
  test("a validation that failed on the network runs immediately", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    h.goOffline();
    const manager = await h.startedManager();
    expectUnverified(manager, "network");
    await h.waitUntil(minute);

    h.answers["validate"] = validAnswer;
    manager.notifyNetworkAvailable();
    await h.advance(0);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["validate 0", "validate 60"]);
  });

  test("a check-out that failed on the network runs immediately", async () => {
    await h.save();
    h.answers["check-out"] = undefined;
    const manager = await h.startedManager();
    await h.waitUntil(minute);

    h.answers["check-out"] = checkOutAnswer(licenseFile);
    manager.notifyNetworkAvailable();
    await h.advance(0);

    expect(h.requests).toEqual(["validate 0", "check-out 0", "validate 60", "check-out 60"]);
    expect((await h.stored()).licenseFile).toBe(licenseFile);
  });

  test("a heartbeat and a spawn that failed on the network run immediately", async () => {
    await h.save(trackedLicense);
    h.goOffline();
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    expectUnverified(manager, "network");
    h.paths.length = 0;

    answerTracked();
    h.answers["check-out"] = checkOutAnswer(licenseFile);
    manager.notifyNetworkAvailable();
    await h.advance(0);

    expectState(manager, "licensed");
    expect(h.paths.toSorted()).toEqual(["check-out", "heartbeat", "processes/spawn", "validate"]);
  });

  test("a claim that failed after a lost lease runs immediately, and the process is spawned", async () => {
    await h.save(trackedLicense);
    answerTracked();
    const manager = await h.startedManager();
    endLeases();
    h.answers["claim"] = undefined;
    await h.waitUntil(270 * second);
    expect(h.paths.slice(-2)).toEqual(["processes/heartbeat", "claim"]);
    h.paths.length = 0;

    h.answers["claim"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    await h.waitUntil(280 * second);
    manager.notifyNetworkAvailable();
    await h.advance(0);

    expectState(manager, "licensed");
    expect(h.paths).toEqual(["heartbeat", "claim", "processes/spawn"]);
  });

  test("a validation that waits for Retry-After keeps its time", async () => {
    await h.save();
    h.limits["validate"] = "7200";
    const manager = await h.startedManager();
    await h.waitUntil(minute);

    manager.notifyNetworkAvailable();
    await h.waitUntil(2 * hour);

    expect(h.requests).toEqual(["validate 0", "validate 7200"]);
  });

  test("a heartbeat that was already sent again is not sent early", async () => {
    await h.save({ heartbeatIntervalMs: hour });
    answerHeartbeats();
    h.answers["check-out"] = checkOutAnswer(heartbeatFile);
    h.answers["heartbeat"] = undefined;
    const manager = await h.startedManager();
    h.answers["heartbeat"] = heartbeatAnswer;
    await h.waitUntil(15 * minute);
    const sent = [...h.requests];
    expect(sent.at(-1)).toBe("heartbeat 900");

    manager.notifyNetworkAvailable();
    await h.advance(0);

    expect(h.requests).toEqual(sent);
  });

  test("a failure that a request still waits for is tried again too", async () => {
    await h.save();
    h.options.licenseFileAlgorithm = undefined;
    h.goOffline();
    h.delays["validate"] = 5 * second;
    const manager = h.manager();
    const started = manager.start();
    await h.waitUntil(second);

    manager.notifyNetworkAvailable();
    await h.waitUntil(5 * second);
    await started;
    h.answers["validate"] = validAnswer;
    await h.waitUntil(10 * second);

    expectState(manager, "licensed");
    expect(h.requests).toEqual(["validate 0", "validate 5"]);
  });

  test.each<[string, (manager: LicenseManager) => void]>([
    ["the network came back", (manager) => manager.notifyNetworkAvailable()],
    ["the user came back", (manager) => manager.notifyActive()],
  ])("a pending trial start is sent again when %s", async (_, notify) => {
    const manager = await h.startedManager();
    await expect(manager.startTrial()).rejects.toMatchObject({ code: "network" });
    await h.waitUntil(minute);

    h.answers["start-trial"] = trialStart;
    h.answers["check-out"] = checkOutAnswer(trialFile);
    notify(manager);
    await h.advance(0);

    expectState(manager, "trial");
    expect(manager.trialStartPending).toBe(false);
    expect(h.requests).toEqual(["start-trial 0", "start-trial 60", "check-out 60"]);
  });

  test("a trial start that waits for Retry-After keeps its time", async () => {
    h.limits["start-trial"] = "7200";
    const manager = await h.startedManager();
    await expect(manager.startTrial()).rejects.toMatchObject({ code: "rateLimited" });

    manager.notifyNetworkAvailable();
    manager.notifyActive();
    await h.waitUntil(minute);

    expect(h.requests).toEqual(["start-trial 0"]);
  });

  test("it has no effect before the start and after the stop", async () => {
    await h.save();
    h.goOffline();
    const manager = h.manager();
    manager.notifyNetworkAvailable();
    manager.notifyActive();
    await h.advance(minute);
    expect(h.requests).toEqual([]);
    expectState(manager, "loading");

    await manager.start();
    await manager.stop();
    manager.notifyNetworkAvailable();
    manager.notifyActive();
    await h.advance(minute);

    expect(h.requests).toEqual(["validate 60"]);
  });
});

describe("the return of the user", () => {
  test("work that became due while the device slept runs immediately", async () => {
    await h.save({ heartbeatIntervalMs: hour });
    answerHeartbeats();
    const manager = await h.startedManager();
    await h.advance(0);
    h.paths.length = 0;

    h.sleep(8 * hour);
    manager.notifyActive();
    await h.advance(0);

    expect(h.paths).toEqual(["heartbeat"]);
    expectState(manager, "licensed");
  });

  test("work that is not due keeps its time", async () => {
    await h.save();
    const manager = await h.startedManager();
    const sent = [...h.requests];

    await h.waitUntil(minute);
    manager.notifyActive();
    await h.advance(0);

    expect(h.requests).toEqual(sent);
  });

  test("a process limit is tried again", async () => {
    await h.save({ processHeartbeatIntervalMs: 300 * second });
    answerTracked();
    h.answers["processes/spawn"] = processLimitAnswer;
    const manager = await h.startedManager();
    expectRefused(manager, "process_limit_reached");
    await h.waitUntil(minute);

    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    manager.notifyActive();
    await h.advance(0);

    expectState(manager, "licensed");
    expect(h.requests.at(-1)).toBe("processes/spawn 60");
  });
});

describe("the license file", () => {
  test("a validation that matches a recent file keeps the file", async () => {
    await h.save({ licenseFile });
    h.answers["validate"] = matchingAnswer;
    const manager = await h.startedManager();

    await h.waitUntil(hour);

    expect(h.paths).toEqual(["validate"]);
    expect((await h.stored()).licenseFile).toBe(licenseFile);
    expect(expectState(manager, "licensed").license).toMatchObject({
      verifiedAt: testNow,
      licenseFileExpiresAt: new Date("2027-02-14T08:00:00Z"),
    });
  });

  test.each([
    ["older than the refresh interval", "2027-02-14T08:00:00Z", 604_800],
    ["at a quarter of its lifetime", "2027-01-16T08:00:00Z", 64_800],
  ])("a file is renewed when it is %s", async (_, expiry, seconds) => {
    await h.save({ licenseFile: buildLicenseFile({ expiry }) });
    h.answers["validate"] = matchingAnswer;
    await h.startedManager();

    await h.waitUntil(seconds * second);

    expect(h.requests).toEqual(["validate 0", `validate ${seconds}`, `check-out ${seconds}`]);
  });

  test.each([
    ["the name", withLicense(matchingAnswer, { name: "ATLAS Perpetual Desktop #0017" })],
    ["the expiry date", withLicense(matchingAnswer, { expires_at: "2027-07-01T00:00:00Z" })],
    ["no expiry date", withLicense(matchingAnswer, { expires_at: null })],
    ["the trial", withLicense(matchingAnswer, { trial: true })],
    ["the entitlements", { ...matchingAnswer, entitlements: validAnswer.entitlements }],
    ["the limits", { ...matchingAnswer, limits: { max_devices: 7, max_seats: null, max_processes: 1 } }],
    ["a removed limit", { ...matchingAnswer, limits: { max_devices: null, max_seats: null, max_processes: 1 } }],
  ])("a changed license needs a new file: %s", async (_, answer) => {
    await h.save({ licenseFile });
    h.answers["validate"] = answer;

    await h.startedManager();
    await h.advance(0);

    expect(h.paths).toEqual(["validate", "check-out"]);
  });

  test("the entitlements are compared in any order", async () => {
    await h.save({ licenseFile });
    const entitlements = (matchingAnswer.entitlements as object[]).toReversed();
    h.answers["validate"] = { ...matchingAnswer, entitlements };

    await h.startedManager();
    await h.advance(0);

    expect(h.paths).toEqual(["validate"]);
  });

  const changedProcesses = (changes: object) => ({
    ...matchingProcessAnswer,
    process_heartbeat: { ...(processAnswer.process_heartbeat as object), ...changes },
  });
  test.each([
    ["the same settings", processesFile, matchingProcessAnswer, false],
    ["another interval", processesFile, changedProcesses({ interval_seconds: 600 }), true],
    ["another grace period", processesFile, changedProcesses({ grace_seconds: 60 }), true],
    ["not tracked", noProcessesFile, matchingAnswer, false],
    ["an older file", licenseFile, matchingAnswer, false],
    ["an older file, tracked", licenseFile, matchingProcessAnswer, true],
  ])("the process settings are compared: %s", async (_, file, answer, isRenewed) => {
    await h.save({ licenseFile: file });
    h.answers["validate"] = answer;
    h.answers["processes/spawn"] = processAnswer;

    await h.startedManager();
    await h.advance(0);

    expect(h.paths.includes("check-out")).toBe(isRenewed);
  });

  test("a policy that stops requiring heartbeats gives a new file", async () => {
    await h.save({ licenseFile: heartbeatFile });
    h.answers["validate"] = matchingHeartbeatAnswer;
    h.answers["heartbeat"] = matchingHeartbeatAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    expect(h.paths).toEqual(["heartbeat", "validate"]);

    h.answers["validate"] = matchingAnswer;
    h.answers["heartbeat"] = refusedAnswer("heartbeat_not_required");
    await h.waitUntil(5 * hour);
    expectState(manager, "licensed");
    expect(h.requests.slice(2)).toEqual(["heartbeat 3540", "validate 3541", "check-out 3541"]);

    await manager.stop();
    h.goOffline();
    expectState(await h.startedManager(), "licensed");
  });

  test("a policy that stops tracking processes gives a new file", async () => {
    await h.save({ licenseFile: processesFile });
    h.answers["validate"] = matchingProcessAnswer;
    h.answers["processes/spawn"] = matchingProcessAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    expect(h.paths).toEqual(["processes/spawn", "validate"]);

    h.answers["validate"] = matchingAnswer;
    h.answers["check-out"] = checkOutAnswer(noProcessesFile);
    h.answers["processes/heartbeat"] = refusedAnswer("process_tracking_not_enabled");
    await h.waitUntil(5 * hour);
    expectState(manager, "licensed");
    expect(h.requests.slice(2)).toEqual([
      "processes/heartbeat 270",
      "validate 271",
      "check-out 271",
    ]);

    await manager.stop();
    h.goOffline();
    expectState(await h.startedManager(), "licensed");
  });

  test("a failed check-out of a file that needs renewal is tried again after the retry interval", async () => {
    h.options.retryIntervalMs = 10 * minute;
    await h.save({
      licenseFile: buildLicenseFile({
        issued: "2027-01-14T10:00:00Z",
        expiry: "2027-01-15T10:00:00Z",
      }),
    });
    h.answers["validate"] = matchingAnswer;
    h.answers["check-out"] = undefined;
    await h.startedManager();

    await h.waitUntil(10 * minute);

    expect(h.requests).toEqual(["validate 0", "check-out 0", "validate 600", "check-out 600"]);
  });
});

describe("a lease that ended", () => {
  test("it is claimed again, and the process is spawned again", async () => {
    answerTracked();
    await h.save(trackedLicense);
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.answers["processes/heartbeat"] = notClaimedAnswer;

    await h.waitUntil(5 * minute);

    expectState(manager, "licensed");
    expect(h.requests).toEqual([
      ...trackedStart,
      "processes/heartbeat 270",
      "claim 270",
      "processes/spawn 270",
    ]);
  });

  test("after an earlier network failure, it is claimed and spawned immediately", async () => {
    answerTracked();
    await h.save(trackedLicense);
    await h.startedManager();
    await h.waitUntil(minute);
    h.answers["processes/heartbeat"] = undefined;
    await h.waitUntil(5 * minute);
    h.answers["processes/heartbeat"] = notClaimedAnswer;

    await h.waitUntil(6 * minute);

    expect(h.requests).toEqual([
      ...trackedStart,
      "processes/heartbeat 270",
      "processes/heartbeat 345",
      "claim 345",
      "processes/spawn 345",
    ]);
  });

  // The device has no slot until the claim succeeds. A spawn without a slot must not look like a refusal.
  test.each<[string, () => void]>([
    ["no network", () => (h.answers["claim"] = undefined)],
    ["too many requests", () => (h.limits["claim"] = "900")],
    ["an answer that cannot be read", () => (h.answers["claim"] = {})],
  ])("a failed claim is tried again: %s", async (_, fail) => {
    answerTracked();
    await h.save(trackedLicense);
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    endLeases();
    fail();

    await h.waitUntil(10 * minute);
    expectState(manager, "unverified");
    expect((await h.stored()).licenseFile).toBe(licenseFile);

    delete h.limits["claim"];
    h.answers["claim"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    await h.waitUntil(1170 * second);

    expectState(manager, "licensed");
    expect(h.requests).toEqual([
      ...trackedStart,
      "processes/heartbeat 270",
      "claim 270",
      "heartbeat 1170",
      "claim 1170",
      "processes/spawn 1170",
    ]);
  });

  test.each<[string, () => void, number]>([
    ["no network", () => (h.answers["claim"] = undefined), 900],
    ["too many requests", () => (h.limits["claim"] = "1800"), 1800],
  ])("after a heartbeat, no second claim is sent before the retry: %s", async (_, fail, retryAt) => {
    h.options.licenseFileAlgorithm = undefined;
    answerTracked();
    await h.save({ ...trackedLicense, licenseFile: null });
    endLeases();
    fail();
    const manager = await h.startedManager();
    await h.waitUntil(14 * minute);
    expectState(manager, "unverified");
    expect(h.requests).toEqual(["validate 0", "heartbeat 0", "claim 0"]);

    delete h.limits["claim"];
    h.answers["claim"] = heartbeatAndProcessAnswer;
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    await h.waitUntil(retryAt * second);

    expectState(manager, "licensed");
    expect(h.requests.slice(3)).toEqual([
      `heartbeat ${retryAt}`,
      `claim ${retryAt}`,
      `processes/spawn ${retryAt}`,
    ]);
  });

  // The process heartbeat is due before the next try of the claim, and Seatify asked the manager to wait.
  test("a failed claim of a running process sends no process request before the retry", async () => {
    h.options.licenseFileAlgorithm = undefined;
    answerTracked();
    await h.save({ ...trackedLicense, licenseFile: null });
    await h.startedManager();
    await h.waitUntil(3525 * second);
    const sent = h.paths.length;
    endLeases();
    h.limits["claim"] = "1800";

    await h.waitUntil(80 * minute);

    expect(h.paths.slice(sent)).toEqual(["heartbeat", "claim"]);
  });

  test("a failed claim after a spawn is not a refusal", async () => {
    answerTracked();
    await h.save(trackedLicense);
    h.answers["processes/spawn"] = notClaimedAnswer;
    h.answers["claim"] = undefined;
    h.answers["validate"] = undefined;

    const manager = await h.startedManager();
    await h.advance(0);

    expectUnverified(manager, "network");
    expect(await h.stored()).toMatchObject({ licenseFile, refusal: null });
  });

  test("a validation claims it again", async () => {
    answerTracked();
    await h.save({ ...trackedLicense, licenseFile: null });
    h.answers["validate"] = notClaimedAnswer;

    expectState(await h.startedManager(), "licensed");

    expect(h.paths).toEqual(["validate", "claim", "check-out", "processes/spawn"]);
  });

  test("without heartbeats, a released device is not claimed again", async () => {
    await h.save();
    h.answers["validate"] = refusedAnswer("not_claimed");
    const manager = await h.startedManager();

    await h.waitUntil(6 * day);

    expectRefused(manager, "not_claimed");
    expect(h.paths).toEqual(["validate"]);
  });

  test("without a network, the license is kept until the lease ends", async () => {
    answerHeartbeats();
    await h.save({ licenseFile, heartbeatIntervalMs: hour });
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.goOffline();

    await h.waitUntil(90 * minute - second);
    expectState(manager, "licensed");
    await h.waitUntil(90 * minute);
    expectUnverified(manager, "network");

    h.answers["heartbeat"] = heartbeatAnswer;
    await h.waitUntil(104 * minute);

    expectState(manager, "licensed");
    expect(h.requests.slice(3)).toEqual([
      "heartbeat 3540",
      "heartbeat 4440",
      "heartbeat 5340",
      "heartbeat 6240",
    ]);
  });
});

describe("the heartbeats and the processes", () => {
  test("a refused heartbeat is a refusal", async () => {
    answerTracked();
    await h.save(trackedLicense);
    h.answers["heartbeat"] = suspendedAnswer;

    expectRefused(await h.startedManager(), "suspended");

    expect(h.paths).toEqual(["heartbeat"]);
    expect((await h.stored()).licenseFile).toBeNull();
  });

  test("the reason heartbeat_not_required stops the heartbeats", async () => {
    await h.save(trackedLicense);
    h.answers["heartbeat"] = refusedAnswer("heartbeat_not_required");
    const manager = await h.startedManager();

    await h.waitUntil(5 * hour);

    expectState(manager, "licensed");
    expect(h.paths).toEqual(["heartbeat", "validate", "check-out"]);
    expect(await h.stored()).toMatchObject({
      heartbeatIntervalMs: null,
      processHeartbeatIntervalMs: null,
    });
  });

  test("a process limit is tried again after the retry interval", async () => {
    h.options.retryIntervalMs = 10 * minute;
    answerTracked();
    await h.save(trackedLicense);
    h.answers["processes/spawn"] = processLimitAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(9 * minute);
    expectRefused(manager, "process_limit_reached");
    expect((await h.stored()).licenseFile).toBe(licenseFile);

    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;
    await h.waitUntil(10 * minute);

    expectState(manager, "licensed");
    expect(h.requests).toEqual([...trackedStart, "processes/spawn 600"]);
  });

  test("a refresh spawns again after the process limit", async () => {
    answerTracked();
    await h.save(trackedLicense);
    h.answers["processes/spawn"] = processLimitAnswer;
    const manager = await h.startedManager();
    await h.waitUntil(minute);
    h.answers["processes/spawn"] = heartbeatAndProcessAnswer;

    await manager.refresh();

    expectState(manager, "licensed");
  });

  test("a process that is not known is spawned again", async () => {
    h.options.licenseFileAlgorithm = undefined;
    h.answers["validate"] = processAnswer;
    h.answers["processes/spawn"] = processAnswer;
    h.answers["processes/heartbeat"] = {
      ...processAnswer,
      valid: false,
      reason: "process_not_spawned",
    };
    await h.save({ processHeartbeatIntervalMs: 300 * second });
    const manager = await h.startedManager();

    await h.waitUntil(5 * minute);

    expectState(manager, "licensed");
    expect(h.requests).toEqual([
      "validate 0",
      "processes/spawn 0",
      "processes/heartbeat 270",
      "processes/spawn 270",
    ]);
  });
});

describe("the end of the schedule", () => {
  test("a stop ends it", async () => {
    answerTracked();
    await h.save(trackedLicense);
    const manager = await h.startedManager();
    await h.waitUntil(minute);

    await manager.stop();
    await h.waitUntil(10 * day);

    expect(h.requests).toEqual([...trackedStart, "release 60"]);
    expectState(manager, "licensed");
  });

  test("a stop during a heartbeat that takes too long keeps the state", async () => {
    h.options = { timeoutMs: hour };
    answerHeartbeats();
    await h.save({ heartbeatIntervalMs: hour });
    const manager = await h.startedManager();
    h.delays["heartbeat"] = hour;
    await h.waitUntil(91 * minute);
    let hasStopped = false;

    void manager.stop().then(() => (hasStopped = true));
    await h.advance(2 * second - 1);
    expect(hasStopped).toBe(false);
    await h.advance(1);

    expect(hasStopped).toBe(true);
    expectState(manager, "licensed");
  });

  test("a stop during a call of the application still ends it", async () => {
    h.options.timeoutMs = hour;
    answerTracked();
    h.delays["claim"] = minute;
    const manager = h.manager();
    const activation = manager.activate({ licenseKey });
    let hasStopped = false;

    void manager.stop().then(() => (hasStopped = true));
    await h.advance(3 * second);
    expect(hasStopped).toBe(true);
    await h.waitUntil(10 * day);
    await activation;

    expect(h.paths).toEqual(["claim", "check-out", "processes/spawn"]);
  });

  test("a start after a stop runs it again", async () => {
    h.options.licenseFileAlgorithm = undefined;
    answerHeartbeats();
    await h.save({ heartbeatIntervalMs: hour });
    const manager = await h.startedManager();
    await manager.stop();
    h.answers["validate"] = { ...heartbeatAnswer, valid: false, reason: "not_claimed" };

    await manager.start();
    await h.waitUntil(hour);

    expectState(manager, "licensed");
    expect(h.requests).toEqual([
      "validate 0",
      "heartbeat 0",
      "release 0",
      "validate 0",
      "claim 0",
      "heartbeat 3540",
    ]);
  });

  test("a refresh after a stop does not run it", async () => {
    h.options.licenseFileAlgorithm = undefined;
    await h.save();
    const manager = await h.startedManager();
    await manager.stop();

    await manager.refresh();
    await h.waitUntil(30 * day);

    expect(h.paths).toEqual(["validate", "validate"]);
  });

  test("forget ends the work of the forgotten license", async () => {
    answerTracked();
    await h.save(trackedLicense);
    const manager = await h.startedManager();
    await h.waitUntil(minute);

    await manager.forget();
    await h.waitUntil(30 * day);

    expectState(manager, "unlicensed");
    expect(h.requests).toEqual(trackedStart);
  });
});
