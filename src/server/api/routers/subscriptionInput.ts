import { z } from "zod";

// These subscriptions own live sessions rather than persisted replay state.
// Reject reconnects instead of repeating generation or availability requests.
export const lastEventIdSchema = z
  .string()
  .nullish()
  .refine((value) => value == null, {
    message: "The connection was interrupted. Start a new run to check again.",
  });
