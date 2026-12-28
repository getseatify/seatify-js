import { readFile } from "node:fs/promises";
import os from "node:os";
import type { System } from "./system.ts";

export const systemLinux: System = {
  platform: "linux",

  readHardwareId: () => readFile("/etc/machine-id", "utf8"),

  readHostname: async () => os.hostname(),

  async readPlatformVersion() {
    const osRelease = await readFile("/etc/os-release", "utf8").catch(() =>
      readFile("/usr/lib/os-release", "utf8"),
    );

    return linuxVersion(osRelease);
  },

  readArchitecture: async () => linuxArchitecture(os.machine()),

  // An ARM board, such as a Raspberry Pi, has a device tree and no DMI table. The text in the device
  // tree ends with a null byte.
  async readModel() {
    const model = await readFile("/sys/class/dmi/id/product_name", "utf8").catch(() =>
      readFile("/proc/device-tree/model", "utf8"),
    );

    return model.replaceAll("\0", "");
  },

  readLocale: async () => linuxLocale(process.env),
};

// The kernel reports the processor, also to a 32-bit program. A 32-bit program can see an ARM
// processor with 64 bits as armv8l.
export function linuxArchitecture(machine: string): string {
  switch (machine) {
    case "x86_64":
      return "amd64";
    case "aarch64":
    case "armv8l":
      return "arm64";
    case "i386":
    case "i486":
    case "i586":
    case "i686":
      return "x86";
    default:
      return machine.startsWith("arm") ? "arm" : "";
  }
}

export function linuxVersion(osRelease: string): string {
  const id = /^ID=["']?([^"'\r\n]*)/m.exec(osRelease)?.[1] ?? "";
  const versionId = /^VERSION_ID=["']?([^"'\r\n]*)/m.exec(osRelease)?.[1] ?? "";

  return id === "" ? "" : `${id} ${versionId}`.trim();
}

// The variables are in the order in which a Linux program reads them. The language comes from the
// first variable that is set.
export function linuxLocale(environment: NodeJS.ProcessEnv): string {
  const value = environment["LC_ALL"] || environment["LC_MESSAGES"] || environment["LANG"] || "";
  const language = value.replace(/[.@].*$/, "");

  return language === "C" || language === "POSIX" ? "" : language.replaceAll("_", "-");
}
