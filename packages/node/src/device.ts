import { createHash } from "node:crypto";
import { SeatifyError } from "./errors.ts";
import { currentSystem } from "./system.ts";

const maxHostnameLength = 191;

/** A device that the License API binds to a license. */
export interface Device {
  /**
   * The value that identifies the device. The License API compares the fingerprint as an exact
   * string, and a different fingerprint is a different device. Use the same value every time. Spaces
   * and line feeds around the fingerprint are ignored. The License API accepts up to 1024 characters.
   */
  fingerprint: string;

  /**
   * The name of the device. The dashboard shows the device by this name. The License API accepts up to
   * 191 characters.
   */
  hostname?: string | undefined;
}

/**
 * A device, or a function that returns the device that the application runs on.
 *
 * The function must return the same fingerprint every time, because a new fingerprint takes another
 * device slot of the license. The client calls the function for each request. The caller of the client
 * method gets an error of the function without a change.
 */
export type DeviceSource = Device | (() => Device | Promise<Device>);

export interface SystemDeviceOptions {
  /**
   * Adds the name of the device as the hostname. The name often contains the name of a person, such as
   * "Anna's MacBook Pro". The default is `false`.
   */
  includeHostname?: boolean | undefined;
}

let hardwareId: Promise<string> | undefined;

/**
 * Reads the device that the application runs on. A client uses this function when the application sets
 * no device.
 *
 * The fingerprint is the SHA-256 of the hardware ID in lower-case hex. The hardware ID never leaves the
 * device. Every application that uses a Seatify SDK on one device sends the same fingerprint, so the
 * device is the same for all products of a vendor.
 *
 * - On macOS, the hardware ID is the hardware UUID of the Mac.
 * - On Windows, it is the `MachineGuid` of the registry.
 * - On Linux, it is the content of `/etc/machine-id`.
 *
 * It fails with the code `fingerprintUnavailable` when the hardware ID cannot be read. A container
 * often has no machine ID, or all containers of one image have the same one. Set your own `device` for
 * an application that runs in a container.
 */
export async function readSystemDevice(options?: SystemDeviceOptions): Promise<Device> {
  const system = currentSystem();

  // Each read can start a program, and a client needs the ID for every heartbeat.
  hardwareId ??= system.readHardwareId();

  let fingerprint: string;
  try {
    fingerprint = hardwareFingerprint(await hardwareId);
  } catch (error) {
    hardwareId = undefined;
    throw error instanceof SeatifyError ? error : fingerprintUnavailable(error);
  }

  if (options?.includeHostname) {
    const hostname = trimHostname(await system.readHostname().catch(() => ""));
    if (hostname !== "") {
      return { fingerprint, hostname };
    }
  }

  return { fingerprint };
}

export async function readDevice(
  options: SystemDeviceOptions & { device?: DeviceSource | undefined },
): Promise<Device> {
  const { device } = options;
  if (device === undefined) {
    return readSystemDevice(options);
  }
  return typeof device === "function" ? device() : device;
}

export function hardwareFingerprint(hardwareId: string): string {
  const id = hardwareId.replace(/\n$/, "");
  if (id === "") {
    throw fingerprintUnavailable(new Error("The hardware ID is empty."));
  }

  // A Linux image has this text until its first start. All devices with the text would share one
  // fingerprint.
  if (id === "uninitialized") {
    throw fingerprintUnavailable(new Error("The machine ID is not initialized."));
  }

  return createHash("sha256").update(id).digest("hex");
}

// The License API refuses a longer hostname, and a long name must not make a claim fail. It counts
// characters, and the length of a string in JavaScript counts an emoji twice.
export function trimHostname(hostname: string): string {
  return [...hostname.trim()].slice(0, maxHostnameLength).join("");
}

function fingerprintUnavailable(cause: unknown): SeatifyError {
  return new SeatifyError(
    "fingerprintUnavailable",
    "The fingerprint of this device cannot be read.",
    { cause },
  );
}
