import { createCipheriv, createHash, type KeyObject, sign } from "node:crypto";
import type { ExpirationStrategy, LicenseFileAlgorithm } from "@seatify/node";
import { newTestKey } from "./test-server.ts";

export const testLicenseKey = "ATLAS-7AB34-BAMJ7-SB9H4-QXJTT";
export const testFileKeyId = "filekey000000001";
export const testFileKey: KeyObject = newTestKey(2);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export interface TestLicenseFile {
  issued?: string;
  expiry?: string;
  fingerprint?: string;
  licenseKey?: string;
  licenseExpiresAt?: string;
  trial?: boolean;
  heartbeatRequired?: boolean;
  processesTracked?: boolean;
  algorithm?: LicenseFileAlgorithm;
  strategy?: ExpirationStrategy;
  gracePeriodSeconds?: number;
  isDamaged?: boolean;
}

// The builder makes license files the way the API does, so a test can change one part of a file.
export function buildLicenseFile(file: TestLicenseFile = {}): string {
  const { licenseKey = testLicenseKey, fingerprint, algorithm = "plain" } = file;
  const contents = Buffer.from(
    JSON.stringify({
      meta: {
        issued: file.issued ?? "2027-01-15T08:00:00Z",
        expiry: file.expiry ?? "2027-02-14T08:00:00Z",
        ttl: 2_592_000,
        scope: fingerprint ? { fingerprint_hash: sha256(fingerprint) } : null,
      },
      license: {
        id: "lic00000000000001",
        name: "ATLAS Perpetual Desktop #0016",
        key_hash: sha256(licenseKey),
        expires_at: file.licenseExpiresAt ?? "2027-06-01T00:00:00Z",
        activated_at: "2026-01-29T01:41:17Z",
        status: "active",
        expired: false,
        trial: file.trial ?? false,
      },
      limits: { max_devices: 6, max_seats: null, max_processes: 1 },
      entitlements: [
        { code: "API_ACCESS", name: "API Access" },
        { code: "AUDIT_LOG", name: "Audit Log" },
      ],
      heartbeat: file.heartbeatRequired
        ? { required: true, interval_seconds: 3600, grace_seconds: 1800 }
        : { required: false, interval_seconds: null, grace_seconds: null },
      // A file from an older License API does not have this field. The JSON leaves out undefined.
      process_heartbeat:
        file.processesTracked === undefined
          ? undefined
          : {
              tracked: file.processesTracked,
              interval_seconds: file.processesTracked ? 300 : null,
              grace_seconds: null,
            },
      expiration: {
        strategy: file.strategy ?? "expire",
        grace_period_seconds: file.gracePeriodSeconds ?? null,
      },
    }),
  );

  let encoded = contents.toString("base64");
  if (algorithm === "encrypted") {
    const key = createHash("sha256")
      .update(licenseKey + (fingerprint ? sha256(fingerprint) : ""))
      .digest();
    const nonce = Buffer.alloc(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const ciphertext = Buffer.concat([cipher.update(contents), cipher.final()]);
    encoded = [ciphertext, nonce, cipher.getAuthTag()]
      .map((part) => part.toString("base64"))
      .join(".");
  }

  const envelope = JSON.stringify({
    enc: encoded,
    sig: file.isDamaged
      ? "AAAA"
      : sign(null, Buffer.from(`license/${encoded}`), testFileKey).toString("base64"),
    alg: algorithm === "encrypted" ? "aes-256-gcm+ed25519" : "base64+ed25519",
    kid: testFileKeyId,
  });

  return `-----BEGIN SEATIFY LICENSE FILE-----\n${Buffer.from(envelope).toString("base64")}\n-----END SEATIFY LICENSE FILE-----`;
}
