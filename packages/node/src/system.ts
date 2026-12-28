import { systemDarwin } from "./system-darwin.ts";
import { systemLinux } from "./system-linux.ts";
import { systemOther } from "./system-other.ts";
import { systemWindows } from "./system-windows.ts";

// The SDK reads these values without a native module, because an Electron app must build a native
// module again for each version of Electron.
export interface System {
  platform: string;
  readHardwareId: () => Promise<string>;
  readHostname: () => Promise<string>;
  readPlatformVersion: () => Promise<string>;
  readArchitecture: () => Promise<string>;
  readModel: () => Promise<string>;
  readLocale: () => Promise<string>;
}

export function currentSystem(): System {
  switch (process.platform) {
    case "darwin":
      return systemDarwin;
    case "win32":
      return systemWindows;
    case "linux":
      return systemLinux;
    default:
      return systemOther;
  }
}
