// This example is a command-line tool that keeps its license with the license manager.
import { LicenseManager, LicenseRefusedError, SeatifyError } from "@seatify/node";

const productId = "<product id>";
const publishableKey = "<publishable key>";
const signingKeyId = "<key id>";
const publicKey = "<public key in Base64>";
const appVersion = "1.0.0";

const [command, licenseKey] = process.argv.slice(2);

const manager = new LicenseManager({
  productId,
  publishableKey,
  signingKeyId,
  signingKeys: { [signingKeyId]: publicKey },
  licenseFileAlgorithm: "encrypted",
  appVersion,
});

await manager.start();
try {
  await run();
} catch (error) {
  console.error(explain(error));
  process.exitCode = 1;
} finally {
  await manager.stop();
}

async function run() {
  if (command === "activate" && licenseKey) {
    await manager.activate({ licenseKey });
  } else if (command === "trial") {
    await manager.startTrial();
  } else if (command === "release") {
    await manager.release();
  } else if (command !== "status") {
    throw new Error("Use one of these commands: status, activate <license key>, trial, release.");
  }
  showState();
}

function showState() {
  const { state } = manager;
  switch (state.type) {
    case "licensed":
      console.log("The license is active.");
      break;
    case "trial":
      console.log(`The trial ends on ${state.license.expiresAt?.toLocaleString()}.`);
      break;
    case "trialEnded":
      console.log("The trial has ended.");
      break;
    case "refused":
      console.log(`The license cannot be used: ${state.reason}`);
      break;
    case "unverified":
      console.log("Connect to the internet to check the license.");
      break;
    case "storageUnavailable":
      console.log(`The stored license cannot be read: ${state.error.message}`);
      break;
    default:
      console.log("This device has no license.");
  }

  if (state.grantsAccess) {
    for (const { name } of state.license.entitlements) {
      console.log(`The license includes ${name}.`);
    }
  }
}

/** @param {unknown} error */
function explain(error) {
  if (error instanceof LicenseRefusedError) {
    switch (error.reason) {
      case "license_not_found":
        return "No license has this key.";
      case "device_limit_reached":
        return "The license is already in use on the maximum number of devices.";
    }
  }
  if (error instanceof SeatifyError && error.code === "network") {
    return "Seatify cannot be reached. Check the internet connection.";
  }
  return error instanceof Error ? error.message : String(error);
}
