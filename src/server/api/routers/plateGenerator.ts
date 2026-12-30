import { TRPCError, tracked } from "@trpc/server";

import {
  generationErrorMessage,
  generatePlateCandidatesFromPrompt,
  generatePlateCandidatesFromPromptStream,
} from "~/server/openai/platePromptGenerator";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import { generationInput, subscriptionInput } from "./subscriptionInput";

function generationFailure(error: unknown, signal?: AbortSignal): never {
  signal?.throwIfAborted();
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: generationErrorMessage(error), cause: error });
}

export const plateGeneratorRouter = createTRPCRouter({
  generate: publicProcedure.input(generationInput).mutation(async ({ input, signal }) => {
    try {
      return await generatePlateCandidatesFromPrompt({ ...input, signal });
    } catch (error) {
      generationFailure(error, signal);
    }
  }),
  generateStream: publicProcedure.input(subscriptionInput.extend(generationInput.shape)).subscription(async function* ({ input, signal }) {
    let eventId = 0;

    try {
      for await (const event of generatePlateCandidatesFromPromptStream({ ...input, signal })) {
        yield tracked(String(eventId++), event);
      }
    } catch (error) {
      generationFailure(error, signal);
    }
  }),
});
