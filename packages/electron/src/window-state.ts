import type { LicenseReason, LicenseState, LicenseUser, ManagedLicense } from "@seatify/node";

// A preload script imports this file, so it must import only types.

export const callChannel = "seatify:call";
export const stateChannel = "seatify:state";

/** An error of the license manager in a window. Electron cannot copy the error itself. */
export interface WindowError {
  /**
   * The code of the `SeatifyError`, such as `licenseRefused` or `network`. It is `null` for another error, such
   * as an error of your own `device` function.
   */
  code: string | null;

  /** The message is written for developers. Show the users your own message for each code. */
  message: string;

  /** The reason of the refusal. Only an error with the code `licenseRefused` has it. */
  reason?: LicenseReason;

  /** The time to wait in milliseconds. Only an error with the code `rateLimited` has it. */
  retryAfterMs?: number;
}

/**
 * The license in a window. It has the license key and the user only when the application sets
 * `showLicenseKeyInWindows` in the main process.
 */
export type WindowLicense = Omit<ManagedLicense, "licenseKey" | "user"> &
  Partial<Pick<ManagedLicense, "licenseKey" | "user">>;

type InWindow<State> = {
  [Field in keyof State]: Field extends "license"
    ? WindowLicense | Extract<State[Field], null>
    : Field extends "error"
      ? WindowError
      : State[Field];
};

/** The state of the license manager in a window. See `LicenseState` for each type. */
export type WindowLicenseState = LicenseState extends infer State
  ? State extends LicenseState
    ? InWindow<State>
    : never
  : never;

/** The result of an action. The `error` is `null` when the action succeeded. */
export interface WindowResult {
  error: WindowError | null;
}

/** The functions of `window.seatify`. Each one runs in the license manager of the main process. */
export interface SeatifyWindow {
  getState(): Promise<WindowLicenseState>;

  /**
   * Calls the listener soon with the current state, and then with each new state. The returned function ends the
   * subscription.
   */
  subscribe(listener: (state: WindowLicenseState) => void): () => void;

  /** Activates a license key. A refused license gives an error with the code `licenseRefused`. */
  activate(request: {
    licenseKey: string;
    user?: LicenseUser | null | undefined;
  }): Promise<WindowResult>;

  /**
   * Starts the trial of the product on this device. After an error with the code `network`, the manager tries
   * the start again in the background.
   */
  startTrial(request?: { user?: LicenseUser | null | undefined }): Promise<WindowResult>;

  /** Validates the stored license. A refusal is not an error, because the state has the reason. */
  refresh(): Promise<WindowResult>;

  /** Frees the device slot and removes the stored license. */
  release(): Promise<WindowResult>;
}
