import {
  LicenseManager,
  type LicenseManagerOptions,
  type LicenseReason,
  type LicenseState,
  type LicenseStore,
  type LicenseUser,
} from "@seatify/node";
import { expect, vi } from "vitest";
import { clock } from "../src/clock.ts";
import { loadLicense, saveLicense, type StoredLicense } from "../src/stored-license.ts";
import { buildLicenseFile, testFileKey, testFileKeyId, testLicenseKey } from "./license-file-builder.ts";
import { encodedPublicKey, TestServer, testNow } from "./test-server.ts";

export const second = 1000;
export const minute: number = 60 * second;
export const hour: number = 60 * minute;
export const day: number = 24 * hour;

export const testUser: LicenseUser = { externalRef: "user-42", email: "anna@example.com" };

type TestAnswer = Record<string, unknown>;

const heartbeatRequired = { required: true, interval_seconds: 3600, grace_seconds: 1800 };
const processesTracked = { tracked: true, interval_seconds: 300, grace_seconds: null };
const license = {
  id: "lic00000000000001",
  name: "CIRRUS Team Floating Devices #0007",
  expires_at: "2027-12-20T00:00:00Z",
  activated_at: "2026-01-22T01:50:56Z",
};

export const validAnswer: TestAnswer = {
  valid: true,
  status: "active",
  expired: false,
  reason: null,
  license,
  entitlements: [{ code: "API_ACCESS", name: "API Access" }],
  limits: { max_devices: 50, max_seats: null, max_processes: 4 },
  device: { id: "dev00000000000001", expires_at: null },
  heartbeat: { required: false, interval_seconds: null, grace_seconds: null },
  process: null,
  process_heartbeat: { tracked: false, interval_seconds: null, grace_seconds: null },
};
export const heartbeatAnswer: TestAnswer = { ...validAnswer, heartbeat: heartbeatRequired };
export const processAnswer: TestAnswer = { ...validAnswer, process_heartbeat: processesTracked };
export const heartbeatAndProcessAnswer: TestAnswer = { ...heartbeatAnswer, process_heartbeat: processesTracked };
export const notFoundAnswer: TestAnswer = {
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
export const refusedAnswer = (reason: LicenseReason): TestAnswer => ({
  ...validAnswer,
  valid: false,
  reason,
  entitlements: [],
});
export const suspendedAnswer: TestAnswer = { ...refusedAnswer("suspended"), status: "suspended" };
export const notClaimedAnswer: TestAnswer = {
  ...heartbeatAndProcessAnswer,
  valid: false,
  reason: "not_claimed",
};
export const processLimitAnswer: TestAnswer = {
  ...heartbeatAndProcessAnswer,
  valid: false,
  reason: "process_limit_reached",
};

/** It shows the same license as the default file of buildLicenseFile. */
export const matchingAnswer: TestAnswer = {
  ...validAnswer,
  license: { ...license, name: "ATLAS Perpetual Desktop #0016", expires_at: "2027-06-01T00:00:00Z" },
  entitlements: [
    { code: "API_ACCESS", name: "API Access" },
    { code: "AUDIT_LOG", name: "Audit Log" },
  ],
  limits: { max_devices: 6, max_seats: null, max_processes: 1 },
};
export const trialAnswer: TestAnswer = {
  ...validAnswer,
  license: { ...license, expires_at: "2027-01-29T08:00:00Z", trial: true },
};
export const trialEndedAnswer: TestAnswer = {
  ...refusedAnswer("expired"),
  status: "expired",
  expired: true,
  license: { ...license, expires_at: "2027-01-01T00:00:00Z", trial: true },
};
export const trialSuspendedAnswer: TestAnswer = { ...suspendedAnswer, license: trialAnswer.license };
export const checkOutAnswer = (licenseFile: string): TestAnswer => ({
  valid: true,
  reason: null,
  certificate: licenseFile,
  issued: "2027-01-15T08:00:00Z",
  expires_at: "2027-02-14T08:00:00Z",
  ttl: 2_592_000,
});
export const checkOutRefusedAnswer = (reason: LicenseReason): TestAnswer => ({
  valid: false,
  reason,
  certificate: null,
  issued: null,
  expires_at: null,
  ttl: null,
});

export class MemoryStore implements LicenseStore {
  value: string | null = null;
  readonly failing: Set<"load" | "save" | "delete"> = new Set();
  readonly error: Error = new Error("The test store fails.");

  load(): string | null {
    this.#failIf("load");
    return this.value;
  }

  save(value: string): void {
    this.#failIf("save");
    this.value = value;
  }

  delete(): void {
    this.#failIf("delete");
    this.value = null;
  }

  #failIf(name: "load" | "save" | "delete"): void {
    if (this.failing.has(name)) {
      throw this.error;
    }
  }
}

