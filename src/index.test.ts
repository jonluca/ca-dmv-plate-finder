import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getNextPlate, main } from "./index";

function aborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

const directory = mkdtempSync(join(tmpdir(), "plate-finder-cli-"));
const platesFile = join(directory, "plates.txt");
const outputFile = join(directory, "available-plates.txt");
const originalParallel = process.env.NUM_PARALLEL;
const previousOutput = "Keep results from the previous run";
const watchdog = setTimeout(() => {
  throw new Error("CLI tests hung.");
}, 5000);

try {
  writeFileSync(platesFile, "WAVE\nwave\nTEST\ntest\n");
  const candidates: string[] = [];
  for await (const plate of getNextPlate(platesFile)) candidates.push(plate);
  assert.deepEqual(candidates, ["WAVE", "TEST"], "Only normalized, unique input plates should be checked.");

  writeFileSync(platesFile, "ALPHA\n");
  const withoutTest: string[] = [];
  for await (const plate of getNextPlate(platesFile)) withoutTest.push(plate);
  assert.deepEqual(withoutTest, ["ALPHA"], "Do not prepend an unsolicited TEST plate.");
  const fallback = getNextPlate(join(directory, "missing.txt"));
  assert.equal((await fallback.next()).value, "AAA", "Generated candidates must also omit the unsolicited TEST plate.");
  await fallback.return(undefined);

  writeFileSync(outputFile, previousOutput);
  for (const numParallel of ["0", "-1", "NaN", "Infinity", "1.5", "", "9007199254740992"]) {
    await assert.rejects(
      main({
        numParallel,
        platesFile,
        outputFile,
        createFinder: () => {
          assert.fail("Invalid concurrency must not create workers.");
        },
      }),
      /NUM_PARALLEL must be a positive integer/,
    );
    assert.equal(readFileSync(outputFile, "utf8"), previousOutput, "Invalid concurrency must preserve existing results.");
  }

  writeFileSync(platesFile, "WAVE\nTEST\nwave\n");
  let closed = 0;
  const checked: string[] = [];
  delete process.env.NUM_PARALLEL;
  await main({
    platesFile,
    outputFile,
    createFinder: (generator) => ({
      availablePlates: [] as string[],
      platesChecked: 0,
      async initialize() {},
      async run() {
        for await (const plate of generator) {
          checked.push(plate);
          this.availablePlates.push(plate);
          this.platesChecked++;
        }
      },
      async close() {
        closed++;
      },
    }),
  });
  assert.deepEqual(checked.sort(), ["TEST", "WAVE"]);
  assert.equal(closed, 2, "The default run should start and close two sessions.");
  assert.equal(readFileSync(outputFile, "utf8"), "TEST\nWAVE");

  for (const failure of ["initialize", "run", "construct"] as const) {
    writeFileSync(outputFile, previousOutput);
    let created = 0;
    let closedAfterFailure = 0;
    let startedRuns = 0;
    await assert.rejects(
      main({
        numParallel: "2",
        platesFile,
        outputFile,
        createFinder: (_generator, { signal }) => {
          const index = created++;
          if (failure === "construct" && index === 1) throw new Error("construct failed");
          return {
            availablePlates: [],
            platesChecked: 0,
            async initialize() {
              if (failure === "initialize" && index === 0) throw new Error("initialize failed");
              if (index === 1 || failure === "construct") await aborted(signal);
            },
            async run() {
              startedRuns++;
              if (failure === "run") throw new Error("run failed");
              assert.fail("Canceled sessions must not start checking plates.");
            },
            async close() {
              assert.equal(signal.aborted, true, "Failure should cancel every active worker before cleanup.");
              closedAfterFailure++;
            },
          };
        },
      }),
      new RegExp(`${failure} failed`),
    );
    assert.equal(closedAfterFailure, failure === "construct" ? 1 : 2, "Close sessions even when initialization fails.");
    assert.equal(startedRuns, failure === "run" ? 1 : 0);
    assert.equal(readFileSync(outputFile, "utf8"), previousOutput, "A failed run must preserve previous output.");
  }
} finally {
  if (originalParallel !== undefined) process.env.NUM_PARALLEL = originalParallel;
  clearTimeout(watchdog);
  rmSync(directory, { recursive: true, force: true });
}
