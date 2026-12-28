import type { Entitlement, LicenseStatus, Limits } from "./license-check.ts";
import type { LicenseReason } from "./license-reason.ts";
import type { LicenseUser } from "./license-requests.ts";

/**
 * The state of the stored license of a `LicenseManager`.
 *
 * Decide on `grantsAccess`. Use `type` to choose the window or the message for the user. A later version of
 * the SDK can add a type, so handle a type that you do not know like `unlicensed`.
 *
 * - `loading`: `LicenseManager.start` has not finished yet.
 * - `unlicensed`: No license is stored. Ask the user for a license key and call `LicenseManager.activate`,
 *   or call `LicenseManager.startTrial`.
 * - `licensed`: The License API or a valid license file confirmed the license.
 * - `trial`: The License API or a valid license file confirmed a trial that still runs. The `expiresAt` of
 *   the license is the end of the trial.
 * - `trialEnded`: The trial has ended. The license key stays stored. Ask the user to buy a license, and call
 *   `LicenseManager.activate` with the paid license key.
 * - `refused`: The License API refused the stored license, or the stored license file shows an expired
 *   license. The license key stays stored. The manager stores the refusal, so a later start without a
 *   network shows the same state. The reason `process_limit_reached` means that the device already runs as
 *   many copies of the application as the policy allows. Ask the user to close another copy, and call
 *   `LicenseManager.refresh`.
 * - `unverified`: A license is stored, but neither the License API nor a license file confirmed it. Ask the
 *   user to connect to the internet, and call `LicenseManager.refresh`. Under a policy that requires
 *   heartbeats or counts concurrent runs, the state is also `unverified` when the License API has not
 *   confirmed this run, even with a valid license file.
 * - `storageUnavailable`: The stored license cannot be read or written. Call `LicenseManager.start` again
 *   when the cause is gone. When the stored license is damaged, `LicenseManager.activate` replaces it and
 *   `LicenseManager.forget` removes it.
 */
export type LicenseState =
  | { type: "loading"; grantsAccess: false }
  | { type: "unlicensed"; grantsAccess: false }
  | { type: "licensed"; grantsAccess: true; license: ManagedLicense }
  | { type: "trial"; grantsAccess: true; license: ManagedLicense }
  | { type: "trialEnded"; grantsAccess: false; license: ManagedLicense }
  | {
      type: "refused";
      grantsAccess: false;
      reason: LicenseReason;

      /** It is `null` when the refusal has no license, such as after `license_not_found`. */
      license: ManagedLicense | null;
    }
  | {
      type: "unverified";
      grantsAccess: false;

      /** The cause. It is a `SeatifyError`, or the error of your own `device` function. */
      error: Error;
    }
  | { type: "storageUnavailable"; grantsAccess: false; error: Error };

/** The license of a `LicenseManager`. Do not change its values. */
export interface ManagedLicense {
  /** The license key, without spaces around it and in upper case. */
  licenseKey: string;

  /** The user of the activation. It is `null` when the activation had no user. */
  user: LicenseUser | null;

  id: string;
  name: string | null;
  status: LicenseStatus;

  /**
   * It is `true` when the expiry date and the grace period have passed. An expired license still grants
   * access when the policy uses Keep access or Perpetual fallback.
   */
  expired: boolean;

  /** The expiry date. It is `null` when the license does not expire. */
  expiresAt: Date | null;

  entitlements: Entitlement[];
  limits: Limits;

  /**
   * The time when Seatify last confirmed the license. This is the signed date of the last answer, or the
   * issue time of the license file when the License API could not be reached.
   */
  verifiedAt: Date;

  /**
   * The time until which the license works without the License API. It is `null` when no license file is
   * stored.
   */
  licenseFileExpiresAt: Date | null;
}
