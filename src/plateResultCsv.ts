import type { PlateResult } from "./plateResultSorting";
import { formatPlateForDisplay } from "./plateRules";

function quote(field: string) {
  // Invalid entries can still be exported. Keep them literal in spreadsheets.
  const text = /^\s*[=+@-]/.test(field) ? `'${field}` : field;
  return `"${text.replaceAll('"', '""')}"`;
}

export function plateResultsToCsv(results: readonly PlateResult[]): string {
  return [
    "Plate,Status,Timestamp,Error",
    ...results.map(({ plate, status, timestamp, error }) =>
      [formatPlateForDisplay(plate), status, timestamp.toISOString(), error ?? ""].map(quote).join(","),
    ),
  ].join("\n");
}
