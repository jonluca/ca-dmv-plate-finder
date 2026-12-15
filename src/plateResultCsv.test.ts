import assert from "node:assert/strict";
import { plateResultsToCsv } from "./plateResultCsv";

assert.equal(plateResultsToCsv([]), "Plate,Status,Timestamp,Error");
assert.equal(
  plateResultsToCsv([
    { plate: "GO*CAR", status: "AVAILABLE", timestamp: new Date("2026-09-07T12:00:00Z") },
    {
      plate: "SYSTEM",
      status: "ERROR",
      timestamp: new Date("2026-09-07T12:00:01Z"),
      error: 'DMV said "retry, later"\nTry again.',
    },
  ]),
  'Plate,Status,Timestamp,Error\n"GO CAR","AVAILABLE","2026-09-07T12:00:00.000Z",""\n"SYSTEM","ERROR","2026-09-07T12:00:01.000Z","DMV said ""retry, later""\nTry again."',
);
