import { isDeepStrictEqual } from "node:util";
import { unreadableAnswer } from "./answer-object.ts";
import type { RequestOptions } from "./api-client.ts";
import { CallQueue, waitFor } from "./call-queue.ts";
import { clock } from "./clock.ts";
import { LicenseRefusedError, RateLimitedError, SeatifyError } from "./errors.ts";
import { readDevice } from "./device.ts";
import { FileStore } from "./file-store.ts";
import type { LicenseCheck } from "./license-check.ts";
import { LicenseClient, type LicenseClientOptions } from "./license-client.ts";
import { type LicenseFileAlgorithm, openLicenseFile } from "./license-file.ts";
import { checkLicenseFile, type LicenseFileCheck } from "./license-file-check.ts";
import type { LicenseFileContents } from "./license-file-contents.ts";
import { licenseHeaders } from "./license-headers.ts";
import type { LicenseReason } from "./license-reason.ts";
import type { LicenseCheckOut, LicenseUser } from "./license-requests.ts";
import { newSchedule, type RetriedWork, renewalTime, showsSameLicense } from "./license-schedule.ts";
import type { LicenseState, ManagedLicense } from "./license-state.ts";
import type { LicenseStore } from "./store.ts";
import {
  deleteLicense,
  loadLicense,
  saveLicense,
  type StoredLicense,
} from "./stored-license.ts";
import { trimWhiteSpace } from "./trim.ts";
import { WorkTimer } from "./work-timer.ts";

const defaultRefreshIntervalMs = 7 * 24 * 3_600_000;
const defaultRetryIntervalMs = 3_600_000;

// A start without a valid license file waits for the License API. A network that does not answer must not
// keep the state at loading for the 60 seconds of a client.
const defaultTimeoutMs = 15_000;

// A program that ends must not wait long for its last requests. A command-line tool often runs for less time
// than one request. Without this wait, the tool would never see a revocation or get a new license file.
const stopTimeoutMs = 2_000;

// A validation that the stop ended needs a moment to give up its turn.
const stopGraceMs = 1_000;

// Work that is due within this time runs together with the work that is due now.
const dueToleranceMs = 1_000;

// The clock of the device can change while the schedule sleeps, so the schedule reads the clock again at least
// once an hour.
const longestSleepMs = 3_600_000;

// The status 429 has no signature. A wrong Retry-After must not stop the validations for good.
const maxRetryAfterMs = 24 * 3_600_000;

const stopped = new Error("The license manager was stopped.");

/** The options of a {@link LicenseManager}. */
export interface LicenseManagerOptions extends Omit<LicenseClientOptions, "maxClockSkewMs"> {
  /** The ID of the product. The manager stores the license of each product in its own file. */
  productId: string;

  /**
   * The algorithm of the license files of the policy. Leave it out when the policy does not allow offline
   * validation. The manager then checks out no license file.
   */
  licenseFileAlgorithm?: LicenseFileAlgorithm | undefined;

  /**
   * The folder of the stored license. Set it for a program without a user, such as a system service. The
   * default is the folder `seatify` in `~/Library/Application Support` on macOS, in `%LocalAppData%` on
   * Windows, and in `$XDG_CONFIG_HOME` or `~/.config` on Linux.
   */
  storeDir?: string | undefined;

  /**
   * Keeps the license in another place than a file. The manager ignores `storeDir` when `store` is set.
   */
  store?: LicenseStore | undefined;

  /** The time in milliseconds after which a request fails. The default is 15 seconds. */
  timeoutMs?: number | undefined;

  /**
   * The time in milliseconds after which the manager validates the license again. The default is seven days.
   * The manager also validates the license at its expiry date, at the end of its grace period, and when a
   * quarter of the lifetime of the license file is left.
   */
  refreshIntervalMs?: number | undefined;

  /**
   * The time in milliseconds that the manager waits after a validation that failed, and after the reason
   * `process_limit_reached`. The default is one hour. After the code `rateLimited`, Seatify can ask for a
   * longer wait of up to one day.
   */
  retryIntervalMs?: number | undefined;
}

/** The request of {@link LicenseManager.activate}. */
export interface ActivateRequest {
  /** The license key that the user entered. Spaces around the key and its case are ignored. */
  licenseKey: string;

  /**
   * The person who uses the license. Set it when the policy binds users. The manager stores the user and
   * sends it again in a later claim.
   */
  user?: LicenseUser | null | undefined;
}

/** The request of {@link LicenseManager.startTrial}. */
export interface ManagedTrialRequest {
  /** The person who uses the trial. Seatify stores the user when the trial is created. */
  user?: LicenseUser | null | undefined;
}

/** The request of {@link LicenseManager.importLicense}. */
export interface ImportLicenseRequest {
  licenseKey: string;

  /** The user of the earlier claim. Set it when the policy binds users. */
  user?: LicenseUser | null | undefined;

  /** The license file that the application stored. */
  licenseFile: string;

  /**
   * The latest time that the application has seen. Leave it out when the application has not stored one.
   */
  latestSeenAt?: Date | undefined;
}

// The license is null when no license file is stored, or when the file cannot be used. The error has the
// cause of a file that cannot be used.
type FileOutcome =
  | { license: ManagedLicense; check: LicenseFileCheck; error: null }
  | { license: null; check: null; error: Error | null };

// The run was confirmed or can be tried again later, or a refusal decided the state.
type LeaseResult = "continue" | "refused";

interface PendingTrialStart {
  user: LicenseUser | null;
  retryAt: number;

  // After the status 429, Seatify refuses each request until Retry-After has passed.
  canRetrySooner: boolean;
}

/**
 * Keeps the license of the application on this device.
 *
 * The manager stores the license key, the user and the license file. It confirms the license with the License
 * API. When the License API cannot be reached, it checks the stored license file instead.
 *
 * Call {@link LicenseManager.start} when the application starts and {@link LicenseManager.stop} when it ends.
 * Read the result from {@link LicenseManager.state}, or follow it with {@link LicenseManager.subscribe}.
 * Between the two calls, the manager validates the license again, sends the heartbeats and renews the license
 * file in the background. A program can end while the manager waits for its next work.
 *
 * The calls run one at a time, in the order in which they arrive. The `signal` of a call ends its wait and
 * its requests, and the call then fails with the code `network`.
 *
 * Several copies of the application can share one stored license. A copy never writes a license back that
 * another copy released or replaced.
 */
export class LicenseManager {
  readonly #client: LicenseClient;
  readonly #options: LicenseManagerOptions;
  readonly #store: LicenseStore;
  readonly #calls = new CallQueue();
  readonly #listeners = new Set<{ listener: (state: LicenseState) => void }>();
  readonly #refreshIntervalMs: number;
  readonly #retryIntervalMs: number;
  readonly #timer = new WorkTimer();

  #state: LicenseState = { type: "loading", grantsAccess: false };
  #lastError: Error | null = null;

  // The run is undefined while the schedule does not run.
  #run: AbortController | undefined;

  // Only the call that has its turn changes these fields.
  #anchor = { date: clock.now(), uptime: clock.uptime() };
  #stored: StoredLicense | null = null;
  #confirmed: ManagedLicense | null = null;
  #schedule = newSchedule();
  #pendingTrial: PendingTrialStart | null = null;
  #lastFailure: Error | null = null;

