import assert from "node:assert/strict";
import { test } from "node:test";
import { createDmvRequestLimiter } from "./dmvRequestLimiter";

test("concurrent sessions share a single start rate", async () => {
  const wait = createDmvRequestLimiter(20);
  const started = await Promise.all(
    Array.from({ length: 4 }, async () => {
      await wait(new AbortController().signal);
      return performance.now();
    }),
  );
  for (let i = 1; i < started.length; i++) {
    // The timer is set before the waiting caller resumes.
    assert.ok(started[i]! - started[i - 1]! >= 19);
  }
});

test("canceling a pending or already aborted request leaves the limiter usable", async () => {
  const wait = createDmvRequestLimiter(10);
  const { signal } = new AbortController();
  await wait(signal);
  const controller = new AbortController();
  const rejection = assert.rejects(wait(controller.signal));
  controller.abort();
  await rejection;
  await wait(signal);
  await assert.rejects(wait(AbortSignal.abort()));
  await wait(signal);
});

test("cancellation takes effect while another session is waiting ahead", async () => {
  const wait = createDmvRequestLimiter(50);
  const { signal } = new AbortController();
  await wait(signal);
  const order: string[] = [];
  const queued = wait(signal).then(() => order.push("queued"));
  const controller = new AbortController();
  const canceled = wait(controller.signal).then(() => order.push("started"));
  controller.abort(new Error("Search stopped"));
  await assert.rejects(canceled, (error) => error === controller.signal.reason);
  assert.deepEqual(order, []);
  await queued;
  await wait(signal);
  assert.deepEqual(order, ["queued"]);
});
