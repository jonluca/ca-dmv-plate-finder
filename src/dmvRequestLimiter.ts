import { setTimeout as delay } from "node:timers/promises";

// Share one start rate across sessions in this process. Concurrent workers must
// not multiply request volume or burst every time new candidates arrive.
export function createDmvRequestLimiter(intervalMs = 500) {
  let previousStart = Promise.resolve();
  let nextStartAt = 0;

  return (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) return Promise.reject(signal.reason);
    const start = previousStart.then(async () => {
      signal.throwIfAborted();
      while (Date.now() < nextStartAt) {
        await delay(nextStartAt - Date.now(), undefined, { signal });
      }
      signal.throwIfAborted();
      nextStartAt = Date.now() + intervalMs;
    });
    // An aborted request must neither poison the queue nor reserve a slot.
    previousStart = start.catch(() => undefined);
    // Keep the internal queue ordered, but release a canceled caller immediately
    // even when its turn is still behind another session's waiting request.
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      start.then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };
}

export const waitForDmvRequest = createDmvRequestLimiter();
