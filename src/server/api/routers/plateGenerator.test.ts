import assert from "node:assert/strict";
import { plateGeneratorRouter } from "./plateGenerator";

const caller = plateGeneratorRouter.createCaller({});
await assert.rejects(() => caller.generateStream({ prompt: "ocean", requestId: 1, lastEventId: "0" }), /connection was interrupted/);

// Cancellation must reach the generator before it can create a paid request.
// An empty key makes this regression safe even if the cancellation is broken.
const originalApiKey = process.env.OPENAI_API_KEY;
process.env.OPENAI_API_KEY = "";
try {
  const signal = AbortSignal.abort(new Error("Generation request cancelled"));
  const cancelledCaller = plateGeneratorRouter.createCaller({}, { signal });
  await assert.rejects(() => cancelledCaller.generate({ prompt: "ocean" }), /Generation request cancelled/);
} finally {
  if (originalApiKey === undefined) {
    delete process.env.OPENAI_API_KEY;
  } else {
    process.env.OPENAI_API_KEY = originalApiKey;
  }
}
