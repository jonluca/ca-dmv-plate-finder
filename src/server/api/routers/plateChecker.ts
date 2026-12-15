import { z } from "zod";
import { tracked } from "@trpc/server";
import { createTRPCRouter, publicProcedure } from "~/server/api/trpc";
import { MAX_PLATES_PER_CHECK, uniquePlateCandidates } from "~/plateRules";
import { checkPlateCandidates } from "~/server/plateCheckStream";
import { streamPlateSearch } from "~/server/plateSearch";
import { lastEventIdSchema } from "./subscriptionInput";

const PlatesSchema = z
  .array(z.string().min(1).max(32))
  .min(1)
  .max(MAX_PLATES_PER_CHECK)
  .transform(uniquePlateCandidates)
  .pipe(z.array(z.string()).min(1).max(MAX_PLATES_PER_CHECK));

async function* candidates(plates: string[]): AsyncGenerator<string> {
  yield* plates;
}

const SearchRequestSchema = z.object({
  requestId: z.number().int().nonnegative(),
  lastEventId: lastEventIdSchema,
});

export const plateCheckerRouter = createTRPCRouter({
  search: publicProcedure
    .input(
      z.discriminatedUnion("mode", [
        SearchRequestSchema.extend({ mode: z.literal("manual"), plates: PlatesSchema }),
        SearchRequestSchema.extend({
          mode: z.literal("generate"),
          quick: z.boolean().optional(),
          prompt: z.string().trim().min(3).max(1000),
        }),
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
    let eventId = 0;
    let totalChecked = 0;
    for await (const result of checkPlateCandidates(candidates(input.plates), { signal })) {
      if (result.status === "CHECKING") continue;
      yield tracked(String(eventId++), { ...result, totalChecked: ++totalChecked });
    }
  }),
});
