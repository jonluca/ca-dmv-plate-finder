import assert from "node:assert/strict";

import { checkPlateCandidates, type PlateCheckEvent, type PlateCheckFinder } from "./plateCheckStream";
import { DmvHttpError, type PlateStatus } from "../plateFinder";

function gate() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function* candidates(plates: string[]) {
  yield* plates;
}

async function collect(stream: AsyncIterable<PlateCheckEvent>) {
  const events: PlateCheckEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

async function nextResult(stream: AsyncGenerator<PlateCheckEvent>) {
  for (;;) {
    const next = await stream.next();
    assert.equal(next.done, false, "Expected a plate result before the stream ended");
    if (next.value.status !== "CHECKING") {
      return next.value;
    }
  }
}

async function firstResultDoesNotWaitForOtherSessions() {
  const firstInitialization = gate();
  const slowInitialization = gate();
  const initialized = [firstInitialization, slowInitialization];
  let created = 0;
  let closed = 0;
  const stream = checkPlateCandidates(candidates(["ALPHA", "BETA"]), {
    concurrency: 2,
    createFinder: ({ signal }) => {
      const initialization = initialized[created++]!;
      signal.addEventListener("abort", () => initialization.reject(new Error("Canceled unused session")), { once: true });
      return {
        initialize: () => initialization.promise,
        getPlateStatus: async () => "AVAILABLE",
        close: async () => {
          closed++;
        },
      };
    },
  });

  assert.equal((await stream.next()).value.status, "CHECKING");
  assert.equal((await stream.next()).value.status, "CHECKING");
  assert.equal(created, 1, "Initialize sessions sequentially even when several candidates are queued");
  firstInitialization.resolve();
  assert.equal((await nextResult(stream)).plate, "ALPHA");
  assert.equal(created, 2, "Start another session while the initialized session checks plates");
  assert.equal((await nextResult(stream)).plate, "BETA");
  await collect(stream);
  assert.equal(closed, 2);
}

async function workersOwnSessionsExclusively() {
  const slowCheck = gate();
  let created = 0;
  const checked: string[] = [];
  const stream = checkPlateCandidates(candidates(["ALPHA", "BETA", "GAMMA", "DELTA"]), {
    concurrency: 2,
    createFinder: () => {
      created++;
      let active = false;
      return {
        initialize: async () => undefined,
        getPlateStatus: async (plate) => {
          assert.equal(active, false, "A DMV session must never check two plates at once");
          active = true;
          if (plate === "ALPHA") {
            await slowCheck.promise;
          }
          checked.push(plate);
          active = false;
          return "UNAVAILABLE";
        },
        close: async () => undefined,
      };
    },
  });

  assert.equal((await nextResult(stream)).plate, "BETA");
  assert.equal((await nextResult(stream)).plate, "GAMMA");
  assert.equal((await nextResult(stream)).plate, "DELTA");
  assert.equal(created, 2);
  slowCheck.resolve();
  assert.equal((await nextResult(stream)).plate, "ALPHA");
  await collect(stream);
  assert.deepEqual(checked, ["BETA", "GAMMA", "DELTA", "ALPHA"]);
}

async function reusesOneSessionAcrossStreamingCandidates() {
  const secondCandidate = gate();
  let created = 0;
  let closed = 0;
  async function* source() {
    yield "ALPHA";
    await secondCandidate.promise;
    yield "BETA";
  }
  const stream = checkPlateCandidates(source(), {
    createFinder: () => {
      created++;
      return {
        initialize: async () => undefined,
        getPlateStatus: async () => "AVAILABLE",
        close: async () => {
          closed++;
        },
      };
    },
  });

  assert.equal((await nextResult(stream)).plate, "ALPHA");
  assert.equal(created, 1, "A single candidate should initialize only one session");
  assert.equal(closed, 0, "Keep the session while more candidates can arrive");
  secondCandidate.resolve();
  assert.equal((await nextResult(stream)).plate, "BETA");
  await collect(stream);
  assert.equal(created, 1);
  assert.equal(closed, 1);
}

async function defaultReusesOneSessionForQueuedBatch() {
  const initialization = gate();
  const plates = ["ALPHA", "BETA", "GAMMA", "DELTA", "EPSLN", "ZETA"];
  const checked: string[] = [];
  let created = 0;
  let initialized = 0;
  let closed = 0;
  const stream = checkPlateCandidates(candidates(plates), {
    createFinder: () => {
      created++;
      return {
        initialize: async () => {
          initialized++;
          await initialization.promise;
        },
        getPlateStatus: async (plate) => {
          checked.push(plate);
          return "AVAILABLE";
        },
        close: async () => {
          closed++;
        },
      };
    },
  });

  for (const plate of plates) {
    const next = await stream.next();
    assert.equal(next.value.plate, plate);
    assert.equal(next.value.status, "CHECKING");
  }
  initialization.resolve();
  const results = await collect(stream);
  assert.deepEqual(checked, plates);
  assert.equal(results.filter((event) => event.status === "AVAILABLE").length, plates.length);
  assert.equal(created, 1, "A queued batch must not create extra sessions that consume shared request slots");
  assert.equal(initialized, 1);
  assert.equal(closed, 1);
}

async function warmsOneSessionAndCancelsWithoutWaitingForSource() {
  const started = gate();
  const controller = new AbortController();
  let created = 0;
  let closed = 0;
  let returned = false;
  let workerSignal: AbortSignal | undefined;
  const source: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<string>>(() => undefined),
      return: async () => {
        returned = true;
        return { done: true, value: undefined };
      },
    }),
  };
  const stream = checkPlateCandidates(source, {
    warmup: true,
    signal: controller.signal,
    createFinder: ({ signal }) => {
      workerSignal = signal;
      created++;
      return {
        initialize: async () => {
          started.resolve();
          await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Aborted"))));
        },
        getPlateStatus: async () => "AVAILABLE",
        close: async () => {
          closed++;
        },
      };
    },
  });

  const first = stream.next();
  await started.promise;
  assert.equal(created, 1, "Warmup should start only one session before any ideas arrive");
  controller.abort();
  assert.equal((await first).done, true);
  assert.equal(workerSignal?.aborted, true);
  assert.equal(closed, 1);
  assert.equal(returned, true);
}

