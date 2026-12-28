import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const vectorUrl = new URL("../../../testdata/vectors/recorded/ping-200.json", import.meta.url);

for (const [format, load] of [
  ["ES module", () => import("@seatify/node")],
  ["CommonJS", async () => require("@seatify/node")],
]) {
  test(`The ${format} build verifies an answer.`, async (t) => {
    const { LicenseClient, SeatifyError } = await load();
    const { request, response, signing_public_key } = JSON.parse(readFileSync(vectorUrl, "utf8"));
    const options = {
      publishableKey: request.publishable_key,
      signingKeyId: request.signing_key_id,
      signingKeys: { [request.signing_key_id]: signing_public_key },
      baseUrl: new URL(request.url).origin,
      fetch: async () => new Response(response.body, { headers: response.headers }),
    };

    await assert.rejects(new LicenseClient(options).ping(), SeatifyError);

    t.mock.method(crypto, "randomUUID", () => request.nonce);
    const { product } = await new LicenseClient(options).ping();
    assert.equal(product.code, "ATLAS");
  });
}

// The license of this program is stored, and its next validation is due after one hour.
test("The schedule of a manager does not keep a program running.", () => {
  const program = `
    import { LicenseManager } from "@seatify/node";

    const manager = new LicenseManager({
      productId: "prod_1",
      publishableKey: "sfy_pk_test",
      signingKeyId: "test",
      signingKeys: { test: "H191go886IAAznEPyOfPS90AWePb7/cseLHAxTud7wE=" },
      store: {
        load: () => '{"version":1,"license_key":"KEY","latest_seen_at":"2026-01-01T00:00:00Z"}',
        save: () => {},
        delete: () => {},
      },
      fetch: () => Promise.reject(new TypeError("The test has no network.")),
    });
    await manager.start();
    console.log(manager.state.type);
  `;

  const output = execFileSync(process.execPath, ["--input-type=module", "--eval", program], {
    cwd: import.meta.dirname,
    encoding: "utf8",
    timeout: 30_000,
  });

  assert.equal(output, "unverified\n");
});

test("Each build has its types.", () => {
  const files = readdirSync(new URL("../dist", import.meta.url)).sort();
  assert.deepEqual(files, ["index.cjs", "index.d.cts", "index.d.mts", "index.mjs"]);
});
