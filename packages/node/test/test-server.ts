import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign } from "node:crypto";
import type { Device, FetchInit, LicenseClientOptions } from "@seatify/node";

export const testKeyId = "testkey000000001";
export const testNow: Date = new Date(1_800_000_000_000);
export const testDevice: Device = { fingerprint: "test-fingerprint", hostname: "test-mac" };
export const pingBody =
  '{"message":"pong","api":"license","product":{"id":"y7gpv08uebd0aqsn","name":"Atlas Server","code":"ATLAS"}}';

const signedHeaders = "(request-target) host date digest seatify-nonce";

export interface Signing {
  key: KeyObject;
  keyId: string;
  algorithm: string;
  headers: string;
  method: string;
  target: string;
  host: string;
  date: Date;
  nonce: string;
  body: string;
}

export interface SignedAnswer {
  headers: Headers;
  body: string;
}

export interface TestRequest {
  method: string;
  url: URL;
  headers: Headers;
  init: FetchInit;
}

// The server signs answers the way the API does, so a test can change one part of a signed answer.
export class TestServer {
  readonly key: KeyObject = newTestKey(1);
  readonly requests: TestRequest[] = [];
  changeSigning: (signing: Signing) => void = () => {};
  changeAnswer: (answer: SignedAnswer) => void = () => {};
  body: string;

  constructor(body: string) {
    this.body = body;
  }

  options(): LicenseClientOptions {
    return {
      publishableKey: "sfy_pk_test",
      signingKeyId: testKeyId,
      signingKeys: { [testKeyId]: encodedPublicKey(this.key) },
      baseUrl: "https://license.seatify.test",
      maxClockSkewMs: 300_000,
      device: testDevice,
      omitPlatform: true,
      fetch: async (url, init) => this.#answer(new URL(url), init),
    };
  }

  #answer(url: URL, init: FetchInit): Response {
    const request = { method: init.method, url, headers: new Headers(init.headers), init };
    this.requests.push(request);

    const signing: Signing = {
      key: this.key,
      keyId: testKeyId,
      algorithm: "ed25519",
      headers: signedHeaders,
      method: request.method,
      target: url.pathname + url.search,
      host: url.host,
      date: testNow,
      nonce: request.headers.get("Seatify-Nonce") ?? "",
      body: this.body,
    };
    this.changeSigning(signing);

    const answer = signAnswer(signing);
    this.changeAnswer(answer);

    return new Response(answer.body, { headers: answer.headers });
  }
}

export function newTestKey(seed: number): KeyObject {
  return createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.alloc(32, seed),
    ]),
    format: "der",
    type: "pkcs8",
  });
}

export function encodedPublicKey(key: KeyObject): string {
  const { x } = createPublicKey(key).export({ format: "jwk" });
  return Buffer.from(x!, "base64url").toString("base64");
}

function signAnswer(signing: Signing): SignedAnswer {
  const digest = `sha-256=${createHash("sha256").update(signing.body).digest("base64")}`;
  const date = signing.date.toUTCString();
  const signingString = [
    `(request-target): ${signing.method.toLowerCase()} ${signing.target}`,
    `host: ${signing.host}`,
    `date: ${date}`,
    `digest: ${digest}`,
    `seatify-nonce: ${signing.nonce}`,
  ].join("\n");
  const signature = sign(null, Buffer.from(signingString), signing.key).toString("base64");

  return {
    headers: new Headers({
      Date: date,
      Digest: digest,
      "Seatify-Nonce": signing.nonce,
      "Seatify-Signature": `keyid="${signing.keyId}", algorithm="${signing.algorithm}", signature="${signature}", headers="${signing.headers}"`,
    }),
    body: signing.body,
  };
}
