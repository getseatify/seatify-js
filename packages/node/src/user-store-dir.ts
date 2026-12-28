import path from "node:path";

// The module os also finds a home folder that the environment does not name. The Go SDK uses only the
// environment, and both SDKs must use the same file.
export function userStoreDir(environment: NodeJS.ProcessEnv = process.env): string {
  // The folder of %AppData% can follow the user to another device. The stored license belongs to this
  // device.
  if (process.platform === "win32") {
    return required(environment, "LocalAppData");
  }
  if (process.platform === "darwin") {
    return path.join(required(environment, "HOME"), "Library", "Application Support");
  }

  const configHome = environment["XDG_CONFIG_HOME"];
  if (!configHome) {
    return path.join(required(environment, "HOME"), ".config");
  }
  if (!path.isAbsolute(configHome)) {
    throw new Error("The path in $XDG_CONFIG_HOME is relative.");
  }
  return configHome;
}

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) {
    throw new Error(`The environment variable ${name} is not set. Set storeDir for this program.`);
  }
  return value;
}
