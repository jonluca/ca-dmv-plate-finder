import { TRPCError, tracked } from "@trpc/server";
import { z } from "zod";

import {
  generationErrorMessage,
  generatePlateCandidatesFromPrompt,
  generatePlateCandidatesFromPromptStream,
} from "~/server/openai/platePromptGenerator";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import { lastEventIdSchema } from "./subscriptionInput";

const GeneratePlateInputSchema = z.object({
  quick: z.boolean().optional(),
  prompt: z.string().trim().min(3).max(1000),
});

export const plateGeneratorRouter = createTRPCRouter({
  generate: publicProcedure.input(GeneratePlateInputSchema).mutation(async ({ input, signal }) => {
    try {
      return await generatePlateCandidatesFromPrompt({ ...input, signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: generationErrorMessage(error),
        cause: error,
      });
    }
  }),
  generateStream: publicProcedure
    .input(GeneratePlateInputSchema.extend({ requestId: z.number().int().nonnegative(), lastEventId: lastEventIdSchema }))
    .subscription(async function* ({ input, signal }) {
      let eventId = 0;

      try {
        for await (const event of generatePlateCandidatesFromPromptStream({ prompt: input.prompt, quick: input.quick, signal })) {
          yield tracked(String(eventId++), event);
        }
      } catch (error) {
        signal?.throwIfAborted();
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: generationErrorMessage(error),
          cause: error,
        });
      }
    }),
});
