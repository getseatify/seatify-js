import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { InvalidSigningKeyError } from "./errors.ts";

export class SigningKeys {
  readonly #publicKeys = new Map<string, KeyObject>();

  constructor(signingKeys: Record<string, string>) {
    for (const [keyId, encodedKey] of Object.entries(signingKeys)) {
      const publicKey = decodeBase64(encodedKey);
      if (publicKey?.length !== 32) {
        throw new InvalidSigningKeyError(keyId);
      }
      this.#publicKeys.set(
        keyId,
        createPublicKey({
          key: { kty: "OKP", crv: "Ed25519", x: publicKey.toString("base64url") },
          format: "jwk",
        }),
      );
    }
  }

  verify(keyId: string, message: string, encodedSignature: string): boolean {
    const publicKey = this.#publicKeys.get(keyId);
    const signature = decodeBase64(encodedSignature);

    return (
      publicKey !== undefined &&
      signature !== undefined &&
      verify(null, Buffer.from(message), publicKey, signature)
    );
  }
}

// Buffer.from skips every character that is not Base64, so a damaged value would still decode.
export function decodeBase64(encoded: string): Buffer | undefined {
  const decoded = Buffer.from(encoded, "base64");
  return decoded.toString("base64") === encoded ? decoded : undefined;
}
