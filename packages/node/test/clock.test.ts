import { setTimeout } from "node:timers/promises";
import { expect, test } from "vitest";
import { clock } from "../src/clock.ts";

test("the uptime counts milliseconds", async () => {
  const start = clock.uptime();

  await setTimeout(200);

  const passedMs = clock.uptime() - start;
  expect(passedMs).toBeGreaterThan(150);
  expect(passedMs).toBeLessThan(5000);
});
