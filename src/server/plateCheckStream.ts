import { DmvHttpError, PlateFinder, type PlateStatus } from "../plateFinder";
import { MAX_PLATES_PER_CHECK, normalizePlateCandidate, validatePlateCandidate } from "../plateRules";

export type PlateCheckEvent = {
  plate: string;
  status: "CHECKING" | PlateStatus;
  timestamp: Date;
  error?: string;
};

export interface PlateCheckFinder {
  initialize(): Promise<void>;
  getPlateStatus(plate: string): Promise<PlateStatus>;
  close(): Promise<void>;
}

export type PlateCheckOptions = {
  signal?: AbortSignal;
  warmup?: boolean;
  concurrency?: number;
  minQueuedForExtraSession?: number;
  createFinder?: (options: { signal: AbortSignal }) => PlateCheckFinder;
};

async function* emptyCandidates(): AsyncGenerator<string> {
  yield* [];
}

// A worker owns its session for the entire source stream. New candidates can arrive
// while other sessions initialize or check, without creating a new batch/session pool.
export async function* checkPlateCandidates(
  candidates: AsyncIterable<string>,
  options: PlateCheckOptions = {},
): AsyncGenerator<PlateCheckEvent> {
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
    throw new Error("Plate check concurrency must be an integer between 1 and 10.");
  }
  if (options.signal?.aborted) {
    return;
  }

  const controller = new AbortController();
  const { signal } = controller;
  const createFinder = options.createFinder ?? ((finderOptions) => new PlateFinder(emptyCandidates(), finderOptions));
  const iterator = candidates[Symbol.asyncIterator]();
  const workers = new Set<PlateCheckFinder>();
  const closing = new Map<PlateCheckFinder, Promise<void>>();
  const pending: string[] = [];
  const events: PlateCheckEvent[] = [];
  const seen = new Set<string>();
  const waitingWorkers: Array<(plate: string | undefined) => void> = [];
  let initializingWorkers = 0;
  let outstandingChecks = 0;
  let sourceDone = false;
  let sourceError: unknown;
  let sourceFailed = false;
  let blockedError: DmvHttpError | undefined;
  let wakeConsumer: (() => void) | undefined;

  function notify() {
    wakeConsumer?.();
    wakeConsumer = undefined;
  }

  function emit(plate: string, status: PlateCheckEvent["status"], error?: string) {
    if (!signal.aborted) {
      events.push({ plate, status, timestamp: new Date(), ...(error && { error }) });
      notify();
    }
  }

  function completePlate(plate: string, status: PlateStatus, error?: string) {
    outstandingChecks--;
    emit(plate, status, error);
  }

  function finishWaitingWorkers() {
    for (const resolve of waitingWorkers.splice(0)) {
      resolve(undefined);
    }
    notify();
  }

  const stopped = new Promise<IteratorResult<string>>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        finishWaitingWorkers();
        resolve({ done: true, value: undefined });
      },
      { once: true },
    );
  });
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });

  function closeFinder(finder: PlateCheckFinder): Promise<void> {
    let promise = closing.get(finder);
    if (!promise) {
      promise = Promise.resolve().then(() => finder.close());
      closing.set(finder, promise);
    }
    return promise;
  }

  function stopForDmvBlock(error: unknown): boolean {
    if (!(error instanceof DmvHttpError) || (error.statusCode !== 403 && error.statusCode !== 429)) {
      return false;
    }
    if (signal.aborted) {
      return blockedError !== undefined;
    }
    blockedError = error;
    controller.abort();
    // Stop other sessions immediately, including when the subscriber is between
    // reads. A blocked session must never trigger replacement attempts.
    for (const finder of workers) {
      void closeFinder(finder).catch(() => undefined);
    }
    return true;
  }

  function takePlate(): Promise<string | undefined> {
    if (signal.aborted) {
      return Promise.resolve(undefined);
    }
    const plate = pending.shift();
    if (plate !== undefined || sourceDone) {
      return Promise.resolve(plate);
    }
    return new Promise((resolve) => waitingWorkers.push(resolve));
  }

  function reportInitializationFailure(error: unknown) {
    if (stopForDmvBlock(error) || signal.aborted) {
      return;
    }
    const plate = pending.shift();
    if (plate !== undefined) {
      completePlate(plate, "ERROR", error instanceof Error ? error.message : "Failed to initialize DMV session.");
    }
  }

  function startNeededWorkers() {
    // Establish one session at a time to avoid bursting the DMV start page.
    // Existing sessions can check plates while the next session initializes.
    while (!signal.aborted && initializingWorkers === 0 && workers.size < concurrency && pending.length > 0) {
      if (workers.size > 0 && pending.length < (options.minQueuedForExtraSession ?? 1)) return;
      startWorker();
    }
  }

  function startWorker() {
    let finder: PlateCheckFinder;
    try {
      finder = createFinder({ signal });
    } catch (error) {
      reportInitializationFailure(error);
      return;
    }
    workers.add(finder);
    initializingWorkers++;

    void (async () => {
      try {
        try {
          await finder.initialize();
        } finally {
          initializingWorkers--;
        }

        while (!signal.aborted) {
          const plate = await takePlate();
          if (plate === undefined) {
            break;
          }
          try {
            // Reserve the first request slot for an actual result before setup.
            const checking = finder.getPlateStatus(plate);
            startNeededWorkers();
            const status = await checking;
            completePlate(
              plate,
              status,
              status === "ERROR" ? "Failed to check plate." : status === "INVALID" ? "DMV rejected the plate configuration." : undefined,
            );
          } catch (error) {
            if (stopForDmvBlock(error) || signal.aborted) {
              break;
            }
            completePlate(plate, "ERROR", error instanceof Error ? error.message : "Failed to check plate.");
          }
        }
      } catch (error) {
        reportInitializationFailure(error);
      } finally {
        await closeFinder(finder).catch(() => undefined);
        workers.delete(finder);
        startNeededWorkers();
        notify();
      }
    })();
  }

  async function produceCandidates() {
    try {
      while (!signal.aborted) {
        const next = await Promise.race([iterator.next(), stopped]);
        if (next.done || signal.aborted) {
          break;
        }
        const plate = normalizePlateCandidate(next.value);
        if (!plate || seen.has(plate)) {
          continue;
        }
        if (seen.size >= MAX_PLATES_PER_CHECK) {
          throw new Error(`A search can check at most ${MAX_PLATES_PER_CHECK} unique plates.`);
        }
        seen.add(plate);
        const validation = validatePlateCandidate(plate);
        if (!validation.valid) {
          emit(plate, "INVALID", validation.errors.join(" "));
          continue;
        }
        outstandingChecks++;
        emit(plate, "CHECKING");
        const waitingWorker = waitingWorkers.shift();
        if (waitingWorker) {
          waitingWorker(plate);
        } else {
          pending.push(plate);
          startNeededWorkers();
        }
      }
    } catch (error) {
      sourceFailed = true;
      sourceError = error;
    } finally {
      sourceDone = true;
      finishWaitingWorkers();
    }
  }

  try {
    if (options.warmup) {
      startWorker();
    }
    void produceCandidates();

    for (;;) {
      if (signal.aborted && !blockedError) {
        return;
      }
      const event = events.shift();
      if (event) {
        yield event;
      } else if (blockedError) {
        throw blockedError;
      } else if (sourceDone && outstandingChecks === 0) {
        if (sourceFailed) {
          throw sourceError;
        }
        return;
      } else {
        await new Promise<void>((resolve) => {
          wakeConsumer = resolve;
        });
      }
    }
  } finally {
    controller.abort();
    options.signal?.removeEventListener("abort", abort);
    // An upstream generator may be awaiting a remote service. Its return must not
    // prevent closing our sessions when the subscriber disconnects.
    void Promise.resolve()
      .then(() => iterator.return?.())
      .catch(() => undefined);
    await Promise.allSettled(Array.from(workers, closeFinder));
  }
}
