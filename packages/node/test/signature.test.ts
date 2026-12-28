import { ClockMismatchError, LicenseClient } from "@seatify/node";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  encodedPublicKey,
  newTestKey,
  pingBody,
  type SignedAnswer,
  type Signing,
  TestServer,
  testNow,
} from "./test-server.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: testNow });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a changed answer is refused", () => {
  const replaceInSignature = (answer: SignedAnswer, search: string, replacement: string) => {
    const signature = answer.headers.get("Seatify-Signature")!;
    expect(signature).toContain(search);
    answer.headers.set("Seatify-Signature", signature.replace(search, replacement));
  };

  const cases: {
    name: string;
    changeSigning?: (signing: Signing) => void;
    changeAnswer?: (answer: SignedAnswer) => void;
  }[] = [
    {
      name: "changed body",
      changeAnswer: (answer) => {
        answer.body = '{"product":{"id":"x","name":"x","code":"x"}}';
      },
    },
    { name: "missing digest", changeAnswer: ({ headers }) => headers.delete("Digest") },
    { name: "missing signature", changeAnswer: ({ headers }) => headers.delete("Seatify-Signature") },
    { name: "missing date", changeAnswer: ({ headers }) => headers.delete("Date") },
    {
      name: "date that is not an HTTP date",
      changeSigning: (signing) => {
        signing.date = Object.assign(new Date(testNow), { toUTCString: () => "2027-01-15T08:00:00Z" });
      },
    },
    {
      name: "changed date",
      changeAnswer: ({ headers }) => headers.set("Date", "Fri, 15 Jan 2027 08:00:01 GMT"),
    },
    { name: "another nonce", changeSigning: (signing) => (signing.nonce = "other-nonce") },
    { name: "no nonce", changeSigning: (signing) => (signing.nonce = "") },
    { name: "another path", changeSigning: (signing) => (signing.target = "/v1/licenses/validate") },
    { name: "another method", changeSigning: (signing) => (signing.method = "POST") },
    { name: "another host", changeSigning: (signing) => (signing.host = "license.seatify.dev") },
    { name: "unknown key ID", changeSigning: (signing) => (signing.keyId = "otherkey00000001") },
    { name: "key ID of an object property", changeSigning: (signing) => (signing.keyId = "constructor") },
    { name: "another key with the same ID", changeSigning: (signing) => (signing.key = newTestKey(2)) },
    { name: "another algorithm", changeSigning: (signing) => (signing.algorithm = "rsa-sha256") },
    {
      name: "other signed headers",
      changeSigning: (signing) => (signing.headers = "(request-target) host date digest"),
    },
    {
      name: "parameter without quotes",
      changeAnswer: (answer) =>
        replaceInSignature(answer, 'algorithm="ed25519"', "algorithm=ed25519"),
    },
    {
      name: "valid signature with characters that are not Base64",
      changeAnswer: (answer) => replaceInSignature(answer, ' signature="', ' signature="!'),
    },
  ];

  test.each(cases)("$name", async ({ changeSigning, changeAnswer }) => {
    const server = new TestServer(pingBody);
    server.changeSigning = changeSigning ?? server.changeSigning;
    server.changeAnswer = changeAnswer ?? server.changeAnswer;

    await expect(new LicenseClient(server.options()).ping()).rejects.toMatchObject({
      code: "invalidSignature",
    });
  });
});

test("an old key in the object still verifies", async () => {
  const oldKey = newTestKey(2);
  const server = new TestServer(pingBody);
  server.changeSigning = (signing) => {
    signing.key = oldKey;
    signing.keyId = "oldkey0000000001";
  };
  const options = server.options();
  options.signingKeys["oldkey0000000001"] = encodedPublicKey(oldKey);

  await expect(new LicenseClient(options).ping()).resolves.toMatchObject({ signedAt: testNow });
});

test.each([",", " , ", ",  ", ",\t"])("the separator %j verifies", async (separator) => {
  const server = new TestServer(pingBody);
  server.changeAnswer = ({ headers }) => {
    const signature = headers.get("Seatify-Signature")!;
    headers.set("Seatify-Signature", ` ${signature.replaceAll('", ', `"${separator}`)} `);
  };

  await expect(new LicenseClient(server.options()).ping()).resolves.toBeDefined();
});

describe("the clock check", () => {
  test.each([
    { name: "too early", maxClockSkewMs: 300_000, offset: -301_000, mismatch: true },
    { name: "too late", maxClockSkewMs: 300_000, offset: 301_000, mismatch: true },
    { name: "earliest accepted date", maxClockSkewMs: 300_000, offset: -300_000, mismatch: false },
    { name: "latest accepted date", maxClockSkewMs: 300_000, offset: 300_000, mismatch: false },
    { name: "no limit", maxClockSkewMs: undefined, offset: -31_536_000_000, mismatch: false },
  ])("$name", async ({ maxClockSkewMs, offset, mismatch }) => {
    const signedAt = new Date(testNow.getTime() + offset);
    const server = new TestServer(pingBody);
    server.changeSigning = (signing) => {
      signing.date = signedAt;
    };
    const ping = new LicenseClient({ ...server.options(), maxClockSkewMs }).ping();

    if (!mismatch) {
      expect((await ping).signedAt).toEqual(signedAt);
      return;
    }
    const error = await ping.catch((error: unknown) => error);
    expect(error).toBeInstanceOf(ClockMismatchError);
    expect(error).toMatchObject({ code: "clockMismatch", signedAt });
  });
});
