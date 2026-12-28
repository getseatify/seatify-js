import { runCommand } from "./run-command.ts";
import type { System } from "./system.ts";

const sysctl = "/usr/sbin/sysctl";

export const systemDarwin: System = {
  platform: "darwin",

  async readHardwareId() {
    const registry = await runCommand("/usr/sbin/ioreg", [
      "-rd1",
      "-c",
      "IOPlatformExpertDevice",
    ]);

    return /"IOPlatformUUID" = "([^"]+)"/.exec(registry)?.[1] ?? "";
  },

  readHostname: () => runCommand("/usr/sbin/scutil", ["--get", "ComputerName"]),

  readPlatformVersion: () => runCommand(sysctl, ["-n", "kern.osproductversion"]),

  // An Intel build under Rosetta must send the architecture of the Mac. Otherwise, an Intel build
  // and an Apple silicon build on one Mac would keep changing the stored value.
  async readArchitecture() {
    const isArm = await runCommand(sysctl, ["-in", "hw.optional.arm64"]);

    return isArm.trim() === "1" ? "arm64" : "amd64";
  },

  readModel: () => runCommand(sysctl, ["-n", "hw.model"]),

  async readLocale() {
    return darwinLocale(
      await runCommand("/usr/bin/defaults", ["read", "-g", "AppleLanguages"]),
    );
  },
};

// The input has one language in each line and the preferred language first.
export function darwinLocale(appleLanguages: string): string {
  return /[^\s(),"]+/.exec(appleLanguages)?.[0] ?? "";
}
