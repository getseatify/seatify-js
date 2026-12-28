import type { FetchFunction } from "@seatify/node";
import { net } from "electron";
import packageJson from "../package.json" with { type: "json" };

// The fetch of Node.js does not use the proxy settings of the system, and net.fetch does.
export function electronFetch(customFetch: FetchFunction | undefined): FetchFunction {
  const send = customFetch ?? ((url, init) => net.fetch(url, init));

  return (url, init) =>
    send(url, {
      ...init,
      headers: { ...init.headers, "User-Agent": `seatify-electron/${packageJson.version}` },
    });
}