async function handlesFailuresValidationAndDeduplication() {
  let created = 0;
  const checked: string[] = [];
  const events = await collect(
    checkPlateCandidates(candidates([" alpha ", "ALPHA", "0BAD", "BETA", "GAMMA"]), {
      concurrency: 1,
      createFinder: () => {
        const fails = created++ === 0;
        return {
          initialize: async () => {
            if (fails) {
              throw new Error("Session unavailable");
            }
          },
          getPlateStatus: async (plate) => {
            checked.push(plate);
            return "AVAILABLE";
          },
          close: async () => undefined,
        };
      },
    }),
  );
  const terminal = events.filter((event) => event.status !== "CHECKING");
  assert.equal(terminal.length, 4);
  assert.equal(terminal.find((event) => event.plate === "ALPHA")?.status, "ERROR");
  assert.equal(terminal.find((event) => event.plate === "0BAD")?.status, "INVALID");
  assert.deepEqual(checked, ["BETA", "GAMMA"]);
}

async function allSessionFailuresStillFinishEveryPlate() {
  const events = await collect(
    checkPlateCandidates(candidates(["ALPHA", "BETA", "GAMMA"]), {
      createFinder: () => ({
        initialize: async () => {
          throw new Error("Unavailable");
        },
        getPlateStatus: async () => "AVAILABLE",
        close: async () => undefined,
      }),
    }),
  );
  assert.equal(events.filter((event) => event.status === "ERROR").length, 3);
}

async function initializationBlocksStopWithoutReplacementSessions() {
  for (const statusCode of [403, 429]) {
    const initialization = gate();
    const error = new DmvHttpError(statusCode, "start");
    let created = 0;
    let closed = 0;
    let checked = 0;
    let workerSignal: AbortSignal | undefined;
    const stream = checkPlateCandidates(candidates(["ALPHA", "BETA", "GAMMA", "DELTA"]), {
      createFinder: ({ signal }) => {
        created++;
        workerSignal = signal;
        return {
          initialize: () => initialization.promise,
          getPlateStatus: async () => {
            checked++;
            return "AVAILABLE";
          },
          close: async () => {
            closed++;
          },
        };
      },
    });

    assert.equal((await stream.next()).value.status, "CHECKING");
    initialization.reject(error);
    await assert.rejects(collect(stream), (actual) => actual === error);
    assert.equal(created, 1, `HTTP ${statusCode} must not open a new session for every remaining plate`);
    assert.equal(checked, 0);
    assert.equal(closed, 1);
    assert.equal(workerSignal?.aborted, true);
  }
}

