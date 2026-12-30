import { z } from "zod";
import { MAX_PROMPT_LENGTH, MIN_PROMPT_LENGTH } from "~/plateRules";

// Replaying a disconnected stream would start a second paid request or DMV session.
export const lastEventIdSchema = z
  .string()
  .nullish()
  .refine((value) => value == null, {
    message: "The connection was interrupted. Start a new run to check again.",
  });

export const subscriptionInput = z.object({
  requestId: z.number().int().nonnegative(),
  lastEventId: lastEventIdSchema,
});

export const generationInput = z.object({
  quick: z.boolean().optional(),
  prompt: z.string().trim().min(MIN_PROMPT_LENGTH).max(MAX_PROMPT_LENGTH),
});
