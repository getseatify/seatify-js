import type { FetchFunction, LicenseManager } from "@seatify/node";
import { net } from "electron";

const checkIntervalMs = 5_000;

// These requests fail after a wake, while net.isOnline() is true the whole time.
const interruptionPattern = /net::ERR_NETWORK_(CHANGED|IO_SUSPENDED)/;

// The main process gets no event when the network comes back, so the watcher asks for it. It asks only between a
// request that failed and the next request that succeeds.
export class NetworkWatcher {
  #manager: LicenseManager | undefined;
  #wasOnline = true;
  #timer: NodeJS.Timeout | undefined;

  connect(manager: LicenseManager): void {
    this.#manager = manager;
  }

  watch(send: FetchFunction): FetchFunction {
    return async (url, init) => {
      const wasOnline = net.isOnline();
      try {
        const response = await send(url, init);
        this.#stop();
        return response;
      } catch (error) {
        this.#start(wasOnline);
        if (interruptionPattern.test(String(error))) {
          this.#wasOnline = false;
        }
        throw error;
      }
    };
  }

  #start(wasOnline: boolean): void {
    if (!this.#timer) {
      this.#wasOnline = wasOnline;
      this.#timer = setInterval(() => this.#check(), checkIntervalMs);
      this.#timer.unref();
    }
  }

  #stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #check(): void {
    if (!this.#manager?.isRunning) {
      this.#stop();
      return;
    }

    const isOnline = net.isOnline();
    if (isOnline && !this.#wasOnline) {
      this.#manager.notifyNetworkAvailable();
    }
    this.#wasOnline = isOnline;
  }
}
