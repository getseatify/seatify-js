import path from "node:path";
import { FileStore, type LicenseStore } from "@seatify/node";
import { app, safeStorage } from "electron";

// The key of safeStorage belongs to the application, and Windows keeps this key in the folder userData. The
// file is therefore in the same folder. On Linux without a secret store, Electron encrypts with a fixed
// password. Only the user can read the file, so it is then as safe as the file of @seatify/node.
export class SafeStorageStore implements LicenseStore {
  readonly #dir: string | undefined;
  readonly #productId: string;

  constructor(dir: string | undefined, productId: string) {
    this.#dir = dir;
    this.#productId = productId;
  }

  async load(): Promise<string | null> {
    const content = await this.#file.load();
    if (content === null) {
      return null;
    }

    const { encrypted } = JSON.parse(content);
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
    return result;
  }

  async save(value: string): Promise<void> {
    const encrypted = await safeStorage.encryptStringAsync(value);
    await this.#file.save(JSON.stringify({ encrypted: encrypted.toString("base64") }));
  }

  async delete(): Promise<void> {
    await this.#file.delete();
  }

  // The application can change the folder userData after it created the manager.
  get #file(): FileStore {
    const dir = this.#dir ?? path.join(app.getPath("userData"), "seatify");
    return new FileStore(dir, this.#productId);
  }
}
