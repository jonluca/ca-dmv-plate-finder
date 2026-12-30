import assert from "node:assert/strict";
import { test } from "node:test";
import { plateResultsToCsv } from "./plateResultCsv";

const timestamp = new Date("2026-09-07T12:00:00Z");
const header = "Plate,Status,Timestamp,Error";

test("CSV uses readable plates, UTC times, and quoted multiline fields", () => {
  assert.equal(plateResultsToCsv([]), header);
  const csv = plateResultsToCsv([
    { plate: "GO*CAR", status: "AVAILABLE", timestamp },
    { plate: "SYSTEM", status: "ERROR", timestamp, error: 'DMV said "retry, later"\nTry again.' },
  ]);
  assert.equal(
    csv,
    header +
      '\n"GO CAR","AVAILABLE","2026-09-07T12:00:00.000Z",""\n"SYSTEM","ERROR","2026-09-07T12:00:00.000Z","DMV said ""retry, later""\nTry again."',
  );
});

test("spreadsheet formulas in invalid input or errors stay literal", () => {
  for (const plate of ["=1+1", "+1", "-2", " @SUM(A1)"]) {
    const csv = plateResultsToCsv([{ plate, status: "INVALID", timestamp, error: "=1" }]);
    assert.equal(csv, `${header}\n"'${plate}","INVALID","2026-09-07T12:00:00.000Z","'=1"`);
  }
});
