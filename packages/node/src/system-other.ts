import os from "node:os";
import type { System } from "./system.ts";

const architectures: Record<string, string> = { x64: "amd64", ia32: "x86" };

export const systemOther: System = {
  platform: process.platform,

  async readHardwareId() {
    throw new Error(`The SDK cannot read a hardware ID on ${process.platform}.`);
  },

  readHostname: async () => os.hostname(),
  readPlatformVersion: async () => "",
  readArchitecture: async () => architectures[process.arch] ?? process.arch,
  readModel: async () => "",
  readLocale: async () => "",
};
