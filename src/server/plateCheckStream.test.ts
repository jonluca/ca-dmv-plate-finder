import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { checkPlateCandidates, type PlateCheckEvent, type PlateCheckFinder } from "./plateCheckStream";
import { DmvHttpError, type PlateStatus } from "../plateFinder";

async function* candidates(plates: string[]) {
  yield* plates;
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

test("a slow second initialization does not delay the first result", async () => {
  const firstInitialization = Promise.withResolvers<void>();
  const slowInitialization = Promise.withResolvers<void>();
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
  await Array.fromAsync(stream);
  assert.equal(closed, 2);
});

test("each DMV session handles only one active check", async () => {
  const slowCheck = Promise.withResolvers<void>();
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
  await Array.fromAsync(stream);
  assert.deepEqual(checked, ["BETA", "GAMMA", "DELTA", "ALPHA"]);
});

test("reuse the session across gaps in a live stream", async () => {
  const secondCandidate = Promise.withResolvers<void>();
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
  await Array.fromAsync(stream);
  assert.equal(created, 1);
  assert.equal(closed, 1);
});

test("use one session by default even when candidates queue up", async () => {
  const initialization = Promise.withResolvers<void>();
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
  const results = await Array.fromAsync(stream);
  assert.deepEqual(checked, plates);
  assert.equal(results.filter((event) => event.status === "AVAILABLE").length, plates.length);
  assert.equal(created, 1, "A queued batch must not create extra sessions that consume shared request slots");
  assert.equal(initialized, 1);
  assert.equal(closed, 1);
});

test("warm one session and cancel without waiting on the source", async () => {
  const started = Promise.withResolvers<void>();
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
});

test("validate and deduplicate, then recover from a failed session", async () => {
  const lifecycle: string[] = [];
  const checked: string[] = [];
  const events = await Array.fromAsync(
    checkPlateCandidates(candidates([" alpha ", "ALPHA", "0BAD", "BETA", "GAMMA"]), {
      concurrency: 1,
      createFinder: () => {
        const fails = lifecycle.length === 0;
        lifecycle.push("open");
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
          async close() {
            await setImmediate();
            lifecycle.push("close");
          },
        };
      },
    }),
  );
  const terminal = events.filter((event) => event.status !== "CHECKING");
  assert.equal(terminal.length, 4);
  const failed = terminal.find((event) => event.plate === "ALPHA");
  assert.equal(failed?.status, "ERROR");
  assert.equal(failed.error, "Failed to initialize DMV session.");
  assert.equal(terminal.find((event) => event.plate === "0BAD")?.status, "INVALID");
  assert.deepEqual(checked, ["BETA", "GAMMA"]);
  assert.deepEqual(lifecycle, ["open", "close", "open", "close"]);
});

test("all session failures still finish every plate", async () => {
  const events = await Array.fromAsync(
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
});

test("do not replace sessions blocked during initialization", async () => {
  for (const statusCode of [403, 429]) {
    const initialization = Promise.withResolvers<void>();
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
    await assert.rejects(Array.fromAsync(stream), (actual) => actual === error);
    assert.equal(created, 1, `HTTP ${statusCode} must not open a new session for every remaining plate`);
    assert.equal(checked, 0);
    assert.equal(closed, 1);
    assert.equal(workerSignal?.aborted, true);
  }
});

test("retain prior results and close the input source on a blocked check", async () => {
  for (const statusCode of [403, 429]) {
    const blockedCheck = Promise.withResolvers<void>();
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
    await assert.rejects(Array.fromAsync(stream), (actual) => actual === error);
    assert.deepEqual(checked, ["ALPHA", "BETA"]);
    assert.equal(created, 1);
    assert.equal(closed, 1);
    assert.equal(returned, true, "Return the upstream source even when its next candidate is still pending");
    assert.equal(workerSignal?.aborted, true);
  }
});

test("a blocked check cancels other sessions immediately", async () => {
  const startedSecondSession = Promise.withResolvers<void>();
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

  await assert.rejects(Array.fromAsync(stream), (actual) => actual === error);
  assert.equal(created, 2);
  assert.equal(closed, 2);
  assert.equal(canceledInitialization, true);
  assert.deepEqual(checked, ["ALPHA"]);
});

test("returning the iterator closes active checks", async () => {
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
});

test("bound the total unique candidate queue", async () => {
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
});

test("reject unsafe concurrency and skip sessions for canceled searches", async () => {
  for (const concurrency of [0, -1, 1.5, 11]) {
    await assert.rejects(checkPlateCandidates(candidates([]), { concurrency }).next(), /concurrency/);
  }
  const stream = checkPlateCandidates(candidates(["WAVE"]), {
    signal: AbortSignal.abort(),
    warmup: true,
    createFinder: () => assert.fail("Unexpected session"),
  });
  assert.deepEqual(await Array.fromAsync(stream), []);
});

test("finish pending checks before reporting a source failure, without exposing upstream details", async () => {
  async function* source() {
    yield "FIRST";
    yield "LAST";
    throw new Error("Source stopped");
  }
  const terminal: PlateCheckEvent[] = [];
  const stream = checkPlateCandidates(source(), {
    createFinder: () => ({
      async initialize() {},
      async getPlateStatus(plate) {
        if (plate === "FIRST") throw new Error("Private upstream detail");
        return "AVAILABLE";
      },
      async close() {},
    }),
  });
  await assert.rejects(async () => {
    for await (const event of stream) if (event.status !== "CHECKING") terminal.push(event);
  }, /Source stopped/);
  assert.deepEqual(
    terminal.map(({ plate, status, error }) => [plate, status, error]),
    [
      ["FIRST", "ERROR", "Failed to check plate."],
      ["LAST", "AVAILABLE", undefined],
    ],
  );
});
