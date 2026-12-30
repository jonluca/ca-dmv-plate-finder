import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import superjson from "superjson";
import type { PlateSearchEvent } from "~/server/plateSearch";
import { searchPlates } from "./api";

class Connection extends EventTarget {
  readonly CLOSED = 2;
  readyState = 1;
  readonly input: { plates?: string[]; requestId: number };
  constructor(url: string) {
    super();
    this.input = superjson.parse(new URL(url, "http://localhost").searchParams.get("input")!);
  }
  emit(event: PlateSearchEvent) {
    this.dispatchEvent(new MessageEvent("message", { data: superjson.stringify(event), lastEventId: "0" }));
  }
  close() {
    this.readyState = this.CLOSED;
  }
}

// Exercise the actual tRPC link, including tracked event decoding and teardown.
function mockConnections(t: TestContext, send: (connection: Connection) => void) {
  const connections: Connection[] = [];
  class MockEventSource extends Connection {
    constructor(url: string) {
      super(url);
      connections.push(this);
      queueMicrotask(() => {
        this.dispatchEvent(new MessageEvent("connected", { data: "{}" }));
        send(this);
      });
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
  Object.defineProperty(globalThis, "EventSource", { value: MockEventSource, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "EventSource", original);
    else Reflect.deleteProperty(globalThis, "EventSource");
  });
  return connections;
}

test("complete batches in order and preserve the date on checked results", async (t) => {
  const timestamp = new Date();
  const connections = mockConnections(t, (source) => {
    source.emit({ type: "result", result: { plate: source.input.plates![0]!, status: "AVAILABLE", timestamp } });
    source.emit({ type: "complete" });
  });
  const plates = Array.from({ length: 1050 }, (_, i) => `PLATE${i}`);
  const events = await Array.fromAsync(searchPlates({ plates }, new AbortController().signal));
  assert.ok(connections.length > 1);
  assert.deepEqual(
    connections.flatMap((c) => c.input.plates),
    plates,
  );
  assert.equal(new Set(connections.map((c) => c.input.requestId)).size, connections.length);
  assert.equal(events.length, connections.length);
  assert(events.every((e) => e.type === "result" && e.result.timestamp.getTime() === timestamp.getTime()));
  assert(connections.every((c) => c.readyState === c.CLOSED));
});

test("a disconnect before the first event closes the source before it can reconnect", async (t) => {
  const connections = mockConnections(t, (source) => {
    source.readyState = 0;
    source.dispatchEvent(new Event("error"));
    assert.equal(source.readyState, source.CLOSED);
  });
  await assert.rejects(searchPlates({ prompt: "coast", quick: true }, new AbortController().signal).next());
  assert.equal(connections.length, 1);
});

test("a check error prevents the next batch from starting", async (t) => {
  const error = { type: "check_error", message: "DMV unavailable" } as const;
  const connections = mockConnections(t, (source) => source.emit(error));
  const events = await Array.fromAsync(searchPlates({ plates: Array<string>(1001).fill("SURF") }, new AbortController().signal));
  assert.deepEqual(events, [error]);
  assert.equal(connections.length, 1);
});

test("Stop releases a pending subscription without waiting for another event", async (t) => {
  const controller = new AbortController();
  const connections = mockConnections(t, () => controller.abort());
  assert.deepEqual(await Array.fromAsync(searchPlates({ plates: ["WAVE"] }, controller.signal)), []);
  assert.equal(connections[0]?.readyState, 2);
});
