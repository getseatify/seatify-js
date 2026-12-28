import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import {
  InvalidRequestError,
  InvalidSigningKeyError,
  LicenseClient,
  RateLimitedError,
  SeatifyError,
  UnexpectedStatusError,
} from "@seatify/node";
import { afterEach, describe, expect, test, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { encodedPublicKey, newTestKey, pingBody, TestServer, testKeyId } from "./test-server.ts";

function newServer(): TestServer {
  const server = new TestServer(pingBody);
  server.changeSigning = (signing) => {
    signing.date = new Date();
  };
  return server;
}

function clientWithAnswer(status: number, body: string, headers?: Record<string, string>) {
  return new LicenseClient({
    ...newServer().options(),
    fetch: async () => new Response(body, { status, headers: headers ?? {} }),
  });
}

describe("the constructor", () => {
  test.each([
    { name: "no key with the ID", keys: { other: encodedPublicKey(newTestKey(1)) }, keyId: testKeyId },
    { name: "a key that is not Base64", keys: { [testKeyId]: "not base64" }, keyId: testKeyId },
    { name: "a short key", keys: { [testKeyId]: "AAAA" }, keyId: testKeyId },
    { name: "an empty key", keys: { [testKeyId]: "" }, keyId: testKeyId },
    {
      name: "another key that is not valid",
      keys: { [testKeyId]: encodedPublicKey(newTestKey(1)), old: "AAAA" },
      keyId: "old",
    },
  ])("$name", ({ keys, keyId }) => {
    const create = () => new LicenseClient({ ...newServer().options(), signingKeys: keys });

    expect(create).toThrow(InvalidSigningKeyError);
    expect(create).toThrow(expect.objectContaining({ code: "invalidSigningKey", keyId }));
  });

  test("the default address is the License API", async () => {
    const server = newServer();
    await new LicenseClient({ ...server.options(), baseUrl: undefined }).ping();

    expect(server.requests[0]?.url.href).toBe("https://license.seatify.dev/v1/ping");
  });

  test.each(["https://example.com/seatify", "https://example.com/seatify/"])(
    "the base URL %s keeps its path",
    async (baseUrl) => {
      const server = newServer();
      await new LicenseClient({ ...server.options(), baseUrl }).ping();

      expect(server.requests[0]?.url.href).toBe("https://example.com/seatify/v1/ping");
    },
  );
});

test("each request has the headers and a new nonce", async () => {
  const server = newServer();
  const client = new LicenseClient(server.options());
  await client.ping();
  await client.ping();

  const [first, second] = server.requests;
  expect(first?.headers.get("Seatify-Publishable-Key")).toBe("sfy_pk_test");
  expect(first?.headers.get("Seatify-Signing-Key")).toBe(testKeyId);
  expect(first?.headers.get("User-Agent")).toBe(`seatify-node/${packageJson.version}`);
  expect(first?.headers.get("Seatify-Nonce")).toMatch(/^[0-9a-f-]{36}$/);
  expect(second?.headers.get("Seatify-Nonce")).not.toBe(first?.headers.get("Seatify-Nonce"));
  expect(first?.init).toMatchObject({ cache: "no-store", credentials: "omit", redirect: "error" });
});

test.each(["not JSON", "null", "[]", "{}", '{"product":null}', '{"product":{"id":"x","name":"x"}}'])(
  "the signed body %s cannot be read",
  async (body) => {
    const server = newServer();
    server.body = body;

    await expect(new LicenseClient(server.options()).ping()).rejects.toMatchObject({
      code: "unreadableAnswer",
    });
  },
);

describe("answers with an error", () => {
  test("400 has the message and the fields", async () => {
    const error = await clientWithAnswer(
      400,
      '{"message":"The request is not valid.","errors":{"device.fingerprint":"A fingerprint is required."}}',
    )
      .ping()
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(InvalidRequestError);
    expect(error).toMatchObject({
      code: "invalidRequest",
      fields: { "device.fingerprint": "A fingerprint is required." },
    });
  });

  test.each([
    { retryAfter: "30", retryAfterMs: 30_000 },
    { retryAfter: "4294967295", retryAfterMs: 4_294_967_295_000 },
    { retryAfter: "Fri, 15 Jan 2027 08:00:00 GMT", retryAfterMs: 0 },
    { retryAfter: "-1", retryAfterMs: 0 },
    { retryAfter: undefined, retryAfterMs: 0 },
  ])("429 with Retry-After $retryAfter", async ({ retryAfter, retryAfterMs }) => {
    const headers: Record<string, string> = retryAfter ? { "Retry-After": retryAfter } : {};
    const error = await clientWithAnswer(429, "{}", headers).ping().catch((error: unknown) => error);

    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ code: "rateLimited", retryAfterMs });
  });

  test.each([
    { status: 500, body: '{"message":"Something failed."}', message: "Something failed." },
    { status: 502, body: "<html></html>", message: "Bad Gateway" },
    { status: 503, body: "null", message: "Service Unavailable" },
    { status: 201, body: pingBody, message: "pong" },
  ])("$status is unexpected", async ({ status, body, message }) => {
    const error = await clientWithAnswer(status, body).ping().catch((error: unknown) => error);

    expect(error).toBeInstanceOf(UnexpectedStatusError);
    expect(error).toMatchObject({
      code: "unexpectedStatus",
      status,
      message: expect.stringContaining(message),
    });
  });
});

