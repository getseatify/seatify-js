import { STATUS_CODES } from "node:http";
import packageJson from "../package.json" with { type: "json" };
import { AnswerObject, unreadableAnswer } from "./answer-object.ts";
import {
  InvalidRequestError,
  InvalidSigningKeyError,
  RateLimitedError,
  SeatifyError,
  UnexpectedStatusError,
} from "./errors.ts";
import { ResponseVerifier } from "./response-verifier.ts";
import { SigningKeys } from "./signing-keys.ts";

const defaultTimeoutMs = 60_000;

/** The options of a request that a client gives to a {@link FetchFunction}. */
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  cache: "no-store";
  credentials: "omit";
  redirect: "error";
  signal: AbortSignal;
  body?: string;
}

/** A function that sends a request, such as the `fetch` of Node.js. */
export type FetchFunction = (url: string, init: FetchInit) => Promise<Response>;

/** The options that a `LicenseClient` and a `DistributionClient` share. */
export interface ApiClientOptions {
  /**
   * The ID of the embedded key that Seatify signs the answers with. Use the ID of the newest key in
   * `signingKeys`.
   */
  signingKeyId: string;

  /**
   * The embedded public keys. Each key ID has an Ed25519 public key in Base64. Keep an old key in the
   * object after a rotation, because license files and releases keep the signature of the old key.
   */
  signingKeys: Record<string, string>;

  /** The function that sends the requests. The default is the `fetch` of Node.js. */
  fetch?: FetchFunction | undefined;

  /** The time in milliseconds after which a request fails. The default is 60 seconds. */
  timeoutMs?: number | undefined;

  /**
   * The largest difference in milliseconds between the signed date of an answer and the clock of the
   * device. The client does not check the date by default. The signature of each answer covers the new
   * nonce of its request, so an old answer cannot be used again.
   */
  maxClockSkewMs?: number | undefined;
}

export interface RequestOptions {
  /** Ends the request. The call then fails with the code `network`. */
  signal?: AbortSignal | undefined;
}

export interface ApiRequest {
  method: string;
  path: string;
  query?: URLSearchParams | undefined;
  headers: Record<string, string>;
  body?: object | undefined;
}

export interface VerifiedAnswer {
  answer: AnswerObject;
  signedAt: Date;
}

export class ApiClient {
  readonly signingKeys: SigningKeys;
  readonly #signingKeyId: string;
  readonly #baseUrl: URL;
  readonly #refusals: Record<number, () => SeatifyError>;
  readonly #fetch: FetchFunction;
  readonly #timeoutMs: number;
  readonly #verifier: ResponseVerifier;

  constructor(
    baseUrl: string,
    refusals: Record<number, () => SeatifyError>,
    options: ApiClientOptions,
  ) {
    if (!Object.hasOwn(options.signingKeys, options.signingKeyId)) {
      throw new InvalidSigningKeyError(options.signingKeyId);
    }

    this.signingKeys = new SigningKeys(options.signingKeys);
    this.#signingKeyId = options.signingKeyId;
    this.#baseUrl = new URL(baseUrl);
    this.#refusals = refusals;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    this.#verifier = new ResponseVerifier(this.signingKeys, options.maxClockSkewMs ?? 0);
  }

  async send(request: ApiRequest, options: RequestOptions | undefined): Promise<VerifiedAnswer> {
    const { method, path, query, headers, body } = request;
    const url = new URL(this.#baseUrl);
    url.pathname = url.pathname.replace(/\/+$/, "") + path;
    url.search = query?.toString() ?? "";
    const nonce = crypto.randomUUID();

    const { response, answer } = await this.#fetchAnswer(
      url,
      {
        method,
        headers: {
          ...headers,
          "Seatify-Signing-Key": this.#signingKeyId,
          "Seatify-Nonce": nonce,
          "User-Agent": `seatify-node/${packageJson.version}`,
          ...(body && { "Content-Type": "application/json" }),
        },
        ...(body && { body: JSON.stringify(body) }),
      },
      options?.signal,
    );

    if (response.status !== 200) {
      throw this.#refusals[response.status]?.() ?? apiError(response, answer);
    }

    const signedAt = this.#verifier.verify({ method, url, nonce }, response.headers, answer);

    try {
      return { answer: new AnswerObject(JSON.parse(answer.toString())), signedAt };
    } catch {
      throw unreadableAnswer();
    }
  }

  async #fetchAnswer(
    url: URL,
    init: Pick<FetchInit, "method" | "headers" | "body">,
    signal: AbortSignal | undefined,
  ): Promise<{ response: Response; answer: Buffer }> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DOMException("The request timed out.", "TimeoutError")),
      this.#timeoutMs,
    );
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", abort);

    try {
      signal?.throwIfAborted();

      // A fetch function can ignore the signal, and the call would then wait without a limit.
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
      });

      return await Promise.race([this.#readAnswer(url, init, controller.signal), aborted]);
    } catch (cause) {
      throw new SeatifyError("network", "The API cannot be reached.", { cause });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  async #readAnswer(
    url: URL,
    init: Pick<FetchInit, "method" | "headers" | "body">,
    signal: AbortSignal,
  ): Promise<{ response: Response; answer: Buffer }> {
    const response = await this.#fetch(url.href, {
      ...init,
      // The fetch of Electron has the cache and the cookies of a browser.
      cache: "no-store",
      credentials: "omit",
      // A redirect would send the keys to another address.
      redirect: "error",
      signal,
    });

    return { response, answer: Buffer.from(await response.arrayBuffer()) };
  }
}

function apiError(response: Response, body: Buffer): SeatifyError {
  let message = STATUS_CODES[response.status] ?? "";
  const fields: Record<string, string> = {};
  try {
    const answer = JSON.parse(body.toString());
    if (typeof answer.message === "string") {
      message = answer.message;
    }
    for (const [field, fieldMessage] of Object.entries(answer.errors ?? {})) {
      fields[field] = String(fieldMessage);
    }
  } catch {
    // A proxy can answer with a page that is not JSON.
  }

  switch (response.status) {
    case 400:
      return new InvalidRequestError(message, fields);
    case 429: {
      const retryAfter = response.headers.get("Retry-After") ?? "";
      return new RateLimitedError(/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : 0);
    }
    default:
      return new UnexpectedStatusError(response.status, message);
  }
}