// Each endpoint has its own answer, and a test can change an answer between two calls. An endpoint without
// an answer has no network. The clock and the timers are not real, so a test does not wait.
export class ManagerHarness {
  readonly server: TestServer = new TestServer("");
  readonly store: MemoryStore = new MemoryStore();
  readonly paths: string[] = [];

  /** Each request with its time in seconds, such as "validate 3600". */
  readonly requests: string[] = [];
  readonly sentKeys: (string | undefined)[] = [];
  readonly delays: Record<string, number> = {};

  /** The endpoints that answer with the status 429, with their Retry-After. */
  readonly limits: Record<string, string> = {};
  answers: Record<string, object | undefined> = {
    claim: validAnswer,
    validate: validAnswer,
    "check-out": checkOutAnswer(buildLicenseFile()),
    release: { released: true, reason: null },
  };
  options: Partial<LicenseManagerOptions> = { licenseFileAlgorithm: "plain" };
  readonly #startedMs: number;
  readonly #managers: LicenseManager[] = [];
  #sleptMs = 0;

  constructor() {
    vi.useFakeTimers({
      now: testNow,
      toFake: ["setTimeout", "clearTimeout", "Date", "hrtime"],
    });
    this.#startedMs = Number(process.hrtime.bigint()) / 1e6;
    this.server.changeSigning = (signing) => {
      signing.date = new Date(testNow.getTime() + this.#uptime());
    };
    vi.spyOn(clock, "uptime").mockImplementation(() => this.#uptime());
  }

  manager(): LicenseManager {
    const { maxClockSkewMs, ...options } = this.server.options();

    const manager = new LicenseManager({
      ...options,
      productId: "prod000000000001",
      signingKeys: { ...options.signingKeys, [testFileKeyId]: encodedPublicKey(testFileKey) },
      store: this.store,
      fetch: async (url, init) => {
        const path = new URL(url).pathname.replace(/^\/v1\/(licenses\/)?/, "");
        this.paths.push(path);
        this.requests.push(`${path} ${this.#uptime() / second}`);
        this.sentKeys.push(JSON.parse(init.body!).key);

        const delay = this.delays[path];
        if (delay) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        init.signal.throwIfAborted();
        const retryAfter = this.limits[path];
        if (retryAfter) {
          return new Response("{}", { status: 429, headers: { "Retry-After": retryAfter } });
        }
        const answer = this.answers[path];
        if (!answer) {
          throw new TypeError("The test has no network.");
        }
        this.server.body = JSON.stringify(answer);
        return options.fetch!(url, init);
      },
      ...this.options,
    });
    this.#managers.push(manager);

    return manager;
  }

  /** Ends every manager, because the schedule of one test would otherwise run in the next test. */
  async close(): Promise<void> {
    const stops = Promise.all(this.#managers.map((manager) => manager.stop()));
    if (vi.isFakeTimers()) {
      await this.advance(hour);
    }
    await stops;
    vi.useRealTimers();
  }

  async startedManager(): Promise<LicenseManager> {
    const manager = this.manager();
    await manager.start();
    return manager;
  }

  goOffline(): void {
    this.answers = {};
  }

  #uptime(): number {
    return Number(process.hrtime.bigint()) / 1e6 - this.#startedMs + this.#sleptMs;
  }

  /** Changes only the clock of the device, as a user does. */
  setClock(date: Date): void {
    vi.setSystemTime(date);
  }

  /** Lets the time pass, and lets the work in the background finish. */
  async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(0);
    }
  }

  /** Lets the time pass until this time after the start of the test. */
  async waitUntil(ms: number): Promise<void> {
    expect(ms).toBeGreaterThanOrEqual(this.#uptime());
    await this.advance(ms - this.#uptime());
  }

  /** Lets the time pass without the timers, as a device that sleeps does. */
  sleep(ms: number): void {
    this.#sleptMs += ms;
    vi.setSystemTime(Date.now() + ms);
  }

  async save(license: Partial<StoredLicense> = {}): Promise<void> {
    await saveLicense(this.store, {
      licenseKey: testLicenseKey,
      user: testUser,
      latestSeenAt: testNow,
      licenseFile: null,
      heartbeatIntervalMs: null,
      processHeartbeatIntervalMs: null,
      trial: false,
      refusal: null,
      unknownFields: {},
      ...license,
    });
  }

  async stored(): Promise<StoredLicense> {
    const license = await loadLicense(this.store);
    expect(license, "No license is stored.").not.toBeNull();
    return license!;
  }
}

export function expectState<T extends LicenseState["type"]>(
  manager: LicenseManager,
  type: T,
): Extract<LicenseState, { type: T }> {
  const { state } = manager;
  expect(state.type).toBe(type);
  expect(state.grantsAccess).toBe(type === "licensed" || type === "trial");
  return state as Extract<LicenseState, { type: T }>;
}

export function expectUnverified(manager: LicenseManager, code: string): void {
  expect(expectState(manager, "unverified").error).toMatchObject({ code });
}
