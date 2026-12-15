#!/usr/bin/env node

import { PlateFinder } from "./plateFinder.js";
import { existsSync } from "fs";
import { createReadStream, writeFileSync } from "fs";
import { createInterface } from "readline";
import { combinationsWithReplacement } from "combinatorial-generators";
import {
  formatPlateForDisplay,
  MAX_PERSONALIZED_PLATE_LENGTH,
  MIN_PERSONALIZED_PLATE_LENGTH,
  validatePlateCandidate,
} from "./plateRules.js";

const COMBO_LENGTH = 3;

export async function* getNextPlate(platesFile = "plates.txt"): AsyncGenerator<string> {
  // Check if plates.txt exists
  if (existsSync(platesFile)) {
    console.log(`Reading plates from ${platesFile}...`);

    // Stream lines from the file
    const fileStream = createReadStream(platesFile);
    const rl = createInterface({
      input: fileStream,
      crlfDelay: Infinity, // Handle both \n and \r\n line endings
    });
    const seenPlates = new Set<string>();

    try {
      for await (const line of rl) {
        const trimmedLine = line.trim();
        if (!trimmedLine) {
          continue;
        }

        const validation = validatePlateCandidate(trimmedLine);
        if (validation.valid) {
          if (seenPlates.has(validation.plate)) {
            continue;
          }

          seenPlates.add(validation.plate);
          yield validation.plate;
        } else {
          console.warn(`Skipping invalid plate ${formatPlateForDisplay(validation.plate || trimmedLine)}: ${validation.errors.join("; ")}`);
        }
      }
    } finally {
      rl.close();
      fileStream.destroy();
    }
  } else {
    console.log(`No plates.txt found, generating ${COMBO_LENGTH}-character combinations...`);

    // Fall back to generating combinations
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789";

    for (const combo of combinationsWithReplacement(chars, COMBO_LENGTH)) {
      yield combo.join("");
    }
  }
}

interface CliWorker {
  initialize(): Promise<void>;
  run(): Promise<void>;
  close(): Promise<void>;
  availablePlates: string[];
  platesChecked: number;
}

interface CliOptions {
  numParallel?: string;
  platesFile?: string;
  outputFile?: string;
  createFinder?: (generator: AsyncGenerator<string>, options: { signal: AbortSignal }) => CliWorker;
}

export async function main(options: CliOptions = {}): Promise<void> {
  const numParallel = Number(options.numParallel ?? process.env.NUM_PARALLEL ?? 2);
  if (!Number.isSafeInteger(numParallel) || numParallel < 1) {
    throw new Error("NUM_PARALLEL must be a positive integer.");
  }

  // Record the start time for performance measurement
  const startTime = Date.now();

  const controller = new AbortController();
  const workers: CliWorker[] = [];
  const plateGenerator = getNextPlate(options.platesFile);
  const createFinder = options.createFinder ?? ((generator, finderOptions) => new PlateFinder(generator, finderOptions));
  // Attach each run to its initialization immediately so a failed run cannot
  // reject unobserved while other sessions are still starting.
  const workerPromises = Array.from({ length: numParallel }, async () => {
    const worker = createFinder(plateGenerator, { signal: controller.signal });
    workers.push(worker);
    await worker.initialize();
    if (!controller.signal.aborted) {
      await worker.run();
    }
  });
  try {
    await Promise.all(workerPromises);
  } finally {
    controller.abort();
    // Stop sharing candidates before waiting for checks canceled by close().
    // Include failed initializations: those sessions also own connections.
    await Promise.allSettled([plateGenerator.return(undefined), ...workers.map((worker) => Promise.resolve().then(() => worker.close()))]);
    await Promise.allSettled(workerPromises);
  }

  // collect all the available plates and log them
  const allAvailablePlates = workers.flatMap((worker) => worker.availablePlates);
  const numPlatesChecked = workers.reduce((sum, worker) => sum + worker.platesChecked, 0);
  console.log(`\nFound ${allAvailablePlates.length}/${numPlatesChecked} available plates:`);
  // write this to available-plates.txt
  const outputFile = options.outputFile ?? "available-plates.txt";
  const fileContent = allAvailablePlates.sort().map(formatPlateForDisplay).join("\n");
  writeFileSync(outputFile, fileContent);
  console.log(`Available plates written to ${outputFile}`);
  // Calculate and display the total execution time
  const endTime = Date.now();
  const totalDuration = (endTime - startTime) / 1000;
  console.log(`\nTotal Time: ${totalDuration.toFixed(2)} seconds`);
  console.log(
    `Plate rules: California 1960s Legacy personalized plates use ${MIN_PERSONALIZED_PLATE_LENGTH}-${MAX_PERSONALIZED_PLATE_LENGTH} characters.`,
  );
}

if (import.meta.main) {
  await main();
}
