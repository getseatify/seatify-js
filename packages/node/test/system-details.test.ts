import { beforeEach, expect, test, vi } from "vitest";
import { currentSystem, type System } from "../src/system.ts";
import { readSystemDetails } from "../src/system-details.ts";

vi.mock("../src/system.ts");

let system: System;

beforeEach(() => {
  system = {
    platform: "darwin",
    readHardwareId: vi.fn(),
    readHostname: vi.fn(),
    readPlatformVersion: vi.fn(async () => "15.2\n"),
    readArchitecture: vi.fn(async () => "arm64"),
    readModel: vi.fn(async () => "Mac15,3\n"),
    readLocale: vi.fn(async () => "de-DE"),
  };
  vi.mocked(currentSystem).mockReturnValue(system);
});

test("the platform is sent by default, and the model and the locale are not read", async () => {
  expect(await readSystemDetails({})).toEqual({
    platform: "darwin",
    platformVersion: "15.2",
    arch: "arm64",
  });
  expect(system.readModel).not.toHaveBeenCalled();
  expect(system.readLocale).not.toHaveBeenCalled();
});

test("each option changes only its own details", async () => {
  expect(await readSystemDetails({ omitPlatform: true })).toEqual({});
  expect(await readSystemDetails({ omitPlatform: true, includeModel: true })).toEqual({
    model: "Mac15,3",
  });
  expect(await readSystemDetails({ omitPlatform: true, includeLocale: true })).toEqual({
    locale: "de-DE",
  });
});

test("a detail that cannot be read is left out", async () => {
  system.readPlatformVersion = () => Promise.reject(new Error("The program is missing."));
  system.readModel = async () => " ";

  expect(await readSystemDetails({ includeModel: true, includeLocale: true })).toEqual({
    platform: "darwin",
    arch: "arm64",
    locale: "de-DE",
  });
});
