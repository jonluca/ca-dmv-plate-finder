import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getNextPlate, main } from "./index";
import { PlateFinder } from "./plateFinder";

const previousOutput = "Keep results from the previous run";
function files(t: TestContext, input = "WAVE\nTEST\nwave\n") {
  const directory = mkdtempSync(join(tmpdir(), "plate-finder-cli-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const platesFile = join(directory, "plates.txt");
  const outputFile = join(directory, "available-plates.txt");
  writeFileSync(platesFile, input);
  writeFileSync(outputFile, previousOutput);
  return { directory, platesFile, outputFile };
}

test("stream unique valid inputs without adding an unsolicited TEST plate", async (t) => {
  const { directory, platesFile } = files(t, " WAVE \r\nwave\nTEST\ntest\n\nA0\nGO CAR\n");
  assert.deepEqual(await Array.fromAsync(getNextPlate(platesFile)), ["WAVE", "TEST", "GO*CAR"]);
  writeFileSync(platesFile, "ALPHA\n");
  assert.deepEqual(await Array.fromAsync(getNextPlate(platesFile)), ["ALPHA"]);
  const fallback = getNextPlate(join(directory, "missing.txt"));
  assert.equal((await fallback.next()).value, "AAA");
  await fallback.return(undefined);
});

test("reject invalid concurrency without creating sessions or changing output", async (t) => {
  const { platesFile, outputFile } = files(t);
  for (const numParallel of ["0", "-1", "NaN", "Infinity", "1.5", "", "11", "9007199254740992"]) {
    await assert.rejects(
      main({ numParallel, platesFile, outputFile, createFinder: () => assert.fail("Unexpected session") }),
      /NUM_PARALLEL must be a positive integer/,
    );
    assert.equal(readFileSync(outputFile, "utf8"), previousOutput);
  }
});

test("share the input across two sessions and replace output with sorted display text", async (t) => {
  const { directory, platesFile, outputFile } = files(t, "WAVE\nTEST\nwave\nGO CAR\n");
  const original = process.env.NUM_PARALLEL;
  delete process.env.NUM_PARALLEL;
  t.after(() => {
    if (original !== undefined) process.env.NUM_PARALLEL = original;
  });
  let closed = 0;
  const checked: string[] = [];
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
  assert.deepEqual(checked.sort(), ["GO*CAR", "TEST", "WAVE"]);
  assert.equal(closed, 2);
  assert.equal(readFileSync(outputFile, "utf8"), "GO CAR\nTEST\nWAVE");
  assert.equal(readdirSync(directory).length, 2);
});

test("preserve previous output when no plates are valid or the DMV returns an unknown result", async (t) => {
  for (const input of ["\nA0\n", "WAVE\n"]) {
    const { platesFile, outputFile } = files(t, input);
    let sessions = 0;
    const run = main({
      platesFile,
      outputFile,
      numParallel: "2",
      createFinder: (generator, { signal }) => {
        sessions++;
        return new PlateFinder(generator, {
          signal,
          request: async () => ({ statusCode: 200, headers: { "set-cookie": "JSESSIONID=sample" }, body: { text: async () => "{}" } }),
        });
      },
    });
    await assert.rejects(run, input.includes("A0") ? /No valid plates/ : /Failed to check plate/);
    assert.equal(sessions, input.includes("A0") ? 0 : 1);
    assert.equal(readFileSync(outputFile, "utf8"), previousOutput);
  }
});

for (const failure of ["initialize", "run", "construct"]) {
  test(`close every session and preserve results on ${failure} failure`, async (t) => {
    const { platesFile, outputFile } = files(t);
    let created = 0;
    let closed = 0;
    let startedRuns = 0;
    const run = main({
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
            if ((index === 1 || failure === "construct") && !signal.aborted) {
              await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
            }
          },
          async run() {
            startedRuns++;
            if (failure === "run") throw new Error("run failed");
            assert.fail("Canceled sessions must not start checking plates.");
          },
          async close() {
            assert(signal.aborted);
            closed++;
          },
        };
      },
    });
    await assert.rejects(run, new RegExp(`${failure} failed`));
    assert.equal(closed, failure === "construct" ? 1 : 2);
    assert.equal(startedRuns, failure === "run" ? 1 : 0);
    assert.equal(readFileSync(outputFile, "utf8"), previousOutput);
  });
}
