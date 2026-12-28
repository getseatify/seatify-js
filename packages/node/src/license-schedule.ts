import { isDeepStrictEqual } from "node:util";
import type { Entitlement, LicenseCheck } from "./license-check.ts";
import type { LicenseFileContents, LicenseFileMeta } from "./license-file-contents.ts";

export type RetriedWork = "refreshAt" | "heartbeatAt" | "spawnAt" | "processHeartbeatAt";

// Each time is in milliseconds since 1970. The time 0 is due, and the time null is not planned.
export interface Schedule {
  refreshAt: number | null;
  expiryCheckAt: number | null;
  heartbeatAt: number;
  deviceEndsAt: number;
  spawned: boolean;
  spawnAt: number;
  processHeartbeatAt: number;
  processEndsAt: number;
  waitsForLease: boolean;

  // The time of the next try after a failure of the network. It is out of date when other work has set the time
  // of the schedule since then.
  networkRetries: Partial<Record<RetriedWork, number>>;
}

export const newSchedule = (): Schedule => ({
  refreshAt: null,
  expiryCheckAt: null,
  heartbeatAt: 0,
  deviceEndsAt: 0,
  spawned: false,
  spawnAt: 0,
  processHeartbeatAt: 0,
  processEndsAt: 0,
  waitsForLease: false,
  networkRetries: {},
});

// A license file is renewed when a quarter of its lifetime is left, so a short outage before its expiry does
// not end the access.
export function renewalTime({ issuedAt, expiresAt }: LicenseFileMeta): number {
  return expiresAt.getTime() - (expiresAt.getTime() - issuedAt.getTime()) / 4;
}

export function showsSameLicense(file: LicenseFileContents, check: LicenseCheck): boolean {
  return (
    isDeepStrictEqual(comparedFields(file), comparedFields(check)) &&
    hasSameProcessHeartbeat(file, check)
  );
}

function comparedFields({
  license,
  limits,
  heartbeat,
  entitlements,
}: LicenseFileContents | LicenseCheck): object {
  return {
    id: license?.id,
    name: license?.name,
    trial: license?.trial,
    expiresAt: license?.expiresAt,
    limits,
    heartbeat,
    entitlements: entitlements.toSorted(byCode),
  };
}

// An older License API writes no process settings into the file. A new file can have them only when the policy
// tracks processes, so a file without them is otherwise kept.
function hasSameProcessHeartbeat(file: LicenseFileContents, check: LicenseCheck): boolean {
  return file.processHeartbeat
    ? isDeepStrictEqual(file.processHeartbeat, check.processHeartbeat)
    : !check.processHeartbeat?.tracked;
}

function byCode(a: Entitlement, b: Entitlement): number {
  return a.code < b.code ? -1 : 1;
}
