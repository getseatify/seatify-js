import { uptime } from "node:os";

export const clock = {
  now: (): number => Date.now(),

  // A change of the clock of the device does not move this time, and the time also counts while the device
  // sleeps. The clock of process.hrtime stops during the sleep on Linux.
  uptime: (): number =>
    process.platform === "linux" ? uptime() * 1000 : Number(process.hrtime.bigint()) / 1e6,
};
