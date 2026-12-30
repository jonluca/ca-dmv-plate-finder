import assert from "node:assert/strict";
import { test } from "node:test";
import { plateGeneratorRouter } from "./plateGenerator";

test("reject replays, invalid prompts and canceled generation before making a paid request", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected generation request"));
  const caller = plateGeneratorRouter.createCaller({});
  await assert.rejects(caller.generateStream({ prompt: "ocean", requestId: 1, lastEventId: "0" }), /connection was interrupted/);
  await assert.rejects(caller.generate({ prompt: "  a " }), { code: "BAD_REQUEST" });
  const signal = AbortSignal.abort(new Error("Generation request cancelled"));
  const canceled = plateGeneratorRouter.createCaller({}, { signal });
  await assert.rejects(canceled.generate({ prompt: "ocean" }), /Generation request cancelled/);
  const stream = await canceled.generateStream({ prompt: "ocean", requestId: 2 });
  await assert.rejects(Array.fromAsync(stream), /Generation request cancelled/);
  assert.equal(network.mock.callCount(), 0);
});
