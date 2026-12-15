import { skipToken } from "@tanstack/react-query";
import Head from "next/head";
import { type ChangeEvent, memo, type ReactNode, useMemo, useRef, useState } from "react";
import { plateResultsToCsv } from "~/plateResultCsv";
import {
  sortPlateResults,
  type PlateResultSortDirection as SortDirection,
  type PlateResultSortField as SortField,
  type PlateResultStatus,
} from "~/plateResultSorting";
import { formatPlateForDisplay, parsePlateCandidates, QUICK_IDEA_COUNT, splitPlateCandidateBatch } from "~/plateRules";
import { api, type RouterInputs } from "~/utils/api";

interface PlateResult {
  plate: string;
  status: PlateResultStatus;
  timestamp: Date;
  error?: string;
  totalChecked?: number;
}

type FilterType = "all" | Lowercase<PlateResultStatus>;

interface ActiveRun {
  requestId: number;
  input: Set<string>;
  resultIndex: Map<string, number>;
  checksUnavailable: boolean;
  generationFailed: boolean;
  queued: string[];
  batchComplete: boolean;
}

interface FilterOption {
  id: FilterType;
  label: string;
  count: number;
  activeClassName: string;
}

interface StatItem {
  label: string;
  value: number;
  className: string;
}

interface GenerationProgressState {
  message: string;
  generatedCount: number;
  targetCount?: number;
}

const promptStarters = [
  {
    label: "Coastal",
    prompt: "Coastal sunset drives, ocean air, and surf weekends",
  },
  {
    label: "Electric",
    prompt: "Clean electric driving with clever future-focused wordplay",
  },
  {
    label: "Vintage",
    prompt: "Classic air-cooled sports car cruising California backroads",
  },
];

const statusStyles: Record<
  PlateResultStatus,
  {
    badgeClassName: string;
    dotClassName: string;
    rowClassName: string;
  }
> = {
  AVAILABLE: {
    badgeClassName: "border-[#8bd8a5] bg-[#e8f8ee] text-[#12642d]",
    dotClassName: "bg-[#2f9e53]",
    rowClassName: "border-l-[#2f9e53]",
  },
  UNAVAILABLE: {
    badgeClassName: "border-[#f1a09a] bg-[#fff0ee] text-[#9d241c]",
    dotClassName: "bg-[#d6453d]",
    rowClassName: "border-l-[#d6453d]",
  },
  INVALID: {
    badgeClassName: "border-[#efc86b] bg-[#fff7df] text-[#785300]",
    dotClassName: "bg-[#d89a13]",
    rowClassName: "border-l-[#d89a13]",
  },
  ERROR: {
    badgeClassName: "border-[#efc86b] bg-[#fff4d6] text-[#765100]",
    dotClassName: "bg-[#d89a13]",
    rowClassName: "border-l-[#d89a13]",
  },
  CHECKING: {
    badgeClassName: "border-[#8abde8] bg-[#e8f3ff] text-[#0a56a3]",
    dotClassName: "bg-[#0a6fbf]",
    rowClassName: "border-l-[#0a6fbf]",
  },
  UNCHECKED: {
    badgeClassName: "border-[#c8d2df] bg-[#f7f9fc] text-[#526172]",
    dotClassName: "bg-[#7a8796]",
    rowClassName: "border-l-[#7a8796]",
  },
};

const getSortLabel = (field: SortField, sortField: SortField, sortDirection: SortDirection) => {
  return sortField === field ? sortDirection : "sort";
};

const formatPlateListForInput = (plateList: string[]) => plateList.map(formatPlateForDisplay).join("\n");

function MiniPlate({ plate }: { plate: string }) {
  return (
    <span className="inline-flex min-w-24 justify-center rounded-md border border-[#b5c2d2] bg-[#fbfcfe] px-3 py-1.5 font-mono text-sm font-black tracking-[0.12em] whitespace-pre text-[#101828] shadow-[inset_0_-2px_0_rgba(10,86,163,0.08)]">
      {formatPlateForDisplay(plate)}
    </span>
  );
}

