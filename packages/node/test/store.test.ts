import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileStore } from "../src/file-store.ts";
import { loadLicense, saveLicense, type StoredLicense } from "../src/stored-license.ts";
import { MemoryStore } from "./manager-harness.ts";
import { testNow } from "./test-server.ts";

const allFields: StoredLicense = {
  licenseKey: "ABCDE-FGHIJ-KLMNO-PQRST-UVWXY",
  user: { externalRef: "user-42", email: "anna@example.com", firstName: "Anna", lastName: "Berg" },
  latestSeenAt: new Date(testNow.getTime() + 250),
  licenseFile: "-----BEGIN SEATIFY LICENSE FILE-----\nabc\n-----END SEATIFY LICENSE FILE-----\n",
  heartbeatIntervalMs: 3_600_000,
  processHeartbeatIntervalMs: 300_000,
  trial: true,
  refusal: null,
  unknownFields: {},
};
const refusedLicense = {
  id: "lic00000000000001",
  name: "ATLAS Perpetual Desktop #0016",
  status: "expired",
  expired: true,
  expiresAt: new Date("2027-01-14T08:00:00Z"),
  entitlements: [{ code: "API_ACCESS", name: "API Access" }],
  limits: { maxDevices: 6, maxSeats: null, maxProcesses: null },
  verifiedAt: testNow,
};
const onlyKey: StoredLicense = {
  licenseKey: "KEY",
  user: null,
  latestSeenAt: testNow,
  licenseFile: null,
  heartbeatIntervalMs: null,
  processHeartbeatIntervalMs: null,
  trial: false,
  refusal: null,
  unknownFields: {},
};

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "seatify-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true, maxRetries: 10 });
});

describe("the stored license", () => {
  test.each<[string, StoredLicense]>([
    ["all fields", allFields],
    ["only the key", onlyKey],
    ["a refusal", { ...allFields, refusal: { reason: "new_reason", license: refusedLicense } }],
    ["a refusal without a license", { ...onlyKey, refusal: { reason: "license_not_found", license: null } }],
  ])("a saved license is loaded again: %s", async (_, license) => {
    const store = new FileStore(folder, "prod_1");

    await saveLicense(store, license);

    expect(await loadLicense(store)).toEqual(license);
  });

  test("the format is the one of the Go SDK", async () => {
    const store = new MemoryStore();
    // The Go SDK wrote this value.
    const value =
      '{"version":1,"license_key":"KEY","user":{"external_ref":"user-42","email":"anna@example.com"},"latest_seen_at":"2027-01-15T08:00:00.25Z","license_file":"FILE","heartbeat_seconds":3600,"process_heartbeat_seconds":300,"trial":true,"refusal":{"reason":"expired","license":{"id":"lic00000000000001","name":"ATLAS","status":"expired","expired":true,"expires_at":"2027-01-14T08:00:00Z","entitlements":[{"code":"API_ACCESS","name":"API Access"}],"limits":{"max_devices":6,"max_seats":null,"max_processes":null},"verified_at":"2027-01-15T08:00:00Z"}}}';
    store.value = value;

    const license = await loadLicense(store);
    await saveLicense(store, license!);

    expect(JSON.parse(store.value.replaceAll(".000Z", "Z").replace(".250Z", ".25Z"))).toEqual(
      JSON.parse(value),
    );
  });

  test("a field of a newer version is kept by a save", async () => {
    const store = new MemoryStore();
    store.value =
      '{"version":1,"license_key":"KEY","latest_seen_at":"2027-01-15T08:00:00Z","license_file":"FILE","newer_field":{"a":[1,2]}}';

    const license = await loadLicense(store);
    await saveLicense(store, { ...license!, licenseFile: null, trial: true });

    const saved = JSON.parse(store.value);
    expect(saved).toMatchObject({ newer_field: { a: [1, 2] }, trial: true });
    expect(saved).not.toHaveProperty("license_file");
  });

  test.each([
    "",
    "null",
    "not json",
    '{"version":1,"license_key":"KEY"',
    '{"license_key":"KEY"}',
    '{"version":2,"license_key":"KEY","latest_seen_at":"2027-01-15T08:00:00Z"}',
    '{"version":1,"latest_seen_at":"2027-01-15T08:00:00Z"}',
    '{"version":1,"license_key":"","latest_seen_at":"2027-01-15T08:00:00Z"}',
    '{"version":1,"license_key":"KEY","latest_seen_at":"damaged"}',
  ])("the value %j cannot be read", async (value) => {
    const store = new MemoryStore();
    store.value = value;

    await expect(loadLicense(store)).rejects.toMatchObject({ code: "storageUnavailable" });
  });
});

