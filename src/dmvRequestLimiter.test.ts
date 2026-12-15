import assert from "node:assert/strict";
import { createDmvRequestLimiter } from "./dmvRequestLimiter";

const wait = createDmvRequestLimiter(20);
const started: number[] = [];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    await wait(new AbortController().signal);
    started.push(Date.now());
  }),
);
for (let index = 1; index < started.length; index++) {
  assert(started[index]! - started[index - 1]! >= 20, "Concurrent sessions must share one request start rate.");
}

const waitWithCancellation = createDmvRequestLimiter(20);
await waitWithCancellation(new AbortController().signal);
const controller = new AbortController();
const cancelled = waitWithCancellation(controller.signal);
const rejection = assert.rejects(cancelled);
controller.abort();
await rejection;
await waitWithCancellation(new AbortController().signal);
await assert.rejects(waitWithCancellation(AbortSignal.abort()));
await waitWithCancellation(new AbortController().signal);

const waitBehindAnotherSession = createDmvRequestLimiter(50);
await waitBehindAnotherSession(new AbortController().signal);
const completionOrder: string[] = [];
const queuedRequest = waitBehindAnotherSession(new AbortController().signal).then(() => completionOrder.push("queued"));
const queuedController = new AbortController();
let canceledRequestStarted = false;
const canceledBehindQueuedRequest = waitBehindAnotherSession(queuedController.signal).then(() => {
  canceledRequestStarted = true;
});
const queuedRejection = assert.rejects(canceledBehindQueuedRequest, (error) => {
  assert.equal(error, queuedController.signal.reason);
  completionOrder.push("canceled");
  return true;
});
queuedController.abort(new Error("Search stopped"));
await queuedRejection;
assert.deepEqual(completionOrder, ["canceled"], "Cancellation must reject before the preceding queued request receives its slot.");
await queuedRequest;
await waitBehindAnotherSession(new AbortController().signal);
assert.deepEqual(completionOrder, ["canceled", "queued"]);
assert.equal(canceledRequestStarted, false, "A canceled queued request must never proceed to its downstream request.");
