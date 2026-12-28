// This example runs for a long time and follows each change of its license.
//
// Set the environment variable LICENSE_KEY for the first start.
import { once } from "node:events";
import { createServer } from "node:http";
import { LicenseManager } from "@seatify/node";

const productId = "<product id>";
const publishableKey = "<publishable key>";
const signingKeyId = "<key id>";
const publicKey = "<public key in Base64>";
const appVersion = "1.0.0";

const manager = new LicenseManager({
  productId,
  publishableKey,
  signingKeyId,
  signingKeys: { [signingKeyId]: publicKey },
  licenseFileAlgorithm: "encrypted",
  appVersion,
  // A service often has no user folder. Set the environment variable to a folder that the service can write.
  storeDir: process.env["STATE_DIRECTORY"],
});

await manager.start();

const licenseKey = process.env["LICENSE_KEY"];
if (manager.state.type === "unlicensed" && licenseKey) {
  try {
    await manager.activate({ licenseKey });
  } catch (error) {
    console.error("The license cannot be activated.", error);
  }
}

manager.subscribe((state) => console.log(`The state of the license is ${state.type}.`));

const server = createServer((_, response) => {
  if (manager.state.grantsAccess) {
    response.end("The service is licensed.\n");
  } else {
    response.writeHead(503).end("The service has no valid license.\n");
  }
});
server.listen(8080);
console.log("The service runs on http://localhost:8080.");

await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
server.close();
server.closeAllConnections();
await manager.stop();
