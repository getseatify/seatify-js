import type { LicenseReason } from "./license-reason.ts";

export type SeatifyErrorCode =
  | "invalidSigningKey"
  | "invalidRequest"
  | "invalidPublishableKey"
  | "invalidLicenseKey"
  | "productNotFound"
  | "rateLimited"
  | "unexpectedStatus"
  | "invalidSignature"
  | "clockMismatch"
  | "unreadableAnswer"
  | "network"
  | "fingerprintUnavailable"
  | "invalidLicenseFile"
  | "licenseFileExpired"
  | "clockMovedBack"
  | "invalidArtifact"
  | "storageUnavailable"
  | "licenseRefused"
  | "licenseAlreadyStored";

/**
 * Every error of the SDK. Test `code` to find the cause. The message is written for developers, such
 * as for a log. Show the users of the application your own message for each code.
 *
 * - `invalidSigningKey`: An embedded signing key is not a Base64 Ed25519 public key, or
 *   `signingKeyId` names no embedded key. See {@link InvalidSigningKeyError}.
 * - `invalidRequest`: The API answered with the status 400. See {@link InvalidRequestError}.
 * - `invalidPublishableKey`: The License API answered with the status 401. The publishable key is
 *   missing, deleted or not valid.
 * - `invalidLicenseKey`: The Distribution API answered with the status 401. The license key is missing,
 *   or no license has it.
 * - `productNotFound`: The Distribution API answered with the status 404. No product has the
 *   `productId` of the client.
 * - `rateLimited`: The API answered with the status 429. See {@link RateLimitedError}.
 * - `unexpectedStatus`: The API answered with a status that the client does not expect, such as 500.
 *   See {@link UnexpectedStatusError}.
 * - `invalidSignature`: The answer has no valid signature. Something changed the answer on the way,
 *   or no embedded key has the key ID of the signature. Handle the answer as if the API could not be
 *   reached.
 * - `clockMismatch`: The signed date of the answer is too far from the clock of the device. See
 *   {@link ClockMismatchError}.
 * - `unreadableAnswer`: The signature is valid, but the body is not the JSON that the client expects.
 * - `network`: The request did not reach the API, or the answer did not arrive. The property `cause`
 *   has the reason.
 * - `fingerprintUnavailable`: The hardware ID of the device cannot be read, such as in a container
 *   without a machine ID. Set your own `device` for such a device. The property `cause` has the reason.
 * - `invalidLicenseFile`: The license file failed a check. The file is damaged or changed, no embedded
 *   key has its key ID, it has another algorithm, or it is for another license or another device. Remove
 *   the stored file, and ask the user to connect to the internet.
 * - `licenseFileExpired`: The lifetime of the license file has ended. Ask the user to connect to the
 *   internet. The next check-out gives a new file. See {@link LicenseFileExpiredError}.
 * - `clockMovedBack`: The clock of the device shows a time that is earlier than a time that the
 *   application has already read. Do not use the license file until the clock is correct or the License
 *   API can be reached. See {@link ClockMovedBackError}.
 * - `invalidArtifact`: The downloaded file is not the file of the release, or no embedded key has the
 *   key ID of its signature. Delete the file, and do not install it.
 * - `storageUnavailable`: The stored license of a `LicenseManager` cannot be read, written or deleted. The
 *   property `cause` has the reason.
 * - `licenseRefused`: Seatify refused an activation, a trial start or a release of a `LicenseManager`. See
 *   {@link LicenseRefusedError}.
 * - `licenseAlreadyStored`: The `LicenseManager` already stores a license.
 */
export class SeatifyError extends Error {
  override readonly name: string = "SeatifyError";
  readonly code: SeatifyErrorCode;

  constructor(code: SeatifyErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** The `invalidSigningKey` error of one key. */
export class InvalidSigningKeyError extends SeatifyError {
  declare readonly code: "invalidSigningKey";
  readonly keyId: string;

  constructor(keyId: string) {
    super("invalidSigningKey", `The embedded signing key "${keyId}" is not valid.`);
    this.keyId = keyId;
  }
}

/** The `invalidRequest` error with the answer of the API. */
export class InvalidRequestError extends SeatifyError {
  declare readonly code: "invalidRequest";

  /**
   * The message of each field that is not valid. A field of a nested object has a path, such as
   * `device.fingerprint`. The object is empty when no field is wrong, such as when the signing key is
   * not known.
   */
  readonly fields: Readonly<Record<string, string>>;

  constructor(message: string, fields: Record<string, string>) {
    super("invalidRequest", `The request is not valid: ${message}`);
    this.fields = fields;
  }
}

/** The `rateLimited` error with the time to wait. */
export class RateLimitedError extends SeatifyError {
  declare readonly code: "rateLimited";

  /** The time to wait in milliseconds. It is 0 when the answer does not say how long to wait. */
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super("rateLimited", "The application sent too many requests.");
    this.retryAfterMs = retryAfterMs;
  }
}

/** The `unexpectedStatus` error with the status of the answer. */
export class UnexpectedStatusError extends SeatifyError {
  declare readonly code: "unexpectedStatus";
  readonly status: number;

  constructor(status: number, message: string) {
    super("unexpectedStatus", `The API answered with the unexpected status ${status}: ${message}`);
    this.status = status;
  }
}

/**
 * The `clockMismatch` error with the signed date of the answer. A client throws this error only when
 * the application sets `maxClockSkewMs`.
 */
export class ClockMismatchError extends SeatifyError {
  declare readonly code: "clockMismatch";
  readonly signedAt: Date;

  constructor(signedAt: Date) {
    super(
      "clockMismatch",
      `The clock of this device is not correct. The answer was signed at ${signedAt.toISOString()}.`,
    );
    this.signedAt = signedAt;
  }
}

/** The `licenseFileExpired` error with the end of the lifetime of the file. */
export class LicenseFileExpiredError extends SeatifyError {
  declare readonly code: "licenseFileExpired";
  readonly expiresAt: Date;

  constructor(expiresAt: Date) {
    super("licenseFileExpired", `The license file expired at ${expiresAt.toISOString()}.`);
    this.expiresAt = expiresAt;
  }
}

/** The `clockMovedBack` error with the time that the clock is compared with. */
export class ClockMovedBackError extends SeatifyError {
  declare readonly code: "clockMovedBack";

  /**
   * The latest time that the application has read, or the issue time of the license file when that is
   * later.
   */
  readonly latestSeenAt: Date;

  constructor(latestSeenAt: Date) {
    super(
      "clockMovedBack",
      `The clock of this device was moved back. The latest known time is ${latestSeenAt.toISOString()}.`,
    );
    this.latestSeenAt = latestSeenAt;
  }
}

/** The `licenseRefused` error with the reason of the refusal. */
export class LicenseRefusedError extends SeatifyError {
  declare readonly code: "licenseRefused";
  readonly reason: LicenseReason;

  constructor(reason: LicenseReason) {
    super("licenseRefused", `Seatify refused the license: ${reason}.`);
    this.reason = reason;
  }
}
