import { plateCheckerRouter } from "./routers/plateChecker";
import { plateGeneratorRouter } from "./routers/plateGenerator";
import { createTRPCRouter } from "./trpc";

export const appRouter = createTRPCRouter({
  plateChecker: plateCheckerRouter,
  plateGenerator: plateGeneratorRouter,
});

export type AppRouter = typeof appRouter;
