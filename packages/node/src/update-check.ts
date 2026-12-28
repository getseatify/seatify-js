import type { AnswerObject } from "./answer-object.ts";
import type { Device } from "./device.ts";
import type { LicenseReason } from "./license-reason.ts";

/** The request of `DistributionClient.checkForUpdate`. */
export interface UpdateRequest {
  /**
   * The semantic version that the application runs, such as "1.1.0" or "1.2.0-beta.1", without the
   * prefix "v".
   */
  version: string;

  /**
   * The license key of the user. A licensed product requires a key. The client removes spaces around the
   * key and changes it to upper case.
   */
  licenseKey?: string | undefined;

  /**
   * The device that the application claims the license with. The activity of the license then shows the
   * device when the device has an active binding on the license. The device never changes the answer.
   *
   * The client does not read the device itself. It sends only the fingerprint, and it sends the
   * fingerprint only with a license key. A fingerprint with characters other than printable ASCII is not
   * sent.
   */
  device?: Device | undefined;

  /**
   * The channel that the check uses. The check sees this channel and every more stable channel. The
   * default is the channel of `version`.
   */
  channel?: ReleaseChannel | undefined;

  /**
   * A major version, such as "2", or a major and minor version, such as "2.1". The check then offers only
   * versions on this line.
   */
  constraint?: string | undefined;

  /** The platform of the file. The default is the platform of the running build. */
  platform?: Platform | undefined;

  /**
   * The architecture of the file. The default is the architecture of the running build. An Intel build
   * that runs on Apple silicon therefore gets a file for Intel.
   */
  arch?: Architecture | undefined;

  /**
   * Matches files of every platform and architecture. The client then ignores `platform` and `arch`. Use
   * it for a file that has no platform. The default is `false`.
   */
  anyPlatform?: boolean | undefined;

  /**
   * The type of the file, such as "dmg" or "tar.gz". Use it when a release has several files for one
   * platform and architecture.
   */
  filetype?: string | undefined;
}

/**
 * The answer of `DistributionClient.checkForUpdate`.
 *
 * Decide on `valid` first. When `valid` is `true` and `update` is `null`, the application runs the newest
 * version.
 */
export interface UpdateCheck {
  /** It is `false` when the license is refused. It is `true` when there is no update. */
  valid: boolean;

  /**
   * The cause when `valid` is `false`: `product_mismatch`, `suspended` or `expired`. It is `null` when
   * `valid` is `true`.
   */
  reason: LicenseReason | null;

  /** The version that the check sent. */
  current: string;

  /**
   * The release to install. It is `null` when no release has a higher version, or when `valid` is
   * `false`.
   */
  update: Update | null;

  /** The date that the Distribution API signed the answer. */
  signedAt: Date;
}

/** The release that an {@link UpdateCheck} offers. */
export interface Update {
  id: string;

  /** The version to install. */
  version: string;
  channel: ReleaseChannel;
  name: string | null;

  /** The release notes. The application can show them to the user. */
  notes: string | null;

  /** The time when the release was first published. */
  publishedAt: Date;

  /** The files of the release whose upload has finished. */
  artifacts: Artifact[];

  /**
   * The file for the platform, the architecture and the file type of the check. It is `null` when no
   * single file matches. Then choose a file from `artifacts`.
   */
  artifact: Artifact | null;
}

/**
 * A file of a release.
 *
 * Download the file from `url`. Check the downloaded file with `DistributionClient.verify` before the
 * application installs it.
 */
export interface Artifact {
  id: string;
  filename: string;

  /**
   * The file type from the extension of the filename, such as "dmg" or "tar.gz". It is `null` when the
   * filename has no extension.
   */
  filetype: string | null;
  platform: Platform | null;
  arch: Architecture | null;
  contentType: string;

  /** The size of the file in bytes. */
  size: number;

  /** The SHA-256 of the file in lower-case hex. */
  sha256: string;

  /** The Ed25519 signature of the file in Base64. */
  signature: string;

  /** The ID of the signing key that made `signature`. */
  signingKeyId: string;

  /**
   * The signature for an update framework, such as a Sparkle signature. It is `null` when the file has
   * none. Seatify does not check this signature.
   */
  vendorSignature: string | null;

  /**
   * The download address of the file. The Distribution API answers it with a redirect to a signed link.
   * For a licensed product, send the license key in the header `Seatify-License-Key`. To show the device
   * in the activity of the license, also send its fingerprint in the header `Seatify-Device-Fingerprint`.
   */
  url: string;
}

/**
 * The channel of a release.
 *
 * An update check sees its channel and every more stable channel. The channel `dev` sees only dev
 * releases. A channel that this version of the SDK does not know has the text that the API sent.
 *
 * - `stable`: Releases without a pre-release part, such as 2.1.0.
 * - `rc`: Release candidates, such as 2.1.0-rc.1.
 * - `beta`: Beta releases, such as 2.1.0-beta.1.
 * - `alpha`: Alpha releases, such as 2.1.0-alpha.1.
 * - `dev`: Every other pre-release, such as 2.1.0-nightly.5.
 */
export type ReleaseChannel =
  | "stable"
  | "rc"
  | "beta"
  | "alpha"
  | "dev"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});

/**
 * The platform of an {@link Artifact}. A platform that this version of the SDK does not know has the text
 * that the API sent.
 */
export type Platform =
  | "darwin"
  | "windows"
  | "linux"
  | "ios"
  | "android"
  | "freebsd"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});

/**
 * The architecture of an {@link Artifact}. The value `universal` is a build that runs on more than one
 * architecture, such as a universal macOS application. An architecture that this version of the SDK does
 * not know has the text that the API sent.
 */
export type Architecture =
  | "amd64"
  | "arm64"
  | "x86"
  | "arm"
  | "universal"
  // The empty intersection keeps the known values in the suggestions of an editor.
  | (string & {});

export function readUpdateCheck(answer: AnswerObject, signedAt: Date): UpdateCheck {
  const update = answer.objectOrNull("update");
  const artifact = update?.objectOrNull("artifact") ?? null;

  return {
    valid: answer.boolean("valid"),
    reason: answer.textOrNull("reason"),
    current: answer.text("current"),
    update: update && {
      id: update.text("id"),
      version: update.text("version"),
      channel: update.text("channel"),
      name: update.textOrNull("name"),
      notes: update.textOrNull("notes"),
      publishedAt: update.date("published_at"),
      artifacts: update.objects("artifacts").map(readArtifact),
      artifact: artifact && readArtifact(artifact),
    },
    signedAt,
  };
}

function readArtifact(artifact: AnswerObject): Artifact {
  return {
    id: artifact.text("id"),
    filename: artifact.text("filename"),
    filetype: artifact.textOrNull("filetype"),
    platform: artifact.textOrNull("platform"),
    arch: artifact.textOrNull("arch"),
    contentType: artifact.text("content_type"),
    size: artifact.number("size"),
    sha256: artifact.text("sha256"),
    signature: artifact.text("signature"),
    signingKeyId: artifact.text("signing_key_id"),
    vendorSignature: artifact.textOrNull("vendor_signature"),
    url: artifact.text("url"),
  };
}
