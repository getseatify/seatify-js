import type { AnswerObject } from "./answer-object.ts";
import type {
  Entitlement,
  HeartbeatSettings,
  LicenseStatus,
  Limits,
  ProcessHeartbeatSettings,
} from "./license-check.ts";

/**
 * The contents of a license file that passed the checks of `openLicenseFile`.
 *
 * The contents hold the license as it was at check-out. Call `checkLicenseFile` to work out the status
 * of the license at the current time. Then use the entitlements and the limits as the application uses
 * them from a validation.
 */
export interface LicenseFileContents {
  meta: LicenseFileMeta;
  license: LicenseFileLicense;
  limits: Limits;
  entitlements: Entitlement[];
  heartbeat: HeartbeatSettings;

  /** It is `null` in a file from an older License API, which does not write these settings. */
  processHeartbeat: ProcessHeartbeatSettings | null;

  expiration: LicenseFileExpiration;
}

/** The lifetime and the scope of a license file. */
export interface LicenseFileMeta {
  /** The time when Seatify issued the file. */
  issuedAt: Date;

  /** The time when the file expires. This is not the expiry date of the license. */
  expiresAt: Date;

  /** The lifetime of the file. */
  ttlMs: number;

  /** The device of the file. It is `null` when the file is valid on every device of the license. */
  scope: LicenseFileScope | null;
}

/** The device that a file for one device is valid on. */
export interface LicenseFileScope {
  /** The SHA-256 of the fingerprint of the device in lower-case hex. */
  fingerprintHash: string;
}

/** The license as it was at check-out. The file never contains the license key. */
export interface LicenseFileLicense {
  id: string;
  name: string | null;

  /** The SHA-256 of the license key in lower-case hex. */
  keyHash: string;

  /** The expiry date. It is `null` when the license does not expire. */
  expiresAt: Date | null;

  /** The time of the first claim. It is `null` when the license was never claimed. */
  activatedAt: Date | null;

  /** The status at check-out. `checkLicenseFile` returns the status at the current time. */
  status: LicenseStatus;

  /** It is `true` when the license had expired at check-out. */
  expired: boolean;

  /** It is `true` for a trial license. */
  trial: boolean;
}

/** The rules that decide what happens after the expiry date of the license. */
export interface LicenseFileExpiration {
  /** The After expiry rule of the policy. */
  strategy: ExpirationStrategy;

  /**
   * The time after the expiry date in which the license is still valid. It is `null` when the policy has
   * no grace period.
   */
  gracePeriodMs: number | null;
}

/**
 * The After expiry rule of a policy. The rule decides whether an expired license can still be used.
 *
 * The API can get new rules. A rule that this version of the SDK does not know has the text that the API
 * sent, and the SDK handles it like `expire`.
 *
 * - `expire`: An expired license cannot be used.
 * - `keep_access`: An expired license can still be used.
 * - `perpetual_fallback`: An expired license can still be used. The license keeps the releases that came
 *   out before it expired.
 */
export type ExpirationStrategy =
  | "expire"
  | "keep_access"
  | "perpetual_fallback"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});

export function readLicenseFileContents(file: AnswerObject): LicenseFileContents {
  const meta = file.object("meta");
  const scope = meta.objectOrNull("scope");
  const license = file.object("license");
  const limits = file.object("limits");
  const heartbeat = file.object("heartbeat");
  const processHeartbeat = file.objectOrNull("process_heartbeat");
  const expiration = file.object("expiration");

  return {
    meta: {
      issuedAt: meta.date("issued"),
      expiresAt: meta.date("expiry"),
      ttlMs: meta.milliseconds("ttl"),
      scope: scope && { fingerprintHash: scope.text("fingerprint_hash") },
    },
    license: {
      id: license.text("id"),
      name: license.textOrNull("name"),
      keyHash: license.text("key_hash"),
      expiresAt: license.dateOrNull("expires_at"),
      activatedAt: license.dateOrNull("activated_at"),
      status: license.text("status"),
      expired: license.boolean("expired"),
      trial: license.booleanOrNull("trial") ?? false,
    },
    limits: {
      maxDevices: limits.numberOrNull("max_devices"),
      maxSeats: limits.numberOrNull("max_seats"),
      maxProcesses: limits.numberOrNull("max_processes"),
    },
    entitlements: file.objects("entitlements").map((entitlement) => ({
      code: entitlement.text("code"),
      name: entitlement.text("name"),
    })),
    heartbeat: {
      required: heartbeat.boolean("required"),
      intervalMs: heartbeat.millisecondsOrNull("interval_seconds"),
      graceMs: heartbeat.millisecondsOrNull("grace_seconds"),
    },
    processHeartbeat: processHeartbeat && {
      tracked: processHeartbeat.boolean("tracked"),
      intervalMs: processHeartbeat.millisecondsOrNull("interval_seconds"),
      graceMs: processHeartbeat.millisecondsOrNull("grace_seconds"),
    },
    expiration: {
      strategy: expiration.text("strategy"),
      gracePeriodMs: expiration.millisecondsOrNull("grace_period_seconds"),
    },
  };
}
