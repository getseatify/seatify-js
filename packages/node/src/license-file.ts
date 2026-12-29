import { createDecipheriv, createHash } from "node:crypto";
import { AnswerObject } from "./answer-object.ts";
import { type DeviceSource, readSystemDevice } from "./device.ts";
import { SeatifyError } from "./errors.ts";
import { type LicenseFileContents, readLicenseFileContents } from "./license-file-contents.ts";
import { decodeBase64, SigningKeys } from "./signing-keys.ts";
import { trimWhiteSpace } from "./trim.ts";

/**
 * The algorithm of the license files of a policy.
 *
 * The policy sets the algorithm of the license files. Use the same algorithm in the application. A file
 * that names another algorithm is not valid, because the algorithm must never come from the file.
 */
export type LicenseFileAlgorithm = "encrypted" | "plain";

const algorithmNames: Record<LicenseFileAlgorithm, string> = {
  encrypted: "aes-256-gcm+ed25519",
  plain: "base64+ed25519",
};

/** The request of {@link openLicenseFile}. */
export interface OpenLicenseFileRequest {
  /** The license file as the check-out returned it. */
  licenseFile: string;

  /**
   * The license key that the application stored. Spaces around the key and its case are ignored.
   */
  licenseKey: string;

  /** The embedded public keys. Each key ID has an Ed25519 public key in Base64. */
  signingKeys: Record<string, string>;

  /** The algorithm of the license files of the policy. */
  algorithm: LicenseFileAlgorithm;

  /**
   * The device that the application runs on. The default is the device of `readSystemDevice`. Use the
   * same device as in the options of the `LicenseClient`.
   */
  device?: DeviceSource | undefined;
}

/**
 * Verifies a license file and returns its contents. The file comes from `LicenseClient.checkOut` or from
 * the Seatify dashboard. Opening a file needs no network and no `LicenseClient`.
 *
 * The function checks the signature of the file with the embedded key that the file names. It decrypts an
 * encrypted file, and it checks that the file is for this license key. A file for one device must also be
 * for this device. The function reads the device only for such a file.
 *
 * Call `checkLicenseFile` before the application uses the contents, because an expired file also opens.
 *
 * It fails with the code `invalidLicenseFile` when a check fails, with the code `invalidSigningKey` when
 * an embedded key is not a Base64 Ed25519 public key, or with the error of the device.
 */
export async function openLicenseFile(
  request: OpenLicenseFileRequest,
): Promise<LicenseFileContents> {
  // This is an error of the application. With invalidLicenseFile, the application would delete a good
  // file.
  if (!Object.hasOwn(algorithmNames, request.algorithm)) {
    throw new TypeError(`The license file algorithm "${request.algorithm}" is not valid.`);
  }

  const signingKeys = new SigningKeys(request.signingKeys);
  const licenseKey = trimWhiteSpace(request.licenseKey).toUpperCase();

  let fingerprintHash: string | undefined;
  const readFingerprintHash = async () => {
    if (fingerprintHash === undefined) {
      const { device = readSystemDevice } = request;
      const { fingerprint } = typeof device === "function" ? await device() : device;
      fingerprintHash = sha256(trimWhiteSpace(fingerprint));
    }
    return fingerprintHash;
  };

  const envelope = readJson(decodeEnvelope(request.licenseFile), (file) => ({
    encoded: file.text("enc"),
    signature: file.text("sig"),
    algorithm: file.text("alg"),
    keyId: file.text("kid"),
  }));
  if (
    envelope.algorithm !== algorithmNames[request.algorithm] ||
    !signingKeys.verify(envelope.keyId, `license/${envelope.encoded}`, envelope.signature)
  ) {
    throw invalidLicenseFile();
  }

  let content: Buffer | undefined;
  let openedForDevice = false;
  if (request.algorithm === "encrypted") {
    // The scope of the file is inside the ciphertext, so the key of a file for the whole license is
    // tried first. AES-GCM refuses a wrong key, and the device is read only for a file for one device.
    content = decrypt(envelope.encoded, licenseKey);
    if (content === undefined) {
      content = decrypt(envelope.encoded, licenseKey + (await readFingerprintHash()));
      openedForDevice = true;
    }
  } else {
    content = decodeBase64(envelope.encoded);
  }

  const contents = readJson(content, readLicenseFileContents);
  if (contents.license.keyHash !== sha256(licenseKey)) {
    throw invalidLicenseFile();
  }

  const { scope } = contents.meta;
  if (scope === null ? openedForDevice : scope.fingerprintHash !== (await readFingerprintHash())) {
    throw invalidLicenseFile();
  }

  return contents;
}

function decodeEnvelope(licenseFile: string): Buffer | undefined {
  const lines = licenseFile.split("\n").map((line) => line.trim());

  return decodeBase64(lines.filter((line) => !line.startsWith("-----")).join(""));
}

function readJson<T>(json: Buffer | undefined, read: (file: AnswerObject) => T): T {
  if (json === undefined) {
    throw invalidLicenseFile();
  }

  try {
    return read(new AnswerObject(JSON.parse(json.toString())));
  } catch {
    throw invalidLicenseFile();
  }
}

function decrypt(encoded: string, keyMaterial: string): Buffer | undefined {
  const [ciphertext, nonce, tag, ...others] = encoded.split(".").map(decodeBase64);

  // Node.js accepts a nonce with another length.
  if (!ciphertext || nonce?.length !== 12 || tag?.length !== 16 || others.length > 0) {
    throw invalidLicenseFile();
  }

  const key = createHash("sha256").update(keyMaterial).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return undefined;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function invalidLicenseFile(): SeatifyError {
  return new SeatifyError("invalidLicenseFile", "The license file is not valid.");
}
