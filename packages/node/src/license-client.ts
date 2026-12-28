import {
  ApiClient,
  type ApiClientOptions,
  type RequestOptions,
  type VerifiedAnswer,
} from "./api-client.ts";
import {
  type DeviceSource,
  readDevice,
  type SystemDeviceOptions,
} from "./device.ts";
import { SeatifyError } from "./errors.ts";
import { type LicenseCheck, readLicenseCheck } from "./license-check.ts";
import type {
  ClaimRequest,
  LicenseCheckOut,
  LicenseRelease,
  LicenseRequest,
  ProcessExit,
  ProcessRequest,
  StartTrialRequest,
  TrialStart,
} from "./license-requests.ts";
import type { Ping } from "./ping.ts";
import {
  readSystemDetails,
  type SystemDetails,
  type SystemDetailsOptions,
} from "./system-details.ts";
import { trimWhiteSpace } from "./trim.ts";

const defaultBaseUrl = "https://license.seatify.dev";

/**
 * The options of a {@link LicenseClient}.
 *
 * The client sends the details about the application and the device with a claim, a validation, a
 * heartbeat, a check-out and a trial start. The dashboard shows the details, and they never change the
 * answer. A detail that cannot be read is not sent.
 */
export interface LicenseClientOptions
  extends ApiClientOptions, SystemDeviceOptions, SystemDetailsOptions {
  /** The publishable key of the product. */
  publishableKey: string;

  /** The address of the License API. The default is `https://license.seatify.dev`. */
  baseUrl?: string | undefined;

  /**
   * The device that the client sends. The default is the device of {@link readSystemDevice}. The client
   * ignores `includeHostname` when the application sets its own device.
   */
  device?: DeviceSource | undefined;

  /**
   * The version of the application, such as "2.4.1". The dashboard counts the devices for each version.
   */
  appVersion?: string | undefined;

  /** The build of the application, such as "812". */
  appBuild?: string | undefined;
}

interface LicenseRequestBody {
  key?: string | undefined;
  device: {
    fingerprint: string;
    hostname?: string | undefined;
    platform?: string | undefined;
    platform_version?: string | undefined;
    arch?: string | undefined;
    model?: string | undefined;
  };
  user?:
    | {
        external_ref: string;
        email?: string | undefined;
        first_name?: string | undefined;
        last_name?: string | undefined;
      }
    | undefined;
  app?:
    | {
        version?: string | undefined;
        build?: string | undefined;
        locale?: string | undefined;
      }
    | undefined;
  process?: { pid: string };
}

/**
 * Sends requests to the License API. It verifies the signature of every answer before it reads the
 * answer.
 */
export class LicenseClient {
  readonly #api: ApiClient;
  readonly #options: LicenseClientOptions;
  #systemDetails: Promise<SystemDetails> | undefined;