  /**
   * Call {@link LicenseManager.start} next. The constructor throws an `InvalidSigningKeyError` when an
   * embedded key is not a Base64 Ed25519 public key, or when `signingKeys` has no key with the ID
   * `signingKeyId`.
   */
  constructor(options: LicenseManagerOptions) {
    if (!options.productId) {
      throw new TypeError("The product ID is missing.");
    }
    const { licenseFileAlgorithm } = options;
    if (licenseFileAlgorithm && !["encrypted", "plain"].includes(licenseFileAlgorithm)) {
      throw new TypeError(`The license file algorithm "${licenseFileAlgorithm}" is not valid.`);
    }

    this.#client = new LicenseClient({
      ...options,
      timeoutMs: options.timeoutMs ?? defaultTimeoutMs,
    });
    this.#options = { ...options, signingKeys: { ...options.signingKeys } };
    this.#refreshIntervalMs = validInterval(options.refreshIntervalMs ?? defaultRefreshIntervalMs);
    this.#retryIntervalMs = validInterval(options.retryIntervalMs ?? defaultRetryIntervalMs);
    this.#store = options.store ?? new FileStore(options.storeDir, options.productId);
  }

  /** The current state. The type is `loading` until {@link LicenseManager.start} has finished. */
  get state(): LicenseState {
    return this.#state;
  }

  /**
   * The license key of the stored license. It is `null` when no license is stored, before
   * {@link LicenseManager.start} has loaded the license, and in the state `storageUnavailable`.
   *
   * Seatify has not necessarily confirmed the key. After the reason `not_claimed`, this device was released,
   * such as from the dashboard. Activate the stored license to claim it again:
   *
   * ```ts
   * if (manager.storedLicenseKey) {
   *   await manager.activate({ licenseKey: manager.storedLicenseKey, user: manager.storedUser });
   * }
   * ```
   */
  get storedLicenseKey(): string | null {
    return this.#shownLicense?.licenseKey ?? null;
  }

  /**
   * The user of the stored license. It is `null` when the license has no user. The user is known in the same
   * states as {@link LicenseManager.storedLicenseKey}.
   */
  get storedUser(): LicenseUser | null {
    return this.#shownLicense?.user ?? null;
  }

  /**
   * The error of the latest validation or check-out that failed. It is `null` when the latest one succeeded.
   *
   * A validation that fails does not change the state while a valid license file is stored. Warn the user when
   * there is an error and the `licenseFileExpiresAt` of the license is near.
   *
   * A refusal is an answer and clears the error. A heartbeat that fails does not set the error, because the
   * state becomes `unverified` when the lease ends. The methods `activate`, `startTrial` and `importLicense`
   * fail with their own errors and never set this one.
   */
  get lastError(): Error | null {
    return this.#lastError;
  }

  /**
   * It is `true` while the manager tries a failed {@link LicenseManager.startTrial} again. Tell the user that
   * the trial starts when the device is online.
   *
   * It becomes `false` when the trial has started, and also when Seatify refused the trial. Call
   * {@link LicenseManager.startTrial} again to get the error of a refusal.
   */
  get trialStartPending(): boolean {
    return this.#pendingTrial !== null;
  }

  /**
   * It is `true` while the manager keeps the license valid in the background. This starts with
   * {@link LicenseManager.start} or with a new license, and it ends with {@link LicenseManager.stop}.
   */
  get isRunning(): boolean {
    return this.#run !== undefined;
  }

  /**
   * Calls the listener immediately with the current state, and then with each new state. The returned function
   * ends the subscription.
   */
  subscribe(listener: (state: LicenseState) => void): () => void {
    listener(this.#state);

    const entry = { listener };
    this.#listeners.add(entry);

    return () => {
      this.#listeners.delete(entry);
    };
  }

  /**
   * Loads the stored license and decides the state. The manager then keeps the license valid in the
   * background until {@link LicenseManager.stop}.
   *
   * A valid license file grants access without waiting for the network. The manager then validates the license
   * in the background, so a refusal can change the state after the call has ended. Without a valid license
   * file, the call waits for the validation. When the policy requires heartbeats or counts concurrent runs, it
   * also waits for these requests.
   *
   * The call does not fail, because the state has the result. The signal limits only this call. When it ends
   * before Seatify has answered, the manager validates the license in the background.
   */
  async start(options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    await this.#call(() => this.#start(signal), signal).catch(() => {});
  }

  async #start(signal: AbortSignal | undefined): Promise<void> {
    this.#beginSchedule();
    this.#resetRun();
    try {
      this.#stored = await loadLicense(this.#store);
    } catch (error) {
      this.#stored = null;
      this.#setStorageUnavailable(error);
      return;
    }
    if (!this.#stored) {
      this.#setState({ type: "unlicensed", grantsAccess: false });
      return;
    }

    const file = await this.#checkStoredFile(this.#stored);
    if (!file.check?.valid) {
      await this.#confirm(this.#stored, file, signal);
      return;
    }

    await this.#persist(this.#stored);
    // A license file cannot show a suspension or a release. The validation right after the start lets a
    // revocation reach a device that has a network.
    this.#schedule.refreshAt = this.#now();
    await this.#grant(this.#stored, file.license, signal);
  }

  /**
   * Claims the license for this device, checks out a license file and stores both.
   *
   * It fails with a `LicenseRefusedError` when Seatify refuses the license, and with the code
   * `invalidLicenseFile` when `licenseFileAlgorithm` is not the algorithm of the policy. After an error, the
   * state and the stored license do not change. A check-out that fails on the network is not an error. The
   * license is then stored without a file, and the manager tries the check-out again after
   * `retryIntervalMs`.
   *
   * The activation replaces a stored license of another key without a release. Call
   * {@link LicenseManager.release} first to free its device slot.
   *
   * A device that already runs too many copies of the application is not an error. The license is then stored,
   * and the state is `refused` with the reason `process_limit_reached`.
   */
  async activate(request: ActivateRequest, options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    return this.#call(async () => {
      this.#pendingTrial = null;
      const licenseKey = normalizedLicenseKey(request.licenseKey);
      const user = request.user ? { ...request.user } : null;

      const sentAt = clock.uptime();
      const check = await this.#client.claim({ licenseKey, user: user ?? undefined }, { signal });
      this.#anchorTime(check.signedAt);
      if (!check.valid) {
        throw refusalError(check.reason);
      }

      await this.#takeOver(newStoredLicense(licenseKey, user, check.signedAt), check, sentAt, signal);
    }, signal);
  }

  /**
   * Starts the trial of the product on this device and stores the trial license.
   *
   * Each device gets one trial of the product. A device that starts the trial again gets the same trial with
   * its original end, even after its stored license was deleted.
   *
   * A running trial gives the state `trial`. An ended trial gives `trialEnded`, and a suspended trial gives
   * `refused`. These two cases are not errors, and the license key is stored.
   *
   * It fails with a `LicenseRefusedError` when the device has no trial and Seatify refuses a new one. It fails
   * with the code `licenseAlreadyStored` when the stored license is not a trial. After an error, the state and
   * the stored license do not change.
   *
   * When Seatify cannot be reached, the call fails, and the manager sends the start again after
   * `retryIntervalMs` until Seatify answers. {@link LicenseManager.trialStartPending} is then `true`. The
   * methods `activate`, `importLicense`, `release`, `forget` and `stop` end the pending start. A `signal` that
   * ends the call also ends the start, except the signal of `AbortSignal.timeout`. The manager does not store a
   * pending start, so call this method again when the application starts the next time.
   */
  async startTrial(request?: ManagedTrialRequest, options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    return this.#call(
      () => this.#tryTrialStart(request?.user ? { ...request.user } : null, signal),
      signal,
    );
  }

  // A trial start at the first launch often runs before the network is ready. Only a failure that a later try
  // can fix keeps the start pending. An application that cancels its call does not want the trial.
  async #tryTrialStart(user: LicenseUser | null, signal: AbortSignal | undefined): Promise<void> {
    try {
      await this.#beginTrial(user, signal);
      this.#pendingTrial = null;
    } catch (error) {
      const canRetry =
        error instanceof SeatifyError &&
        ["network", "invalidSignature", "rateLimited"].includes(error.code);
      const isCanceled = signal?.aborted && signal.reason?.name !== "TimeoutError";
      this.#pendingTrial = null;
      if (canRetry && !isCanceled) {
        this.#pendingTrial = {
          user,
          retryAt: this.#retryTime(error, this.#retryIntervalMs, signal),
          canRetrySooner: error.code !== "rateLimited",
        };
        this.#beginSchedule();
      }
      throw error;
    }
  }

  async #beginTrial(
    requestedUser: LicenseUser | null,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    // The application can start a trial before the start has loaded the stored license.
    const current = await loadLicense(this.#store);
    if (current && !current.trial) {
      throw licenseAlreadyStored();
    }

    const sentAt = clock.uptime();
    const { licenseKey, check } = await this.#client.startTrial(
      { user: requestedUser ?? undefined },
      { signal },
    );
    this.#anchorTime(check.signedAt);
    if (!licenseKey) {
      throw refusalError(check.reason);
    }

    const key = normalizedLicenseKey(licenseKey);
    const storedUser = current?.licenseKey === key ? current.user : null;
    const user = requestedUser ?? storedUser;
    const license = { ...newStoredLicense(key, user, check.signedAt), trial: true };
    if (check.valid) {
      await this.#takeOver(license, check, sentAt, signal);
      return;
    }

    if (!check.reason) {
      throw unreadableAnswer();
    }
    applySettings(license, check);
    await saveLicense(this.#store, license);
    this.#resetRun();
    this.#stored = license;
    this.#lastError = null;
    this.#schedule.refreshAt = this.#now() + this.#refreshIntervalMs;
    this.#beginSchedule();
    await this.#refuse(license, check.reason, check);
  }

  /**
   * Takes over a license that this device has already claimed, such as a license that the application stored
   * before it used the manager.
   *
   * The import needs a valid license file and no network. The manager validates the license in the background
   * after the call has ended. Use {@link LicenseManager.activate} for a new license.
   *
   * It fails with the code `licenseAlreadyStored` when the manager already stores a license, with the error of
   * the license file when the file cannot be used, and with a `LicenseRefusedError` when the file shows an
   * expired license. After an error, the state and the stored license do not change.
   */
  async importLicense(request: ImportLicenseRequest, options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    return this.#call(async () => {
      this.#pendingTrial = null;
      // The application can call this method before the start has loaded the stored license.
      if (await loadLicense(this.#store)) {
        throw licenseAlreadyStored();
      }

      const now = new Date(this.#now());
      const license = newStoredLicense(
        normalizedLicenseKey(request.licenseKey),
        request.user ? { ...request.user } : null,
        now,
      );
      license.licenseFile = request.licenseFile;

      const contents = await this.#open(license);
      const check = checkLicenseFile(contents, { now, latestSeenAt: request.latestSeenAt });
      if (!check.valid) {
        throw refusalError(check.reason);
      }

      license.latestSeenAt = check.latestSeenAt;
      license.trial = contents.license.trial;
      license.heartbeatIntervalMs = contents.heartbeat.required
        ? contents.heartbeat.intervalMs
        : null;
      license.processHeartbeatIntervalMs = contents.processHeartbeat?.tracked
        ? contents.processHeartbeat.intervalMs
        : null;
      await saveLicense(this.#store, license);
      this.#resetRun();
      this.#stored = license;
      this.#lastError = null;
      this.#schedule.refreshAt = this.#now();
      this.#beginSchedule();
      await this.#grant(license, licenseFromFile(license, contents, check), signal);
    }, signal);
  }

  /**
   * Validates the stored license with the License API. It checks out a new license file when the stored file is
   * older than `refreshIntervalMs`, expires soon or no longer shows the license.
   *
   * The manager validates the license by itself. Call this method when the user asks for it, such as after the
   * user closed another copy of the application.
   *
   * A refusal is not an error, because the state has the reason. The call fails when the License API cannot be
   * reached. A valid license file then keeps the access. The call sends no request when no license is stored.
   */
  async refresh(options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    return this.#call(async () => {
      if (this.#stored) {
        this.#schedule.spawnAt = 0;
        await this.#confirm(this.#stored, await this.#checkStoredFile(this.#stored), signal);
      }
    }, signal);
  }

  /**
   * Frees the device slot and removes the stored license. Call it when the user moves the license to another
   * device. The state becomes `unlicensed`.
   *
   * After an error, the stored license stays, so the user can release the device later. A trial stays on its
   * device, so the manager removes a stored trial without a request. The call sends no request when no license
   * is stored, or before {@link LicenseManager.start} has loaded the license.
   */
  async release(options?: RequestOptions): Promise<void> {
    const { signal } = options ?? {};

    return this.#call(async () => {
      this.#pendingTrial = null;
      const stored = this.#stored;
      if (!stored) {
        return;
      }

      if (!stored.trial) {
        const { licenseKey } = stored;
        const { released, reason, signedAt } = await this.#client.release({ licenseKey }, { signal });
        // The device holds no slot after these reasons. The reason release_not_allowed means that the
        // license is a trial license, although the stored license does not show it.
        const holdsNoSlot =
          reason === "not_claimed" ||
          reason === "license_not_found" ||
          reason === "release_not_allowed";
        if (!released && !holdsNoSlot) {
          this.#trust(stored, signedAt);
          await this.#persist(stored);
          throw refusalError(reason);
        }
      }

      await this.#removeStored();
    }, signal);
  }

  /**
   * Removes the stored license without a request. The state becomes `unlicensed`. The device keeps its device
   * slot, and a later activation on this device uses the same slot.
   *
   * The call also removes a stored license that cannot be read.
   */
  async forget(options?: RequestOptions): Promise<void> {
    return this.#call(async () => {
      this.#pendingTrial = null;
      await this.#removeStored();
    }, options?.signal);
  }

  /**
   * Returns the headers that show the stored license and this device to the Distribution API. Give them to an
   * updater that sends its own requests, such as `electron-updater`, or to the download of an artifact:
   *
   * ```ts
   * autoUpdater.requestHeaders = await manager.updateHeaders();
   * ```
   *
   * The headers have the license key, so send them only to Seatify. Read them again before each check, because
   * the license can change. The object is empty when no license is stored, and before
   * {@link LicenseManager.start} has loaded the license.
   */
  async updateHeaders(): Promise<Record<string, string>> {
    // The device is only for the activity of the license, so it must never stop an update.
    const device = await readDevice(this.#options).catch(() => undefined);

    return licenseHeaders({ licenseKey: this.storedLicenseKey ?? undefined, device });
  }

  /**
   * Tells the manager that the network came back. The manager then immediately runs the work that failed on the
   * network, and it does not wait for the time of the next try. The call has no effect before
   * {@link LicenseManager.start} and after {@link LicenseManager.stop}.
   */
  notifyNetworkAvailable(): void {
    this.#runEarly(() => {
      const { networkRetries } = this.#schedule;
      this.#schedule.networkRetries = {};
      for (const [work, retryAt] of Object.entries(networkRetries) as [RetriedWork, number][]) {
        // The time differs when other work has set it since the failure.
        if (this.#schedule[work] === retryAt) {
          this.#schedule[work] = Math.min(retryAt, this.#now());
        }
      }
      this.#retryTrialNow();
    });
  }

  /**
   * Tells the manager that the device woke up, or that the user came back to the application. The manager then
   * immediately runs the work that is due. It also tries a pending trial start again, and it checks again
   * whether another copy of the application still uses the last process slot. The call has no effect before
   * {@link LicenseManager.start} and after {@link LicenseManager.stop}.
   */
  notifyActive(): void {
    this.#runEarly(() => {
      if (this.#isOverProcessLimit) {
        this.#schedule.spawnAt = 0;
      }
      this.#retryTrialNow();
    });
  }

  #runEarly(changeTimes: () => void): void {
    if (!this.#run) {
      return;
    }

    void this.#call(async () => {
      if (this.#run) {
        changeTimes();
      }
    }, undefined);
  }

  #retryTrialNow(): void {
    if (this.#pendingTrial?.canRetrySooner) {
      this.#pendingTrial.retryAt = Math.min(this.#pendingTrial.retryAt, this.#now());
    }
  }

  /**
   * Ends the work in the background and gives up the license on this device until the next start. Call it
   * before the program ends.
   *
   * Under a policy that requires heartbeats, the manager releases the device slot, and the next start claims it
   * again. Under a policy that counts concurrent runs, the manager reports the exit of this process. The
   * license key stays stored, and the state does not change.
   *
   * The call also gives the validation in the background time to finish. It waits for about two seconds at
   * most, and it does not fail.
   */
  async stop(options?: RequestOptions): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort(stopped);
    const timer = setTimeout(abort, stopTimeoutMs);
    options?.signal?.addEventListener("abort", abort);
    if (options?.signal?.aborted) {
      abort();
    }

    const { ready, leave } = this.#calls.reserve();
    try {
      if (!(await this.#waitForStop(ready, signal))) {
        // A call of the application still runs. It must not start the schedule again after this stop.
        void ready.then(() => {
          this.#endSchedule();
          leave();
        });
        return;
      }

      try {
        await this.#stop(signal);
      } finally {
        leave();
      }
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", abort);
    }
  }

  async #waitForStop(ready: Promise<void>, signal: AbortSignal): Promise<boolean> {
    try {
      await waitFor(ready, signal);
      return true;
    } catch {
      this.#run?.abort(stopped);
    }

    // The canceled work ends quickly. The latest seen time can then still be stored.
    const grace = new AbortController();
    const timer = setTimeout(() => grace.abort(), stopGraceMs);
    try {
      await waitFor(ready, grace.signal);
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async #stop(signal: AbortSignal): Promise<void> {
    this.#endSchedule();
    const stored = this.#stored;
    if (!stored) {
      return;
    }

    // A failure of these steps is not shown, because the program ends. A request that fails is not sent again,
    // because the slot is free when its lease ends.
    await this.#storeTime(stored).catch(() => {});
    const { licenseKey } = stored;
    if (stored.heartbeatIntervalMs !== null) {
      await this.#client.release({ licenseKey }, { signal }).catch(() => {});
    } else if (this.#schedule.spawned) {
      await this.#client.exitProcess({ licenseKey }, { signal }).catch(() => {});
    }
    this.#schedule = newSchedule();
  }

  async #call<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    return this.#calls.run(async () => {
      try {
        return await work();
      } finally {
        this.#plan(0);
      }
    }, signal);
  }

  #beginSchedule(): void {
    if (!this.#run || this.#run.signal.aborted) {
      this.#run = new AbortController();
    }
  }

  #endSchedule(): void {
    this.#run?.abort(stopped);
    this.#run = undefined;
    this.#pendingTrial = null;
    this.#timer.stop();
  }

  // Only the call that has its turn plans the next work, because each call can change the times.
  #plan(shortestSleepMs: number): void {
    this.#timer.stop();
    if (!this.#run || this.#run.signal.aborted || !(this.#stored || this.#pendingTrial)) {
      return;
    }

    const { signal } = this.#run;
    const delayMs = Math.max(this.#timeUntilWork(), shortestSleepMs);
    if (delayMs === 0) {
      // The work gets its turn now, so a stop right after a start waits for the validation.
      this.#work(signal);
    } else {
      this.#timer.start(delayMs, () => this.#work(signal));
    }
  }

  #work(signal: AbortSignal): void {
    this.#calls
      .run(async () => {
        if (signal.aborted) {
          return;
        }
        try {
          await this.#runScheduledWork(signal);
        } finally {
          this.#plan(dueToleranceMs);
        }
      }, signal)
      // The state and the last error have the result.
      .catch(() => {});
  }

  async #runScheduledWork(signal: AbortSignal): Promise<void> {
    if (this.#pendingTrial && this.#isDue(this.#pendingTrial.retryAt)) {
      await this.#tryTrialStart(this.#pendingTrial.user, signal);
      return;
    }
    const stored = this.#stored;
    if (!stored) {
      return;
    }

    try {
      await this.#runDueWork(stored, signal);
    } finally {
      await this.#storeTime(stored).catch(() => {});
    }
  }

  async #runDueWork(stored: StoredLicense, signal: AbortSignal): Promise<void> {
    const now = this.#now();
    const { expiryCheckAt } = this.#schedule;
    if (this.#state.grantsAccess && expiryCheckAt !== null && now >= expiryCheckAt) {
      if (this.#state.type === "trial") {
        // A trial policy has no grace period and always expires, so the trial ends without a request.
        this.#schedule.waitsForLease = false;
        this.#setState({
          type: "trialEnded",
          grantsAccess: false,
          license: endedTrial(this.#state.license),
        });
      } else if (!(this.#lastError instanceof RateLimitedError)) {
        this.#schedule.refreshAt = now;
      }
    }

    const { refreshAt } = this.#schedule;
    if (refreshAt !== null && now >= refreshAt) {
      await this.#confirm(stored, await this.#checkStoredFile(stored), signal);
    } else if (this.#isActive && this.#confirmed) {
      await this.#grant(stored, this.#confirmed, signal);
    }
  }

  #timeUntilWork(): number {
    const now = this.#now();
    const times = [now + longestSleepMs];
    if (this.#pendingTrial) {
      times.push(this.#pendingTrial.retryAt);
    }

    if (this.#stored) {
      const { heartbeatIntervalMs, processHeartbeatIntervalMs } = this.#stored;
      const { refreshAt, expiryCheckAt, spawned, ...schedule } = this.#schedule;
      if (refreshAt !== null) {
        times.push(refreshAt);
      }
      if (this.#isActive && heartbeatIntervalMs !== null) {
        times.push(schedule.heartbeatAt);
      }
      if (this.#isActive && processHeartbeatIntervalMs !== null) {
        times.push(spawned ? schedule.processHeartbeatAt : schedule.spawnAt);
      }
      if (this.#state.grantsAccess) {
        const ends = [schedule.deviceEndsAt, schedule.processEndsAt, expiryCheckAt ?? 0];
        times.push(...ends.filter((end) => end > now));
      }
    }

    return Math.max(Math.min(...times) - now, 0);
  }

  // The heartbeats and the spawn run only in these states. In every other state, only a validation can give
  // the access back.
  get #isActive(): boolean {
    return (
      this.#state.grantsAccess ||
      this.#isOverProcessLimit ||
      (this.#state.type === "unverified" && this.#schedule.waitsForLease)
    );
  }

  get #isOverProcessLimit(): boolean {
    return this.#state.type === "refused" && this.#state.reason === "process_limit_reached";
  }

  // After the status 429, Seatify refuses each request until Retry-After has passed. When only the signal of
  // the call has ended, the network can still work, so the schedule sends the request immediately.
  #retryTime(error: unknown, waitMs: number, signal: AbortSignal | undefined): number {
    if (error instanceof RateLimitedError) {
      return this.#now() + Math.max(waitMs, Math.min(error.retryAfterMs, maxRetryAfterMs));
    }

    return this.#now() + (signal?.aborted ? 0 : waitMs);
  }

  // A lease lasts for the interval and the grace. A request that failed is sent again after a quarter of the
  // interval, so a short outage does not end the lease.
  #planLeaseRetry(
    work: RetriedWork,
    error: Error | null,
    intervalMs: number | null,
    signal: AbortSignal | undefined,
  ): void {
    const waitMs = Math.min((intervalMs ?? Infinity) / 4, this.#retryIntervalMs);

    this.#planRetry(work, error, this.#retryTime(error, waitMs, signal));
  }

  #planRetry(work: RetriedWork, error: Error | null, retryAt: number): void {
    this.#schedule[work] = retryAt;
    if (error instanceof SeatifyError && error.code === "network") {
      this.#schedule.networkRetries[work] = retryAt;
    }
  }

  // The stored file grants access until its expiry. The next try after a failed validation runs right after
  // that second, so the state does not grant access for longer.
  #scheduleValidationRetry(
    error: Error,
    file: FileOutcome,
    signal: AbortSignal | undefined,
  ): void {
    let retryAt = this.#retryTime(error, this.#retryIntervalMs, signal);
    if (!(error instanceof RateLimitedError) && file.check?.valid) {
      const fileEndsAt = file.license.licenseFileExpiresAt!.getTime() + dueToleranceMs;
      if (fileEndsAt > this.#now()) {
        retryAt = Math.min(retryAt, fileEndsAt);
      }
    }
    this.#planRetry("refreshAt", error, retryAt);
  }

  async #scheduleRefresh(
    stored: StoredLicense,
    checkOutError: Error | null,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const file = await this.#openStoredFile(stored);
    const now = this.#now();
    let refreshAt = now + this.#refreshIntervalMs;

    if (file && now < renewalTime(file.meta)) {
      refreshAt = Math.min(refreshAt, renewalTime(file.meta));
    } else if (checkOutError) {
      // Without a license file, a start without a network is unverified. A file that is due for renewal expires
      // soon.
      const retryAt = this.#retryTime(checkOutError, this.#retryIntervalMs, signal);
      this.#planRetry("refreshAt", checkOutError, retryAt);
      return;
    } else if (file) {
      // The new file failed a check, and another check-out gives the same file.
      const retryAt = Math.max(file.meta.expiresAt.getTime(), now + this.#retryIntervalMs);
      refreshAt = Math.min(refreshAt, retryAt);
    }
    this.#schedule.refreshAt = refreshAt;
  }

  // The status of a license changes at its expiry date and again at the end of its grace period, so the license
  // is checked again at each of these times. A check after a time moves verifiedAt past it or changes the
  // status, so the same time is not due twice.
  async #expiryCheckTime(
    stored: StoredLicense,
    { status, expiresAt, verifiedAt }: ManagedLicense,
  ): Promise<number | null> {
    if (!expiresAt) {
      return null;
    }
    if (status === "active") {
      return expiresAt > verifiedAt || stored.trial ? expiresAt.getTime() : null;
    }
    if (status !== "grace") {
      return null;
    }

    const gracePeriodMs = (await this.#openStoredFile(stored))?.expiration.gracePeriodMs;
    if (gracePeriodMs) {
      const graceEndsAt = expiresAt.getTime() + gracePeriodMs;
      if (graceEndsAt > verifiedAt.getTime()) {
        return graceEndsAt;
      }
    }
    // Only a license file has the length of the grace period.
    return verifiedAt.getTime() + this.#retryIntervalMs;
  }

  // A stored file that still shows the license as the validation shows it is kept, so most starts send no
  // check-out and write no new file.
  async #needsNewLicenseFile(stored: StoredLicense, check: LicenseCheck): Promise<boolean> {
    const file = await this.#openStoredFile(stored);
    if (!file) {
      return true;
    }
    const now = this.#now();

    return (
      now >= file.meta.issuedAt.getTime() + this.#refreshIntervalMs ||
      now >= renewalTime(file.meta) ||
      !showsSameLicense(file, check)
    );
  }

  async #openStoredFile(stored: StoredLicense): Promise<LicenseFileContents | null> {
    return this.#open(stored).catch(() => null);
  }

  // The license passed its claim or its trial start.
  async #takeOver(
    license: StoredLicense,
    check: LicenseCheck,
    sentAt: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    applySettings(license, check);

    let checkOutError: Error | null = null;
    if (this.#options.licenseFileAlgorithm) {
      let checkOut: LicenseCheckOut | null = null;
      try {
        checkOut = await this.#client.checkOut({ licenseKey: license.licenseKey }, { signal });
      } catch (cause) {
        // The license also works without a file, so an error of the check-out does not stop the activation.
        checkOutError = asError(cause);
      }
      if (checkOut) {
        this.#anchorTime(checkOut.signedAt);
        license.latestSeenAt = checkOut.signedAt;
        if (checkOut.valid) {
          license.licenseFile = checkOut.licenseFile;
          await this.#open(license);
        } else if (checkOut.reason !== "offline_validation_not_enabled") {
          throw refusalError(checkOut.reason);
        }
      }
    }

    const confirmed = await this.#licenseFromCheck(license, check);
    await saveLicense(this.#store, license);
    this.#resetRun();
    this.#stored = license;
    this.#lastError = null;
    this.#markClaimed(check, sentAt);
    await this.#scheduleRefresh(license, checkOutError, signal);
    this.#beginSchedule();
    await this.#grant(license, confirmed, signal);
  }

  async #removeStored(): Promise<void> {
    try {
      await deleteLicense(this.#store);
    } catch (error) {
      this.#setStorageUnavailable(error);
      throw error;
    }
    this.#resetRun();
    this.#stored = null;
    this.#lastError = null;
    this.#setState({ type: "unlicensed", grantsAccess: false });
  }

  #resetRun(): void {
    this.#schedule = newSchedule();
    this.#confirmed = null;
    this.#lastFailure = null;
  }

  // Every failure except a storage failure falls back to the stored license file. An answer that fails its
  // signature check, such as an answer from a captive portal, is handled like a network error.
  async #confirm(
    stored: StoredLicense,
    file: FileOutcome,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    try {
      await this.#validate(stored, signal);
      return;
    } catch (cause) {
      const error = asError(cause);
      // The stop ended the request, so the failure says nothing about the license or the network.
      if (isStorageUnavailable(error) || signal?.reason === stopped) {
        throw error;
      }

      this.#lastError = error;
      this.#scheduleValidationRetry(error, file, signal);
      await this.#fallBack(stored, file, error, signal);
      throw error;
    }
  }

  async #fallBack(
    stored: StoredLicense,
    file: FileOutcome,
    error: Error,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (!file.check?.valid) {
      this.#schedule.waitsForLease = false;
    }
    if (!file.license) {
      if (stored.refusal) {
        this.#setState(storedRefusalState(stored));
      } else {
        this.#setState({ type: "unverified", grantsAccess: false, error: file.error ?? error });
      }
      return;
    }

    try {
      await this.#storeTime(stored);
    } catch (storageError) {
      this.#setStorageUnavailable(storageError);
      throw storageError;
    }
    if (file.check.valid) {
      await this.#grantWithoutNetwork(stored, file.license, error, signal);
    } else {
      this.#setState(refusalState(file.check.reason ?? "expired", file.license, stored.trial));
    }
  }

  async #validate(stored: StoredLicense, signal: AbortSignal | undefined): Promise<void> {
    const { licenseKey } = stored;
    let check = await this.#client.validate({ licenseKey }, { signal });
    this.#trust(stored, check.signedAt);

    // Under a policy with heartbeats, not_claimed means that the lease ended while the application did not run.
    // Without heartbeats, it means that the device was released, and the device must not take its slot again.
    if (check.reason === "not_claimed" && check.heartbeat?.required) {
      const sentAt = clock.uptime();
      check = await this.#client.claim({ licenseKey, user: stored.user ?? undefined }, { signal });
      this.#trust(stored, check.signedAt);
      if (check.valid) {
        this.#markClaimed(check, sentAt);
      }
    }

    applySettings(stored, check);
    this.#schedule.refreshAt = this.#now() + this.#refreshIntervalMs;
    if (!check.valid) {
      this.#lastError = null;
      await this.#refuse(stored, check.reason, check);
      return;
    }

    // The validation decides the state. A check-out that fails keeps the stored file until a later check-out
    // replaces it.
    let checkOutError: Error | null = null;
    let fileError: Error | null = null;
    if (this.#options.licenseFileAlgorithm && (await this.#needsNewLicenseFile(stored, check))) {
      let checkOut: LicenseCheckOut | null = null;
      try {
        checkOut = await this.#client.checkOut({ licenseKey }, { signal });
      } catch (cause) {
        checkOutError = asError(cause);
      }

      if (checkOut) {
        this.#trust(stored, checkOut.signedAt);
        if (checkOut.valid) {
          try {
            await this.#open({ ...stored, licenseFile: checkOut.licenseFile });
            stored.licenseFile = checkOut.licenseFile;
          } catch (cause) {
            fileError = asError(cause);
          }
        } else if (checkOut.reason === "offline_validation_not_enabled") {
          stored.licenseFile = null;
        } else {
          this.#lastError = null;
          await this.#refuse(stored, checkOut.reason, null);
          return;
        }
      }
    }

    const license = await this.#licenseFromCheck(stored, check);
    await this.#scheduleRefresh(stored, checkOutError, signal);
    await this.#persist(stored);
    this.#lastError = checkOutError ?? fileError;
    await this.#grant(stored, license, signal);
  }

  // Only a confirmed license reaches this method. The state becomes licensed only after the heartbeat and the
  // spawn that are due, so a copy over the process limit is never licensed.
  async #grant(
    stored: StoredLicense,
    license: ManagedLicense,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    this.#confirmed = license;
    if (stored.refusal) {
      stored.refusal = null;
      await this.#persist(stored);
    }

    let result = await this.#sendHeartbeatIfDue(stored, signal);
    if (result === "continue") {
      result = await this.#keepProcessAlive(stored, signal);
    }
    // The stop ended the requests, so their failure says nothing about the lease.
    if (result === "refused" || signal?.reason === stopped) {
      return;
    }

    if (this.#leaseHasEnded(stored)) {
      const error =
        this.#lastFailure ?? new SeatifyError("network", "The lease of this run is not confirmed.");
      this.#waitForLease(error);
      return;
    }
    await this.#giveAccess(stored, this.#confirmed);
  }

  // The License API cannot be reached, so the heartbeat and the spawn wait for their next try. A start without
  // a network then does not wait for more requests that fail.
  async #grantWithoutNetwork(
    stored: StoredLicense,
    license: ManagedLicense,
    error: Error,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    this.#confirmed = license;
    const { heartbeatIntervalMs, processHeartbeatIntervalMs } = stored;
    if (heartbeatIntervalMs !== null && this.#isDue(this.#schedule.heartbeatAt)) {
      this.#planLeaseRetry("heartbeatAt", error, heartbeatIntervalMs, signal);
    }
    if (processHeartbeatIntervalMs !== null && !this.#schedule.spawned) {
      if (this.#isOverProcessLimit) {
        return;
      }
      if (this.#isDue(this.#schedule.spawnAt)) {
        this.#planLeaseRetry("spawnAt", error, processHeartbeatIntervalMs, signal);
      }
    }

    if (this.#leaseHasEnded(stored)) {
      this.#waitForLease(error);
      return;
    }
    await this.#giveAccess(stored, license);
  }

  #waitForLease(error: Error): void {
    this.#schedule.waitsForLease = true;
    this.#setState({ type: "unverified", grantsAccess: false, error });
  }

  async #giveAccess(stored: StoredLicense, license: ManagedLicense): Promise<void> {
    this.#schedule.waitsForLease = false;
    this.#schedule.expiryCheckAt = await this.#expiryCheckTime(stored, license);
    this.#setState({ type: stored.trial ? "trial" : "licensed", grantsAccess: true, license });
  }

  // Under a policy with heartbeats or with processes, Seatify confirms each run through a lease. A license file
  // cannot show that the lease still runs, so the file grants access only until the last confirmed lease ends.
  // Otherwise a user who blocks the License API could run any number of copies, or a device whose slot was
  // released.
  #leaseHasEnded(stored: StoredLicense): boolean {
    const now = this.#now();

    return (
      (stored.heartbeatIntervalMs !== null && now >= this.#schedule.deviceEndsAt) ||
      (stored.processHeartbeatIntervalMs !== null && now >= this.#schedule.processEndsAt)
    );
  }

  async #sendHeartbeatIfDue(
    stored: StoredLicense,
    signal: AbortSignal | undefined,
  ): Promise<LeaseResult> {
    if (stored.heartbeatIntervalMs === null || !this.#isDue(this.#schedule.heartbeatAt)) {
      return "continue";
    }

    const sentAt = clock.uptime();
    const { licenseKey } = stored;
    const check = await this.#leaseAnswer(this.#client.heartbeat({ licenseKey }, { signal }));
    if (!check) {
      this.#planLeaseRetry(
        "heartbeatAt",
        this.#lastFailure,
        stored.heartbeatIntervalMs,
        signal,
      );
      return "continue";
    }
    await this.#recordAnswer(stored, check);

    if (check.valid) {
      this.#markDeviceAlive(check, sentAt);
      return "continue";
    }
    if (check.reason === "not_claimed" && check.heartbeat?.required) {
      return this.#claimAgain(stored, signal);
    }
    if (check.reason === "heartbeat_not_required") {
      return "continue";
    }
    return this.#refuse(stored, check.reason, check);
  }

  async #keepProcessAlive(
    stored: StoredLicense,
    signal: AbortSignal | undefined,
  ): Promise<LeaseResult> {
    if (stored.processHeartbeatIntervalMs === null) {
      return "continue";
    }
    if (!this.#schedule.spawned) {
      if (this.#isDue(this.#schedule.spawnAt)) {
        return this.#spawn(stored, signal, false);
      }
      return this.#isOverProcessLimit ? "refused" : "continue";
    }
    if (!this.#isDue(this.#schedule.processHeartbeatAt)) {
      return "continue";
    }

    const sentAt = clock.uptime();
    const { licenseKey } = stored;
    const check = await this.#leaseAnswer(this.#client.processHeartbeat({ licenseKey }, { signal }));
    if (!check) {
      this.#planLeaseRetry(
        "processHeartbeatAt",
        this.#lastFailure,
        stored.processHeartbeatIntervalMs,
        signal,
      );
      return "continue";
    }
    await this.#recordAnswer(stored, check);

    if (check.valid) {
      this.#markProcessAlive(check, sentAt);
      return "continue";
    }
    if (check.reason === "process_not_spawned") {
      this.#schedule.spawned = false;
      return this.#spawn(stored, signal, false);
    }
    if (check.reason === "not_claimed" && check.heartbeat?.required) {
      return this.#claimAndSpawn(stored, signal);
    }
    if (check.reason === "process_tracking_not_enabled") {
      this.#schedule.spawned = false;
      return "continue";
    }
    return this.#refuse(stored, check.reason, check);
  }

  async #spawn(
    stored: StoredLicense,
    signal: AbortSignal | undefined,
    afterClaim: boolean,
  ): Promise<LeaseResult> {
    const sentAt = clock.uptime();
    const { licenseKey } = stored;
    const check = await this.#leaseAnswer(this.#client.spawnProcess({ licenseKey }, { signal }));
    if (!check) {
      this.#planLeaseRetry(
        "spawnAt",
        this.#lastFailure,
        stored.processHeartbeatIntervalMs,
        signal,
      );
      return "continue";
    }
    await this.#recordAnswer(stored, check);

    if (check.valid) {
      this.#schedule.spawned = true;
      this.#markProcessAlive(check, sentAt);
      return "continue";
    }
    if (check.reason === "process_limit_reached") {
      this.#schedule.spawnAt = this.#now() + this.#retryIntervalMs;
      return this.#refuse(stored, check.reason, null);
    }
    if (check.reason === "not_claimed" && check.heartbeat?.required && !afterClaim) {
      return this.#claimAndSpawn(stored, signal);
    }
    if (check.reason === "process_tracking_not_enabled") {
      return "continue";
    }
    return this.#refuse(stored, check.reason, check);
  }

  async #claimAndSpawn(
    stored: StoredLicense,
    signal: AbortSignal | undefined,
  ): Promise<LeaseResult> {
    const result = await this.#claimAgain(stored, signal);
    // After a claim that failed, a spawn would answer not_claimed again, and that would look like a refusal.
    if (result === "refused" || this.#lastFailure) {
      return result;
    }

    return this.#spawn(stored, signal, true);
  }

  async #claimAgain(stored: StoredLicense, signal: AbortSignal | undefined): Promise<LeaseResult> {
    const sentAt = clock.uptime();
    const { licenseKey, user } = stored;
    const check = await this.#leaseAnswer(
      this.#client.claim({ licenseKey, user: user ?? undefined }, { signal }),
    );
    if (!check) {
      this.#planLeaseRetry(
        "heartbeatAt",
        this.#lastFailure,
        stored.heartbeatIntervalMs,
        signal,
      );
      // The processes of the device ended with the old binding. A process request before the next claim would
      // only cause another claim.
      this.#schedule.spawned = false;
      this.#planRetry("spawnAt", this.#lastFailure, this.#schedule.heartbeatAt);
      return "continue";
    }
    await this.#recordAnswer(stored, check);
    if (!check.valid) {
      return this.#refuse(stored, check.reason, check);
    }

    this.#markClaimed(check, sentAt);
    this.#confirmed = await this.#licenseFromCheck(stored, check);

    return "continue";
  }

  // A request that fails does not end the lease, so the failure is only kept for the state and the next try.
  async #leaseAnswer(request: Promise<LicenseCheck>): Promise<LicenseCheck | null> {
    try {
      return await request;
    } catch (error) {
      this.#lastFailure = asError(error);
      return null;
    }
  }

  // A claim starts the device lease. The processes of the device ended with the old binding.
  #markClaimed(check: LicenseCheck, sentAt: number): void {
    const { refreshAt, expiryCheckAt, waitsForLease, networkRetries } = this.#schedule;
    this.#schedule = {
      ...newSchedule(),
      refreshAt,
      expiryCheckAt,
      waitsForLease,
      networkRetries,
    };
    if (check.heartbeat?.required) {
      this.#markDeviceAlive(check, sentAt);
    }
  }

  #markDeviceAlive({ heartbeat }: LicenseCheck, sentAt: number): void {
    const intervalMs = heartbeat?.intervalMs ?? 0;
    this.#schedule.heartbeatAt = this.#beatTime(intervalMs);
    this.#schedule.deviceEndsAt = this.#leaseEnd(sentAt, intervalMs, heartbeat?.graceMs ?? 0);
  }

  #markProcessAlive({ processHeartbeat }: LicenseCheck, sentAt: number): void {
    const intervalMs = processHeartbeat?.intervalMs ?? 0;
    this.#schedule.processHeartbeatAt = this.#beatTime(intervalMs);
    this.#schedule.processEndsAt = this.#leaseEnd(sentAt, intervalMs, processHeartbeat?.graceMs ?? 0);
  }

  // The lease starts when Seatify receives the request. The time of sending is earlier, so the lease of the
  // manager never ends after the lease on the server. The uptime measures the time since the sending, because
  // the answer can correct the time of the manager.
  #leaseEnd(sentAt: number, intervalMs: number, graceMs: number): number {
    return this.#now() + sentAt - clock.uptime() + intervalMs + graceMs;
  }

  // Without a grace period, a lease ends exactly one interval after the heartbeat. Each heartbeat is due a
  // tenth of the interval early, but at most one minute early, so it arrives in time.
  #beatTime(intervalMs: number): number {
    return this.#now() + intervalMs - Math.min(intervalMs / 10, 60_000);
  }

  #isDue(time: number): boolean {
    return this.#now() + dueToleranceMs >= time;
  }

  // The clock of the device can be set back while the application runs. A clock that the user cannot set
  // measures the time since the anchor, so the time of the manager does not move back with the clock of the
  // device.
  #now(): number {
    return Math.max(clock.now(), this.#anchor.date + clock.uptime() - this.#anchor.uptime);
  }

  // The signed date of an answer is the real time. It can be earlier than the time of the manager when the
  // clock of the device was set forward.
  #anchorTime(signedAt: Date): void {
    this.#anchor = { date: signedAt.getTime(), uptime: clock.uptime() };
  }

  // The latest seen time also moves back to the signed date. A clock that was set far forward by mistake would
  // otherwise leave a latest seen time in the future, and every later start without a network would refuse the
  // license file.
  #trust(stored: StoredLicense, signedAt: Date): void {
    this.#anchorTime(signedAt);
    stored.latestSeenAt = signedAt;
  }

  async #recordAnswer(stored: StoredLicense, check: LicenseCheck): Promise<void> {
    this.#trust(stored, check.signedAt);
    this.#lastFailure = null;
    if (applySettings(stored, check)) {
      // The stored license file still has the old settings. A validation replaces the file.
      this.#schedule.refreshAt = this.#now();
      await this.#persist(stored);
    }
  }

  // Each run moves the latest seen time forward by its length. A clock that is set to the same date before each
  // start then cannot keep a license file valid. Only the time is written, because another copy of the
  // application can have stored a newer license file or a refusal since the last save.
  async #storeTime(stored: StoredLicense): Promise<void> {
    stored.latestSeenAt = new Date(Math.max(this.#now(), stored.latestSeenAt.getTime()));

    const current = await loadLicense(this.#store);
    if (
      current?.licenseKey === stored.licenseKey &&
      current.latestSeenAt.getTime() < stored.latestSeenAt.getTime()
    ) {
      await saveLicense(this.#store, { ...current, latestSeenAt: stored.latestSeenAt });
    }
  }

  // Another copy of the application can release or replace the license while this copy runs. A save would then
  // bring the old license back. No lock covers the read and the save, so two copies that write in the same
  // moment can still replace the value of each other.
  async #persist(stored: StoredLicense): Promise<void> {
    try {
      const current = await loadLicense(this.#store);
      if (current?.licenseKey === stored.licenseKey) {
        await saveLicense(this.#store, stored);
      }
    } catch (error) {
      this.#setStorageUnavailable(error);
      throw error;
    }
  }

  // Every refusal removes the license file, so a reason that this version of the SDK does not know cannot leave
  // a file that grants access at the next start. A process limit refuses only this copy of the application and
  // not the license.
  async #refuse(
    stored: StoredLicense,
    reason: LicenseReason | null,
    check: LicenseCheck | null,
  ): Promise<"refused"> {
    if (!reason) {
      throw unreadableAnswer();
    }
    this.#schedule.waitsForLease = false;
    if (reason === "process_limit_reached") {
      await this.#persist(stored);
      this.#setState(refusalState(reason, null, stored.trial));
      return "refused";
    }

    stored.licenseFile = null;
    let license = check && (await this.#licenseFromCheck(stored, check).catch(() => null));
    // A trial always expires at its expiry date, so the confirmed license shows how the trial ended.
    if (!license && reason === "expired" && stored.trial && this.#confirmed) {
      license = { ...endedTrial(this.#confirmed), licenseFileExpiresAt: null };
    }

    stored.refusal = { reason, license: null };
    if (license) {
      const { licenseKey, user, licenseFileExpiresAt, ...refused } = license;
      stored.refusal.license = refused;
    }
    await this.#persist(stored);
    this.#setState(refusalState(reason, license, stored.trial));

    return "refused";
  }

  async #checkStoredFile(stored: StoredLicense): Promise<FileOutcome> {
    if (!this.#options.licenseFileAlgorithm || stored.licenseFile === null) {
      return { license: null, check: null, error: null };
    }

    try {
      const contents = await this.#open(stored);
      const check = checkLicenseFile(contents, {
        now: new Date(this.#now()),
        latestSeenAt: stored.latestSeenAt,
      });
      stored.latestSeenAt = check.latestSeenAt;
      stored.trial = contents.license.trial;
      // Seatify signs the license file, so the file decides whether a lease is needed.
      if (contents.heartbeat.required) {
        stored.heartbeatIntervalMs = contents.heartbeat.intervalMs;
      }
      if (contents.processHeartbeat?.tracked) {
        stored.processHeartbeatIntervalMs = contents.processHeartbeat.intervalMs;
      }

      return { license: licenseFromFile(stored, contents, check), check, error: null };
    } catch (cause) {
      const error = asError(cause);
      if (!(error instanceof SeatifyError && error.code === "invalidLicenseFile")) {
        return { license: null, check: null, error };
      }

      // A damaged file never passes the checks again. Only a new check-out replaces it.
      stored.licenseFile = null;
      await this.#persist(stored).catch(() => {});
      return { license: null, check: null, error: null };
    }
  }

  async #open(license: StoredLicense): Promise<LicenseFileContents> {
    const { licenseFileAlgorithm: algorithm, signingKeys, device } = this.#options;
    if (!algorithm || license.licenseFile === null) {
      throw new SeatifyError("invalidLicenseFile", "The manager uses no license files.");
    }

    const { licenseFile, licenseKey } = license;
    return openLicenseFile({ licenseFile, licenseKey, signingKeys, algorithm, device });
  }

  async #licenseFromCheck(stored: StoredLicense, check: LicenseCheck): Promise<ManagedLicense> {
    const { license, limits, status } = check;
    if (!license || !limits || !status) {
      throw unreadableAnswer();
    }
    const file = await this.#openStoredFile(stored);

    return {
      licenseKey: stored.licenseKey,
      user: stored.user,
      id: license.id,
      name: license.name,
      status,
      expired: check.expired,
      expiresAt: license.expiresAt,
      entitlements: check.entitlements,
      limits,
      verifiedAt: check.signedAt,
      licenseFileExpiresAt: file?.meta.expiresAt ?? null,
    };
  }

  // The stored license cannot be read or written in the state storageUnavailable, so the license in memory is
  // not shown.
  get #shownLicense(): StoredLicense | null {
    return this.#state.type === "storageUnavailable" ? null : this.#stored;
  }

  #setStorageUnavailable(error: unknown): void {
    this.#setState({ type: "storageUnavailable", grantsAccess: false, error: asError(error) });
  }

  #setState(state: LicenseState): void {
    const isSame = isDeepStrictEqual(this.#state, state);
    this.#state = state;
    if (isSame) {
      return;
    }

    for (const entry of [...this.#listeners]) {
      if (!this.#listeners.has(entry)) {
        continue;
      }
      try {
        entry.listener(state);
      } catch (error) {
        // An error of the application must not stop the manager. The program still sees it as an uncaught
        // error.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

function newStoredLicense(
  licenseKey: string,
  user: LicenseUser | null,
  latestSeenAt: Date,
): StoredLicense {
  return {
    licenseKey,
    user,
    latestSeenAt,
    licenseFile: null,
    heartbeatIntervalMs: null,
    processHeartbeatIntervalMs: null,
    trial: false,
    refusal: null,
    unknownFields: {},
  };
}

// The result is true when the answer changed a setting. An answer without a license has no settings.
function applySettings(stored: StoredLicense, check: LicenseCheck): boolean {
  if (!check.license) {
    return false;
  }

  const settings = {
    trial: check.license.trial,
    heartbeatIntervalMs: check.heartbeat?.required ? check.heartbeat.intervalMs : null,
    processHeartbeatIntervalMs: check.processHeartbeat?.tracked
      ? check.processHeartbeat.intervalMs
      : null,
  };
  const hasChanged =
    settings.trial !== stored.trial ||
    settings.heartbeatIntervalMs !== stored.heartbeatIntervalMs ||
    settings.processHeartbeatIntervalMs !== stored.processHeartbeatIntervalMs;
  Object.assign(stored, settings);

  return hasChanged;
}

function licenseFromFile(
  stored: StoredLicense,
  { license, entitlements, limits, meta }: LicenseFileContents,
  check: LicenseFileCheck,
): ManagedLicense {
  return {
    licenseKey: stored.licenseKey,
    user: stored.user,
    id: license.id,
    name: license.name,
    status: check.status,
    expired: check.expired,
    expiresAt: license.expiresAt,
    entitlements,
    limits,
    verifiedAt: meta.issuedAt,
    licenseFileExpiresAt: meta.expiresAt,
  };
}

function endedTrial(license: ManagedLicense): ManagedLicense {
  return { ...license, status: "expired", expired: true };
}

function refusalState(
  reason: LicenseReason,
  license: ManagedLicense | null,
  trial: boolean,
): LicenseState {
  if (reason === "expired" && trial && license) {
    return { type: "trialEnded", grantsAccess: false, license };
  }
  return { type: "refused", grantsAccess: false, reason, license };
}

function storedRefusalState({ refusal, licenseKey, user, trial }: StoredLicense): LicenseState {
  const { reason, license } = refusal!;

  return refusalState(
    reason,
    license && { licenseKey, user, ...license, licenseFileExpiresAt: null },
    trial,
  );
}

function refusalError(reason: LicenseReason | null): SeatifyError {
  return reason ? new LicenseRefusedError(reason) : unreadableAnswer();
}

function licenseAlreadyStored(): SeatifyError {
  return new SeatifyError("licenseAlreadyStored", "The license manager already stores a license.");
}

function validInterval(intervalMs: number): number {
  if (!(intervalMs > 0)) {
    throw new RangeError(`The interval ${intervalMs} of the license manager is not valid.`);
  }

  return intervalMs;
}

function isStorageUnavailable(error: Error): boolean {
  return error instanceof SeatifyError && error.code === "storageUnavailable";
}

// The device function of the application can throw any value.
function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error("The device function failed.", { cause });
}

function normalizedLicenseKey(licenseKey: string): string {
  return trimWhiteSpace(licenseKey).toUpperCase();
}
