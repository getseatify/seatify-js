// This program starts Electron once for each case, because an application can quit only once. The arguments go to
// Electron.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The workflow changes the version of Electron only in the workspace. The folder of the package has its own copy.
const electron = createRequire(new URL("../../../package.json", import.meta.url))("electron");
const cases = [
  ["electron.mjs", "ES module"],
  ["electron.mjs", "CommonJS"],
  ["early-window.mjs", "early window"],
  ["quit.mjs", "answers"],
  ["quit.mjs", "hangs"],
  ["quit.mjs", "stopped"],
  ["quit.mjs", "unlicensed"],
];

function runCase([file, name]) {
  const userData = mkdtempSync(path.join(tmpdir(), "seatify-electron-"));
  const child = spawn(
    electron,
    [
      ...process.argv.slice(2),
      // Without this switch, the tests write into the real keychain of macOS.
      "--use-mock-keychain",
      `--user-data-dir=${userData}`,
      fileURLToPath(new URL(file, import.meta.url)),
      name,
    ],
    { env: { ...process.env, SEATIFY_TEST_CASE: name }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data) => (output += data));
  }
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);

  return new Promise((resolve) => {
    child.on("close", (code) => {
      clearTimeout(timer);
      rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
      console.log(`${code === 0 ? "Passed" : "FAILED"}: ${file} ${name}\n${output}`);
      resolve(code === 0);
    });
  });
}

const results = await Promise.all(cases.map(runCase));
process.exitCode = results.every(Boolean) ? 0 : 1;
