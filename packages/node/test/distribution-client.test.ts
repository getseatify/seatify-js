import { createHash, type KeyObject, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type Artifact,
  DistributionClient,
  type DistributionClientOptions,
  type UpdateRequest,
} from "@seatify/node";
import { beforeEach, describe, expect, test, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import {
  encodedPublicKey,
  newTestKey,
  TestServer,
  type TestRequest,
  testDevice,
  testKeyId,
  testNow,
} from "./test-server.ts";

const productId = "y7gpv08uebd0aqsn";
const noUpdate = { valid: true, reason: null, current: "1.4.0", update: null };
const zipArtifact = {
  id: "art0000000000001",
  filename: "BEACON-1.4.0.zip",
  filetype: "zip",
  platform: "darwin",
  arch: "universal",
  content_type: "application/zip",
  size: 53,
  sha256: "abab",
  signature: "c2lnbmF0dXJl",
  signing_key_id: "key0000000000001",
  vendor_signature: "dmVuZG9y",
  url: "https://dist.seatify.test/v1/products/p/releases/1.4.0/artifacts/BEACON-1.4.0.zip",
};
const unknownArtifact = {
  ...zipArtifact,
  id: "art0000000000002",
  filename: "BEACON",
  filetype: null,
  platform: "haiku",
  arch: "riscv64",
  vendor_signature: null,
};
const release = {
  id: "rel0000000000001",
  version: "1.4.0",
  channel: "stable",
  name: null,
  notes: "Updates through Sparkle.",
  published_at: "2026-09-21T23:00:00Z",
  artifacts: [zipArtifact, unknownArtifact],
  artifact: zipArtifact,
};
const withUpdate = { ...noUpdate, current: "1.1.0", update: release };

function newClient(
  server: TestServer,
  options?: Partial<DistributionClientOptions>,
): DistributionClient {
  return new DistributionClient({
    ...server.options(),
    baseUrl: "https://dist.seatify.test",
    productId,
    ...options,
  });
}

const check = (answer: unknown) =>
  newClient(new TestServer(JSON.stringify(answer))).checkForUpdate({ version: "1.1.0" });

async function sentRequest(request: UpdateRequest): Promise<TestRequest> {
  const server = new TestServer(JSON.stringify(noUpdate));
  await newClient(server).checkForUpdate(request);
  return server.requests[0]!;
}

beforeEach(() => {
  vi.useFakeTimers({ now: testNow });
  return () => vi.useRealTimers();
});

describe("the request of an update check", () => {
  test("has the version, the build and the headers", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.spyOn(process, "arch", "get").mockReturnValue("x64");
    const { method, url, init } = await sentRequest({ version: "1.4.0", licenseKey: " atlas-key\n" });

    expect(method).toBe("GET");
    expect(url.href).toBe(
      `https://dist.seatify.test/v1/products/${productId}/update?version=1.4.0&platform=windows&arch=amd64`,
    );
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({
      "Seatify-License-Key": "ATLAS-KEY",
      "Seatify-Signing-Key": testKeyId,
      "Seatify-Nonce": expect.any(String),
      "User-Agent": `seatify-node/${packageJson.version}`,
    });
  });

  test.each<[string, UpdateRequest, string]>([
    [
      "every parameter",
      {
        version: "1.4.0",
        channel: "beta",
        constraint: "1",
        platform: "windows",
        arch: "arm64",
        filetype: "tar.gz",
      },
      "?version=1.4.0&channel=beta&constraint=1&platform=windows&arch=arm64&filetype=tar.gz",
    ],
    [
      "files of every platform",
      { version: "1.4.0", platform: "windows", anyPlatform: true },
      "?version=1.4.0",
    ],
    [
      "special characters",
      { version: "2.1.0-beta.1+42", constraint: "2&channel=dev", anyPlatform: true },
      "?version=2.1.0-beta.1%2B42&constraint=2%26channel%3Ddev",
    ],
  ])("the query has %s", async (_, request, expected) => {
    expect((await sentRequest(request)).url.search).toBe(expected);
  });

  const longest = "x".repeat(1024);
  test.each([
    [testDevice.fingerprint, testDevice.fingerprint],
    [" custom fingerprint\r\n", "custom fingerprint"],
    [longest, longest],
    [`${longest}x`, null],
    ["", null],
    [" \n", null],
    ["a\nb", null],
    ["a\r\nSeatify-Nonce: b", null],
    ["a\0b", null],
    ["a\x7fb", null],
    ["gerät-1", null],
    ["設備", null],
  ])("the fingerprint %j is sent as %j", async (fingerprint, sent) => {
    const { headers } = await sentRequest({
      version: "1.4.0",
      licenseKey: "ATLAS-KEY",
      device: { fingerprint, hostname: testDevice.hostname },
    });

    expect(headers.get("Seatify-Device-Fingerprint")).toBe(sent);
    expect([...headers.values()]).not.toContain(testDevice.hostname);
  });

  test.each([undefined, "", " \n"])(
    "no fingerprint is sent with the license key %j",
    async (licenseKey) => {
      const { headers } = await sentRequest({ version: "1.4.0", licenseKey, device: testDevice });

      expect(headers.has("Seatify-License-Key")).toBe(false);
      expect(headers.has("Seatify-Device-Fingerprint")).toBe(false);
    },
  );

  test.each(["ATLAS\nKEY", "ATLAS–KEY"])("the license key %j is not sent", async (licenseKey) => {
    const server = new TestServer(JSON.stringify(noUpdate));

    await expect(
      newClient(server).checkForUpdate({ version: "1.4.0", licenseKey }),
    ).rejects.toMatchObject({ code: "invalidLicenseKey" });
    expect(server.requests).toHaveLength(0);
  });
});

