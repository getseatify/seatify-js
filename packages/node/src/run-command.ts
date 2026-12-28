import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function runCommand(
  file: string,
  args: string[],
  timeoutMs = 5_000,
): Promise<string> {
  const { stdout } = await execute(file, args, { timeout: timeoutMs, windowsHide: true });
  return stdout;
}
