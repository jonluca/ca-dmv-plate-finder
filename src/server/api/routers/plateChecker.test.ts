import assert from "node:assert/strict";
import { test } from "node:test";
import { isTrackedEnvelope } from "@trpc/server";
import { plateCheckerRouter } from "./plateChecker";

const caller = plateCheckerRouter.createCaller({});

function unwrap<T>(event: { data: T }) {
  assert(isTrackedEnvelope<T>(event));
  return event[1];
}

test("both subscriptions report invalid entries locally and ignore duplicates", async () => {
  const results = await Array.fromAsync(await caller.checkPlates({ plates: ["0", "0", "TOOLONGPLATE"] }), unwrap);
  assert.equal(results.length, 2);
  assert(results.every((result) => result.status === "INVALID"));
  assert.equal(results[1]?.totalChecked, 2);
  const events = await Array.fromAsync(await caller.search({ mode: "manual", plates: ["0"], requestId: 1 }), unwrap);
  assert.deepEqual(
    events.map((event) => event.type),
    ["result", "complete"],
  );
});

test("reject empty, oversized and replayed search requests", async () => {
  const generate = { mode: "generate", requestId: 1 } as const;
  const manual = { mode: "manual", requestId: 2 } as const;
  for (const prompt of [" x ", "a".repeat(1001)]) await assert.rejects(caller.search({ ...generate, prompt }));
  for (const plates of [[], ["   "], ["a".repeat(33)], Array<string>(1001).fill("ABC")])
    await assert.rejects(caller.search({ ...manual, plates }));
  await assert.rejects(caller.search({ ...generate, prompt: "ocean", lastEventId: "0" }), /connection was interrupted/);
  await assert.rejects(caller.checkPlates({ plates: ["0"], lastEventId: "0" }), /connection was interrupted/);
});