describe("the answer of an update check", () => {
  test("a signature over another query is refused", async () => {
    const server = new TestServer(JSON.stringify(noUpdate));
    server.changeSigning = (signing) => {
      signing.target = `/v1/products/${productId}/update?version=9.9.9`;
    };

    await expect(newClient(server).checkForUpdate({ version: "1.4.0" })).rejects.toMatchObject({
      code: "invalidSignature",
    });
  });

  test("an update has every value", async () => {
    const zip = {
      id: "art0000000000001",
      filename: "BEACON-1.4.0.zip",
      filetype: "zip",
      platform: "darwin",
      arch: "universal",
      contentType: "application/zip",
      size: 53,
      sha256: "abab",
      signature: "c2lnbmF0dXJl",
      signingKeyId: "key0000000000001",
      vendorSignature: "dmVuZG9y",
      url: zipArtifact.url,
    };

    expect(await check(withUpdate)).toEqual({
      valid: true,
      reason: null,
      current: "1.1.0",
      update: {
        id: "rel0000000000001",
        version: "1.4.0",
        channel: "stable",
        name: null,
        notes: "Updates through Sparkle.",
        publishedAt: new Date("2026-09-21T23:00:00Z"),
        artifacts: [
          zip,
          {
            ...zip,
            id: "art0000000000002",
            filename: "BEACON",
            filetype: null,
            platform: "haiku",
            arch: "riscv64",
            vendorSignature: null,
          },
        ],
        artifact: zip,
      },
      signedAt: testNow,
    });
  });

  test("an unknown channel is kept, and no file can match", async () => {
    const update = { ...release, channel: "nightly", artifact: null };

    expect((await check({ ...withUpdate, update })).update).toMatchObject({
      channel: "nightly",
      artifact: null,
    });
  });

  test("a refused license is a result", async () => {
    expect(await check({ ...noUpdate, valid: false, reason: "suspended" })).toEqual({
      valid: false,
      reason: "suspended",
      current: "1.4.0",
      update: null,
      signedAt: testNow,
    });
  });

  test.each([
    ["no field", {}],
    ["an array", []],
    ["no valid", { ...noUpdate, valid: undefined }],
    ["no current", { ...noUpdate, current: undefined }],
    ["no version", { ...withUpdate, update: { ...release, version: undefined } }],
    ["no publication date", { ...withUpdate, update: { ...release, published_at: null } }],
    [
      "a file without its SHA-256",
      { ...withUpdate, update: { ...release, artifacts: [{ ...zipArtifact, sha256: undefined }] } },
    ],
    ["an empty file", { ...withUpdate, update: { ...release, artifact: {} } }],
  ])("an answer with %s cannot be read", async (_, answer) => {
    await expect(check(answer)).rejects.toMatchObject({ code: "unreadableAnswer" });
  });

  test.each([
    [
      400,
      '{"message":"The submitted details are not valid.","errors":{"channel":"The channel is not valid."}}',
      {
        code: "invalidRequest",
        message: "The request is not valid: The submitted details are not valid.",
        fields: { channel: "The channel is not valid." },
      },
    ],
    [401, '{"message":"A license key is required."}', { code: "invalidLicenseKey" }],
    [404, '{"message":"The product was not found."}', { code: "productNotFound" }],
    [429, '{"message":"There are too many requests."}', { code: "rateLimited", retryAfterMs: 12_000 }],
    [500, "<html></html>", { code: "unexpectedStatus", status: 500 }],
  ])("the status %d is an error", async (status, body, expected) => {
    const client = newClient(new TestServer(""), {
      fetch: async () => new Response(body, { status, headers: { "Retry-After": "12" } }),
    });

    await expect(client.checkForUpdate({ version: "1.1.0" })).rejects.toMatchObject(expected);
  });

  test("the application can end the request", async () => {
    const server = new TestServer(JSON.stringify(noUpdate));

    await expect(
      newClient(server).checkForUpdate({ version: "1.1.0" }, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "network" });
    expect(server.requests).toHaveLength(0);
  });
});

