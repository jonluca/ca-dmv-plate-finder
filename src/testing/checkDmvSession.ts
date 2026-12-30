#!/usr/bin/env bun

import { PlateFinder } from "../plateFinder";
import { formatPlateForDisplay, validatePlateCandidate } from "../plateRules";

const plates = process.argv.slice(2);
if (!plates.length) plates.push("ABC123");
const finder = new PlateFinder();
let initialized = false;
try {
  for (const input of plates) {
    const { plate, valid, errors } = validatePlateCandidate(input);
    if (!valid) {
      console.error(`${input}: INVALID_INPUT (${errors.join(" ")})`);
      process.exitCode = 1;
      continue;
    }
    if (!initialized) {
      await finder.initialize();
      initialized = true;
    }
    const status = await finder.getPlateStatus(plate);
    console.log(`${formatPlateForDisplay(plate)}: ${status}`);
    if (status === "ERROR") process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await finder.close();
}