function PanelHeader({ kicker, title, description, action }: { kicker: string; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-xs font-bold tracking-[0.16em] text-[#0a56a3] uppercase">{kicker}</p>
        <h2 className="mt-1 text-lg font-bold text-[#101828]">{title}</h2>
        {description && <p className="mt-1 text-sm leading-6 text-[#667587]">{description}</p>}
      </div>
      {action}
    </div>
  );
}

function StatCard({ stat }: { stat: StatItem }) {
  return (
    <div className="rounded-xl border border-[#e2e5e3] bg-white/80 p-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <p className="text-[11px] font-bold tracking-[0.12em] text-[#6a7787] uppercase">{stat.label}</p>
      <p className={`mt-2 text-2xl font-black tabular-nums ${stat.className}`}>{stat.value}</p>
    </div>
  );
}

function StatusBadge({ status }: { status: PlateResult["status"] }) {
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-black ${statusStyles[status].badgeClassName}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${statusStyles[status].dotClassName}`} aria-hidden="true" />
      {status}
    </span>
  );
}

function FilterButton({ option, isActive, onClick }: { option: FilterOption; isActive: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-sm font-bold transition focus-visible:ring-4 focus-visible:ring-[#0a56a3]/10 focus-visible:outline-none ${
        isActive ? option.activeClassName : "border-[#d8e0ea] bg-white text-[#526172] hover:border-[#9aaabd] hover:text-[#172033]"
      }`}
    >
      {option.label} <span className="tabular-nums">{option.count}</span>
    </button>
  );
}

function SortableHeader({
  field,
  label,
  sortField,
  sortDirection,
  onSort,
}: {
  field: SortField;
  label: string;
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
}) {
  return (
    <th className="px-5 py-3 text-left">
      <button
        type="button"
        className="flex items-center gap-2 text-xs font-black tracking-[0.12em] text-[#526172] uppercase transition hover:text-[#0a56a3]"
        onClick={() => onSort(field)}
      >
        {label}
        <span className="rounded-full border border-[#d8e0ea] bg-white px-2 py-0.5 text-[10px] font-bold tracking-normal text-[#7a8796]">
          {getSortLabel(field, sortField, sortDirection)}
        </span>
      </button>
    </th>
  );
}

function EmptyResults({ hasResults, hasActiveFilter }: { hasResults: boolean; hasActiveFilter: boolean }) {
  return (
    <div className="flex min-h-[430px] flex-col items-center justify-center px-6 text-center">
      <div className="rounded-lg border border-dashed border-[#9fb1c5] bg-[#f8fbff] px-5 py-3 font-mono text-lg font-black tracking-[0.12em] text-[#0a56a3]">
        GOLDN8
      </div>
      <h3 className="mt-5 text-lg font-bold text-[#101828]">
        {hasResults ? "No results match these controls" : "Ready for the first check"}
      </h3>
      <p className="mt-2 max-w-md text-sm leading-6 text-[#667587]">
        {hasResults && hasActiveFilter
          ? "Clear the search or switch status filters to bring hidden plate checks back into view."
          : "Paste plate ideas or generate new ones, then start a run to see DMV availability results here."}
      </p>
    </div>
  );
}

const ResultRow = memo(function ResultRow({ item }: { item: PlateResult }) {
  return (
    <tr className={`border-l-4 ${statusStyles[item.status].rowClassName} transition hover:bg-[#f8fbff]`}>
      <td className="px-5 py-4 whitespace-nowrap">
        <MiniPlate plate={item.plate} />
      </td>
      <td className="px-5 py-4 whitespace-nowrap">
        <StatusBadge status={item.status} />
      </td>
      <td className="px-5 py-4 text-sm font-semibold whitespace-nowrap text-[#526172]">{item.timestamp.toLocaleTimeString()}</td>
      <td className="px-5 py-4 text-sm text-[#667587]">{item.error || (item.status === "CHECKING" ? "Queued" : "Ready")}</td>
    </tr>
  );
});

const ResultCard = memo(function ResultCard({ item }: { item: PlateResult }) {
  return (
    <article className={`rounded-lg border border-l-4 border-[#d8e0ea] bg-white p-4 ${statusStyles[item.status].rowClassName}`}>
      <div className="flex items-start justify-between gap-3">
        <MiniPlate plate={item.plate} />
        <StatusBadge status={item.status} />
      </div>
      <div className="mt-3 flex items-center justify-between gap-4 text-sm text-[#526172]">
        <span className="font-semibold">Updated {item.timestamp.toLocaleTimeString()}</span>
        <span className="text-right">{item.error || (item.status === "CHECKING" ? "Queued" : "Ready")}</span>
      </div>
    </article>
  );
});

