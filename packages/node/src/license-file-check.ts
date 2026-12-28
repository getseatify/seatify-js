import { ClockMovedBackError, LicenseFileExpiredError } from "./errors.ts";
import type { LicenseStatus } from "./license-check.ts";
import type { LicenseFileContents } from "./license-file-contents.ts";
import type { LicenseReason } from "./license-reason.ts";

// The clock of a device is often a few seconds behind the clock of Seatify.
const maxClockSkewMs = 300_000;

export interface LicenseFileCheckOptions {
  /**
   * The latest time that the application has seen. Leave it out when the application has stored no time
   * yet.
   */
  latestSeenAt?: Date | undefined;

  /** The time of the clock of the device. The default is the current time. */
  now?: Date | undefined;
}

/** The status of a license that {@link checkLicenseFile} worked out from a license file. */
export interface LicenseFileCheck {
  /** It is `true` when the application can use the license. */
  valid: boolean;

  /**
   * The status of the license at the time of the check. It is `active`, `grace` or `expired`, because
   * Seatify issues no file for a suspended license.
   */
  status: LicenseStatus;

  /**
   * It is `true` when the expiry date and the grace period have passed. An expired license is still
   * valid when the policy uses Keep access or Perpetual fallback.
   */
  expired: boolean;

  /** It is `expired` when `valid` is `false`. It is `null` when `valid` is `true`. */
  reason: LicenseReason | null;

  /**
   * The latest time that the application has seen. Store it, and pass it to the next check.
   */
  latestSeenAt: Date;
}

/**
 * Works out the status of the license at the current time from the contents of a license file.
 *
 * Store `latestSeenAt` of the answer after each check, and pass it to the next check. A clock that is set
 * back then cannot make an old file valid again. Also store the `signedAt` date of each online answer when
 * it is later. The clock of the device can be up to five minutes behind.
 *
 * Decide on `valid` of the answer. An expired license under the Expire rule is not an error. The function
 * throws a `LicenseFileExpiredError` when the file has expired, and a `ClockMovedBackError` when the clock
 * of the device is too early.
 */
export function checkLicenseFile(
  contents: LicenseFileContents,
  options?: LicenseFileCheckOptions,
): LicenseFileCheck {
  const { meta, license, expiration } = contents;
  const now = milliseconds(options?.now ?? new Date());
  const earliest = Math.max(
    milliseconds(meta.issuedAt),
    options?.latestSeenAt ? milliseconds(options.latestSeenAt) : 0,
  );

  if (now + maxClockSkewMs < earliest) {
    throw new ClockMovedBackError(new Date(earliest));
  }

  const time = Math.max(now, earliest);
  if (time > milliseconds(meta.expiresAt)) {
    throw new LicenseFileExpiredError(meta.expiresAt);
  }

  const latestSeenAt = new Date(time);
  const expiresAt = license.expiresAt ? milliseconds(license.expiresAt) : Infinity;
  if (time < expiresAt + (expiration.gracePeriodMs ?? 0)) {
    const status = time < expiresAt ? "active" : "grace";
    return { valid: true, status, expired: false, reason: null, latestSeenAt };
  }

  const valid =
    expiration.strategy === "keep_access" || expiration.strategy === "perpetual_fallback";
  return { valid, status: "expired", expired: true, reason: valid ? null : "expired", latestSeenAt };
}

// Every comparison with an invalid date is false, so a damaged date would make the license valid.
function milliseconds(date: Date): number {
  const time = date.getTime();
  if (Number.isNaN(time)) {
    throw new RangeError("The date is not valid.");
  }
  return time;
}