async function availabilityBlockKeepsResultsAndStopsSource() {
  for (const statusCode of [403, 429]) {
    const blockedCheck = gate();
    const error = new DmvHttpError(statusCode, "availability");
    let nextCandidate = 0;
    let returned = false;
    let closed = 0;
    let created = 0;
    let workerSignal: AbortSignal | undefined;
    const checked: string[] = [];
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          const plate = ["ALPHA", "BETA", "GAMMA"][nextCandidate++];
          return plate === undefined ? new Promise<IteratorResult<string>>(() => undefined) : { done: false, value: plate };
        },
        return: async () => {
          returned = true;
          return { done: true, value: undefined };
        },
      }),
    };
    const stream = checkPlateCandidates(source, {
      concurrency: 1,
      createFinder: ({ signal }) => {
        workerSignal = signal;
        created++;
        return {
          initialize: async () => undefined,
          getPlateStatus: async (plate) => {
            checked.push(plate);
            if (plate === "BETA") {
              await blockedCheck.promise;
            }
            return "AVAILABLE";
          },
          close: async () => {
            closed++;
          },
        };
      },
    });

    const firstResult = await nextResult(stream);
    assert.equal(firstResult.plate, "ALPHA");
    assert.equal(firstResult.status, "AVAILABLE");
    blockedCheck.reject(error);
    await assert.rejects(collect(stream), (actual) => actual === error);
    assert.deepEqual(checked, ["ALPHA", "BETA"]);
    assert.equal(created, 1);
    assert.equal(closed, 1);
    assert.equal(returned, true, "Return the upstream source even when its next candidate is still pending");
    assert.equal(workerSignal?.aborted, true);
  }
}

async function blockedCheckClosesOtherInitializingSessions() {
  const startedSecondSession = gate();
  let created = 0;
  let closed = 0;
  let canceledInitialization = false;
  const checked: string[] = [];
  const error = new DmvHttpError(403, "availability");
  const stream = checkPlateCandidates(candidates(["ALPHA", "BETA", "GAMMA", "DELTA"]), {
    concurrency: 2,
    createFinder: ({ signal }) => {
      const isFirst = created++ === 0;
      return {
        initialize: async () => {
          if (isFirst) return;
          startedSecondSession.resolve();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                canceledInitialization = true;
                reject(new Error("Canceled session"));
              },
              { once: true },
            );
          });
        },
        getPlateStatus: async (plate) => {
          checked.push(plate);
          await startedSecondSession.promise;
          throw error;
        },
        close: async () => {
          closed++;
        },
      };
    },
  });

  await assert.rejects(collect(stream), (actual) => actual === error);
  assert.equal(created, 2);
  assert.equal(closed, 2);
  assert.equal(canceledInitialization, true);
  assert.deepEqual(checked, ["ALPHA"]);
}

async function iteratorReturnClosesActiveChecks() {
  let closed = 0;
  let workerSignal: AbortSignal | undefined;
  const stream = checkPlateCandidates(candidates(["ALPHA"]), {
    createFinder: ({ signal }): PlateCheckFinder => {
      workerSignal = signal;
      return {
        initialize: async () => undefined,
        getPlateStatus: () =>
          new Promise<PlateStatus>((resolve) => {
            if (signal.aborted) {
              resolve("ERROR");
            } else {
              signal.addEventListener("abort", () => resolve("ERROR"), { once: true });
            }
          }),
        close: async () => {
          closed++;
        },
      };
    },
  });
  assert.equal((await stream.next()).value.status, "CHECKING");
  await stream.return(undefined);
  assert.equal(workerSignal?.aborted, true);
  assert.equal(closed, 1);
}

async function boundsTheTotalCandidateQueue() {
  let results = 0;
  const stream = checkPlateCandidates(candidates(Array.from({ length: 1001 }, (_value, index) => String(index).padStart(4, "0"))), {
    createFinder: () => {
      throw new Error("Invalid candidates should not start a session");
    },
  });
  await assert.rejects(async () => {
    for await (const event of stream) {
      assert.equal(event.status, "INVALID");
      results++;
    }
  }, /at most 1000 unique plates/);
  assert.equal(results, 1000);
}

for (const test of [
  firstResultDoesNotWaitForOtherSessions,
  workersOwnSessionsExclusively,
  reusesOneSessionAcrossStreamingCandidates,
  defaultReusesOneSessionForQueuedBatch,
  warmsOneSessionAndCancelsWithoutWaitingForSource,
  handlesFailuresValidationAndDeduplication,
  allSessionFailuresStillFinishEveryPlate,
  initializationBlocksStopWithoutReplacementSessions,
  availabilityBlockKeepsResultsAndStopsSource,
  blockedCheckClosesOtherInitializingSessions,
  iteratorReturnClosesActiveChecks,
  boundsTheTotalCandidateQueue,
]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      test(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${test.name} did not finish`)), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
