import {
  LicenseManager as NodeLicenseManager,
  type LicenseManagerOptions as NodeLicenseManagerOptions,
} from "@seatify/node";
import { app } from "electron";
import { electronFetch } from "./electron-fetch.ts";
import { followApplication } from "./lifecycle.ts";
import { NetworkWatcher } from "./network-watcher.ts";
import { readyStore } from "./ready-store.ts";
import { SafeStorageStore } from "./safe-storage-store.ts";
import { connectWindows } from "./window-bridge.ts";

/** The options of a {@link LicenseManager}. */
export interface LicenseManagerOptions extends NodeLicenseManagerOptions {
  /**
   * The folder of the stored license. The default is the folder `seatify` in the folder `userData` of the
   * application. The file is encrypted with `safeStorage` of Electron.
   */
  storeDir?: string | undefined;

  /** The version of the application. The default is `app.getVersion()`. */
  appVersion?: string | undefined;

  /**
   * Gives the license key and the user to the windows that use `exposeSeatify`. A script that runs in such a
   * window can then read both. The default is `false`.
   */
  showLicenseKeyInWindows?: boolean | undefined;
}

/**
 * Keeps the license of the application on this device. Create it in the main process.
 *
 * Call `start` when the application starts. The manager does the rest by itself:
 *
 * - It stores the license in a file that `safeStorage` of Electron encrypts. The state is `storageUnavailable`
 *   when the file cannot be decrypted, such as after the user reset the keychain. `activate` then replaces the
 *   file.
 * - It runs the work that is due when the device wakes up, when the user comes back to the application, and when
 *   the network comes back.
 * - It stops when the application quits. The quit waits for the last request, but for at most two seconds. Call
 *   `stop` yourself before `app.exit()`, because Electron then sends no event.
 * - It gives its state and four actions to each window whose preload script calls `exposeSeatify`.
 *
 * A call of `start` waits until Electron is ready. Do not wait for it at the top level of an ES module, because
 * Electron does not become ready before the module has finished. The other calls fail with the code `network`
 * before `app.whenReady()`, unless a `start` runs before them.
 *
 * The default `fetch` is `net.fetch` of Electron.
 */
export class LicenseManager extends NodeLicenseManager {
  constructor(options: LicenseManagerOptions) {
    const { productId, storeDir, showLicenseKeyInWindows } = options;
    const network = new NetworkWatcher();
    super({
      ...options,
      appVersion: options.appVersion ?? app.getVersion(),
      fetch: network.watch(electronFetch(options.fetch)),
      store: readyStore(options.store ?? new SafeStorageStore(storeDir, productId)),
    });

    network.connect(this);
    followApplication(this);
    connectWindows(this, productId, showLicenseKeyInWindows ?? false);
  }
}
