/**
 * The cause of a refused answer. A refused answer is a result and not an error.
 *
 * The API can get new reasons. A reason that this version of the SDK does not know has the text that
 * the API sent.
 *
 * - `license_not_found`: No license has this key. Ask the user to check the key.
 * - `product_mismatch`: The license belongs to another product than the publishable key. Ask the user to
 *   check the key.
 * - `suspended`: The license is suspended.
 * - `expired`: The license has expired, and the policy uses Expire.
 * - `device_required`: The policy binds devices, and the request has no device.
 * - `customer_required`: The policy binds users, and the claim has no user.
 * - `device_limit_reached`: All device slots of the license are taken. The user must release another
 *   device first.
 * - `seat_limit_reached`: All seats of the license are taken.
 * - `not_claimed`: The device has no binding on this license, or its heartbeat lease has ended. Claim
 *   the license again.
 * - `heartbeat_not_required`: The policy does not require heartbeats. Stop sending them.
 * - `offline_validation_not_enabled`: The policy does not allow offline validation.
 * - `process_tracking_not_enabled`: The policy does not count concurrent runs.
 * - `process_limit_reached`: All process slots of the device are taken.
 * - `process_not_spawned`: The device has no running process with this process ID.
 * - `trial_not_enabled`: The product has no trial, or new trials are not allowed and the device has no
 *   trial.
 * - `trial_limit_reached`: The vendor has reached the trial limit of its plan, and the device has no
 *   trial.
 * - `release_not_allowed`: The license is a trial license. The device of a trial license cannot be
 *   released.
 */
export type LicenseReason =
  | "license_not_found"
  | "product_mismatch"
  | "suspended"
  | "expired"
  | "device_required"
  | "customer_required"
  | "device_limit_reached"
  | "seat_limit_reached"
  | "not_claimed"
  | "heartbeat_not_required"
  | "offline_validation_not_enabled"
  | "process_tracking_not_enabled"
  | "process_limit_reached"
  | "process_not_spawned"
  | "trial_not_enabled"
  | "trial_limit_reached"
  | "release_not_allowed"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});