  /**
   * Throws an `InvalidSigningKeyError` when an embedded key is not a Base64 Ed25519 public key, or when
   * `signingKeys` has no key with the ID `signingKeyId`.
   */
  constructor(options: LicenseClientOptions) {
    this.#api = new ApiClient(
      options.baseUrl ?? defaultBaseUrl,
      {
        401: () => new SeatifyError("invalidPublishableKey", "The publishable key is not valid."),
      },
      options,
    );
    this.#options = { ...options };
  }

  /**
   * Checks that the publishable key is valid and that the License API can be reached. It fails with
   * the code `invalidPublishableKey` when no product has the key.
   */
  async ping(options?: RequestOptions): Promise<Ping> {
    const { answer, signedAt } = await this.#send("GET", "/v1/ping", undefined, options);
    const product = answer.object("product");

    return {
      product: { id: product.text("id"), name: product.text("name"), code: product.text("code") },
      signedAt,
    };
  }

  /**
   * Claims the license for the user and the device.
   *
   * The policy of the license decides what the claim binds. A claim can take a seat for the user, bind
   * the device, or both. The License API ignores a user or a device that the policy does not bind, so the
   * application can send both in every claim.
   *
   * Decide on `valid` of the answer. A refused claim is not an error.
   */
  async claim(request: ClaimRequest, options?: RequestOptions): Promise<LicenseCheck> {
    const body = await this.#detailedBody(request);

    return this.#sendLicenseCheck("/v1/licenses/claim", body, options);
  }

  /**
   * Checks that the license can be used on the device.
   *
   * Validate the license on each start. When the policy binds devices, the device must claim the license
   * first. A validation does not start the heartbeat lease again.
   *
   * Decide on `valid` of the answer. A refused validation is not an error.
   */
  async validate(request: LicenseRequest, options?: RequestOptions): Promise<LicenseCheck> {
    const body = await this.#detailedBody(request);

    return this.#sendLicenseCheck("/v1/licenses/validate", body, options);
  }

  /**
   * Starts the heartbeat lease of the device again.
   *
   * Send a heartbeat every `heartbeat.intervalMs` of the {@link LicenseCheck} while the application runs.
   * When the lease ends, Seatify releases the device, and the heartbeat answers `not_claimed`. The
   * application must then claim the license again.
   *
   * The answer never has entitlements. A refused heartbeat is not an error.
   */
  async heartbeat(request: LicenseRequest, options?: RequestOptions): Promise<LicenseCheck> {
    const body = await this.#detailedBody(request);

    return this.#sendLicenseCheck("/v1/licenses/heartbeat", body, options);
  }

  /**
   * Removes the binding of the device from the license. The device slot is then free for another device.
   *
   * Release the license when the user signs out or moves the license to another device. The release also
   * works on an expired or suspended license. The seat of the user stays. The release of a trial license
   * answers `release_not_allowed`. A refused release is not an error.
   */
  async release(request: LicenseRequest, options?: RequestOptions): Promise<LicenseRelease> {
    const body = await this.#body(request);
    const { answer, signedAt } = await this.#send("POST", "/v1/licenses/release", body, options);

    return { released: answer.boolean("released"), reason: answer.textOrNull("reason"), signedAt };
  }

  /**
   * Returns a signed license file. The application can check the license from the file when the License
   * API cannot be reached.
   *
   * Check out a new file after each successful validation. The policy of the license must allow offline
   * validation. When the policy binds devices, the device must claim the license first, and the file is
   * valid on this device only. Seatify signs the file with the key of `signingKeyId`.
   *
   * Decide on `valid` of the answer. A refused check-out is not an error.
   */
  async checkOut(request: LicenseRequest, options?: RequestOptions): Promise<LicenseCheckOut> {
    const body = await this.#detailedBody(request);
    const { answer, signedAt } = await this.#send("POST", "/v1/licenses/check-out", body, options);

    if (!answer.boolean("valid")) {
      return {
        valid: false,
        reason: answer.textOrNull("reason"),
        licenseFile: null,
        issuedAt: null,
        expiresAt: null,
        ttlMs: null,
        signedAt,
      };
    }

    return {
      valid: true,
      reason: null,
      licenseFile: answer.text("certificate"),
      issuedAt: answer.date("issued"),
      expiresAt: answer.date("expires_at"),
      ttlMs: answer.milliseconds("ttl"),
      signedAt,
    };
  }

  /**
   * Starts a trial of the product on the device, or returns the trial that the device already started.
   *
   * The product needs a trial, which the vendor sets up in the Seatify dashboard. Seatify creates a trial
   * license, claims the license for the device and answers with the license key. Each device gets one
   * trial of the product. A second start on the same device returns the same license key and the same
   * expiry date, also after the application is installed again. Store the license key, and validate it as
   * any other license.
   *
   * The start answers `trial_not_enabled` when the product has no trial or does not allow new trials, and
   * `trial_limit_reached` when the vendor has reached the trial limit of its plan. An ended trial answers
   * `expired`. A refused start is not an error.
   */
  async startTrial(request?: StartTrialRequest, options?: RequestOptions): Promise<TrialStart> {
    const body = await this.#detailedBody(request ?? {});
    const { answer, signedAt } = await this.#send(
      "POST",
      "/v1/licenses/start-trial",
      body,
      options,
    );

    const check = readLicenseCheck(answer, signedAt);
    // An application that stores no key cannot validate the trial later.
    const licenseKey = check.valid ? answer.text("key") : answer.textOrNull("key");

    return { licenseKey, check };
  }

  /**
   * Registers this copy of the application on the device and starts the lease of the process.
   *
   * Spawn the process each time the application starts, after the device claimed the license. The policy
   * must count concurrent runs. The claim shows this in `processHeartbeat.tracked`. A spawn with a
   * process ID that is already running starts its lease again and does not take another process slot.
   *
   * The answer has the `process`, and it never has entitlements. The spawn answers
   * `process_limit_reached` when all process slots of the device are taken. A refused spawn is not an
   * error.
   */
  async spawnProcess(request: ProcessRequest, options?: RequestOptions): Promise<LicenseCheck> {
    const body = await this.#body(request);

    return this.#sendLicenseCheck("/v1/processes/spawn", withProcess(body, request), options);
  }

  /**
   * Starts the lease of the process again.
   *
   * Send a process heartbeat every `processHeartbeat.intervalMs` of the {@link LicenseCheck} while the
   * application runs. When the lease ends, the process heartbeat answers `process_not_spawned`. The
   * application must then spawn the process again. A process heartbeat does not start the heartbeat lease
   * of the device again.
   *
   * The answer never has entitlements. A refused process heartbeat is not an error.
   */
  async processHeartbeat(request: ProcessRequest, options?: RequestOptions): Promise<LicenseCheck> {
    const body = await this.#body(request);

    return this.#sendLicenseCheck("/v1/processes/heartbeat", withProcess(body, request), options);
  }

  /**
   * Removes the process. The process slot is then free for another copy of the application.
   *
   * Report the exit when the application closes. The exit also works on an expired or suspended license.
   * When the application stops without an exit, the slot is free after the lease of the process ends. A
   * refused exit is not an error.
   */
  async exitProcess(request: ProcessRequest, options?: RequestOptions): Promise<ProcessExit> {
    const body = withProcess(await this.#body(request), request);
    const { answer, signedAt } = await this.#send("POST", "/v1/processes/exit", body, options);

    return { exited: answer.boolean("exited"), reason: answer.textOrNull("reason"), signedAt };
  }

  async #body(request: Partial<ClaimRequest>): Promise<LicenseRequestBody> {
    const device = request.device ?? (await readDevice(this.#options));

    return {
      key: request.licenseKey && trimWhiteSpace(request.licenseKey).toUpperCase(),
      device: { fingerprint: device.fingerprint, hostname: device.hostname },
      user: request.user && {
        external_ref: request.user.externalRef,
        email: request.user.email,
        first_name: request.user.firstName,
        last_name: request.user.lastName,
      },
    };
  }

  async #detailedBody(request: Partial<ClaimRequest>): Promise<LicenseRequestBody> {
    const body = await this.#body(request);
    this.#systemDetails ??= readSystemDetails(this.#options);
    const details = await this.#systemDetails;
    const app = {
      version: this.#options.appVersion,
      build: this.#options.appBuild,
      locale: details.locale,
    };

    return {
      ...body,
      device: {
        ...body.device,
        platform: details.platform,
        platform_version: details.platformVersion,
        arch: details.arch,
        model: details.model,
      },
      app: app.version || app.build || app.locale ? app : undefined,
    };
  }

  async #sendLicenseCheck(
    path: string,
    body: LicenseRequestBody,
    options: RequestOptions | undefined,
  ): Promise<LicenseCheck> {
    const { answer, signedAt } = await this.#send("POST", path, body, options);

    return readLicenseCheck(answer, signedAt);
  }

  async #send(
    method: string,
    path: string,
    body: LicenseRequestBody | undefined,
    options: RequestOptions | undefined,
  ): Promise<VerifiedAnswer> {
    const headers = { "Seatify-Publishable-Key": this.#options.publishableKey };

    return this.#api.send({ method, path, headers, body }, options);
  }
}

function withProcess(body: LicenseRequestBody, request: ProcessRequest): LicenseRequestBody {
  return { ...body, process: { pid: request.processId ?? String(process.pid) } };
}
