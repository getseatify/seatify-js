import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { currentSystem } from "../src/system.ts";
import { darwinLocale } from "../src/system-darwin.ts";
import { linuxArchitecture, linuxLocale, linuxVersion } from "../src/system-linux.ts";
import { readMachineGuidWithPowerShell, registryValue } from "../src/system-windows.ts";

const run = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: "utf8" }).trim();

const runnerArchitecture = process.env["RUNNER_ARCH"];

test.runIf(runnerArchitecture)("the architecture is the one of the GitHub runner", async () => {
  const architectures: Record<string, string> = { X64: "amd64", ARM64: "arm64" };

  expect((await currentSystem().readArchitecture()).trim()).toBe(architectures[runnerArchitecture!]);
});

describe.runIf(process.platform === "darwin")("this Mac", () => {
  // The result is compared as a boolean, because a failed test would print the hardware UUID.
  test("the hardware ID is the hardware UUID of the system profile", async () => {
    const profile = run("/usr/sbin/system_profiler", "SPHardwareDataType");
    const uuid = /Hardware UUID: (\S+)/.exec(profile)?.[1];

    expect((await currentSystem().readHardwareId()) === uuid).toBe(true);
  }, 30_000);

  test("the details are the ones of the system", async () => {
    const system = currentSystem();

    expect((await system.readPlatformVersion()).trim()).toBe(run("/usr/bin/sw_vers", "-productVersion"));
    expect(await system.readArchitecture()).toBe(
      run("/usr/sbin/sysctl", "-in", "hw.optional.arm64") === "1" ? "arm64" : "amd64",
    );
    expect(await system.readModel()).toMatch(/^\w+\d+,\d+\n$/);
    expect(await system.readHostname()).not.toBe("");
  });
});

describe.runIf(process.platform === "win32")("this Windows device", () => {
  const powershell = (command: string) => run("powershell", "-NoProfile", "-Command", command);

  // The result is compared as a boolean, because a failed test would print the MachineGuid.
  test("the hardware ID is the MachineGuid", async () => {
    const machineGuid = powershell(
      "(Get-ItemProperty HKLM:\\SOFTWARE\\Microsoft\\Cryptography).MachineGuid",
    );

    expect(machineGuid).not.toBe("");
    expect((await currentSystem().readHardwareId()) === machineGuid).toBe(true);
    expect((await readMachineGuidWithPowerShell()) === machineGuid).toBe(true);
  }, 60_000);

  // The policy belongs to the user, so only the workflow changes it.
  test.runIf(runnerArchitecture)("a policy that forbids the registry tools keeps the hardware ID", async () => {
    const policy = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";
    const hardwareId = await currentSystem().readHardwareId();
    powershell(
      `New-Item -Force ${policy} | Out-Null; Set-ItemProperty ${policy} DisableRegistryTools 2 -Type DWord`,
    );
    try {
      expect(() => run("reg", "query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography")).toThrow();
      expect((await currentSystem().readHardwareId()) === hardwareId).toBe(true);
    } finally {
      powershell(`Remove-ItemProperty ${policy} DisableRegistryTools`);
    }
  }, 90_000);

  test("the details are the ones of the system", async () => {
    const system = currentSystem();
    const architectures: Record<string, string> = { "0": "x86", "5": "arm", "9": "amd64", "12": "arm64" };

    expect(await system.readPlatformVersion()).toBe(
      powershell("(Get-CimInstance Win32_OperatingSystem).Version"),
    );
    expect(await system.readArchitecture()).toBe(
      architectures[powershell("(Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture")],
    );
    expect(await system.readModel()).toBe(
      powershell(
        "(Get-ItemProperty HKLM:\\HARDWARE\\DESCRIPTION\\System\\BIOS).SystemProductName",
      ),
    );
    expect(await system.readLocale()).toBe(powershell("(Get-UICulture).Name"));
    expect(await system.readHostname()).not.toBe("");
  }, 60_000);
});

describe.runIf(process.platform === "linux")("this Linux device", () => {
  test.runIf(existsSync("/etc/machine-id"))("the hardware ID is the machine ID", async () => {
    const machineId = readFileSync("/etc/machine-id", "utf8");

    expect((await currentSystem().readHardwareId()) === machineId).toBe(true);
  });

  test("the version starts with the distribution", async () => {
    const system = currentSystem();
    const [id] = (await system.readPlatformVersion()).split(" ");

    expect(id).toMatch(/^[a-z0-9._-]+$/);
    expect(readFileSync("/etc/os-release", "utf8")).toContain(id);
    expect(["amd64", "arm64"]).toContain(await system.readArchitecture());
  });
});

test.each([
  ["x86_64", "amd64"],
  ["aarch64", "arm64"],
  ["armv8l", "arm64"],
  ["armv7l", "arm"],
  ["armv6l", "arm"],
  ["i686", "x86"],
  ["riscv64", ""],
])("the Linux machine %s has the architecture %j", (machine, architecture) => {
  expect(linuxArchitecture(machine)).toBe(architecture);
});

test.each([
  [
    'PRETTY_NAME="Ubuntu 24.04.1 LTS"\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\nID=ubuntu\nID_LIKE=debian\n',
    "ubuntu 24.04",
  ],
  ['NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n', "arch"],
  ["ID='opensuse-leap'\r\nVERSION_ID='15.6'\r\n", "opensuse-leap 15.6"],
  ["VERSION_ID=1\n", ""],
  ["", ""],
])("the release file %j gives the version %j", (osRelease, version) => {
  expect(linuxVersion(osRelease)).toBe(version);
});

test.each([
  [{ LANG: "de_DE.UTF-8" }, "de-DE"],
  [{ LANG: "de_DE.UTF-8", LC_MESSAGES: "fr_FR.UTF-8" }, "fr-FR"],
  [{ LANG: "de_DE.UTF-8", LC_MESSAGES: "fr_FR.UTF-8", LC_ALL: "es_ES@euro" }, "es-ES"],
  [{ LANG: "de_DE.UTF-8", LC_ALL: "C.UTF-8" }, ""],
  [{ LANG: "POSIX" }, ""],
  [{}, ""],
])("the environment %j gives the locale %j", (environment, locale) => {
  expect(linuxLocale(environment)).toBe(locale);
});

test.each([
  ['(\n    "de-DE",\n    "en-DE"\n)\n', "de-DE"],
  ['(\n    en,\n    "uk-UA"\n)\n', "en"],
  ["(\n)\n", ""],
  ["", ""],
])("the macOS languages %j give the locale %j", (appleLanguages, locale) => {
  expect(darwinLocale(appleLanguages)).toBe(locale);
});

test.each([
  { type: "REG_SZ", value: "XPS 15 9530" },
  { type: "REG_MULTI_SZ", value: "de-DE\\0en-US" },
  { type: "REG_SZ", value: "" },
])("the registry value $value is read", ({ type, value }) => {
  const output = `\r\nHKEY_LOCAL_MACHINE\\HARDWARE\r\n    Other    REG_SZ    x\r\n    Name    ${type}    ${value}\r\n\r\n`;

  expect(registryValue(output, "Name")).toBe(value);
  expect(registryValue(output, "Missing")).toBe("");
});
