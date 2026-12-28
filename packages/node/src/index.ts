export type { ApiClientOptions, FetchFunction, FetchInit, RequestOptions } from "./api-client.ts";
export {
  type Device,
  type DeviceSource,
  readSystemDevice,
  type SystemDeviceOptions,
} from "./device.ts";
export { DistributionClient, type DistributionClientOptions } from "./distribution-client.ts";
export {
  ClockMismatchError,
  ClockMovedBackError,
  InvalidRequestError,
  InvalidSigningKeyError,
  LicenseFileExpiredError,
  LicenseRefusedError,
  RateLimitedError,
  SeatifyError,
  type SeatifyErrorCode,
  UnexpectedStatusError,
} from "./errors.ts";
export type {
  DeviceBinding,
  Entitlement,
  HeartbeatSettings,
  License,
  LicenseCheck,
  LicenseStatus,
  Limits,
  ProcessBinding,
  ProcessHeartbeatSettings,
} from "./license-check.ts";
export { FileStore } from "./file-store.ts";
export { LicenseClient, type LicenseClientOptions } from "./license-client.ts";
export {
  type LicenseFileAlgorithm,
  type OpenLicenseFileRequest,
  openLicenseFile,
} from "./license-file.ts";
export {
  checkLicenseFile,
  type LicenseFileCheck,
  type LicenseFileCheckOptions,
} from "./license-file-check.ts";
export type {
  ExpirationStrategy,
  LicenseFileContents,
  LicenseFileExpiration,
  LicenseFileLicense,
  LicenseFileMeta,
  LicenseFileScope,
} from "./license-file-contents.ts";
export {
  type ActivateRequest,
  type ImportLicenseRequest,
  LicenseManager,
  type LicenseManagerOptions,
  type ManagedTrialRequest,
} from "./license-manager.ts";
export type { LicenseReason } from "./license-reason.ts";
export type {
  ClaimRequest,
  LicenseCheckOut,
  LicenseRelease,
  LicenseRequest,
  LicenseUser,
  ProcessExit,
  ProcessRequest,
  StartTrialRequest,
  TrialStart,
} from "./license-requests.ts";
export type { LicenseState, ManagedLicense } from "./license-state.ts";
export type { Ping, Product } from "./ping.ts";
export type { LicenseStore } from "./store.ts";
export type { SystemDetailsOptions } from "./system-details.ts";
export type {
  Architecture,
  Artifact,
  Platform,
  ReleaseChannel,
  Update,
  UpdateCheck,
  UpdateRequest,
} from "./update-check.ts";