describe("the network", () => {
  const servers: { close: () => void }[] = [];

  async function listen(listener: RequestListener): Promise<string> {
    const server = createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push({
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function networkClient(baseUrl: string, timeoutMs?: number): LicenseClient {
    return new LicenseClient({ ...newServer().options(), fetch: undefined, baseUrl, timeoutMs });
  }

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
    }
  });

  test("an address that cannot be reached", async () => {
    const baseUrl = await listen(() => {});
    servers.pop()?.close();
    const error = await networkClient(baseUrl).ping().catch((error: unknown) => error);

    expect(error).toBeInstanceOf(SeatifyError);
    expect(error).toMatchObject({ code: "network", cause: expect.any(TypeError) });
  });

  test("an answer that does not arrive in time", async () => {
    const baseUrl = await listen(() => {});

    await expect(networkClient(baseUrl, 50).ping()).rejects.toMatchObject({
      code: "network",
      cause: { name: "TimeoutError" },
    });
  });

  test("a body that does not arrive in time", async () => {
    const baseUrl = await listen((_, response) => {
      response.writeHead(200, { "Content-Length": "100" });
      response.write("{");
    });

    await expect(networkClient(baseUrl, 50).ping()).rejects.toMatchObject({ code: "network" });
  });

  test.each<[string, () => Promise<Response>]>([
    ["an answer", () => new Promise<never>(() => {})],
    ["a body", async () => new Response(new ReadableStream())],
  ])("%s that ignores the signal still ends", async (_, fetch) => {
    const client = new LicenseClient({ ...newServer().options(), fetch, timeoutMs: 50 });
    await expect(client.ping()).rejects.toMatchObject({
      code: "network",
      cause: { name: "TimeoutError" },
    });

    const signal = AbortSignal.timeout(20);
    const slowClient = new LicenseClient({ ...newServer().options(), fetch });
    await expect(slowClient.ping({ signal })).rejects.toMatchObject({ code: "network" });
  });

  test("a redirect is not followed", async () => {
    const paths: (string | undefined)[] = [];
    const baseUrl = await listen((request, response) => {
      paths.push(request.url);
      response.writeHead(302, { Location: "/other" }).end();
    });

    await expect(networkClient(baseUrl).ping()).rejects.toMatchObject({ code: "network" });
    expect(paths).toEqual(["/v1/ping"]);
  });

  test("the application ends the request", async () => {
    const controller = new AbortController();
    const baseUrl = await listen(() => controller.abort());

    await expect(
      networkClient(baseUrl).ping({ signal: controller.signal }),
    ).rejects.toMatchObject({ code: "network", cause: { name: "AbortError" } });
  });

  test("a signal that has already ended sends no request", async () => {
    const server = newServer();

    await expect(
      new LicenseClient(server.options()).ping({ signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "network", cause: { name: "AbortError" } });
    expect(server.requests).toHaveLength(0);
  });

  test("a finished request leaves no timer", async () => {
    vi.useFakeTimers();
    try {
      await new LicenseClient(newServer().options()).ping();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