describe("the file store", () => {
  test("a store without a file is empty", async () => {
    const store = new FileStore(path.join(folder, "missing"), "prod_1");

    expect(await store.load()).toBeNull();
    await store.delete();
  });

  test("a store replaces and deletes only its own value", async () => {
    const store = new FileStore(folder, "prod_1");
    const other = new FileStore(folder, "prod_2");
    await store.save("first, which is longer");
    await store.save("second");
    await other.save("other");

    expect(await store.load()).toBe("second");
    expect(await readdir(folder)).toHaveLength(2);

    await store.delete();
    expect(await store.load()).toBeNull();
    expect(await other.load()).toBe("other");
  });

  test.skipIf(process.platform === "win32")("only the user can read the file", async () => {
    const dir = path.join(folder, "seatify");
    const store = new FileStore(dir, "prod_1");

    await store.save("value");

    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);
  });

  test("a product ID cannot leave the folder", () => {
    expect(path.dirname(new FileStore(folder, "../../other").path)).toBe(folder);
  });

  test("the default folder is the one of the Go SDK", () => {
    for (const name of ["HOME", "LocalAppData"]) {
      vi.stubEnv(name, folder);
    }
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    const expected: Partial<Record<NodeJS.Platform, string>> = {
      darwin: "Library/Application Support/seatify/license.prod_1.json",
      win32: "seatify/license.prod_1.json",
      linux: ".config/seatify/license.prod_1.json",
    };

    expect(new FileStore(undefined, "prod_1").path).toBe(
      path.join(folder, expected[process.platform]!),
    );
  });

  test.runIf(process.platform === "linux")("the folder follows XDG_CONFIG_HOME", () => {
    vi.stubEnv("XDG_CONFIG_HOME", folder);
    expect(new FileStore(undefined, "p").path).toBe(path.join(folder, "seatify", "license.p.json"));

    vi.stubEnv("XDG_CONFIG_HOME", "relative");
    expect(() => new FileStore(undefined, "p").path).toThrow("relative");
  });

  test("without a user folder, each step is an error", async () => {
    for (const name of ["HOME", "XDG_CONFIG_HOME", "LocalAppData"]) {
      vi.stubEnv(name, undefined);
    }
    const store = new FileStore(undefined, "prod_1");

    await expect(store.load()).rejects.toThrow("storeDir");
    await expect(store.save("value")).rejects.toThrow("storeDir");
    await expect(store.delete()).rejects.toThrow("storeDir");
  });

  test("a failed save leaves no other file", async () => {
    const store = new FileStore(folder, "prod_1");
    // A file cannot replace a folder, so the last step of the save fails.
    await mkdir(path.join(store.path, "child"), { recursive: true });

    await expect(store.save("value")).rejects.toThrow();

    expect(await readdir(folder)).toHaveLength(1);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a failed save keeps the value",
    async () => {
      const store = new FileStore(folder, "prod_1");
      await store.save("value");

      await chmod(folder, 0o500);
      await expect(store.save("new value")).rejects.toMatchObject({ code: "EACCES" });
      await chmod(folder, 0o700);

      expect(await store.load()).toBe("value");
    },
  );
});

describe("other programs", () => {
  const writers: ChildProcess[] = [];

  function startWriter(): ChildProcess {
    const writer = spawn(
      process.execPath,
      [fileURLToPath(new URL("store-writer.ts", import.meta.url)), folder],
      { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NODE_NO_WARNINGS: "1" } },
    );
    writers.push(writer);
    return writer;
  }

  async function kill(writer: ChildProcess): Promise<void> {
    if (writer.exitCode === null && writer.signalCode === null) {
      const exit = once(writer, "exit");
      writer.kill("SIGKILL");
      await exit;
    }
  }

  async function hasWholeValue(store: FileStore): Promise<boolean> {
    const value = await store.load();
    if (value === null) {
      return false;
    }
    expect(value === value[0]?.repeat(200_000), "The value is not whole.").toBe(true);
    return true;
  }

  async function waitForValue(store: FileStore, writer: ChildProcess): Promise<void> {
    while (!(await hasWholeValue(store))) {
      expect(writer.exitCode, "The other program ended.").toBeNull();
      await sleep(5);
    }
  }

  afterEach(async () => {
    await Promise.all(writers.splice(0).map(kill));
  });

  test("a crash during a write keeps a whole value", { timeout: 60_000 }, async () => {
    const store = new FileStore(folder, "prod_1");
    for (let run = 0; run < 10; run++) {
      await store.delete();
      const writer = startWriter();
      await waitForValue(store, writer);
      await sleep(run * 3);
      await kill(writer);

      expect(await hasWholeValue(store)).toBe(true);
      await store.save("after the crash");
      expect(await store.load()).toBe("after the crash");
    }
  });

  test("two programs do not damage the file of each other", { timeout: 60_000 }, async () => {
    const store = new FileStore(folder, "prod_1");
    startWriter();
    await waitForValue(store, startWriter());

    const end = performance.now() + 1000;
    while (performance.now() < end) {
      expect(await hasWholeValue(store)).toBe(true);
    }
    for (let i = 0; i < 50; i++) {
      await store.save("z".repeat(200_000));
    }
  });
});
