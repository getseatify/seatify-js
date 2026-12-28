import {
  type ExpirationStrategy,
  checkLicenseFile,
  type LicenseFileCheckOptions,
  type LicenseFileContents,
} from "@seatify/node";
import { describe, expect, test, vi } from "vitest";

const second = 1000;
const minute = 60 * second;
const day = 24 * 60 * minute;
const issuedAt = new Date("2027-01-15T08:00:00Z");
const fileExpiresAt = new Date("2027-02-14T08:00:00Z");
const licenseExpiresAt = new Date("2027-02-01T00:00:00Z");

const after = (date: Date, ms: number) => new Date(date.getTime() + ms);

function newContents(
  strategy: ExpirationStrategy,
  gracePeriodMs: number | null = null,
  expiresAt: Date | null = licenseExpiresAt,
): LicenseFileContents {
  return {
    meta: { issuedAt, expiresAt: fileExpiresAt, ttlMs: 30 * day, scope: null },
    license: {
      id: "lic0000000000001",
      name: null,
      keyHash: "",
      expiresAt,
      activatedAt: null,
      status: "active",
      expired: false,
      trial: false,
    },
    limits: { maxDevices: null, maxSeats: null, maxProcesses: null },
    entitlements: [],
    heartbeat: { required: false, intervalMs: null, graceMs: null },
    processHeartbeat: null,
    expiration: { strategy, gracePeriodMs },
  };
}

const active = { valid: true, status: "active", expired: false, reason: null };
const grace = { valid: true, status: "grace", expired: false, reason: null };
const expired = { valid: false, status: "expired", expired: true, reason: "expired" };
const expiredWithAccess = { valid: true, status: "expired", expired: true, reason: null };
const withoutExpiry = newContents("expire", null, null);
const withGrace = newContents("expire", 7 * day);

test.each([
  ["a license with no expiry", withoutExpiry, after(issuedAt, day), active],
  ["the last moment of the file", withoutExpiry, fileExpiresAt, active],
  ["before the expiry", newContents("expire"), after(licenseExpiresAt, -second), active],
  ["in the grace period", withGrace, licenseExpiresAt, grace],
  ["after the grace period", withGrace, after(licenseExpiresAt, 7 * day), expired],
  ["Expire", newContents("expire"), licenseExpiresAt, expired],
  ["Keep access", newContents("keep_access"), licenseExpiresAt, expiredWithAccess],
  ["Perpetual fallback", newContents("perpetual_fallback"), licenseExpiresAt, expiredWithAccess],
  ["a new rule", newContents("a_new_rule"), licenseExpiresAt, expired],
])("%s", (_, contents, now, expected) => {
  expect(checkLicenseFile(contents, { now })).toEqual({ ...expected, latestSeenAt: now });
});

describe("the latest seen time", () => {
  const seen = after(issuedAt, day);

  test.each([
    ["the clock is a little behind it", after(seen, -5 * minute), seen, active, seen],
    ["the clock is a little behind the issue time", after(issuedAt, -10 * second), undefined, active, issuedAt],
    ["it is before the issue time", after(issuedAt, -10 * second), after(issuedAt, -day), active, issuedAt],
    [
      "it is after the expiry",
      after(licenseExpiresAt, -minute),
      after(licenseExpiresAt, minute),
      expired,
      after(licenseExpiresAt, minute),
    ],
  ])("%s", (_, now, latestSeenAt, expected, expectedSeen) => {
    expect(checkLicenseFile(newContents("expire"), { now, latestSeenAt })).toEqual({
      ...expected,
      latestSeenAt: expectedSeen,
    });
  });
});

test.each([
  ["the clock", { now: after(fileExpiresAt, second) }],
  [
    "the latest seen time",
    { now: after(fileExpiresAt, -minute), latestSeenAt: after(fileExpiresAt, minute) },
  ],
])("%s after the lifetime of the file is refused", (_, options) => {
  expect(() => checkLicenseFile(newContents("keep_access"), options)).toThrow(
    expect.objectContaining({ code: "licenseFileExpired", expiresAt: fileExpiresAt }),
  );
});

test.each<[string, LicenseFileCheckOptions, Date]>([
  [
    "the latest seen time",
    { now: after(issuedAt, day - 301 * second), latestSeenAt: after(issuedAt, day) },
    after(issuedAt, day),
  ],
  ["the issue time", { now: after(issuedAt, -301 * second) }, issuedAt],
])("a clock that is too far before %s is refused", (_, options, latestSeenAt) => {
  expect(() => checkLicenseFile(newContents("expire"), options)).toThrow(
    expect.objectContaining({ code: "clockMovedBack", latestSeenAt }),
  );
});

test("the default time is the clock of the device", () => {
  const now = after(issuedAt, day);
  vi.useFakeTimers({ now });
  try {
    expect(checkLicenseFile(withoutExpiry).latestSeenAt).toEqual(now);
  } finally {
    vi.useRealTimers();
  }
});

test.each([{ now: new Date("damaged") }, { now: issuedAt, latestSeenAt: new Date("damaged") }])(
  "a date that is not valid grants no access",
  (options) => {
    expect(() => checkLicenseFile(withoutExpiry, options)).toThrow(RangeError);
  },
);
