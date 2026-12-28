import os from "node:os";
import path from "node:path";
import { runCommand } from "./run-command.ts";
import type { System } from "./system.ts";

export const systemWindows: System = {
  platform: "windows",

  readHardwareId: () =>
    readRegistryValue("HKLM\\SOFTWARE\\Microsoft\\Cryptography", "MachineGuid").catch(
      readMachineGuidWithPowerShell,
    ),

  readHostname: async () => os.hostname(),

  readPlatformVersion: async () => os.release(),

  // Windows tells an x64 build on an ARM device that the processor is x64. The registry has the
  // architecture of the device.
  async readArchitecture() {
    const architecture = await readRegistryValue(
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
      "PROCESSOR_ARCHITECTURE",
    );

    return architecture.toLowerCase();
  },

  readModel: () =>
    readRegistryValue("HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS", "SystemProductName"),

  // The first value is missing until the user changes the display language.
  async readLocale() {
    const languages = await readRegistryValue(
      "HKCU\\Control Panel\\Desktop",
      "PreferredUILanguages",
    ).catch(() =>
      readRegistryValue(
        "HKCU\\Control Panel\\Desktop\\MuiCached",
        "MachinePreferredUILanguages",
      ),
    );

    return languages.split("\\0")[0]!;
  },
};

async function readRegistryValue(key: string, name: string): Promise<string> {
  const reg = systemProgram("System32", "reg.exe");

  // The registry view of a 32-bit program on 64-bit Windows has no MachineGuid.
  return registryValue(await runCommand(reg, ["query", key, "/v", name, "/reg:64"]), name);
}

// A group policy can forbid the registry tools, and reg.exe then fails. PowerShell ignores this policy, but it
// starts slowly. The command uses no method, because a company can also forbid methods in PowerShell.
export async function readMachineGuidWithPowerShell(): Promise<string> {
  // Windows gives a 32-bit program the 32-bit PowerShell in System32, which has no MachineGuid.
  const folder = process.arch === "ia32" && process.env["PROCESSOR_ARCHITEW6432"] ? "Sysnative" : "System32";
  const powershell = systemProgram(folder, "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = "(Get-ItemProperty HKLM:\\SOFTWARE\\Microsoft\\Cryptography).MachineGuid";
  const output = await runCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", command],
    20_000,
  );

  return output.trim();
}

function systemProgram(...names: string[]): string {
  return path.win32.join(process.env["SystemRoot"] ?? "C:\\Windows", ...names);
}

export function registryValue(output: string, name: string): string {
  return new RegExp(`^ {4}${name} {4}REG_\\w+ {4}([^\\r\\n]*)`, "m").exec(output)?.[1] ?? "";
}
