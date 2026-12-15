import assert from "node:assert/strict";
import { isTrackedEnvelope } from "@trpc/server/unstable-core-do-not-import";
import { plateCheckerRouter } from "./plateChecker";

const caller = plateCheckerRouter.createCaller({});
const results = [];
// Invalid input must stream immediately without creating any DMV sessions.
for await (const event of await caller.checkPlates({ plates: ["0", "0", "TOOLONGPLATE"] })) {
  assert(isTrackedEnvelope<(typeof event)["data"]>(event));
  results.push(event[1]);
}
assert.equal(results.length, 2);
assert(results.every((result) => result.status === "INVALID"));
assert.equal(results[1]!.totalChecked, 2);

const searchEvents = [];
for await (const event of await caller.search({ mode: "manual", plates: ["0"], requestId: 1 })) {
  assert(isTrackedEnvelope<(typeof event)["data"]>(event));
  searchEvents.push(event[1]);
}
assert.equal(searchEvents[0]?.type, "result");
assert.equal(searchEvents.at(-1)?.type, "complete");
await assert.rejects(() => caller.search({ mode: "generate", prompt: "x", requestId: 2 }));
await assert.rejects(() => caller.search({ mode: "manual", plates: Array(1001).fill("ABC"), requestId: 3 }));
await assert.rejects(
  () => caller.search({ mode: "generate", prompt: "ocean", requestId: 4, lastEventId: "0" }),
  /connection was interrupted/,
);
await assert.rejects(() => caller.checkPlates({ plates: ["0"], lastEventId: "0" }), /connection was interrupted/);
