// This example is an Electron app whose window shows the state of the license.
import { fileURLToPath } from "node:url";
import { LicenseManager } from "@seatify/electron";
import { app, BrowserWindow, session } from "electron";

const productId = "<product id>";
const publishableKey = "<publishable key>";
const signingKeyId = "<key id>";
const publicKey = "<public key in Base64>";

const manager = new LicenseManager({
  productId,
  publishableKey,
  signingKeyId,
  signingKeys: { [signingKeyId]: publicKey },
  licenseFileAlgorithm: "encrypted",
});
manager.start();

app.on("window-all-closed", () => app.quit());

app.whenReady().then(() => {
  // This app has no bundler, so it uses the finished preload script of the package.
  session.defaultSession.registerPreloadScript({
    type: "frame",
    filePath: fileURLToPath(import.meta.resolve("@seatify/electron/preload-script")),
  });

  const window = new BrowserWindow({ width: 480, height: 360 });
  window.loadFile("index.html");
});
