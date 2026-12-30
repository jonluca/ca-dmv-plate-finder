import { setTimeout as delay } from "node:timers/promises";

export const MAX_DMV_SESSIONS = 10;

// Queue starts, not whole requests. All sessions in this process share one rate.
export function createDmvRequestLimiter(intervalMs = 500) {
  let previousStart = Promise.resolve();
  let nextStartAt = 0;

  return (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(signal.reason);
    const start = previousStart.then(async () => {
      while (performance.now() < nextStartAt) {
        await delay(nextStartAt - performance.now(), undefined, { signal });
      }
      signal.throwIfAborted();
      nextStartAt = performance.now() + intervalMs;
    });
    // Preserve queue order without reserving a slot for a canceled caller.
    previousStart = start.catch(() => undefined);
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      start.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  };
}

export const waitForDmvRequest = createDmvRequestLimiter();
