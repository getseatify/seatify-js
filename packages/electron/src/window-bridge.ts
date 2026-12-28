import {
  LicenseRefusedError,
  type LicenseManager,
  type LicenseState,
  RateLimitedError,
  SeatifyError,
} from "@seatify/node";
import { ipcMain, type WebContents } from "electron";
import {
  callChannel,
  type SeatifyWindow,
  stateChannel,
  type WindowError,
  type WindowLicenseState,
  type WindowResult,
} from "./window-state.ts";

interface ConnectedManager {
  manager: LicenseManager;
  showsLicenseKey: boolean;
  unsubscribe: () => void;
}

const connected = new Map<string, ConnectedManager>();

// Each window has the product IDs of its preload script. An empty ID means the default product.
const windows = new Map<WebContents, Set<string>>();
let defaultProductId: string | undefined;

type Action = Exclude<keyof SeatifyWindow, "getState" | "subscribe">;

// A window can send any value, so each call takes only the fields that it needs. The signal of a call cannot
// come from a window.
const actions: Record<Action, (manager: LicenseManager, request: any) => Promise<void>> = {
  activate: (manager, request) => {
    if (typeof request?.licenseKey !== "string") {
      throw new TypeError("The license key is missing.");
    }
    return manager.activate({ licenseKey: request.licenseKey, user: request.user });
  },
  startTrial: (manager, request) => manager.startTrial({ user: request?.user }),
  refresh: (manager) => manager.refresh(),
  release: (manager) => manager.release(),
};

// A window can ask before the application creates its manager. A utility process has no ipcMain.
ipcMain?.handle(callChannel, (event, id: string, name: string, request: unknown) =>
  name === "subscribe" || name === "getState"
    ? readState(event.sender, id, name === "subscribe")
    : runAction(id, name, request),
);

export function connectWindows(
  manager: LicenseManager,
  productId: string,
  showsLicenseKey: boolean,
): void {
  defaultProductId ??= productId;

  connected.get(productId)?.unsubscribe();
  const entry: ConnectedManager = { manager, showsLicenseKey, unsubscribe: () => {} };
  connected.set(productId, entry);
  entry.unsubscribe = manager.subscribe((state) => sendState(productId, entry, state));
}

function connectedManager(id: string): ConnectedManager | undefined {
  return connected.get(id || (defaultProductId ?? ""));
}

function readState(window: WebContents, id: string, subscribes: boolean): WindowLicenseState {
  if (subscribes) {
    let ids = windows.get(window);
    if (!ids) {
      ids = new Set();
      windows.set(window, ids);
      window.once("destroyed", () => windows.delete(window));
    }
    ids.add(id);
  }

  const entry = connectedManager(id);
  return entry
    ? windowState(entry.manager.state, entry.showsLicenseKey)
    : { type: "loading", grantsAccess: false };
}

async function runAction(id: string, name: string, request: unknown): Promise<WindowResult> {
  try {
    const entry = connectedManager(id);
    if (!entry) {
      throw new Error("The main process has no license manager for this window.");
    }
    if (!Object.hasOwn(actions, name)) {
      throw new Error(`The action "${name}" does not exist.`);
    }
    await actions[name as Action](entry.manager, request);

    return { error: null };
  } catch (error) {
    return { error: windowError(error) };
  }
}

function sendState(productId: string, entry: ConnectedManager, state: LicenseState): void {
  for (const [window, ids] of windows) {
    for (const id of ids) {
      if ((id || defaultProductId) === productId && !window.isDestroyed()) {
        window.send(stateChannel, id, windowState(state, entry.showsLicenseKey));
      }
    }
  }
}

function windowState(state: LicenseState, showsLicenseKey: boolean): WindowLicenseState {
  if ("error" in state) {
    return { ...state, error: windowError(state.error) };
  }
  if (!("license" in state) || !state.license || showsLicenseKey) {
    return state;
  }

  const { licenseKey, user, ...license } = state.license;
  return { ...state, license };
}

function windowError(error: unknown): WindowError {
  return {
    code: error instanceof SeatifyError ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof LicenseRefusedError && { reason: error.reason }),
    ...(error instanceof RateLimitedError && { retryAfterMs: error.retryAfterMs }),
  };
}
