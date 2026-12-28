# Seatify for Electron

`@seatify/electron` keeps the [Seatify](https://seatify.dev) license of an Electron app valid. It also starts trials and checks for updates. Every answer from Seatify is verified against the signing keys that the application embeds.

The package runs in the main process. It exports everything of [`@seatify/node`](https://github.com/getseatify/seatify-js/tree/main/packages/node), and it adds these parts:

- It encrypts the stored license with `safeStorage` of Electron.
- It stops the license manager when the app quits.
- It runs the work that is due when the device wakes up, when the user comes back to the app, and when the network comes back.
- It gives the state of the license to your windows.

## Requirements

- Electron 43 or later
- macOS, Windows or Linux

## Installation

```bash
npm install @seatify/electron
```

## Usage

Copy the product ID and the publishable key of your product from the Seatify dashboard. Also copy the key ID and the public key of your signing key. Embed these values in your application.

The folder [`examples/electron`](https://github.com/getseatify/seatify-js/tree/main/examples/electron) has a small app that you can run.

### The main process

Create the license manager in the main process, and start it:

```js
import { LicenseManager } from "@seatify/electron";

const manager = new LicenseManager({
  productId: "<product id>",
  publishableKey: "<publishable key>",
  signingKeyId: "<key id>",
  signingKeys: { "<key id>": "<public key in Base64>" },
  licenseFileAlgorithm: "encrypted",
});

manager.start();
```

`licenseFileAlgorithm` must be the algorithm of your policy. Use `"plain"` when the policy does not encrypt license files. Leave it out when the policy does not allow offline validation.

`start` waits until Electron is ready. Do not wait for `start` at the top level of an ES module, because Electron does not become ready before the module has finished.

The manager stops when the app quits. The quit waits for the last request, but for at most two seconds. Electron sends no event for `app.exit()`, so call `await manager.stop()` before it.

The [README of `@seatify/node`](https://github.com/getseatify/seatify-js/blob/main/packages/node/README.md) explains the states, the methods and the schedule of the manager. It also explains the device, license files and errors.

### The windows

A preload script gives a window the object `window.seatify`. An app with a bundler calls `exposeSeatify` in its preload script:

```js
import { exposeSeatify } from "@seatify/electron/preload";

exposeSeatify();
```

A sandboxed preload script cannot import a package. An app without a bundler therefore registers the finished script of the package:

```js
import { fileURLToPath } from "node:url";
import { app, session } from "electron";

app.whenReady().then(() => {
  session.defaultSession.registerPreloadScript({
    type: "frame",
    filePath: fileURLToPath(import.meta.resolve("@seatify/electron/preload-script")),
  });
});
```

The page can then follow the state and activate a license:

```js
window.seatify.subscribe((state) => {
  if (state.grantsAccess) {
    showApplication(state.license.entitlements);
  } else {
    askForLicenseKey(state.type);
  }
});

const { error } = await window.seatify.activate({ licenseKey });
if (error) {
  showMessage(error.reason ?? error.code);
}
```

| Function | Purpose |
| --- | --- |
| `getState` | Returns the current state. |
| `subscribe` | Calls a function with the current state and with each new state. |
| `activate` | Activates a license key. |
| `startTrial` | Starts the trial of the product. |
| `refresh` | Validates the stored license. |
| `release` | Frees the device slot and removes the stored license. |

A window does not get the license key and the user. Set `showLicenseKeyInWindows` to `true` in the options of the manager to change this.

Every page that the window opens can use the object. Do not open a page of another website in this window.

In TypeScript, declare the object once:

```ts
import type { SeatifyWindow } from "@seatify/electron/preload";

declare global {
  interface Window {
    seatify: SeatifyWindow;
  }
}
```

### The stored license

The manager stores the license in the folder `seatify` in the folder `userData` of the app. `safeStorage` encrypts the file with a key that the system keeps for your app. On Linux without a secret store, Electron uses a fixed password, and only the permissions of the file protect the license.

The state is `storageUnavailable` when the file cannot be decrypted, such as after the user reset the keychain. `activate` then replaces the file.

### Updates with electron-updater

`electron-updater` can download and install the releases of your product. Give it the headers of the license before each check:

```js
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;

autoUpdater.requestHeaders = await manager.updateHeaders();
await autoUpdater.checkForUpdatesAndNotify();
```

The headers have the license key and the fingerprint of the device. Read them again before each check, because the license can change. The guide [Update an Electron application](https://seatify.dev/docs/guides/updaters/electron-updates/) explains the feed address and the release files.

## Documentation

The [Seatify documentation](https://seatify.dev/docs/) has the guides and the API reference.

## License

The package is available under the [MIT license](https://github.com/getseatify/seatify-js/blob/main/LICENSE).
