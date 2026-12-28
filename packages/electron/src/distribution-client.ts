import {
  type DistributionClientOptions,
  DistributionClient as NodeDistributionClient,
} from "@seatify/node";
import { electronFetch } from "./electron-fetch.ts";

/**
 * Sends requests to the Distribution API from the main process. It verifies the signature of every answer
 * before it reads the answer.
 *
 * The default `fetch` is `net.fetch` of Electron, which works only after `app.whenReady()`. An earlier
 * request fails with the code `network`.
 */
export class DistributionClient extends NodeDistributionClient {
  constructor(options: DistributionClientOptions) {
    super({ ...options, fetch: electronFetch(options.fetch) });
  }
}
