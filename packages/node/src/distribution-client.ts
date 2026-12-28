import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { ApiClient, type ApiClientOptions, type RequestOptions } from "./api-client.ts";
import { SeatifyError } from "./errors.ts";
import { invalidLicenseKey, licenseHeaders } from "./license-headers.ts";
import { currentSystem } from "./system.ts";
import {
  type Artifact,
  readUpdateCheck,
  type UpdateCheck,
  type UpdateRequest,
} from "./update-check.ts";

const defaultBaseUrl = "https://dist.seatify.dev";
const buildArchitectures: Record<string, string> = { x64: "amd64", ia32: "x86" };

/** The options of a {@link DistributionClient}. */
export interface DistributionClientOptions extends ApiClientOptions {
  /** The ID of the product. */
  productId: string;

  /** The address of the Distribution API. The default is `https://dist.seatify.dev`. */
  baseUrl?: string | undefined;
}

/**
 * Sends requests to the Distribution API. It verifies the signature of every answer before it reads the
 * answer.
 */
export class DistributionClient {
  readonly #api: ApiClient;
  readonly #productId: string;

  /**
   * Throws an `InvalidSigningKeyError` when an embedded key is not a Base64 Ed25519 public key, or when
   * `signingKeys` has no key with the ID `signingKeyId`.
   */
  constructor(options: DistributionClientOptions) {
    this.#api = new ApiClient(
      options.baseUrl ?? defaultBaseUrl,
      {
        401: invalidLicenseKey,
        404: () => new SeatifyError("productNotFound", "The product was not found."),
      },
      options,
    );
    this.#productId = options.productId;
  }

  /**
   * Asks which release the application should install instead of the version that it runs.
   *
   * The check offers the newest release with a higher version that has a file for the platform and the
   * architecture. It never offers a lower version. The check does not claim the license.
   *
   * Decide on `valid` of the answer. A refused license is not an error. The check fails with the code
   * `invalidLicenseKey` when the license key is missing or not known, and with the code `productNotFound`
   * when no product has the `productId` of the client.
   */
  async checkForUpdate(request: UpdateRequest, options?: RequestOptions): Promise<UpdateCheck> {
    const platform = request.platform ?? currentSystem().platform;
    const arch = request.arch ?? buildArchitectures[process.arch] ?? process.arch;

    // The signatures of the recorded test answers cover this order.
    const query = new URLSearchParams({ version: request.version });
    for (const [name, value] of [
      ["channel", request.channel],
      ["constraint", request.constraint],
      ["platform", request.anyPlatform ? undefined : platform],
      ["arch", request.anyPlatform ? undefined : arch],
      ["filetype", request.filetype],
    ] as const) {
      if (value) {
        query.set(name, value);
      }
    }

    const { answer, signedAt } = await this.#api.send(
      {
        method: "GET",
        path: `/v1/products/${encodeURIComponent(this.#productId)}/update`,
        query,
        headers: licenseHeaders(request),
      },
      options,
    );

    return readUpdateCheck(answer, signedAt);
  }

  /**
   * Checks that a downloaded file is the file of the artifact and that Seatify signed it. Call it before
   * the application installs the file.
   *
   * The method compares the SHA-256 of the file with the `sha256` of the artifact. Then it checks the
   * `signature` of the artifact with the embedded key that `signingKeyId` names. The method reads the
   * whole file, so it can take a few seconds for a large file.
   *
   * It fails with the code `invalidArtifact` when the file fails a check. Delete the file, and do not
   * install it. It fails with the error of Node.js when the file cannot be read.
   */
  async verify(artifact: Artifact, path: string): Promise<void> {
    const hash = createHash("sha256");
    for await (const chunk of fileSystem().createReadStream(path)) {
      hash.update(chunk);
    }
    const sha256 = hash.digest("hex");

    if (
      sha256 !== artifact.sha256 ||
      !this.#api.signingKeys.verify(
        artifact.signingKeyId,
        `artifact/${sha256}`,
        artifact.signature,
      )
    ) {
      throw new SeatifyError("invalidArtifact", "The downloaded file is not valid.");
    }
  }
}

// The file system of Electron handles a file with the extension .asar as a folder, so it cannot read a
// downloaded .asar file.
function fileSystem(): typeof nodeFs {
  return process.versions["electron"]
    ? (process.getBuiltinModule("original-fs") as typeof nodeFs)
    : nodeFs;
}
