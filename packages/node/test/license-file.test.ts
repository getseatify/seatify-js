import { createCipheriv, createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type LicenseFileAlgorithm,
  type OpenLicenseFileRequest,
  openLicenseFile,
} from "@seatify/node";
import { describe, expect, test } from "vitest";
import { encodedPublicKey, newTestKey, testDevice, testKeyId } from "./test-server.ts";

const key = newTestKey(1);
const licenseKey = "ATLAS-7AB34-BAMJ7-SB9H4-QXJTT";
const contents = {
  meta: {
    issued: "2027-01-15T08:00:00Z",
    expiry: "2027-02-14T08:00:00Z",
    ttl: 2_592_000,
    scope: null,
  },
  license: {
    id: "lic0000000000001",
    name: null,
    key_hash: createHash("sha256").update(licenseKey).digest("hex"),
    expires_at: null,
    activated_at: null,
    status: "active",
    expired: false,
    trial: false,
  },
  limits: { max_devices: null, max_seats: null, max_processes: null },
  entitlements: [{ code: "PRO", name: "Pro" }],
  heartbeat: { required: false, interval_seconds: null, grace_seconds: null },
  expiration: { strategy: "a_new_rule", grace_period_seconds: null },
};

function signedFile(encoded: string, algorithm: LicenseFileAlgorithm): OpenLicenseFileRequest {
  const envelope = {
    enc: encoded,
    sig: sign(null, Buffer.from(`license/${encoded}`), key).toString("base64"),
    alg: algorithm === "plain" ? "base64+ed25519" : "aes-256-gcm+ed25519",
    kid: testKeyId,
  };
  const encodedEnvelope = Buffer.from(JSON.stringify(envelope)).toString("base64");

  return {
    licenseFile: `-----BEGIN SEATIFY LICENSE FILE-----\n${encodedEnvelope}\n-----END SEATIFY LICENSE FILE-----`,
    licenseKey,
    signingKeys: { [testKeyId]: encodedPublicKey(key) },
    algorithm,
    device: testDevice,
  };
}

function plainFile(body: object): OpenLicenseFileRequest {
  return signedFile(Buffer.from(JSON.stringify(body)).toString("base64"), "plain");
}

function sharedFile(name: string): OpenLicenseFileRequest & { fingerprint: string } {
  const url = new URL(`../../../testdata/vectors/license-files/${name}.json`, import.meta.url);
  const vector = JSON.parse(readFileSync(url, "utf8"));

  return {
    licenseFile: vector.license_file,
    licenseKey: vector.license_key,
    signingKeys: vector.signing_keys,
    algorithm: vector.algorithm,
    fingerprint: vector.fingerprint,
  };
}

describe("the device", () => {
  test.each(["plain-device", "encrypted-device"])(
    "an error of the function reaches the caller for %s",
    async (name) => {
      const failure = new Error("The device cannot be read.");
      const device = async () => {
        throw failure;
      };

      await expect(openLicenseFile({ ...sharedFile(name), device })).rejects.toBe(failure);
    },
  );

  test("is read only once", async () => {
    const { fingerprint, ...request } = sharedFile("encrypted-device");
    let reads = 0;
    const device = () => {
      reads += 1;
      return { fingerprint };
    };
    await openLicenseFile({ ...request, device });

    expect(reads).toBe(1);
  });
});

test.each([undefined, "", "toString", "base64+ed25519"])(
  "the algorithm %j is an error of the application",
  async (algorithm) => {
    const request = { ...plainFile(contents), algorithm: algorithm as LicenseFileAlgorithm };

    await expect(openLicenseFile(request)).rejects.toBeInstanceOf(TypeError);
  },
);

describe("a signed file with a damaged ciphertext", () => {
  const encode = (length: number) => Buffer.alloc(length).toString("base64");

  test.each([
    ["two parts", `${encode(32)}.${encode(12)}`],
    ["four parts", `${encode(32)}.${encode(12)}.${encode(16)}.${encode(16)}`],
    ["a part that is not Base64", `${encode(32)}.*.${encode(16)}`],
    ["an empty nonce", `${encode(32)}..${encode(16)}`],
    ["a short nonce", `${encode(32)}.${encode(8)}.${encode(16)}`],
    ["a long nonce", `${encode(32)}.${encode(16)}.${encode(16)}`],
    ["a short tag", `${encode(32)}.${encode(12)}.${encode(4)}`],
    ["an empty ciphertext", `.${encode(12)}.`],
    ["a wrong tag", `${encode(32)}.${encode(12)}.${encode(16)}`],
  ])("%s", async (_, encoded) => {
    await expect(openLicenseFile(signedFile(encoded, "encrypted"))).rejects.toMatchObject({
      code: "invalidLicenseFile",
    });
  });
});

describe("a file that Node.js can decrypt", () => {
  const encryptedFile = (nonceLength: number, tagLength: number) => {
    const fileKey = createHash("sha256").update(licenseKey).digest();
    const nonce = Buffer.alloc(nonceLength, 1);
    const cipher = createCipheriv("aes-256-gcm", fileKey, nonce, { authTagLength: tagLength });
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(contents)), cipher.final()]);
    const parts = [ciphertext, nonce, cipher.getAuthTag()];

    return signedFile(parts.map((part) => part.toString("base64")).join("."), "encrypted");
  };

  test("opens with the lengths of the format", async () => {
    expect((await openLicenseFile(encryptedFile(12, 16))).license.id).toBe("lic0000000000001");
  });

  test.each([
    { nonceLength: 16, tagLength: 16 },
    { nonceLength: 8, tagLength: 16 },
    { nonceLength: 12, tagLength: 4 },
  ])("is refused with $nonceLength bytes and $tagLength bytes", async ({ nonceLength, tagLength }) => {
    await expect(openLicenseFile(encryptedFile(nonceLength, tagLength))).rejects.toMatchObject({
      code: "invalidLicenseFile",
    });
  });
});

test("an unknown rule is kept", async () => {
  const { expiration } = await openLicenseFile(plainFile(contents));

  expect(expiration.strategy).toBe("a_new_rule");
});

test.each([
  ["meta", "issued"],
  ["meta", "expiry"],
  ["meta", "ttl"],
  ["license", "id"],
  ["license", "key_hash"],
  ["license", "status"],
  ["license", "expired"],
  ["heartbeat", "required"],
  ["expiration", "strategy"],
] as const)("a signed file without %s.%s is refused", async (group, field) => {
  const body = { ...contents, [group]: { ...contents[group], [field]: undefined } };

  await expect(openLicenseFile(plainFile(body))).rejects.toMatchObject({
    code: "invalidLicenseFile",
  });
});

test.each([
  { limits: undefined },
  { entitlements: undefined },
  { entitlements: [{ name: "Pro" }] },
  { meta: { ...contents.meta, scope: {} } },
])("a signed file with %j is refused", async (change) => {
  await expect(openLicenseFile(plainFile({ ...contents, ...change }))).rejects.toMatchObject({
    code: "invalidLicenseFile",
  });
});