test("the constructor refuses a missing key and has a default address", async () => {
  const server = new TestServer(JSON.stringify(noUpdate));
  expect(() => newClient(server, { signingKeys: {} })).toThrow(
    expect.objectContaining({ code: "invalidSigningKey", keyId: testKeyId }),
  );

  await newClient(server, { baseUrl: undefined }).checkForUpdate({ version: "1.4.0" });
  expect(server.requests[0]!.url.origin).toBe("https://dist.seatify.dev");
});

describe("the verification of a downloaded file", () => {
  const server = new TestServer("");
  const olderKey = newTestKey(2);
  const olderKeyId = "olderkey00000001";
  const client = newClient(server, {
    signingKeys: {
      [testKeyId]: encodedPublicKey(server.key),
      [olderKeyId]: encodedPublicKey(olderKey),
    },
  });
  // The content is larger than one part that the SDK reads.
  const content = Buffer.alloc(3 * 2 ** 20 + 17, "Seatify");
  const changedContent = Buffer.from(content);
  changedContent[2_000_000]! ^= 1;

  const hashOf = (file: Buffer) => createHash("sha256").update(file).digest("hex");
  const signText = (text: string, key: KeyObject) =>
    sign(null, Buffer.from(text), key).toString("base64");
  const artifactOf = (file: Buffer, key: KeyObject, signingKeyId: string) =>
    ({
      sha256: hashOf(file),
      signature: signText(`artifact/${hashOf(file)}`, key),
      signingKeyId,
    }) as Artifact;
  const valid = artifactOf(content, server.key, testKeyId);

  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "seatify-"));
    return () => rmSync(folder, { recursive: true });
  });
  const verify = (artifact: Artifact, file: Buffer) => {
    const filePath = path.join(folder, "Atlas.dmg");
    writeFileSync(filePath, file);
    return client.verify(artifact, filePath);
  };

  test.each([
    ["an empty file", Buffer.alloc(0)],
    ["a small file", Buffer.from("small")],
    ["a large file", content],
  ])("%s of the release is valid", async (_, file) => {
    await verify(artifactOf(file, server.key, testKeyId), file);
    await verify(artifactOf(file, olderKey, olderKeyId), file);
  });

  test.each<[string, Artifact, Buffer]>([
    ["a changed file", valid, changedContent],
    ["a shortened file", valid, content.subarray(0, -1)],
    [
      "a changed file with its own SHA-256",
      { ...valid, sha256: hashOf(changedContent) },
      changedContent,
    ],
    ["a file with the SHA-256 of another file", { ...valid, sha256: hashOf(changedContent) }, content],
    ["a signature of another key", artifactOf(content, olderKey, testKeyId), content],
    ["a key ID without an embedded key", { ...valid, signingKeyId: "unknown" }, content],
    [
      "a signature over the upper-case hash",
      { ...valid, signature: signText(`artifact/${valid.sha256.toUpperCase()}`, server.key) },
      content,
    ],
    [
      "a signature without the prefix",
      { ...valid, signature: signText(valid.sha256, server.key) },
      content,
    ],
    ["a signature that is not Base64", { ...valid, signature: "not Base64" }, content],
    ["no signature", { ...valid, signature: "" }, content],
  ])("%s is refused", async (_, artifact, file) => {
    await expect(verify(artifact, file)).rejects.toMatchObject({ code: "invalidArtifact" });
  });

  test("a file that cannot be read keeps its error", async () => {
    await expect(client.verify(valid, path.join(folder, "missing"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
