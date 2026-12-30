export const MIN_PERSONALIZED_PLATE_LENGTH = 2;
export const MAX_PERSONALIZED_PLATE_LENGTH = 7;
// Allow invalid entries through to show a validation result for each one.
export const MAX_PLATE_INPUT_LENGTH = 32;
export const MAX_PLATES_PER_CHECK = 1000;
export const MIN_PROMPT_LENGTH = 3;
export const MAX_PROMPT_LENGTH = 1000;
export const QUICK_IDEA_COUNT = 24;

const REGULAR_SERIES_RESTRICTIONS = [
  [/^[1-9]{3}[A-E][A-Z]$/, "the DMV reserved 3-number/2-letter series"],
  [/^[1-9]{3}[A-Z]{3}$/, "the DMV automobile 3-number/3-letter series"],
  [/^[1-9]{4}[A-Z]{2}$/, "a DMV 4-number/2-letter regular plate series"],
  [/^[1-9]{5}[A-Z]$/, "the DMV commercial 5-number/1-letter series"],
  [/^[1-9]{5}[A-Z]{2}$/, "a DMV 5-number/2-letter regular plate series"],
  [/^[1-9]{5}[A-Z][1-9]$/, "the DMV commercial 5-number/1-letter/1-number series"],
  [/^[1-9]{7}$/, "the DMV 7-number exempt plate series"],
] as const;

export type PlateValidationResult = { plate: string } & ({ valid: true; errors: [] } | { valid: false; errors: string[] });

export function normalizePlateCandidate(value: string): string {
  if (/^[A-Za-z0-9*/]+$/.test(value)) return value.toUpperCase();
  // Only fold ASCII letters. Unicode uppercasing can turn an unsupported
  // character into a different, valid plate (for example, ß becomes SS).
  return value
    .trim()
    .replace(/\s/g, "*")
    .replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

export function formatPlateForDisplay(plate: string): string {
  return plate.replaceAll("*", " ");
}

export function canPreviewPlate(plate: string): boolean {
  return plate.length <= MAX_PERSONALIZED_PLATE_LENGTH && /^[A-Z1-9*/]+$/.test(plate);
}

export function uniquePlateCandidates(candidates: Iterable<string>): string[] {
  const plates = new Set<string>();
  for (const candidate of candidates) {
    const plate = normalizePlateCandidate(candidate);
    if (plate) plates.add(plate);
  }
  return [...plates];
}

// Split once instead of copying the whole unprocessed tail for every request.
export function* plateCandidateBatches(plates: readonly string[], maxEncodedLength = Infinity) {
  let batch: string[] = [];
  let length = 0;
  for (const plate of plates) {
    const size = Number.isFinite(maxEncodedLength) ? encodeURIComponent(JSON.stringify(plate)).length : 0;
    // A JSON comma encodes as %2C. Always make progress for a single entry.
    if (batch.length === MAX_PLATES_PER_CHECK || (batch.length && length + size + 3 > maxEncodedLength)) {
      yield batch;
      batch = [];
      length = 0;
    }
    length += size + (batch.length ? 3 : 0);
    batch.push(plate);
  }
  if (batch.length) yield batch;
}

export function parsePlateCandidates(text: string): string[] {
  return uniquePlateCandidates(text.split(/[,;\r\n]+/));
}

export function validatePlateCandidate(value: string): PlateValidationResult {
  const plate = normalizePlateCandidate(value);
  const errors: string[] = [];
  if (plate.length < MIN_PERSONALIZED_PLATE_LENGTH || plate.length > MAX_PERSONALIZED_PLATE_LENGTH) {
    errors.push(`Use ${MIN_PERSONALIZED_PLATE_LENGTH}-${MAX_PERSONALIZED_PLATE_LENGTH} characters.`);
  }
  // Give zero its own message instead of also reporting a general character error.
  if (plate.includes("0")) errors.push("Use the letter O instead of zero (0).");
  if (/[^A-Z0-9*/]/.test(plate)) errors.push("Use only letters, digits 1-9, spaces and /.");

  const visible = /^[A-Z0-9]+$/.test(plate) ? plate : plate.replace(/[^A-Z0-9]/g, "");
  if (visible.length < MIN_PERSONALIZED_PLATE_LENGTH) errors.push("Include at least two letters or numbers.");
  if (!errors.length && /^[1-9]{3}/.test(visible)) {
    const series = REGULAR_SERIES_RESTRICTIONS.find(([pattern]) => pattern.test(visible));
    if (series) errors.push(`Conflicts with ${series[1]}.`);
  }
  return errors.length ? { valid: false, plate, errors } : { valid: true, plate, errors: [] };
}
