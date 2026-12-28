/**
 * Keeps the license of a `LicenseManager` on the device. The default store is a file that only the user can
 * read. Write your own store to keep the license in another place, such as a keychain.
 *
 * One store holds the license of one product. Two copies of the application can use the store at the same
 * time, so `load` must never return a part of a value.
 */
export interface LicenseStore {
  /** Returns the stored value. It returns `null` when no value is stored. */
  load(): string | null | Promise<string | null>;

  /**
   * Replaces the stored value. The value has the license key, so other users of the device must not be able
   * to read it.
   */
  save(value: string): void | Promise<void>;

  /** Removes the stored value. It does not fail when no value is stored. */
  delete(): void | Promise<void>;
}
