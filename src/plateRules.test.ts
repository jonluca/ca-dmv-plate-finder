import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_PLATES_PER_CHECK,
  formatPlateForDisplay,
  canPreviewPlate,
  MAX_PERSONALIZED_PLATE_LENGTH,
  MIN_PERSONALIZED_PLATE_LENGTH,
  parsePlateCandidates,
  uniquePlateCandidates,
  plateCandidateBatches,
  validatePlateCandidate,
} from "./plateRules";

test("deduplicate normalized input while preserving order and spacing", () => {
  assert.deepEqual(parsePlateCandidates("abc123, ABC123\r\n abc123 \nxy; go/car"), ["ABC123", "XY", "GO/CAR"]);
  assert.deepEqual(parsePlateCandidates("go car\ngo  car\nxy\n"), ["GO*CAR", "GO**CAR", "XY"]);
  assert.deepEqual(uniquePlateCandidates(["go car", "GO*CAR", "", " xy "]), ["GO*CAR", "XY"]);
  assert.equal(formatPlateForDisplay("GO*CAR"), "GO CAR");
  assert.equal(formatPlateForDisplay("GO**CAR"), "GO  CAR");
  assert.equal(canPreviewPlate("A"), true);
  assert.equal(canPreviewPlate("A0"), false);
  assert.equal(canPreviewPlate("ABCDEFGH"), false);
});

test("bound both candidate count and encoded size across all batches", () => {
  const plates = Array.from({ length: MAX_PLATES_PER_CHECK * 2 + 1 }, (_, index) => `PLATE-${index}`);
  const batches = [...plateCandidateBatches(plates)];
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [1000, 1000, 1],
  );
  assert.deepEqual(batches.flat(), plates);
  const limit = encodeURIComponent('"SOL","A/B"').length;
  assert.deepEqual([...plateCandidateBatches(["SOL", "A/B", "DAY"], limit)], [["SOL", "A/B"], ["DAY"]]);
  assert.deepEqual([...plateCandidateBatches(["SOL", "A/B"], limit - 1)], [["SOL"], ["A/B"]]);
  assert.deepEqual([...plateCandidateBatches(["SOL", "A/B"], 1)], [["SOL"], ["A/B"]]);
  assert.deepEqual([...plateCandidateBatches([])], []);
});

test("normalize valid legacy plates", () => {
  assert.equal(MIN_PERSONALIZED_PLATE_LENGTH, 2);
  assert.equal(MAX_PERSONALIZED_PLATE_LENGTH, 7);
  for (const [input, plate] of Object.entries({
    " ca1969 ": "CA1969",
    "go/car": "GO/CAR",
    "go*car": "GO*CAR",
    "go car": "GO*CAR",
    "go  car": "GO**CAR",
  })) {
    assert.deepEqual(validatePlateCandidate(input), { valid: true, plate, errors: [] });
  }
});

test("reject unsupported entries and reserved series even when spaced", () => {
  const cases = {
    A: "2-7 characters",
    ABCDEFGH: "2-7 characters",
    A0: "zero",
    "A0!": "Use only letters",
    "A-": "Use only letters",
    "*/": "at least two letters or numbers",
    "A!": "at least two letters or numbers",
    ß: "Use only letters",
    "123AA": "3-number/2-letter",
    "123 AA": "3-number/2-letter",
    "123/SAM": "3-number/3-letter",
    "123SAM": "3-number/3-letter",
    "1234AB": "4-number/2-letter",
    "12345R": "5-number/1-letter",
    "12345DP": "5-number/2-letter",
    "11111A1": "5-number/1-letter/1-number",
    "1234567": "7-number",
  };
  for (const [input, message] of Object.entries(cases)) {
    const { valid, errors } = validatePlateCandidate(input);
    assert.equal(valid, false, input);
    assert.ok(
      errors.some((error) => error.includes(message)),
      `${input}: ${errors.join(" ")}`,
    );
  }
  assert.equal(validatePlateCandidate("A0").errors.length, 1);
});
