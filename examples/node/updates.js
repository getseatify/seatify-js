// This example checks for an update, downloads the file and verifies it.
//
// Set the environment variable LICENSE_KEY for a licensed product. An open product needs no license key.
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { DistributionClient } from "@seatify/node";

const productId = "<product id>";
const signingKeyId = "<key id>";
const publicKey = "<public key in Base64>";
const appVersion = "1.0.0";

const licenseKey = process.env["LICENSE_KEY"];

const distribution = new DistributionClient({
  productId,
  signingKeyId,
  signingKeys: { [signingKeyId]: publicKey },
});

const { valid, reason, update } = await distribution.checkForUpdate({
  version: appVersion,
  licenseKey,
});
if (!valid) {
  console.log(`The license cannot be used: ${reason}`);
} else if (!update) {
  console.log("This is the newest version.");
} else if (!update.artifact) {
  console.log(`Version ${update.version} has no single file for this device.`);
} else {
  console.log(`Version ${update.version} is available.`);

  const file = await download(update.artifact);
  try {
    await distribution.verify(update.artifact, file);
  } catch (error) {
    await rm(file);
    throw error;
  }
  console.log(`The file is verified and can be installed: ${file}`);
}

/** @param {import("@seatify/node").Artifact} artifact */
async function download(artifact) {
  const response = await fetch(artifact.url, {
    headers: licenseKey ? { "Seatify-License-Key": licenseKey } : {},
  });
  if (!response.ok || !response.body) {
    throw new Error(`The download answered with the status ${response.status}.`);
  }

  const folder = await mkdtemp(path.join(tmpdir(), "update-"));
  const file = path.join(folder, path.basename(artifact.filename));
  await pipeline(response.body, createWriteStream(file));

  return file;
}
