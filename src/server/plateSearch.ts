import { DmvHttpError } from "../plateFinder";
import { QUICK_IDEA_COUNT } from "../plateRules";
import { checkPlateCandidates, type PlateCheckEvent } from "./plateCheckStream";
import {
  generationErrorMessage,
  generatePlateCandidatesFromPromptStream,
  type GeneratedPlateStreamEvent,
} from "./openai/platePromptGenerator";

export type PlateSearchEvent =
  | { type: "generation"; event: GeneratedPlateStreamEvent }
  | { type: "generation_error"; message: string }
  | { type: "check_error"; message: string }
  | { type: "checks_unavailable"; message: string }
  | { type: "result"; result: PlateCheckEvent }
  | { type: "complete" };

interface PlateSearchInput {
  prompt?: string;
  quick?: boolean;
  plates?: string[];
}

interface PlateSearchOptions {
  signal?: AbortSignal;
  generate?: typeof generatePlateCandidatesFromPromptStream;
  check?: typeof checkPlateCandidates;
}

// Generation and DMV checks share one request and one set of sessions. The
// browser receives both streams without managing or restarting check batches.
export async function* streamPlateSearch(
  input: PlateSearchInput,
  { signal, generate = generatePlateCandidatesFromPromptStream, check = checkPlateCandidates }: PlateSearchOptions = {},
): AsyncGenerator<PlateSearchEvent> {
  const controller = new AbortController();
  const generationController = new AbortController();
  const events: PlateSearchEvent[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  const emit = (event: PlateSearchEvent) => {
    if (!controller.signal.aborted) {
      events.push(event);
      notify();
    }
  };
  const abort = () => {
    controller.abort();
    generationController.abort();
    notify();
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();

  async function* candidates(): AsyncGenerator<string> {
    if (!input.prompt) {
      yield* input.plates ?? [];
      return;
    }
    try {
      for await (const event of generate({ prompt: input.prompt, quick: input.quick, signal: generationController.signal })) {
        emit({ type: "generation", event: input.quick && event.type !== "complete" ? { ...event, targetCount: QUICK_IDEA_COUNT } : event });
        if (event.type === "plate") yield event.plate;
        // Include final candidates missing from deltas; the checker deduplicates.
        if (event.type === "complete") yield* event.plates;
      }
    } catch (error) {
      if (!generationController.signal.aborted) {
        emit({ type: "generation_error", message: generationErrorMessage(error) });
      }
      // Still finish checks for candidates generated before the failure.
    }
  }

  const run = (async () => {
    // The search owns the iterator. A DMV refusal closes the checker, but the
    // same generation request can keep yielding ideas without further DMV calls.
    const source = candidates();
    const checkInput = { [Symbol.asyncIterator]: () => ({ next: () => source.next() }) };
    try {
      for await (const result of check(checkInput, {
        signal: controller.signal,
        warmup: Boolean(input.prompt),
        // A second session can overlap slow replies without increasing the
        // shared DMV request rate. Its two setup requests cost slots too.
        concurrency: 2,
        minQueuedForExtraSession: 6,
      })) {
        emit({ type: "result", result });
      }
    } catch (error) {
      if (input.prompt && error instanceof DmvHttpError && (error.statusCode === 403 || error.statusCode === 429)) {
        emit({ type: "checks_unavailable", message: error.message });
        // Async generators serialize next() calls, including any outstanding
        // read from warmup. candidates() emits each generation event itself.
        while (!controller.signal.aborted) {
          if ((await source.next()).done) break;
        }
      } else {
        generationController.abort();
        emit({ type: "check_error", message: error instanceof DmvHttpError ? error.message : "Availability checks failed." });
      }
    } finally {
      generationController.abort();
      void source.return(undefined).catch(() => undefined);
      emit({ type: "complete" });
      finished = true;
      notify();
    }
  })();

  try {
    while (!controller.signal.aborted) {
      if (events.length > 0) {
        yield events.shift()!;
      } else if (finished) {
        break;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    abort();
    signal?.removeEventListener("abort", abort);
    await run;
  }
}
