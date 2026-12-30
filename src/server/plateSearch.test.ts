import assert from "node:assert/strict";
import { test } from "node:test";
import { DmvHttpError } from "../plateFinder";
import { QUICK_IDEA_COUNT } from "../plateRules";
import { checkPlateCandidates, type PlateCheckFinder } from "./plateCheckStream";
import { streamPlateSearch } from "./plateSearch";
import type { GeneratedPlateStreamEvent } from "./openai/platePromptGenerator";

function withSession(createFinder: () => PlateCheckFinder): typeof checkPlateCandidates {
  return (source, options) => checkPlateCandidates(source, { ...options, createFinder });
}

const idea = (plate: string): GeneratedPlateStreamEvent => ({ type: "plate", plate, model: "test", generatedCount: 1 });
const finalIdeas = (...plates: string[]): GeneratedPlateStreamEvent => ({ type: "complete", plates, rejected: [], model: "test" });

test("warm one session, check ideas while generating and merge final-only candidates", async () => {
  const allowFirst = Promise.withResolvers<void>();
  const allowRest = Promise.withResolvers<void>();
  const warmed = Promise.withResolvers<void>();
  let sessions = 0;
  let closed = 0;
  let generatedSignal: AbortSignal | undefined;
  const checked: string[] = [];
  const stream = streamPlateSearch(
    { prompt: "ocean" },
    {
      check: withSession(() => {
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
      }),
      generate: async function* ({ signal }) {
        generatedSignal = signal;
        await allowFirst.promise;
        yield idea("OCEAN");
        await allowRest.promise;
        yield finalIdeas("OCEAN", "SURF");
      },
    },
  );
  const first = stream.next();
  await warmed.promise;
  assert.equal(sessions, 1);
  allowFirst.resolve();
  assert.equal((await first).value?.type, "generation");
  for (;;) {
    const { value: event, done } = await stream.next();
    assert.equal(done, false);
    assert.notEqual(event.type, "complete");
    if (event.type === "result" && event.result.status === "AVAILABLE") break;
  }
  assert.deepEqual(checked, ["OCEAN"]);
  allowRest.resolve();
  assert.equal((await Array.fromAsync(stream)).at(-1)?.type, "complete");
  assert.deepEqual(checked, ["OCEAN", "SURF"]);
  assert.equal(sessions, 1);
  assert.equal(closed, 1);
  assert.equal(generatedSignal?.aborted, true);
});

test("prioritize the first check over opening a second session for a backlog", async () => {
  const slowPlate = Promise.withResolvers<void>();
  const order: string[] = [];
  const plates = ["OCEAN", "SURF", "SEA", "SUN", "WAVE", "TIDE", "BAY", "SAND"];
  let closed = 0;
  const stream = streamPlateSearch(
    { plates },
    {
      check: withSession(() => ({
        async initialize() {
          order.push("init");
        },
        async getPlateStatus(plate) {
          order.push(plate);
          if (plate === "OCEAN") await slowPlate.promise;
          return "AVAILABLE";
        },
        async close() {
          closed++;
        },
      })),
    },
  );
  const finished: string[] = [];
  for await (const event of stream) {
    if (event.type === "result" && event.result.status === "AVAILABLE") {
      finished.push(event.result.plate);
      slowPlate.resolve();
    }
  }
  assert.deepEqual(order.slice(0, 3), ["init", "OCEAN", "init"]);
  assert.equal(finished[0], "SURF");
  assert.deepEqual(finished.sort(), plates.sort());
  assert.equal(order.filter((action) => action === "init").length, 2);
  assert.equal(closed, 2);
});

