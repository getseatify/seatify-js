import { AnswerObject } from "./answer-object.ts";
import { SeatifyError } from "./errors.ts";
import type { LicenseReason } from "./license-reason.ts";
import type { LicenseUser } from "./license-requests.ts";
import type { ManagedLicense } from "./license-state.ts";
import type { LicenseStore } from "./store.ts";

const storedVersion = 1;
const knownFields = new Set([
  "version",
  "license_key",
  "user",
  "latest_seen_at",
  "license_file",
  "heartbeat_seconds",
  "process_heartbeat_seconds",
  "trial",
  "refusal",
]);

export interface StoredLicense {
  licenseKey: string;
  user: LicenseUser | null;
  latestSeenAt: Date;
  licenseFile: string | null;

  // A license file has the heartbeat settings and the process settings of the policy, and they replace the
  // stored intervals. The manager still stores the intervals, because a file from an older License API has no
  // process settings. A validation can also show new settings before the check-out of a new file succeeds.
  heartbeatIntervalMs: number | null;
  processHeartbeatIntervalMs: number | null;

  // The License API refuses the release of a trial license, so the manager must know a trial without a
  // request.
  trial: boolean;

  // A start without a network shows the last refusal again. A refusal only denies access, so a changed file
  // cannot grant access through it.
  refusal: StoredRefusal | null;

  // A newer version of the SDK can store fields that this version does not know. A save keeps them.
  unknownFields: Record<string, unknown>;
}

export interface StoredRefusal {
  reason: LicenseReason;
  license: RefusedLicense | null;
}

// The license key and the user of a refused license are those of the stored license.
export type RefusedLicense = Omit<ManagedLicense, "licenseKey" | "user" | "licenseFileExpiresAt">;

export async function loadLicense(store: LicenseStore): Promise<StoredLicense | null> {
  try {
    const value = await store.load();
    return value === null ? null : parseLicense(value);
  } catch (cause) {
    throw storageUnavailable(cause);
  }
}

export async function saveLicense(store: LicenseStore, license: StoredLicense): Promise<void> {
  try {
    await store.save(serializeLicense(license));
  } catch (cause) {
    throw storageUnavailable(cause);
  }
}

export async function deleteLicense(store: LicenseStore): Promise<void> {
  try {
    await store.delete();
  } catch (cause) {
    throw storageUnavailable(cause);
  }
}

function parseLicense(value: string): StoredLicense {
  const content: unknown = JSON.parse(value);
  const fields = new AnswerObject(content);

  // A newer version of the SDK raises the version only for a change that this version must not read.
  const version = fields.number("version");
  if (version !== storedVersion) {
    throw new Error(`The stored license has the unknown version ${version}.`);
  }
  const licenseKey = fields.text("license_key");
  if (licenseKey === "") {
    throw new Error("The stored license has no license key.");
  }

  const user = fields.objectOrNull("user");
  const refusal = fields.objectOrNull("refusal");

  return {
    licenseKey,
    user: user && readUser(user),
    latestSeenAt: fields.date("latest_seen_at"),
    licenseFile: fields.textOrNull("license_file"),
    heartbeatIntervalMs: fields.millisecondsOrNull("heartbeat_seconds"),
    processHeartbeatIntervalMs: fields.millisecondsOrNull("process_heartbeat_seconds"),
    trial: fields.booleanOrNull("trial") ?? false,
    refusal: refusal && readRefusal(refusal),
    unknownFields: Object.fromEntries(
      Object.entries(content as object).filter(([name]) => !knownFields.has(name)),
    ),
  };
}

function readUser(user: AnswerObject): LicenseUser {
  const email = user.textOrNull("email");
  const firstName = user.textOrNull("first_name");
  const lastName = user.textOrNull("last_name");

  return {
    externalRef: user.text("external_ref"),
    ...(email !== null && { email }),
    ...(firstName !== null && { firstName }),
    ...(lastName !== null && { lastName }),
  };
}

function readRefusal(refusal: AnswerObject): StoredRefusal {
  const license = refusal.objectOrNull("license");

  return { reason: refusal.text("reason"), license: license && readRefusedLicense(license) };
}

function readRefusedLicense(license: AnswerObject): RefusedLicense {
  const limits = license.object("limits");

  return {
    id: license.text("id"),
    name: license.textOrNull("name"),
    status: license.text("status"),
    expired: license.boolean("expired"),
    expiresAt: license.dateOrNull("expires_at"),
    entitlements: license.objects("entitlements").map((entitlement) => ({
      code: entitlement.text("code"),
      name: entitlement.text("name"),
    })),
    limits: {
      maxDevices: limits.numberOrNull("max_devices"),
      maxSeats: limits.numberOrNull("max_seats"),
      maxProcesses: limits.numberOrNull("max_processes"),
    },
    verifiedAt: license.date("verified_at"),
  };
}

// JSON leaves out a field that is undefined.
function serializeLicense(license: StoredLicense): string {
  const { user, refusal } = license;
  const refused = refusal?.license;

  return JSON.stringify({
    ...license.unknownFields,
    version: storedVersion,
    license_key: license.licenseKey,
    user: user
      ? {
          external_ref: user.externalRef,
          email: user.email,
          first_name: user.firstName,
          last_name: user.lastName,
        }
      : undefined,
    latest_seen_at: license.latestSeenAt,
    license_file: license.licenseFile ?? undefined,
    heartbeat_seconds: seconds(license.heartbeatIntervalMs),
    process_heartbeat_seconds: seconds(license.processHeartbeatIntervalMs),
    trial: license.trial || undefined,
    refusal: refusal
      ? {
          reason: refusal.reason,
          license: refused
            ? {
                id: refused.id,
                name: refused.name ?? undefined,
                status: refused.status,
                expired: refused.expired,
                expires_at: refused.expiresAt ?? undefined,
                entitlements: refused.entitlements,
                limits: {
                  max_devices: refused.limits.maxDevices,
                  max_seats: refused.limits.maxSeats,
                  max_processes: refused.limits.maxProcesses,
                },
                verified_at: refused.verifiedAt,
              }
            : undefined,
        }
      : undefined,
  });
}

function seconds(ms: number | null): number | undefined {
  return ms === null ? undefined : ms / 1000;
}

function storageUnavailable(cause: unknown): SeatifyError {
  return new SeatifyError("storageUnavailable", "The stored license is not available.", { cause });
}
