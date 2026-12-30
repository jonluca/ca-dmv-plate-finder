#!/usr/bin/env bun

import { open, rename, rm, writeFile } from "node:fs/promises";
import { combinationsWithReplacement } from "combinatorial-generators";
import { MAX_DMV_SESSIONS } from "./dmvRequestLimiter";
import { PlateFinder } from "./plateFinder";
import { formatPlateForDisplay, validatePlateCandidate } from "./plateRules";

export async function* getNextPlate(platesFile = "plates.txt"): AsyncGenerator<string> {
  await using file = await open(platesFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!file) {
    console.log(`No ${platesFile} found, generating 3-character combinations...`);
    for (const combo of combinationsWithReplacement("ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789", 3)) {
      yield combo.join("");
    }
    return;
  }

  console.log(`Reading plates from ${platesFile}...`);
  const seen = new Set<string>();
  for await (const line of file.readLines()) {
    const { plate, valid, errors } = validatePlateCandidate(line);
    if (!plate || seen.has(plate)) continue;
    seen.add(plate);
    if (valid) yield plate;
    else console.warn(`Skipping invalid plate ${formatPlateForDisplay(plate)}: ${errors.join(" ")}`);
  }
}

type CliWorker = Pick<PlateFinder, "initialize" | "run" | "close" | "availablePlates" | "platesChecked">;

interface CliOptions {
  numParallel?: string;
  platesFile?: string;
  outputFile?: string;
  createFinder?: (generator: AsyncGenerator<string>, options: { signal: AbortSignal }) => CliWorker;
}

export async function main({
  numParallel = process.env.NUM_PARALLEL ?? "2",
  platesFile,
  outputFile = "available-plates.txt",
  createFinder = (generator, options) => new PlateFinder(generator, options),
}: CliOptions = {}): Promise<void> {
  const count = Number(numParallel);
  if (!Number.isInteger(count) || count < 1 || count > MAX_DMV_SESSIONS) {
    throw new Error(`NUM_PARALLEL must be a positive integer up to ${MAX_DMV_SESSIONS}.`);
  }

  const start = performance.now();
  const controller = new AbortController();
  const workers: CliWorker[] = [];
  const plates = getNextPlate(platesFile);
  // Only open sessions with a valid plate to check. Each worker then draws
  // additional work from the same file or combination generator.
  async function* candidates(first: string) {
    yield first;
    yield* plates;
  }
  const first = await Promise.all(Array.from({ length: count }, () => plates.next()));
  const runs = first.map(async ({ value, done }) => {
    if (done) return;
    const worker = createFinder(candidates(value), { signal: controller.signal });
    workers.push(worker);
    await worker.initialize();
    if (!controller.signal.aborted) await worker.run();
  });
  try {
    await Promise.all(runs);
  } finally {
    controller.abort();
    // Include partially initialized sessions and await canceled requests too.
    await Promise.allSettled([plates.return(undefined), ...workers.map(async (worker) => worker.close()), ...runs]);
  }

  const checked = workers.reduce((sum, worker) => sum + worker.platesChecked, 0);
  if (!checked) throw new Error("No valid plates to check. Previous results were preserved.");
  const available = workers.flatMap((worker) => worker.availablePlates).sort();
  const temporary = `${outputFile}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, available.map(formatPlateForDisplay).join("\n"));
    await rename(temporary, outputFile);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(
    `Found ${available.length}/${checked} available plates in ${((performance.now() - start) / 1000).toFixed(2)}s. Saved to ${outputFile}.`,
  );
}

if (import.meta.main) await main();
