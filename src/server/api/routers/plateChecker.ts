import { z } from "zod";
import { tracked } from "@trpc/server";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import { MAX_PLATES_PER_CHECK, MAX_PLATE_INPUT_LENGTH } from "~/plateRules";
import { checkPlateCandidates } from "~/server/plateCheckStream";
import { streamPlateSearch } from "~/server/plateSearch";
import { generationInput, lastEventIdSchema, subscriptionInput } from "./subscriptionInput";

const PlatesSchema = z
  .array(z.string().min(1).max(MAX_PLATE_INPUT_LENGTH))
  .min(1)
  .max(MAX_PLATES_PER_CHECK)
  .refine((plates) => plates.some((plate) => plate.trim()), "Enter at least one plate.");

async function* candidates(plates: string[]): AsyncGenerator<string> {
  yield* plates;
}

export const plateCheckerRouter = createTRPCRouter({
  search: publicProcedure
    .input(
      z.discriminatedUnion("mode", [
        subscriptionInput.extend({ mode: z.literal("manual"), plates: PlatesSchema }),
        subscriptionInput.extend({ mode: z.literal("generate"), ...generationInput.shape }),
      ]),
    )
    .subscription(async function* ({ input, signal }) {
      let eventId = 0;
      for await (const event of streamPlateSearch(input, { signal })) {
        yield tracked(String(eventId++), event);
      }
    }),
  checkPlates: publicProcedure.input(z.object({ plates: PlatesSchema, lastEventId: lastEventIdSchema })).subscription(async function* ({
    input,
    signal,
  }) {
    let totalChecked = 0;
    for await (const result of checkPlateCandidates(candidates(input.plates), { signal })) {
      if (result.status === "CHECKING") continue;
      const eventId = String(totalChecked++);
      yield tracked(eventId, { ...result, totalChecked });
    }
  }),
});
