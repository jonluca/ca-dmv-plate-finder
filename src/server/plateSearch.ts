import { DmvHttpError } from "../plateFinder";
import { QUICK_IDEA_COUNT } from "../plateRules";
import { eventQueue } from "./eventQueue";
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
  if (signal?.aborted) return;
  const controller = new AbortController();
  const events = eventQueue<PlateSearchEvent>();
  const candidates = eventQueue<string>();

  function abort() {
    controller.abort();
    candidates.close();
    events.close();
  }
  signal?.addEventListener("abort", abort, { once: true });

  async function produce() {
    try {
      if (!input.prompt) {
        for (const plate of input.plates ?? []) candidates.push(plate);
        return;
      }
      for await (const event of generate({ prompt: input.prompt, quick: input.quick, signal: controller.signal })) {
        if (controller.signal.aborted) break;
        events.push({
          type: "generation",
          event: input.quick && event.type !== "complete" ? { ...event, targetCount: QUICK_IDEA_COUNT } : event,
        });
        if (event.type === "plate") candidates.push(event.plate);
        // The final list can include ideas missing from the deltas.
        if (event.type === "complete") {
          for (const plate of event.plates) candidates.push(plate);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) events.push({ type: "generation_error", message: generationErrorMessage(error) });
    } finally {
      // Finish checking ideas already received, even if generation failed.
      candidates.close();
    }
  }

  async function checkIdeas() {
    try {
      for await (const result of check(candidates, {
        signal: controller.signal,
        warmup: Boolean(input.prompt),
        concurrency: 2,
        minQueuedForExtraSession: 6,
      })) {
        events.push({ type: "result", result });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (input.prompt && error instanceof DmvHttpError && error.blocksChecks) {
        // Keep generating without opening replacement sessions.
        events.push({ type: "checks_unavailable", message: error.message });
      } else {
        controller.abort();
        events.push({ type: "check_error", message: error instanceof DmvHttpError ? error.message : "Availability checks failed." });
        events.close();
      }
    } finally {
      candidates.close();
    }
  }

  const checks = checkIdeas();
  void Promise.all([checks, produce()]).then(events.close);
  try {
    for await (const event of events) {
      if (signal?.aborted) return;
      yield event;
    }
    if (!signal?.aborted) yield { type: "complete" };
  } finally {
    signal?.removeEventListener("abort", abort);
    abort();
    await checks;
  }
}
