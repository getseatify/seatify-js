import type { LicenseStore } from "@seatify/node";
import { app } from "electron";

// Both safeStorage and net.fetch fail before Electron is ready. The manager reads its store first and runs its
// calls one at a time, so no request of an early start is sent too soon.
export const readyStore = (store: LicenseStore): LicenseStore => ({
  async load() {
    await app.whenReady();
    return store.load();
  },
  async save(value) {
    await app.whenReady();
    await store.save(value);
  },
  async delete() {
    await app.whenReady();
    await store.delete();
  },
});