test("finish earlier ideas after a generation error and redact provider details", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const events = await Array.fromAsync(
    streamPlateSearch(
      { prompt: "partial failure" },
      {
        check: withSession(() => ({
          async initialize() {},
          async getPlateStatus() {
            return "AVAILABLE";
          },
          async close() {},
        })),
        generate: async function* () {
          yield idea("WAVE");
          throw new Error("Private provider details");
        },
      },
    ),
  );
  assert(events.some((event) => event.type === "generation_error"));
  assert.equal(log.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify([events, log.mock.calls[0]?.arguments]), /Private provider details/);
  assert(events.some((event) => event.type === "result" && event.result.plate === "WAVE" && event.result.status === "AVAILABLE"));
  assert.equal(events.at(-1)?.type, "complete");
});

test("check failures have their own event, never a fake SYSTEM plate", async () => {
  for (const error of [new Error("Availability service interrupted."), "Connection closed"]) {
    const events = await Array.fromAsync(
      streamPlateSearch(
        { plates: ["SYSTEM"] },
        {
          check: async function* () {
            if (error instanceof Error) yield { plate: "SYSTEM", status: "AVAILABLE", timestamp: new Date() };
            throw error;
          },
        },
      ),
    );
    if (error instanceof Error) {
      const first = events.shift();
      assert.equal(first?.type === "result" && first.result.plate, "SYSTEM");
    }
    assert.deepEqual(events, [{ type: "check_error", message: "Availability checks failed." }, { type: "complete" }]);
  }
});

for (const status of [403, 429]) {
  test(`keep generating after DMV HTTP ${status}, without retries`, async () => {
    const allowIdeas = Promise.withResolvers<void>();
    let attempts = 0;
    let generations = 0;
    const stream = streamPlateSearch(
      { prompt: "coast", quick: true },
      {
        check: withSession(() => ({
          async initialize() {
            attempts++;
            throw new DmvHttpError(status, "start");
          },
          async getPlateStatus() {
            assert.fail("No checks after a refusal.");
          },
          async close() {},
        })),
        generate: async function* ({ quick, signal }) {
          generations++;
          assert.equal(quick, true);
          await allowIdeas.promise;
          signal!.throwIfAborted();
          yield idea("SAND");
          yield finalIdeas("SAND", "SUN");
        },
      },
    );
    assert.equal((await stream.next()).value?.type, "checks_unavailable");
    allowIdeas.resolve();
    const events = await Array.fromAsync(stream);
    assert.deepEqual(
      events.map((event) => (event.type === "generation" ? event.event.type : event.type)),
      ["plate", "complete", "complete"],
    );
    assert.equal(events[0]?.type === "generation" && events[0].event.targetCount, QUICK_IDEA_COUNT);
    assert.equal(attempts, 1);
    assert.equal(generations, 1);
  });
}

for (const reason of ["cancel", "check failure"]) {
  test(`${reason} interrupts pending generation and closes the session`, async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    let aborted = false;
    let closed = 0;
    const stream = streamPlateSearch(
      { prompt: "coast" },
      {
        signal: controller.signal,
        generate: async function* ({ signal }) {
          started.resolve();
          await new Promise<void>((resolve) =>
            signal!.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            ),
          );
          yield* [];
        },
        check:
          reason === "cancel"
            ? withSession(() => ({
                async initialize() {},
                async getPlateStatus() {
                  assert.fail();
                },
                async close() {
                  closed++;
                },
              }))
            : async function* (source) {
                void source[Symbol.asyncIterator]().next();
                await started.promise;
                yield* [];
                throw new Error("DMV blocked availability checks (HTTP 403).");
              },
      },
    );
    const first = stream.next();
    await started.promise;
    if (reason === "cancel") {
      controller.abort();
      assert.equal((await first).done, true);
      assert.equal(closed, 1);
    } else {
      assert.equal((await first).value?.type, "check_error");
      assert.equal(aborted, true, "Cancel paid generation before reporting an unexpected error.");
      assert.equal((await stream.next()).value?.type, "complete");
      assert.equal((await stream.next()).done, true);
    }
    assert.equal(aborted, true);
  });
}
