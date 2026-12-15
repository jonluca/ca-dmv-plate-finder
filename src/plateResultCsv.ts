import { formatPlateForDisplay } from "./plateRules";
import type { SortablePlateResult } from "./plateResultSorting";

export function plateResultsToCsv(results: Array<SortablePlateResult & { error?: string }>): string {
  return [
    "Plate,Status,Timestamp,Error",
    ...results.map((result) =>
      [formatPlateForDisplay(result.plate), result.status, result.timestamp.toISOString(), result.error ?? ""]
        .map((field) => `"${field.replaceAll('"', '""')}"`)
        .join(","),
    ),
  ].join("\n");
}
