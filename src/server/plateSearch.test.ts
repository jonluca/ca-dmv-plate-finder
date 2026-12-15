import assert from "node:assert/strict";
import { DmvHttpError } from "../plateFinder";
import { QUICK_IDEA_COUNT } from "../plateRules";
import { checkPlateCandidates, type PlateCheckFinder } from "./plateCheckStream";
import { streamPlateSearch, type PlateSearchEvent } from "./plateSearch";
import type { GeneratedPlateStreamEvent } from "./openai/platePromptGenerator";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const watchdog = setTimeout(() => {
  throw new Error("Plate search test hung.");
}, 5000);
try {
  const allowFirst = deferred();
  const allowRest = deferred();
  const warmed = deferred();
  let sessions = 0;
  let closed = 0;
  let generatedSignal: AbortSignal | undefined;
  const checked: string[] = [];
  const createFinder = (): PlateCheckFinder => {
    sessions++;
    return {
      async initialize() {
        warmed.resolve();
      },
      async getPlateStatus(plate) {
        checked.push(plate);
        return "AVAILABLE";
      },
      async close() {
        closed++;
      },
    };
  };
  const stream = streamPlateSearch(
    { prompt: "ocean" },
    {
      check: (source, options) => checkPlateCandidates(source, { ...options, createFinder }),
      generate: async function* ({ signal }): AsyncGenerator<GeneratedPlateStreamEvent> {
        generatedSignal = signal;
        await allowFirst.promise;
        yield { type: "plate", plate: "OCEAN", model: "test", generatedCount: 1 };
        await allowRest.promise;
        yield { type: "complete", plates: ["OCEAN", "SURF"], rejected: [], model: "test" };
      },
    },
  );
  const first = stream.next();
  await warmed.promise;
  assert.equal(sessions, 1, "One session warms before the first idea arrives.");
  allowFirst.resolve();
  const received: PlateSearchEvent[] = [];
  const firstEvent = await first;
  assert.equal(firstEvent.done, false);
  received.push(firstEvent.value!);
  while (!received.some((event) => event.type === "result" && event.result.status === "AVAILABLE")) {
    const event = await stream.next();
    assert.equal(event.done, false);
    received.push(event.value!);
  }
  assert.deepEqual(checked, ["OCEAN"], "Availability arrives while generation is still waiting to finish.");
  assert.equal(
    received.some((event) => event.type === "complete"),
    false,
  );
  allowRest.resolve();
  for await (const event of stream) received.push(event);
  assert.deepEqual(checked, ["OCEAN", "SURF"], "Final candidates are checked, streamed duplicates are not rechecked.");
  assert.equal(sessions, 1, "Later ideas reuse the existing session.");
  assert.equal(closed, 1);
  assert.equal(received.at(-1)?.type, "complete");
  assert.equal(generatedSignal?.aborted, true, "Finished searches release generation resources.");

  // A queue of ideas can make progress while one response is slow. The
  // first check still gets a slot before the second session starts.
  const slowPlate = deferred();
  const order: string[] = [];
  const queuedPlates = ["OCEAN", "SURF", "SEA", "SUN", "WAVE", "TIDE", "BAY", "SAND"];
  let queuedSessions = 0;
  let closedSessions = 0;
  const queued = streamPlateSearch(
    { plates: queuedPlates },
    {
      check: (source, options) =>
        checkPlateCandidates(source, {
          ...options,
          createFinder: () => ({
            async initialize() {
              order.push("init");
              queuedSessions++;
            },
            async getPlateStatus(plate) {
              order.push(plate);
              if (plate === "OCEAN") await slowPlate.promise;
              return "AVAILABLE";
            },
            async close() {
              closedSessions++;
            },
          }),
        }),
    },
  );
  const finishedPlates: string[] = [];
  for await (const event of queued) {
    if (event.type === "result" && event.result.status === "AVAILABLE") {
      finishedPlates.push(event.result.plate);
      slowPlate.resolve();
    }
  }
  assert.deepEqual(order.slice(0, 3), ["init", "OCEAN", "init"]);
  assert.equal(finishedPlates[0], "SURF");
  assert.deepEqual(finishedPlates.sort(), queuedPlates.sort());
  assert.equal(queuedSessions, 2);
  assert.equal(closedSessions, 2);

  const partialEvents: PlateSearchEvent[] = [];
  for await (const event of streamPlateSearch(
    { prompt: "partial failure" },
    {
      check: (source, options) => checkPlateCandidates(source, { ...options, createFinder }),
      generate: async function* () {
        yield { type: "plate", plate: "WAVE", model: "test", generatedCount: 1 };
        throw new Error("Private provider details");
      },
    },
  ))
    partialEvents.push(event);
  assert(partialEvents.some((event) => event.type === "generation_error"));
  assert(!JSON.stringify(partialEvents).includes("Private provider details"));
  assert(partialEvents.some((event) => event.type === "result" && event.result.plate === "WAVE" && event.result.status === "AVAILABLE"));
  assert.equal(partialEvents.at(-1)?.type, "complete");

  const checkFailureEvents: PlateSearchEvent[] = [];
  for await (const event of streamPlateSearch(
    { plates: ["SYSTEM"] },
    {
      check: async function* () {
        yield { plate: "SYSTEM", status: "AVAILABLE", timestamp: new Date() };
        throw new Error("Availability service interrupted.");
      },
    },
  ))
    checkFailureEvents.push(event);
  assert.deepEqual(
    checkFailureEvents.map((event) => event.type),
    ["result", "check_error", "complete"],
    "A check failure must not masquerade as a result for the valid plate SYSTEM.",
  );
  assert.equal(checkFailureEvents[0]?.type === "result" && checkFailureEvents[0].result.plate, "SYSTEM");
  assert.deepEqual(checkFailureEvents[1], { type: "check_error", message: "Availability checks failed." });

  const unknownCheckFailureEvents: PlateSearchEvent[] = [];
  for await (const event of streamPlateSearch(
    { plates: ["WAVE"] },
    {
      check: async function* () {
        yield* [];
        throw "Connection closed";
      },
    },
  ))
    unknownCheckFailureEvents.push(event);
  assert.deepEqual(unknownCheckFailureEvents, [{ type: "check_error", message: "Availability checks failed." }, { type: "complete" }]);

  for (const statusCode of [403, 429]) {
    const allowIdeas = deferred();
    let attempts = 0;
    let generations = 0;
    const blocked = streamPlateSearch(
      { prompt: "coast", quick: true },
      {
        check: (source, options) =>
          checkPlateCandidates(source, {
            ...options,
            createFinder: () => ({
              async initialize() {
                attempts++;
                throw new DmvHttpError(statusCode, "start");
              },
              async getPlateStatus() {
                assert.fail("No checks after a refusal.");
              },
              async close() {},
            }),
          }),
        generate: async function* ({ quick, signal }) {
          generations++;
          assert.equal(quick, true);
          await allowIdeas.promise;
          signal!.throwIfAborted();
          yield { type: "plate", plate: "SAND", model: "test", generatedCount: 1 };
          yield { type: "complete", plates: ["SAND", "SUN"], rejected: [], model: "test" };
        },
      },
    );
    assert.equal((await blocked.next()).value?.type, "checks_unavailable");
    allowIdeas.resolve();
    const events: PlateSearchEvent[] = [];
    for await (const event of blocked) events.push(event);
    assert.deepEqual(
      events.map((event) => (event.type === "generation" ? event.event.type : event.type)),
      ["plate", "complete", "complete"],
    );
    assert.equal(events[0]?.type === "generation" && events[0].event.targetCount, QUICK_IDEA_COUNT);
    assert.equal(attempts, 1);
    assert.equal(generations, 1);
  }

  const blockedGenerationStarted = deferred();
  let blockedGenerationAborted = false;
  const blockedSearch = streamPlateSearch(
    { prompt: "blocked DMV" },
    {
      generate: async function* ({ signal }) {
        blockedGenerationStarted.resolve();
        await new Promise<void>((resolve) =>
          signal!.addEventListener(
            "abort",
            () => {
              blockedGenerationAborted = true;
              resolve();
            },
            { once: true },
          ),
        );
        yield* [];
      },
      check: async function* (source) {
        // Simulate a warm session failing while generation awaits its first idea.
        const iterator = source[Symbol.asyncIterator]();
        void iterator.next();
        await blockedGenerationStarted.promise;
        yield* [];
        throw new Error("DMV blocked availability checks (HTTP 403).");
      },
    },
  );
  const blockedEvent = await blockedSearch.next();
  assert.equal(blockedEvent.value?.type, "check_error");
  assert.equal(blockedGenerationAborted, true, "A check failure must abort paid generation before the error is consumed.");
  assert.equal((await blockedSearch.next()).value?.type, "complete");
  assert.equal((await blockedSearch.next()).done, true);

  const abortController = new AbortController();
  const generationStarted = deferred();
  let generationAborted = false;
  const cancelled = streamPlateSearch(
    { prompt: "cancel" },
    {
      signal: abortController.signal,
      check: (source, options) => checkPlateCandidates(source, { ...options, createFinder }),
      generate: async function* ({ signal }) {
        generationStarted.resolve();
        await new Promise<void>((resolve) =>
          signal!.addEventListener(
            "abort",
            () => {
              generationAborted = true;
              resolve();
            },
            { once: true },
          ),
        );
        yield* [];
      },
    },
  );
  const waiting = cancelled.next();
  await generationStarted.promise;
  abortController.abort();
  assert.equal((await waiting).done, true);
  assert.equal(generationAborted, true);
  assert.equal(closed, sessions, "All sessions close on cancellation.");
} finally {
  clearTimeout(watchdog);
}
