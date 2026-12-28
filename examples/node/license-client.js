// This example checks a license without the license manager. It keeps a license file for the time without a
// network.
import { readFile, writeFile } from "node:fs/promises";
import { checkLicenseFile, LicenseClient, openLicenseFile, SeatifyError } from "@seatify/node";

const publishableKey = "<publishable key>";
const signingKeyId = "<key id>";
const publicKey = "<public key in Base64>";
const signingKeys = { [signingKeyId]: publicKey };
const storedFile = "license.json";

const licenseKey = process.argv[2];
if (!licenseKey) {
  console.error("Pass a license key.");
  process.exit(1);
}

const client = new LicenseClient({ publishableKey, signingKeyId, signingKeys });

try {
  await checkOnline(licenseKey);
} catch (error) {
  if (!(error instanceof SeatifyError && error.code === "network")) {
    throw error;
  }
  await checkOffline(licenseKey);
}

/** @param {string} licenseKey */
async function checkOnline(licenseKey) {
  const check = await client.claim({ licenseKey });
  if (!check.valid) {
    console.log(`The license cannot be used: ${check.reason}`);
    return;
  }
  console.log("Seatify confirmed the license.");

  const checkOut = await client.checkOut({ licenseKey });
  if (checkOut.valid) {
    await store(checkOut.licenseFile, checkOut.signedAt);
  }
}

/** @param {string} licenseKey */
async function checkOffline(licenseKey) {
  const { licenseFile, latestSeenAt } = JSON.parse(await readFile(storedFile, "utf8"));
  const contents = await openLicenseFile({
    licenseFile,
    licenseKey,
    signingKeys,
    algorithm: "encrypted",
  });

  const check = checkLicenseFile(contents, { latestSeenAt: new Date(latestSeenAt) });
  await store(licenseFile, check.latestSeenAt);
  console.log(
    check.valid ? "The license file confirmed the license." : "The license has expired.",
  );
}

/**
 * @param {string | null} licenseFile
 * @param {Date} latestSeenAt
 */
async function store(licenseFile, latestSeenAt) {
  await writeFile(storedFile, JSON.stringify({ licenseFile, latestSeenAt }), { mode: 0o600 });
}
