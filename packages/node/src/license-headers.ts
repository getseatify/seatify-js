import { SeatifyError } from "./errors.ts";
import { trimWhiteSpace } from "./trim.ts";
import type { UpdateRequest } from "./update-check.ts";

export function licenseHeaders({
  licenseKey,
  device,
}: Pick<UpdateRequest, "licenseKey" | "device">): Record<string, string> {
  const key = trimWhiteSpace(licenseKey ?? "").toUpperCase();
  if (key === "") {
    return {};
  }

  // No license key has another character. The fetch function refuses some of them in a header, and the
  // error would look like a network error.
  if (!isPrintableAscii(key)) {
    throw invalidLicenseKey();
  }

  // A header cannot carry every fingerprint that the License API accepts. The fingerprint is only for the
  // activity of the license, so it must never make an update check fail.
  const fingerprint = trimWhiteSpace(device?.fingerprint ?? "");
  const canSendFingerprint = isPrintableAscii(fingerprint) && fingerprint.length <= 1024;

  return {
    "Seatify-License-Key": key,
    ...(canSendFingerprint && { "Seatify-Device-Fingerprint": fingerprint }),
  };
}

function isPrintableAscii(text: string): boolean {
  return /^[ -~]+$/.test(text);
}

export function invalidLicenseKey(): SeatifyError {
  return new SeatifyError("invalidLicenseKey", "The license key is missing or not valid.");
}
