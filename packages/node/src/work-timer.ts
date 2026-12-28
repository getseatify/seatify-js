import { clock } from "./clock.ts";

// The timers of Node.js can stop while the device sleeps, and Node.js gives no notice when the device wakes.
// A short timer finds the work that became due in that time.
const wakeCheckIntervalMs = 60_000;

export class WorkTimer {
  #timer: NodeJS.Timeout | undefined;

  start(delayMs: number, work: () => void): void {
    this.stop();
    const workAt = clock.uptime() + delayMs;

    const wait = () => {
      const remainingMs = workAt - clock.uptime();
      if (remainingMs <= 0) {
        work();
        return;
      }
      this.#timer = setTimeout(wait, Math.min(remainingMs, wakeCheckIntervalMs));
      // The program must be able to end while the manager waits for its next work.
      this.#timer.unref();
    };
    wait();
  }

  stop(): void {
    clearTimeout(this.#timer);
  }
}
