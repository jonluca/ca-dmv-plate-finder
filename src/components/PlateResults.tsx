import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  Copy,
  Eye,
  LoaderCircle,
  X,
} from "lucide-react";
import { memo, useCallback, useRef, useState } from "react";
import type { PlateResultSortDirection, PlateResultSortField, PlateResultStatus, PlateResult } from "~/plateResultSorting";
import { canPreviewPlate, formatPlateForDisplay } from "~/plateRules";
import { LegacyPlate } from "./LegacyPlate";

export const statuses = {
  AVAILABLE: { label: "Available", icon: CircleCheck },
  UNAVAILABLE: { label: "Unavailable", icon: CircleMinus },
  CHECKING: { label: "Checking", icon: LoaderCircle },
  UNCHECKED: { label: "Unchecked", icon: CircleDashed },
  INVALID: { label: "Invalid", icon: CircleAlert },
  ERROR: { label: "Error", icon: CircleAlert },
} satisfies Record<PlateResultStatus, { label: string; icon: typeof CircleCheck }>;

function Status({ status }: { status: PlateResultStatus }) {
  const { label, icon: Icon } = statuses[status];
  return (
    <span className="status" data-status={status}>
      <Icon size={16} aria-hidden />
      {label}
    </span>
  );
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

const ResultRow = memo(function ResultRow({ item, onPreview }: { item: PlateResult; onPreview: (plate: string) => void }) {
  const text = formatPlateForDisplay(item.plate);
  return (
    <tr>
      <td>
        {item.status === "INVALID" || !canPreviewPlate(item.plate) ? (
          <span className="invalid-plate">{text}</span>
        ) : (
          <button type="button" className="preview-button" aria-label={`Preview ${text}`} onClick={() => onPreview(item.plate)}>
            <span className="small-plate">{text}</span>
            <Eye size={15} aria-hidden />
          </button>
        )}
      </td>
      <td>
        <Status status={item.status} />
        {item.error && <p className="result-note">{item.error}</p>}
      </td>
      <td>
        <time dateTime={item.timestamp.toISOString()}>{clock.format(item.timestamp)}</time>
      </td>
    </tr>
  );
});

const columns = [
  ["plate", "Plate"],
  ["status", "Status"],
  ["timestamp", "Updated"],
] as const;

interface ResultsProps {
  results: PlateResult[];
  sortField: PlateResultSortField;
  sortDirection: PlateResultSortDirection;
  onSort: (field: PlateResultSortField) => void;
}

export const PlateResults = memo(function PlateResults({ results, sortField, sortDirection, onSort }: ResultsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState("");
  const [copyState, setCopyState] = useState("Copy plate");
  const selected = preview && results.find((row) => row.plate === preview);
  const text = formatPlateForDisplay(preview);

  const openPreview = useCallback((plate: string) => {
    setPreview(plate);
    setCopyState("Copy plate");
    dialog.current?.showModal();
  }, []);

  async function copyPlate() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("Copied");
    } catch {
      setCopyState("Select the text to copy");
    }
  }

  return (
    <>
      <table aria-label="Plate availability">
        <thead>
          <tr>
            {columns.map(([field, label]) => {
              const active = field === sortField;
              const Icon = !active ? ArrowUpDown : sortDirection === "asc" ? ArrowUp : ArrowDown;
              return (
                <th key={field} scope="col" aria-sort={active ? (sortDirection === "asc" ? "ascending" : "descending") : undefined}>
                  <button type="button" onClick={() => onSort(field)}>
                    {label} <Icon size={13} aria-hidden />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {results.map((item) => (
            <ResultRow key={item.plate} item={item} onPreview={openPreview} />
          ))}
        </tbody>
      </table>
      <dialog ref={dialog} className="preview-dialog" aria-label="Plate preview" closedby="any" onClose={() => setPreview("")}>
        <form method="dialog">
          <button aria-label="Close">
            <X size={20} aria-hidden />
          </button>
        </form>
        {preview && <LegacyPlate plate={preview} />}
        <div className="preview-detail">
          <strong>{text}</strong>
          {selected && <Status status={selected.status} />}
        </div>
        <button type="button" onClick={copyPlate} className="copy-plate">
          {copyState === "Copied" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span aria-live="polite">{copyState}</span>
        </button>
      </dialog>
    </>
  );
});
