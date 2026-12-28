import type { AnswerObject } from "./answer-object.ts";
import type { LicenseReason } from "./license-reason.ts";

/**
 * The answer of a claim, a validation, a heartbeat, a spawn or a process heartbeat.
 *
 * Decide on `valid`. A refused answer has a `reason`. When no license has the key, the answer has only
 * the reason. Every other refused answer also has the status, the license, the limits and the heartbeat
 * settings, so the application can show the status of a suspended or expired license.
 */
export interface LicenseCheck {
  /** It is `true` when the application can use the license. */
  valid: boolean;

  /**
   * The state of the license. It is `null` when no license has the key. Do not decide on the status,
   * because an expired license can still be valid.
   */
  status: LicenseStatus | null;

  /**
   * It is `true` when the expiry date and the grace period have passed. An expired license is still
   * valid when the policy uses Keep access or Perpetual fallback.
   */
  expired: boolean;

  /** The cause when `valid` is `false`. It is `null` when `valid` is `true`. */
  reason: LicenseReason | null;

  /** The license. It is `null` when no license has the key. */
  license: License | null;

  /**
   * The entitlements of the license. The array is empty in a refused answer and in the answer to a
   * heartbeat, a spawn or a process heartbeat. Take the entitlements from a claim or a validation.
   */
  entitlements: Entitlement[];

  /** The limits of the license. They are `null` when no license has the key. */
  limits: Limits | null;

  /**
   * The binding of the device. It is `null` when the policy does not bind devices, and in most refused
   * answers.
   */
  device: DeviceBinding | null;

  /** The heartbeat settings of the policy. They are `null` when no license has the key. */
  heartbeat: HeartbeatSettings | null;

  /** The process of a spawn or a process heartbeat. It is `null` in every other answer. */
  process: ProcessBinding | null;

  /** The process settings of the policy. They are `null` when no license has the key. */
  processHeartbeat: ProcessHeartbeatSettings | null;

  /**
   * The date that the License API signed the answer. You can store it as the latest time that the
   * application has seen.
   */
  signedAt: Date;
}

/**
 * The state of a license.
 *
 * The API can get new statuses. A status that this version of the SDK does not know has the text that
 * the API sent.
 *
 * - `active`: The license can be used, and its expiry date has not passed.
 * - `grace`: The expiry date has passed, but the grace period has not ended.
 * - `expired`: The expiry date and the grace period have passed.
 * - `suspended`: The vendor suspended the license.
 */
export type LicenseStatus =
  | "active"
  | "grace"
  | "expired"
  | "suspended"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});

/** A license as the License API shows it. It never contains the license key. */
export interface License {
  id: string;
  name: string | null;

  /** The expiry date. It is `null` when the license does not expire. */
  expiresAt: Date | null;

  /** The time of the first claim. It is `null` when the license was never claimed. */
  activatedAt: Date | null;

  /** It is `true` for a trial license. Only `LicenseClient.startTrial` creates a trial license. */
  trial: boolean;
}

export interface Entitlement {
  /** The code of the entitlement. Check this value in the application. */
  code: string;
  name: string;
}

/**
 * The limits of a license, with the overrides of the license applied. The value `null` means that there
 * is no limit.
 */
export interface Limits {
  maxDevices: number | null;
  maxSeats: number | null;

  /** The limit on concurrent runs on each device. */
  maxProcesses: number | null;
}

/** The binding of the device to the license. */
export interface DeviceBinding {
  id: string;

  /**
   * The end of the heartbeat lease. It is `null` when the policy does not require heartbeats. This is
   * not the expiry date of the license.
   */
  expiresAt: Date | null;
}

/** A copy of the application that runs under the license on the device. */
export interface ProcessBinding {
  id: string;

  /** The process ID that the application sent. */
  processId: string;

  /** The end of the process lease. This is not the expiry date of the license. */
  expiresAt: Date;
}

/** The heartbeat settings of a policy. */
export interface HeartbeatSettings {
  /** It is `true` when the policy requires heartbeats. */
  required: boolean;

  /** The time between two heartbeats. It is `null` when heartbeats are not required. */
  intervalMs: number | null;

  /**
   * The extra time that the lease lasts after the interval. It is `null` when the policy has no
   * heartbeat grace.
   */
  graceMs: number | null;
}

/** The process settings of a policy. */
export interface ProcessHeartbeatSettings {
  /** It is `true` when Seatify counts the concurrent runs of the application. */
  tracked: boolean;

  /** The time between two process heartbeats. It is `null` when `tracked` is `false`. */
  intervalMs: number | null;

  /**
   * The extra time that the process lease lasts after the interval. It is `null` when the policy has no
   * process grace.
   */
  graceMs: number | null;
}

export function readLicenseCheck(answer: AnswerObject, signedAt: Date): LicenseCheck {
  const license = answer.objectOrNull("license");
  const limits = answer.objectOrNull("limits");
  const device = answer.objectOrNull("device");
  const heartbeat = answer.objectOrNull("heartbeat");
  const process = answer.objectOrNull("process");
  const processHeartbeat = answer.objectOrNull("process_heartbeat");

  return {
    valid: answer.boolean("valid"),
    status: answer.textOrNull("status"),
    expired: answer.boolean("expired"),
    reason: answer.textOrNull("reason"),
    license: license && {
      id: license.text("id"),
      name: license.textOrNull("name"),
      expiresAt: license.dateOrNull("expires_at"),
      activatedAt: license.dateOrNull("activated_at"),
      trial: license.booleanOrNull("trial") ?? false,
    },
    entitlements: answer.objects("entitlements").map((entitlement) => ({
      code: entitlement.text("code"),
      name: entitlement.text("name"),
    })),
    limits: limits && {
      maxDevices: limits.numberOrNull("max_devices"),
      maxSeats: limits.numberOrNull("max_seats"),
      maxProcesses: limits.numberOrNull("max_processes"),
    },
    device: device && { id: device.text("id"), expiresAt: device.dateOrNull("expires_at") },
    heartbeat: heartbeat && {
      required: heartbeat.boolean("required"),
      intervalMs: heartbeat.millisecondsOrNull("interval_seconds"),
      graceMs: heartbeat.millisecondsOrNull("grace_seconds"),
    },
    process: process && {
      id: process.text("id"),
      processId: process.text("pid"),
      expiresAt: process.date("expires_at"),
    },
    processHeartbeat: processHeartbeat && {
      tracked: processHeartbeat.boolean("tracked"),
      intervalMs: processHeartbeat.millisecondsOrNull("interval_seconds"),
      graceMs: processHeartbeat.millisecondsOrNull("grace_seconds"),
    },
    signedAt,
  };
}
