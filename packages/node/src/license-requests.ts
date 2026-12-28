import type { Device } from "./device.ts";
import type { LicenseCheck } from "./license-check.ts";
import type { LicenseReason } from "./license-reason.ts";

/**
 * The request of `LicenseClient.validate`, `LicenseClient.heartbeat`, `LicenseClient.release` and
 * `LicenseClient.checkOut`.
 */
export interface LicenseRequest {
  /** The license key. The client removes spaces around the key and changes it to upper case. */
  licenseKey: string;

  /** The device of this request. The default is the device of the client. */
  device?: Device | undefined;
}

/** The request of `LicenseClient.claim`. */
export interface ClaimRequest extends LicenseRequest {
  /**
   * The person who uses the license. The claim answers `customer_required` when the policy binds users
   * and the request has no user.
   */
  user?: LicenseUser | undefined;
}

/** The request of `LicenseClient.startTrial`. */
export interface StartTrialRequest {
  /**
   * The person who starts the trial. Seatify stores the user on the trial license when the trial is
   * created. A trial takes no seat.
   */
  user?: LicenseUser | undefined;

  /** The device of the trial. The default is the device of the client. */
  device?: Device | undefined;
}

/**
 * The request of `LicenseClient.spawnProcess`, `LicenseClient.processHeartbeat` and
 * `LicenseClient.exitProcess`.
 */
export interface ProcessRequest extends LicenseRequest {
  /**
   * The ID of this copy of the application on the device. The default is `process.pid`. Send the same ID
   * in the spawn, the process heartbeats and the exit.
   */
  processId?: string | undefined;
}

/**
 * The person who uses a license. A claim needs the user when the policy binds users.
 *
 * Seatify writes the email address and the name only into empty properties of the user. A later claim
 * never changes a value that is already set.
 */
export interface LicenseUser {
  /**
   * The user ID from your own system. Use the same value every time. The License API compares the
   * reference as an exact string, and it accepts up to 191 characters.
   */
  externalRef: string;
  email?: string | undefined;
  firstName?: string | undefined;
  lastName?: string | undefined;
}

/**
 * The answer of `LicenseClient.startTrial`.
 *
 * A running trial has a valid `check` and a `licenseKey`. An ended or a suspended trial also has its
 * license key, and `check` has the reason. Store the license key in both cases. The vendor can extend or
 * reinstate the trial, and a later validation then shows the trial again.
 */
export interface TrialStart {
  /**
   * The license key of the trial license. It is `null` when the device has no trial and the start was
   * refused.
   */
  licenseKey: string | null;

  /** The license check of the trial license. Decide on its `valid`. */
  check: LicenseCheck;
}

/** The answer of `LicenseClient.release`. */
export interface LicenseRelease {
  /** It is `true` when Seatify removed the binding of the device. */
  released: boolean;

  /**
   * The cause when `released` is `false`. It is `null` when `released` is `true`.
   *
   * After `not_claimed`, the device holds no device slot. The application can remove the stored license
   * key, as after a successful release.
   */
  reason: LicenseReason | null;

  /** The date that the License API signed the answer. */
  signedAt: Date;
}

/**
 * The answer of `LicenseClient.checkOut`.
 *
 * Decide on `valid`. When it is `true`, store `licenseFile` on the device next to the license key, and
 * replace the stored file. Open the stored file with `openLicenseFile` when the License API cannot be
 * reached.
 */
export interface LicenseCheckOut {
  /** It is `true` when Seatify issued a license file. */
  valid: boolean;

  /**
   * The cause when `valid` is `false`. It is `null` when `valid` is `true`.
   *
   * After `suspended` or `expired`, remove the stored license file. After `not_claimed`, claim the
   * license again and check out again.
   */
  reason: LicenseReason | null;

  /**
   * The license file. It is `null` when `valid` is `false`. The file is text that starts with the line
   * "-----BEGIN SEATIFY LICENSE FILE-----".
   */
  licenseFile: string | null;

  /** The time when Seatify issued the file. It is `null` when `valid` is `false`. */
  issuedAt: Date | null;

  /**
   * The time when the file expires. It is `null` when `valid` is `false`. This is not the expiry date of
   * the license. Check out a new file before this time.
   */
  expiresAt: Date | null;

  /** The lifetime of the file. It is `null` when `valid` is `false`. */
  ttlMs: number | null;

  /**
   * The date that the License API signed the answer. You can store it as the latest time that the
   * application has seen.
   */
  signedAt: Date;
}

/** The answer of `LicenseClient.exitProcess`. */
export interface ProcessExit {
  /** It is `true` when Seatify removed the process. */
  exited: boolean;

  /**
   * The cause when `exited` is `false`. It is `null` when `exited` is `true`.
   *
   * After `not_claimed` or `process_not_spawned`, the process holds no process slot. The application does
   * not need to report the exit again.
   */
  reason: LicenseReason | null;

  /** The date that the License API signed the answer. */
  signedAt: Date;
}
