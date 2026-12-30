import assert from "node:assert/strict";
import { test } from "node:test";
import { sortPlateResults, type PlateResult } from "./plateResultSorting";

const results: PlateResult[] = [
  { plate: "TAKEN", status: "UNAVAILABLE", timestamp: new Date(3) },
  { plate: "BAD", status: "INVALID", timestamp: new Date(2) },
  { plate: "HIT", status: "AVAILABLE", timestamp: new Date(1) },
  { plate: "WAIT", status: "CHECKING", timestamp: new Date(4) },
  { plate: "ERR", status: "ERROR", timestamp: new Date(5) },
  { plate: "LATER", status: "UNCHECKED", timestamp: new Date(6) },
];

test("sort by status, time, or plate without changing input order", () => {
  const original = results.slice();
  const order = ["AVAILABLE", "CHECKING", "UNCHECKED", "INVALID", "ERROR", "UNAVAILABLE"];
  assert.deepEqual(
    sortPlateResults(results, "status", "asc").map((row) => row.status),
    order,
  );
  assert.deepEqual(
    sortPlateResults(results, "status", "desc").map((row) => row.status),
    order.reverse(),
  );
  assert.deepEqual(
    sortPlateResults(results, "timestamp", "desc").map((row) => row.plate),
    ["LATER", "ERR", "WAIT", "TAKEN", "BAD", "HIT"],
  );
  assert.deepEqual(
    sortPlateResults(results, "plate", "asc").map((row) => row.plate),
    ["BAD", "ERR", "HIT", "LATER", "TAKEN", "WAIT"],
  );
  assert.deepEqual(results, original);
});
