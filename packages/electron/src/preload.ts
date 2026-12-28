import { contextBridge, ipcRenderer } from "electron";
import {
  callChannel,
  type SeatifyWindow,
  stateChannel,
  type WindowLicenseState,
} from "./window-state.ts";

export type {
  SeatifyWindow,
  WindowError,
  WindowLicense,
  WindowLicenseState,
  WindowResult,
} from "./window-state.ts";

export interface ExposeSeatifyOptions {
  /**
   * The ID of the product. Set it only when the application has a `LicenseManager` for each of several products.
   * The default is the product of the first `LicenseManager`.
   */
  productId?: string | undefined;
}

interface Subscription {
  listener: (state: WindowLicenseState) => void;
  hasState: boolean;
}

/**
 * Gives the window the object `window.seatify`. Call it in the preload script of the window. The object has the
 * functions of {@link SeatifyWindow}, and the window needs the context isolation of Electron, which is on by
 * default.
 *
 * A sandboxed preload script cannot import a package, so a bundler must include this module in the script. Without
 * a bundler, use the file `@seatify/electron/preload-script` as the preload script.
 *
 * Every page that the window opens can use the object. Do not open a page of another website in this window.
 */
export function exposeSeatify(options?: ExposeSeatifyOptions): void {
  const id = options?.productId ?? "";
  const call = (name: keyof SeatifyWindow, request?: unknown) =>
    ipcRenderer.invoke(callChannel, id, name, request);

  const subscriptions = new Set<Subscription>();
  const show = (subscription: Subscription, state: WindowLicenseState) => {
    subscription.hasState = true;
    subscription.listener(state);
  };
  ipcRenderer.on(stateChannel, (_, sentId: string, state: WindowLicenseState) => {
    if (sentId === id) {
      for (const subscription of [...subscriptions]) {
        show(subscription, state);
      }
    }
  });

  const seatify: SeatifyWindow = {
    getState: () => call("getState"),
    subscribe: (listener) => {
      const subscription = { listener, hasState: false };
      subscriptions.add(subscription);
      void call("subscribe").then((state) => {
        // A new state can arrive before this answer, and the answer is then older.
        if (subscriptions.has(subscription) && !subscription.hasState) {
          show(subscription, state);
        }
      });

      return () => {
        subscriptions.delete(subscription);
      };
    },
    activate: (request) => call("activate", request),
    startTrial: (request) => call("startTrial", request),
    refresh: () => call("refresh"),
    release: () => call("release"),
  };
  contextBridge.exposeInMainWorld("seatify", seatify);
}
