import { createTRPCClient, httpSubscriptionLink } from "@trpc/client";
import superjson from "superjson";
import { plateCandidateBatches } from "~/plateRules";
import type { AppRouter } from "~/server/api/root";

type Search = { prompt: string; quick: boolean } | { plates: string[] };

function* requests(input: Search) {
  let requestId = Date.now();
  if ("prompt" in input) {
    yield { mode: "generate" as const, requestId, ...input };
  } else {
    // Leave room for the rest of the EventSource URL and request headers.
    for (const plates of plateCandidateBatches(input.plates, 6000)) {
      yield { mode: "manual" as const, requestId: requestId++, plates };
    }
  }
}

export async function* searchPlates(input: Search, signal: AbortSignal) {
  if (signal.aborted) return;
  // A native reconnect before the first event has no lastEventId. Repeating
  // that GET would start another paid generation or a second set of checks.
  class SearchEventSource extends EventSource {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(url, init);
      this.addEventListener("error", () => this.close(), { once: true });
    }
  }
  const api = createTRPCClient<AppRouter>({
    links: [httpSubscriptionLink({ url: "/api/trpc", transformer: superjson, EventSource: SearchEventSource })],
  });
  for (const request of requests(input)) {
    if (signal.aborted) return;
    let complete = false;
    for await (const { data } of api.plateChecker.search.subscribe(request, { signal })) {
      if (signal.aborted) return;
      if (data.type === "complete") {
        complete = true;
        break;
      }
      yield data;
      if (data.type === "check_error") return;
    }
    if (!complete && !signal.aborted) throw new Error("The connection closed early.");
  }
}
