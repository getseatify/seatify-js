import { type LicenseClientOptions, LicenseClient as NodeLicenseClient } from "@seatify/node";
import { app } from "electron";
import { electronFetch } from "./electron-fetch.ts";

/**
 * Sends requests to the License API from the main process. It verifies the signature of every answer
 * before it reads the answer.
 *
 * The default `fetch` is `net.fetch` of Electron, which works only after `app.whenReady()`. An
 * earlier request fails with the code `network`. The default `appVersion` is `app.getVersion()`.
 */
export class LicenseClient extends NodeLicenseClient {
  constructor(options: LicenseClientOptions) {
    super({
      ...options,
      appVersion: options.appVersion ?? app.getVersion(),
      fetch: electronFetch(options.fetch),
    });
  }
}
