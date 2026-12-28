import { mkdir, open, readFile, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { LicenseStore } from "./store.ts";
import { userStoreDir } from "./user-store-dir.ts";

const maxInUseWaitMs = 500;

// The Go SDK uses the same path and the same format, so a vendor can move a program between both SDKs
// without a new activation. A keychain needs a native module, and a server or a container has no keychain.
/**
 * The default store of a `LicenseManager`. It keeps one value for each product in a file that only the user can
 * read. Use it in your own store when you change the value before it is written, such as with an encryption.
 */
export class FileStore implements LicenseStore {
  readonly #dir: string | undefined;
  readonly #fileName: string;

  /** The default of `dir` is the default of the option `storeDir` of the manager. */
  constructor(dir: string | undefined, productId: string) {
    this.#dir = dir;
    this.#fileName = `license.${encodeURIComponent(productId)}.json`;
  }

  get path(): string {
    return path.join(this.#dir ?? path.join(userStoreDir(), "seatify"), this.#fileName);
  }

  async load(): Promise<string | null> {
    const { path } = this;
    try {
      return await retryWhileInUse(() => readFile(path, "utf8"));
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  // The new value is written to another file, which then replaces the stored file in one step. A crash
  // during the write, or another copy of the application, therefore never leaves a part of a value.
  async save(value: string): Promise<void> {
    const target = this.path;
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });

    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(value);
        await file.sync();
      } finally {
        await file.close();
      }
      await retryWhileInUse(() => rename(temporary, target));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async delete(): Promise<void> {
    const { path } = this;
    try {
      await retryWhileInUse(() => unlink(path));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        throw error;
      }
    }
  }
}

// Windows refuses to replace or to open a file for the short time in which another program uses it, such as
// another copy of the application or a virus scanner.
async function retryWhileInUse<T>(operation: () => Promise<T>): Promise<T> {
  const deadline = performance.now() + maxInUseWaitMs;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      const isInUse =
        process.platform === "win32" &&
        ["EBUSY", "EPERM", "EACCES"].includes(errorCode(error) ?? "");
      if (!isInUse || performance.now() > deadline) {
        throw error;
      }
    }
    await sleep(5);
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}
