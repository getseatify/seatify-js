import { readSystemDevice, SeatifyError } from "@seatify/node";
import { beforeEach, expect, test, vi } from "vitest";
import { trimHostname } from "../src/device.ts";
import { currentSystem, type System } from "../src/system.ts";

vi.mock("../src/system.ts");

const fingerprint = "f098cc7b7147f01032ee69ded512de3da76df14dfcd5304678c85ab95d6025a2";
let system: System;

beforeEach(() => {
  vi.resetAllMocks();
  system = {
    platform: "darwin",
    readHardwareId: vi.fn(async () => "9C1F0A52-3B7E-5D84-A6C0-1E2F3D4B5A69"),
    readHostname: async () => "studio-mac\n",
    readPlatformVersion: async () => "15.2",
    readArchitecture: async () => "arm64",
    readModel: async () => "Mac15,3",
    readLocale: async () => "de-DE",
  };
  vi.mocked(currentSystem).mockReturnValue(system);
});

test("a failed read has its cause, and the next call reads the ID again", async () => {
  const cause = new Error("The file does not exist.");
  vi.mocked(system.readHardwareId).mockRejectedValueOnce(cause);

  const error = await readSystemDevice().catch((error: unknown) => error);
  expect(error).toBeInstanceOf(SeatifyError);
  expect(error).toMatchObject({ code: "fingerprintUnavailable", cause });

  vi.mocked(system.readHardwareId).mockResolvedValueOnce("uninitialized\n");
  await expect(readSystemDevice()).rejects.toMatchObject({ code: "fingerprintUnavailable" });

  expect(await readSystemDevice()).toEqual({ fingerprint });
  expect(await readSystemDevice()).toEqual({ fingerprint });
  expect(system.readHardwareId).toHaveBeenCalledTimes(3);
});

test("the hostname is sent only when the application asks for it", async () => {
  expect(await readSystemDevice()).toEqual({ fingerprint });
  expect(await readSystemDevice({ includeHostname: true })).toEqual({
    fingerprint,
    hostname: "studio-mac",
  });
});

test.each([
  { name: "empty", readHostname: async () => " \n" },
  { name: "unreadable", readHostname: async () => Promise.reject(new Error("No name.")) },
])("an $name hostname is left out", async ({ readHostname }) => {
  system.readHostname = readHostname;

  expect(await readSystemDevice({ includeHostname: true })).toEqual({ fingerprint });
});

test("a long hostname is cut after 191 characters", () => {
  expect(trimHostname("é".repeat(200))).toBe("é".repeat(191));
  expect(trimHostname("🖥".repeat(200))).toBe("🖥".repeat(191));
});
