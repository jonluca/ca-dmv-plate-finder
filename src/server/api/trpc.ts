import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";

export const { router: createTRPCRouter, procedure: publicProcedure } = initTRPC.create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    const zodError = error.code === "BAD_REQUEST" && error.cause instanceof z.ZodError ? z.flattenError(error.cause) : null;
    return { ...shape, data: { ...shape.data, zodError } };
  },
});