function ResultsTable({
  results,
  sortField,
  sortDirection,
  onSort,
}: {
  results: PlateResult[];
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
}) {
  return (
    <table className="w-full min-w-[780px]">
      <thead className="sticky top-0 z-10 border-b border-[#d8e0ea] bg-[#f7f9fc]">
        <tr>
          <SortableHeader field="plate" label="Plate" sortField={sortField} sortDirection={sortDirection} onSort={onSort} />
          <SortableHeader field="status" label="Status" sortField={sortField} sortDirection={sortDirection} onSort={onSort} />
          <SortableHeader field="timestamp" label="Updated" sortField={sortField} sortDirection={sortDirection} onSort={onSort} />
          <th className="px-5 py-3 text-left text-xs font-black tracking-[0.12em] text-[#526172] uppercase">Run note</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[#edf1f5]">
        {results.map((item) => (
          <ResultRow key={item.plate} item={item} />
        ))}
      </tbody>
    </table>
  );
}

function ResultsCards({ results }: { results: PlateResult[] }) {
  return (
    <div className="space-y-3 p-4 md:hidden">
      {results.map((item) => (
        <ResultCard key={item.plate} item={item} />
      ))}
    </div>
  );
}

export default function Home() {
  const [{ text: inputText, plates: parsedPlates }, setInput] = useState({ text: "", plates: [] as string[] });
  const [quick, setQuick] = useState(true);
  const [checksUnavailable, setChecksUnavailable] = useState(false);
  const [generationPrompt, setGenerationPrompt] = useState("");
  const [searchRequest, setSearchRequest] = useState<RouterInputs["plateChecker"]["search"] | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const activeRequestRef = useRef<ActiveRun | null>(null);
  const [generationProgress, setGenerationProgress] = useState<GenerationProgressState | null>(null);
  const [generationError, setGenerationError] = useState("");
  const [plateResults, setResults] = useState<PlateResult[]>([]);
  const [filter, setFilter] = useState<FilterType>("all");
  const [sortField, setSortField] = useState<SortField>("status");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [resultQuery, setResultQuery] = useState("");
  const isChecking = searchRequest !== null;

  // A final generation event may repeat earlier deltas or include extra ideas.
  // Never replace a completed result with a pending row from that final list.
  function addIdeas(run: ActiveRun, plates: string[]) {
    const additions: string[] = [];
    const rows: PlateResult[] = [];
    for (const plate of plates) {
      if (!run.input.has(plate)) {
        run.input.add(plate);
        additions.push(plate);
      }
      if (!run.resultIndex.has(plate)) {
        run.resultIndex.set(plate, run.resultIndex.size);
        rows.push({
          plate,
          timestamp: new Date(),
          status: run.checksUnavailable ? "UNCHECKED" : "CHECKING",
          error: run.checksUnavailable ? "DMV checks unavailable." : undefined,
        });
      }
    }
    if (additions.length) {
      const text = formatPlateListForInput(additions);
      setInput((current) => ({
        text: current.text ? current.text + "\n" + text : text,
        plates: [...current.plates, ...additions],
      }));
    }
    if (rows.length) setResults((current) => [...current, ...rows]);
  }

  function startManualBatch(run: ActiveRun, remaining: string[]) {
    // Leave space for the rest of the subscription URL and request headers.
    const [plates, queued] = splitPlateCandidateBatch(remaining, 6000);
    run.queued = queued;
    run.batchComplete = false;
    setSearchRequest({ mode: "manual", plates, requestId: run.requestId });
  }

  function startRun(request: RouterInputs["plateChecker"]["search"]) {
    const run: ActiveRun = {
      requestId: request.requestId,
      input: new Set(parsedPlates),
      resultIndex: new Map(plateResults.map((row, index) => [row.plate, index])),
      checksUnavailable: false,
      generationFailed: false,
      queued: [],
      batchComplete: false,
    };
    activeRequestRef.current = run;
    setGenerationError("");
    setChecksUnavailable(false);
    if (request.mode === "manual") {
      addIdeas(run, request.plates);
      startManualBatch(run, request.plates);
    } else {
      setSearchRequest(request);
    }
  }

  function markUnchecked(message: string) {
    setResults((current) =>
      current.map((item) => (item.status === "CHECKING" ? { ...item, status: "UNCHECKED", error: message, timestamp: new Date() } : item)),
    );
  }

  function finishRun(message: string, note = "The run ended before this plate could be checked.") {
    activeRequestRef.current = null;
    setSearchRequest(null);
    setIsGenerating(false);
    setGenerationProgress((current) => (current ? { ...current, message } : null));
    markUnchecked(note);
  }

  api.plateChecker.search.useSubscription(searchRequest ?? skipToken, {
    onData: (trackedData) => {
      const run = activeRequestRef.current;
      if (!run || run.requestId !== searchRequest?.requestId) return;
      const event = trackedData.data;
      if (event.type === "result") {
        const data = event.result;
        const index = run.resultIndex.get(data.plate) ?? run.resultIndex.size;
        run.resultIndex.set(data.plate, index);
        setResults((current) => {
          if (data.status === "CHECKING" && current[index]?.status === "CHECKING") return current;
          const updated = [...current];
          updated[index] = data;
          return updated;
        });
        return;
      }
      if (event.type === "checks_unavailable") {
        run.checksUnavailable = true;
        setChecksUnavailable(true);
        markUnchecked("DMV checks unavailable.");
        return;
      }
      if (event.type === "check_error") {
        setGenerationError(event.message);
        finishRun("Availability checks stopped.", event.message);
        return;
      }
      if (event.type === "generation_error") {
        run.generationFailed = true;
        setGenerationError(event.message);
        setIsGenerating(false);
        setGenerationProgress((current) => (current ? { ...current, message: "Idea generation stopped." } : null));
        return;
      }
      if (event.type === "complete") {
        if (run.queued.length) {
          run.batchComplete = true;
          return;
        }
        finishRun(run.generationFailed ? "Idea generation stopped." : run.checksUnavailable ? "Ideas are ready." : "Run finished.");
        return;
      }

      const progress = event.event;
      if (progress.type === "plate") addIdeas(run, [progress.plate]);
      if (progress.type === "complete") {
        addIdeas(run, progress.plates);
        setIsGenerating(false);
      }
      setGenerationProgress({
        message: progress.type === "progress" ? progress.message : progress.type === "plate" ? "Finding ideas." : "Ideas are ready.",
        generatedCount: progress.type === "complete" ? progress.plates.length : progress.generatedCount,
        targetCount: progress.targetCount,
      });
    },
    onError: (error) => {
      if (!activeRequestRef.current || activeRequestRef.current.requestId !== searchRequest?.requestId) return;
      setGenerationError(error.message);
      finishRun("Run interrupted.", "Connection interrupted.");
    },
    onComplete: () => {
      const run = activeRequestRef.current;
      if (!run || run.requestId !== searchRequest?.requestId) return;
      if (run.batchComplete) {
        // Wait for the prior subscription to close before starting the next one.
        run.requestId++;
        startManualBatch(run, run.queued);
        return;
      }
      setGenerationError("The connection closed early. Check the remaining ideas using the manual list.");
      finishRun("Run interrupted.", "Connection interrupted.");
    },
  });

  const handleInputChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const text = formatPlateForDisplay(e.target.value);
    setInput({ text, plates: parsePlateCandidates(text) });
  };

  const normalizeInputList = () => {
    setInput({ text: formatPlateListForInput(parsedPlates), plates: parsedPlates });
  };

  const handleCheckPlates = () => {
    if (isChecking) return;
    if (parsedPlates.length === 0) {
      setGenerationError("Enter at least one plate idea.");
      return;
    }
    setGenerationProgress(null);
    startRun({ mode: "manual", plates: parsedPlates, requestId: Date.now() });
  };

  const handleGeneratePlates = () => {
    if (isChecking) return;
    const prompt = generationPrompt.trim();
    if (prompt.length < 3) {
      setGenerationError("Enter a prompt with at least 3 characters.");
      return;
    }
    setGenerationProgress({
      message: "Finding ideas and connecting to the DMV...",
      generatedCount: 0,
      targetCount: quick ? QUICK_IDEA_COUNT : undefined,
    });
    setIsGenerating(true);
    startRun({ mode: "generate", prompt, quick, requestId: Date.now() });
  };

  const handleStop = () => {
    finishRun("Run stopped.", "Stopped before completion.");
  };

  const handleClear = () => {
    activeRequestRef.current = null;
    setSearchRequest(null);
    setIsGenerating(false);
    setInput({ text: "", plates: [] });
    setChecksUnavailable(false);
    setResults([]);
    setGenerationProgress(null);
    setGenerationError("");
    setFilter("all");
    setResultQuery("");
  };

  const counts = useMemo(() => {
    const totals: Record<Lowercase<PlateResultStatus>, number> = {
      available: 0,
      unavailable: 0,
      invalid: 0,
      error: 0,
      checking: 0,
      unchecked: 0,
    };
    for (const row of plateResults) totals[row.status.toLowerCase() as Lowercase<PlateResultStatus>]++;
    return { ...totals, totalChecked: totals.available + totals.unavailable + totals.invalid };
  }, [plateResults]);

  const filteredAndSortedResults = useMemo(() => {
    const query = resultQuery.trim().toLowerCase();
    const filtered = plateResults.filter((r) => {
      if (filter !== "all" && filter !== r.status.toLowerCase()) return false;

      if (!query) {
        return true;
      }

      return (
        formatPlateForDisplay(r.plate).toLowerCase().includes(query) ||
        r.status.toLowerCase().includes(query) ||
        (r.error ?? "").toLowerCase().includes(query)
      );
    });

    return sortPlateResults(filtered, sortField, sortDirection);
  }, [plateResults, filter, resultQuery, sortField, sortDirection]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const downloadCSV = () => {
    const csvContent = plateResultsToCsv(filteredAndSortedResults);

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `plate-check-results-${new Date().toISOString().split("T")[0]}.csv`);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const hasActiveChecks = counts.checking > 0 || isChecking;
  const totalTargets = plateResults.length;
  const completionPercent = totalTargets ? Math.min(100, Math.round((counts.totalChecked / totalTargets) * 100)) : 0;
  const previewPlate = parsedPlates[0] ?? "SUNSET";
  const hasActiveResultControls = filter !== "all" || resultQuery.trim().length > 0;
  const generationProgressCount = generationProgress?.generatedCount ?? 0;
  const generationProgressTarget = generationProgress?.targetCount;
  const generationProgressBarWidth = generationProgressTarget
    ? Math.min(100, (generationProgressCount / generationProgressTarget) * 100)
    : 100;
  const generationProgressCountLabel = generationProgressTarget
    ? `${generationProgressCount} of ${generationProgressTarget} ideas`
    : `${generationProgressCount} ${generationProgressCount === 1 ? "idea" : "ideas"} found`;
  const filterOptions: FilterOption[] = [
    {
      id: "all",
      label: "All",
      count: plateResults.length,
      activeClassName: "border-[#0a56a3] bg-[#0a56a3] text-white",
    },
    {
      id: "available",
      label: "Available",
      count: counts.available,
      activeClassName: "border-[#2f9e53] bg-[#2f9e53] text-white",
    },
    {
      id: "unavailable",
      label: "Unavailable",
      count: counts.unavailable,
      activeClassName: "border-[#d6453d] bg-[#d6453d] text-white",
    },
    {
      id: "checking",
      label: "Checking",
      count: counts.checking,
      activeClassName: "border-[#0a56a3] bg-[#e8f3ff] text-[#0a56a3]",
    },
    {
      id: "unchecked",
      label: "Unchecked",
      count: counts.unchecked,
      activeClassName: "border-[#526172] bg-[#526172] text-white",
    },
    {
      id: "invalid",
      label: "Invalid",
      count: counts.invalid,
      activeClassName: "border-[#b9810a] bg-[#fff1c4] text-[#6a4a00]",
    },
    {
      id: "error",
      label: "Errors",
      count: counts.error,
      activeClassName: "border-[#b9810a] bg-[#fff1c4] text-[#6a4a00]",
    },
  ];
  const visibleFilterOptions = filterOptions.filter((option) => option.count !== 0 || option.id === "all" || option.id === filter);

  const stats: StatItem[] = [
    { label: "Checked", value: counts.totalChecked, className: "text-[#0a56a3]" },
    { label: "In progress", value: counts.checking, className: "text-[#0a56a3]" },
    { label: "Available", value: counts.available, className: "text-[#12642d]" },
    { label: "Unavailable", value: counts.unavailable, className: "text-[#9d241c]" },
    { label: "Invalid", value: counts.invalid, className: "text-[#785300]" },
    { label: "Errors", value: counts.error, className: "text-[#765100]" },
  ];
  if (counts.unchecked) stats.push({ label: "Unchecked", value: counts.unchecked, className: "text-[#526172]" });

  return (
    <>
      <Head>
        <title>CA DMV Plate Finder</title>
        <meta name="description" content="Check California DMV plate availability" />
        <link rel="icon" href="/favicon.ico" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link rel="apple-touch-icon" sizes="192x192" href="/icon-192x192.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <meta name="theme-color" content="#f3f4f1" />
      </Head>
      <main className="min-h-screen text-[#172033]">
        <div className="mx-auto flex min-h-screen w-full max-w-[1500px] flex-col px-4 py-5 sm:px-6 lg:px-8">
          <div className="grid flex-1 grid-cols-1 gap-5 xl:grid-cols-[430px_minmax(0,1fr)]">
            <section className="space-y-5" aria-label="Plate input and run summary">
              <div className="surface-card rounded-[24px] p-5 sm:p-6">
                <PanelHeader
                  kicker="Step 1"
                  title="Generate plate ideas"
                  description="Describe a theme and we will add valid plate ideas to availability checks."
                  action={<MiniPlate plate={previewPlate} />}
                />

                <label htmlFor="plate-generation-prompt" className="mt-5 block text-sm font-bold text-[#344054]">
                  Describe your idea
                </label>
                <textarea
                  id="plate-generation-prompt"
                  maxLength={1000}
                  value={generationPrompt}
                  onChange={(event) => setGenerationPrompt(event.target.value)}
                  placeholder="Short beach-themed plates for a vintage Porsche"
                  className="mt-2 min-h-28 w-full resize-y rounded-lg border border-[#c8d2df] bg-[#fbfcfe] p-4 text-sm text-[#172033] shadow-inner transition placeholder:text-[#98a4b3] focus:border-[#0a56a3] focus:ring-4 focus:ring-[#0a56a3]/10 focus:outline-none disabled:cursor-not-allowed disabled:bg-[#eef2f6] disabled:text-[#7a8796]"
                  disabled={isGenerating}
                />

                <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Idea starters">
                  <span className="mr-1 text-xs font-bold tracking-[0.12em] text-[#667587] uppercase">Try</span>
                  {promptStarters.map((starter) => (
                    <button
                      key={starter.label}
                      type="button"
                      onClick={() => {
                        setGenerationPrompt(starter.prompt);
                        setGenerationError("");
                      }}
                      disabled={isGenerating}
                      className="rounded-full border border-[#d8e0ea] bg-[#f8fbff] px-3 py-1.5 text-xs font-bold text-[#0a56a3] transition hover:border-[#0a56a3] hover:bg-[#edf5ff] focus-visible:ring-4 focus-visible:ring-[#0a56a3]/10 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {starter.label}
                    </button>
                  ))}
                </div>

                <div role="group" aria-label="How many ideas" className="mt-4 flex rounded-xl border border-[#d8e0ea] bg-[#f7f9fc] p-1">
                  {[true, false].map((isQuick) => (
                    <button
                      key={String(isQuick)}
                      type="button"
                      aria-pressed={quick === isQuick}
                      onClick={() => setQuick(isQuick)}
                      disabled={isChecking}
                      className={`flex-1 rounded-lg py-2 text-xs font-bold transition focus-visible:ring-2 focus-visible:ring-[#0a56a3] ${quick === isQuick ? "bg-white text-[#0a56a3] shadow-sm" : "text-[#526172] hover:bg-white/60"}`}
                    >
                      {isQuick ? `Quick · Up to ${QUICK_IDEA_COUNT}` : "Explore · More ideas"}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={handleGeneratePlates}
                  disabled={isChecking || generationPrompt.trim().length < 3}
                  className="mt-4 w-full rounded-xl border border-[#0a56a3] bg-[#0a56a3] px-4 py-3 text-sm font-black text-white shadow-[0_8px_18px_rgba(10,86,163,0.2)] transition hover:bg-[#084987] focus-visible:ring-4 focus-visible:ring-[#0a56a3]/20 focus-visible:outline-none disabled:cursor-not-allowed disabled:border-[#c8d2df] disabled:bg-[#d5dce5] disabled:text-[#7b8795] disabled:shadow-none"
                >
                  {isGenerating ? "Generating..." : "Generate and check ideas"}
                </button>

                {(isGenerating || generationProgress) && (
                  <output className="mt-3 block rounded-lg border border-[#8abde8] bg-[#e8f3ff] p-3" aria-live="polite">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-black text-[#0a56a3]">
                          {checksUnavailable && isGenerating
                            ? "Finding more plate ideas."
                            : (generationProgress?.message ?? "Starting your plate ideas...")}
                        </p>
                        <p className="mt-1 text-xs font-semibold text-[#526172]">
                          {checksUnavailable
                            ? "Your ideas are in the manual list."
                            : counts.checking
                              ? "Checking availability with the DMV."
                              : "Each idea appears in the results below."}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-xs font-black text-[#0a56a3] tabular-nums">
                        {generationProgressCountLabel}
                      </span>
                    </div>
                    {isGenerating && (
                      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-white">
                        <div
                          className="h-full animate-pulse rounded-full bg-[#0a56a3] transition-all duration-300"
                          style={{ width: `${generationProgressBarWidth}%` }}
                        />
                      </div>
                    )}
                  </output>
                )}

                {checksUnavailable && (
                  <div
                    role="status"
                    className="mt-3 rounded-lg border border-[#f1ca6d] bg-[#fff4d6] px-3 py-2 text-sm font-semibold text-[#765100]"
                  >
                    DMV checks are temporarily unavailable. Use the manual list to check the remaining ideas later.
                  </div>
                )}
                {generationError && (
                  <div className="mt-3 rounded-lg border border-[#f1ca6d] bg-[#fff4d6] px-3 py-2 text-sm font-semibold text-[#765100]">
                    {generationError}
                  </div>
                )}

                <details className="group mt-5 rounded-xl border border-[#d8e0ea] bg-[#f8fbff]">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 text-left marker:hidden focus-visible:ring-4 focus-visible:ring-[#0a56a3]/10 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                    <span>
                      <span className="block text-sm font-black text-[#101828]">Manual plate ideas</span>
                      <span className="mt-0.5 block text-xs font-semibold text-[#667587]">
                        Paste a manual list when you already know what to check.
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold text-[#526172]">
                        {parsedPlates.length} detected
                      </span>
                      <span className="text-lg font-black text-[#0a56a3] group-open:hidden" aria-hidden="true">
                        +
                      </span>
                      <span className="hidden text-lg font-black text-[#0a56a3] group-open:block" aria-hidden="true">
                        -
                      </span>
                    </span>
                  </summary>

                  <div className="border-t border-[#d8e0ea] px-4 pt-4 pb-4">
                    <label htmlFor="plate-input" className="block text-sm font-bold text-[#344054]">
                      Plate ideas
                    </label>
                    <textarea
                      id="plate-input"
                      value={inputText}
                      onChange={handleInputChange}
                      onBlur={normalizeInputList}
                      placeholder={"SUNSET\nTESLA 1\nSURF/1\nEVRIDE\nGOLDN8"}
                      className="mt-2 min-h-48 w-full resize-y rounded-lg border border-[#c8d2df] bg-white p-4 font-mono text-sm text-[#172033] shadow-inner transition placeholder:text-[#98a4b3] focus:border-[#0a56a3] focus:ring-4 focus:ring-[#0a56a3]/10 focus:outline-none disabled:cursor-not-allowed disabled:bg-[#eef2f6] disabled:text-[#7a8796]"
                      disabled={hasActiveChecks}
                    />

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-[#526172]">
                      <span>
                        <strong className="font-black text-[#101828]">{parsedPlates.length}</strong> ideas detected
                      </span>
                      <span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold">2-7 characters</span>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-[#667587]">
                      Use letters, digits 1-9, spaces for full spaces, and / for half-spaces.
                    </p>

                    {!hasActiveChecks && (
                      <button
                        type="button"
                        onClick={handleCheckPlates}
                        disabled={parsedPlates.length === 0}
                        className="mt-4 w-full rounded-lg bg-[#ffd84d] px-5 py-3 text-sm font-black text-[#152238] transition hover:bg-[#f4c935] focus-visible:ring-4 focus-visible:ring-[#ffd84d]/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-[#d5dce5] disabled:text-[#7b8795]"
                      >
                        Check manual list
                      </button>
                    )}
                  </div>
                </details>

                <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                  {hasActiveChecks ? (
                    <button
                      type="button"
                      onClick={handleStop}
                      className="flex-1 rounded-lg bg-[#d6453d] px-5 py-3 text-sm font-black text-white transition hover:bg-[#bf332c] focus-visible:ring-4 focus-visible:ring-[#d6453d]/20 focus-visible:outline-none"
                    >
                      Stop run
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleClear}
                      className="flex-1 rounded-lg border border-[#c8d2df] bg-white px-5 py-3 text-sm font-bold text-[#344054] transition hover:border-[#98a4b3] hover:bg-[#f7f9fc] focus-visible:ring-4 focus-visible:ring-[#0a56a3]/10 focus-visible:outline-none"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="surface-card rounded-[24px] p-5 sm:p-6">
                <PanelHeader kicker="Step 2" title="Run progress" description="Track completion and keep the outcome mix visible." />
                <div className="mt-4">
                  <div className="flex items-center justify-between text-xs font-bold text-[#526172]">
                    <span>{totalTargets > 0 ? "Ideas checked" : "No queued checks"}</span>
                    <span className="tabular-nums">
                      {counts.totalChecked} / {totalTargets}
                    </span>
                  </div>
                  <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[#e4ebf3]">
                    <div
                      className="h-full rounded-full bg-[#0a56a3] transition-all duration-300"
                      style={{ width: `${completionPercent}%` }}
                    />
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  {stats.map((stat) => (
                    <StatCard key={stat.label} stat={stat} />
                  ))}
                </div>
              </div>
            </section>

            <section className="surface-card min-w-0 overflow-hidden rounded-[24px]" aria-label="Plate availability results">
              <div className="border-b border-[#e1e7ef] p-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <PanelHeader
                    kicker="Step 3"
                    title="Availability results"
                    description={`Showing ${filteredAndSortedResults.length} of ${plateResults.length} plate ideas.`}
                  />

                  <div className="flex flex-col gap-3 sm:flex-row">
                    <label htmlFor="result-search" className="sr-only">
                      Search results
                    </label>
                    <input
                      id="result-search"
                      value={resultQuery}
                      onChange={(event) => setResultQuery(event.target.value)}
                      placeholder="Search plate, status, note"
                      className="h-10 min-w-0 rounded-lg border border-[#c8d2df] bg-[#fbfcfe] px-3 text-sm font-semibold text-[#172033] transition placeholder:text-[#98a4b3] focus:border-[#0a56a3] focus:ring-4 focus:ring-[#0a56a3]/10 focus:outline-none sm:min-w-64"
                    />
                    {filteredAndSortedResults.length > 0 && (
                      <button
                        type="button"
                        onClick={downloadCSV}
                        className="inline-flex h-10 items-center justify-center rounded-lg border border-[#c8d2df] bg-[#f7f9fc] px-4 text-sm font-bold text-[#344054] transition hover:border-[#98a4b3] hover:bg-white focus-visible:ring-4 focus-visible:ring-[#0a56a3]/10 focus-visible:outline-none"
                      >
                        Export CSV
                      </button>
                    )}
                  </div>
                </div>

                {visibleFilterOptions.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {visibleFilterOptions.map((option) => (
                      <FilterButton key={option.id} option={option} isActive={filter === option.id} onClick={() => setFilter(option.id)} />
                    ))}
                  </div>
                )}
              </div>

              <div className="border-t border-[#f2f4f7]">
                <div className="max-h-[calc(100vh-260px)] min-h-[500px] overflow-auto">
                  {filteredAndSortedResults.length === 0 ? (
                    <EmptyResults hasResults={plateResults.length > 0} hasActiveFilter={hasActiveResultControls} />
                  ) : (
                    <>
                      <div className="hidden md:block">
                        <ResultsTable
                          results={filteredAndSortedResults}
                          sortField={sortField}
                          sortDirection={sortDirection}
                          onSort={handleSort}
                        />
                      </div>
                      <ResultsCards results={filteredAndSortedResults} />
                    </>
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
