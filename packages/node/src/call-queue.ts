import { SeatifyError } from "./errors.ts";

export interface Turn {
  /** Resolves when all earlier calls have ended. */
  ready: Promise<void>;

  /** Every turn must end with this call. Otherwise, the later calls wait forever. */
  leave: () => void;
}

export class CallQueue {
  #last: Promise<void> = Promise.resolve();

  reserve(): Turn {
    const ready = this.#last;
    let leave = () => {};
    const finished = new Promise<void>((resolve) => {
      leave = resolve;
    });
    // A call that gives up its turn early must not let the next call pass the earlier calls.
    this.#last = ready.then(() => finished);

    return { ready, leave };
  }

  async run<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    const { ready, leave } = this.reserve();
    try {
      await waitFor(ready, signal);

      return await work();
    } finally {
      leave();
    }
  }
}

/** Fails with the code `network` when the signal ends the wait, as a request does. */
export async function waitFor(ready: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) {
    return ready;
  }

  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () =>
      reject(
        new SeatifyError("network", "The call ended before its turn.", { cause: signal.reason }),
      );
  });
  signal.addEventListener("abort", abort);
  if (signal.aborted) {
    abort();
  }

  try {
    await Promise.race([ready, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
