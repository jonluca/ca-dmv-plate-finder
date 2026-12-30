import type { PlateCheckEvent } from "./server/plateCheckStream";

export type PlateResultStatus = PlateCheckEvent["status"] | "UNCHECKED";
export type PlateResult = Omit<PlateCheckEvent, "status"> & { status: PlateResultStatus };
export type PlateResultSortField = "plate" | "status" | "timestamp";
export type PlateResultSortDirection = "asc" | "desc";

const STATUS_SORT_ORDER = {
  AVAILABLE: 0,
  CHECKING: 1,
  UNCHECKED: 2,
  INVALID: 3,
  ERROR: 4,
  UNAVAILABLE: 5,
} satisfies Record<PlateResultStatus, number>;

const compare: Record<PlateResultSortField, (a: PlateResult, b: PlateResult) => number> = {
  plate: (a, b) => a.plate.localeCompare(b.plate),
  status: (a, b) => STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status],
  timestamp: (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
};

export function sortPlateResults<T extends PlateResult>(
  results: readonly T[],
  field: PlateResultSortField,
  direction: PlateResultSortDirection,
): T[] {
  const comparator = compare[field];
  return [...results].sort(direction === "asc" ? comparator : (a, b) => comparator(b, a));
}
