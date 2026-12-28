import { createHash } from "node:crypto";
import { ClockMismatchError, SeatifyError } from "./errors.ts";
import type { SigningKeys } from "./signing-keys.ts";

const signedHeaders = "(request-target) host date digest seatify-nonce";

export interface SentRequest {
  method: string;
  url: URL;
  nonce: string;
}

export class ResponseVerifier {
  readonly #signingKeys: SigningKeys;
  readonly #maxClockSkewMs: number;

  constructor(signingKeys: SigningKeys, maxClockSkewMs: number) {
    this.#signingKeys = signingKeys;
    this.#maxClockSkewMs = maxClockSkewMs;
  }

  // The signing string is built from the request that was sent and from the received bytes. Only the
  // date is taken from the answer.
  verify(request: SentRequest, headers: Headers, body: Uint8Array): Date {
    const digest = `sha-256=${createHash("sha256").update(body).digest("base64")}`;
    const parameters = parseSignatureParameters(headers.get("Seatify-Signature") ?? "");
    const date = headers.get("Date") ?? "";
    const signedAt = new Date(date);

    if (
      headers.get("Digest") !== digest ||
      parameters?.get("algorithm") !== "ed25519" ||
      parameters.get("headers") !== signedHeaders ||
      signedAt.toUTCString() !== date
    ) {
      throw invalidSignature();
    }

    const signingString = [
      `(request-target): ${request.method.toLowerCase()} ${request.url.pathname}${request.url.search}`,
      `host: ${request.url.host}`,
      `date: ${date}`,
      `digest: ${digest}`,
      `seatify-nonce: ${request.nonce}`,
    ].join("\n");

    const keyId = parameters.get("keyid") ?? "";
    const signature = parameters.get("signature") ?? "";
    if (!this.#signingKeys.verify(keyId, signingString, signature)) {
      throw invalidSignature();
    }

    if (
      this.#maxClockSkewMs > 0 &&
      Math.abs(signedAt.getTime() - Date.now()) > this.#maxClockSkewMs
    ) {
      throw new ClockMismatchError(signedAt);
    }

    return signedAt;
  }
}

function invalidSignature(): SeatifyError {
  return new SeatifyError("invalidSignature", "The answer has no valid signature.");
}

function parseSignatureParameters(header: string): Map<string, string> | undefined {
  const parameters = new Map<string, string>();
  for (const parameter of header.split(",")) {
    const match = /^([^=]+)="(.*)"$/.exec(parameter.trim());
    if (match === null) {
      return undefined;
    }
    parameters.set(match[1]!, match[2]!);
  }
  return parameters;
}
