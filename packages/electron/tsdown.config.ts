import { defineConfig, type UserConfig } from "tsdown";

const shared: UserConfig = {
  platform: "node",
  target: "node22",
  tsconfig: "../../tsconfig.json",
};

// A sandboxed preload script cannot load another file, so each entry has its own build without shared files.
const config: UserConfig[] = defineConfig([
  { ...shared, entry: ["src/index.ts"], format: ["esm", "cjs"], dts: true },
  { ...shared, entry: ["src/preload.ts"], format: ["esm", "cjs"], dts: true, clean: false },
  { ...shared, entry: ["src/preload-script.ts"], format: ["cjs"], dts: false, clean: false },
]);

export default config;
