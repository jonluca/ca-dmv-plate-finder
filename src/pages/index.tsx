import { skipToken } from "@tanstack/react-query";
import {
  ArrowRight,
  BookOpen,
  CarFront,
  ChevronDown,
  CircleAlert,
  Download,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  Mountain,
  RotateCcw,
  Search,
  Square,
  Telescope,
  Waves,
  X,
  Zap,
} from "lucide-react";
import Head from "next/head";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { LegacyPlate } from "~/components/LegacyPlate";
import { PlateResults, statuses, type PlateResult } from "~/components/PlateResults";
import { plateResultsToCsv } from "~/plateResultCsv";
import {
  sortPlateResults,
  type PlateResultSortDirection as SortDirection,
  type PlateResultSortField as SortField,
  type PlateResultStatus,
} from "~/plateResultSorting";
import {
  formatPlateForDisplay,
  parsePlateCandidates,
  QUICK_IDEA_COUNT,
  splitPlateCandidateBatch,
  validatePlateCandidate,
} from "~/plateRules";
import { api, type RouterInputs } from "~/utils/api";

type FilterType = "all" | PlateResultStatus;

interface ActiveRun {
  requestId: number;
  input: Set<string>;
  resultIndex: Map<string, number>;
  checksUnavailable: boolean;
  queued: string[];
  batchComplete: boolean;
}

interface GenerationProgressState {
  generatedCount: number;
  targetCount?: number;
}

const promptStarters = [
  { label: "Surfing", icon: Waves, plate: "SURFSUP", prompt: "Surfing, early mornings and sunset drives along the Pacific Coast Highway" },
  { label: "Vintage cars", icon: CarFront, plate: "AIRCLD", prompt: "A vintage air-cooled Porsche on California backroads" },
  { label: "Hiking", icon: Mountain, plate: "TRAILS", prompt: "Weekend hikes in Yosemite and camping under the stars" },
];

const formatPlateListForInput = (plateList: string[]) => plateList.map(formatPlateForDisplay).join("\n");

function Header() {
  const rules = useRef<HTMLDialogElement>(null);
  return (
    <header>
      <h1>
        <img src="/favicon.svg" alt="" width="38" height="38" />
        California Plate Finder
      </h1>
      <button className="help-button" type="button" onClick={() => rules.current?.showModal()}>
        <BookOpen size={17} aria-hidden />
        Plate rules
      </button>
      <dialog ref={rules} aria-labelledby="rules-title" closedby="any">
        <form method="dialog">
          <button aria-label="Close">
            <X size={20} aria-hidden />
          </button>
        </form>
        <h2 id="rules-title">California plate rules</h2>
        <p>This finder checks personalized 1960s Legacy plates, the black plates with gold lettering.</p>
        <ul>
          <li>Use 2–7 characters, including at least two letters or numbers.</li>
          <li>Use letters A–Z and digits 1–9. Use the letter O in place of zero.</li>
          <li>Type a space for a full space or a slash (/) for a half space.</li>
          <li>Some combinations are reserved for regular DMV plate series.</li>
        </ul>
        <p>Availability can change. The California DMV makes the final decision on your application.</p>
      </dialog>
    </header>
  );
}

export default function Home() {
  const [{ text: inputText, plates: parsedPlates }, setInput] = useState({ text: "", plates: [] as string[] });
  const [manual, setManual] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [quick, setQuick] = useState(true);
  const [checksUnavailable, setChecksUnavailable] = useState(false);
  const [generationPrompt, setGenerationPrompt] = useState("");
  const [searchRequest, setSearchRequest] = useState<RouterInputs["plateChecker"]["search"] | null>(null);
  const activeRequestRef = useRef<ActiveRun | null>(null);
  const [generationProgress, setGenerationProgress] = useState<GenerationProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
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
      queued: [],
      batchComplete: false,
    };
    activeRequestRef.current = run;
    resetFilters();
    setErrorMessage("");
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

  function finishRun(note = "The check ended early.") {
    activeRequestRef.current = null;
    setSearchRequest(null);
    setGenerationProgress(null);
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
        setErrorMessage(event.message);
        finishRun(event.message);
        return;
      }
      if (event.type === "generation_error") {
        setErrorMessage(event.message);
        setGenerationProgress(null);
        return;
      }
      if (event.type === "complete") {
        if (run.queued.length) {
          run.batchComplete = true;
          return;
        }
        finishRun();
        return;
      }

      const progress = event.event;
      if (progress.type === "plate") addIdeas(run, [progress.plate]);
      if (progress.type === "complete") {
        addIdeas(run, progress.plates);
        setGenerationProgress(null);
        return;
      }
      setGenerationProgress({
        generatedCount: progress.generatedCount,
        targetCount: progress.targetCount,
      });
    },
    onError: (error) => {
      if (!activeRequestRef.current || activeRequestRef.current.requestId !== searchRequest?.requestId) return;
      setErrorMessage(error.message);
      finishRun("Connection interrupted.");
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
      setErrorMessage("The connection closed early. Check the remaining ideas in Check plates.");
      finishRun("Connection interrupted.");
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
      setErrorMessage("Enter at least one plate idea.");
      return;
    }
    if (parsedPlates.some((plate) => plate.length > 32)) {
      setErrorMessage("One entry is too long. Separate plates with commas or new lines.");
      return;
    }
    startRun({ mode: "manual", plates: parsedPlates, requestId: Date.now() });
  };

  const handleGeneratePlates = () => {
    if (isChecking) return;
    const prompt = generationPrompt.trim();
    if (prompt.length < 3) {
      setErrorMessage("Describe your idea in at least 3 characters.");
      return;
    }
    setGenerationProgress({
      generatedCount: 0,
      targetCount: quick ? QUICK_IDEA_COUNT : undefined,
    });
    startRun({ mode: "generate", prompt, quick, requestId: Date.now() });
  };

  const handleStop = () => {
    finishRun("Stopped before completion.");
  };

  const handleClear = () => {
    activeRequestRef.current = null;
    setSearchRequest(null);
    setInput({ text: "", plates: [] });
    setChecksUnavailable(false);
    setResults([]);
    setGenerationPrompt("");
    setSortField("status");
    setSortDirection("asc");
    setGenerationProgress(null);
    setErrorMessage("");
    resetFilters();
  };

  function resetFilters() {
    setFilter("all");
    setResultQuery("");
  }

  const counts = useMemo(() => {
    const totals: Record<PlateResultStatus, number> = {
      AVAILABLE: 0,
      UNAVAILABLE: 0,
      INVALID: 0,
      ERROR: 0,
      CHECKING: 0,
      UNCHECKED: 0,
    };
    for (const row of plateResults) totals[row.status]++;
    return totals;
  }, [plateResults]);

  const filteredAndSortedResults = useMemo(() => {
    const query = resultQuery.trim().toLowerCase();
    const statusQuery = query.toUpperCase();
    const isStatus = Object.hasOwn(statuses, statusQuery);
    const filtered = plateResults.filter((r) => {
      if (filter !== "all" && filter !== r.status) return false;

      if (!query) return true;
      if (isStatus) return r.status === statusQuery;

      return (
        formatPlateForDisplay(r.plate).toLowerCase().includes(query) ||
        r.status.toLowerCase().startsWith(query) ||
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

  const hasResults = plateResults.length > 0;
  const compact = hasResults || isChecking;
  const firstPlate = parsedPlates[0] ?? "";
  const example = promptStarters.find((starter) => starter.prompt === generationPrompt)?.plate;
  const preview = manual && firstPlate ? (/^[A-Z1-9*/]{1,7}$/.test(firstPlate) ? firstPlate : "") : (example ?? "SUNSET");
  const editorValue = manual ? inputText : generationPrompt;
  const inputHint = manual && !compact && parsedPlates.length === 1 ? validatePlateCandidate(firstPlate).errors[0] : undefined;
  function activityLabel() {
    if (generationProgress) {
      const { generatedCount, targetCount } = generationProgress;
      if (!generatedCount) return "Generating ideas…";
      return targetCount ? `Generating · ${generatedCount} of ${targetCount}` : `Generating · ${generatedCount} ideas`;
    }
    if (!counts.CHECKING) return "Checking plates…";
    return `Checking ${counts.CHECKING} ${counts.CHECKING === 1 ? "plate" : "plates"}…`;
  }

  function changeMode(toManual: boolean) {
    if (manual === toManual) return;
    setManual(toManual);
    setErrorMessage("");
  }

  function clearEditor() {
    if (manual) setInput({ text: "", plates: [] });
    else setGenerationPrompt("");
    setErrorMessage("");
    editor.current?.focus();
  }

  return (
    <>
      <Head>
        <title>California Plate Finder</title>
        <meta
          name="description"
          content="Find personalized California plate ideas and check availability with the DMV. Preview your design on a black and gold 1960s Legacy plate."
        />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" sizes="192x192" href="/icon-192x192.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <meta name="theme-color" content="#faf9f5" />
      </Head>
      <div className={compact ? "app compact" : "app"}>
        <Header />
        <main>
          {!compact && (
            <div className="scene">
              <LegacyPlate plate={preview} />
            </div>
          )}
          <section className="workbench" aria-label="Find a plate">
            <div className="modes" role="group" aria-label="Input method">
              <button type="button" aria-pressed={!manual} onClick={() => changeMode(false)} disabled={isChecking}>
                <Lightbulb size={18} aria-hidden /> Generate ideas
              </button>
              <button type="button" aria-pressed={manual} onClick={() => changeMode(true)} disabled={isChecking}>
                <ListChecks size={20} aria-hidden /> Check plates
              </button>
            </div>
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                if (manual) handleCheckPlates();
                else handleGeneratePlates();
              }}
            >
              <textarea
                ref={editor}
                key={manual ? "manual" : "generate"}
                aria-label={manual ? "Plate list" : "Describe your plate idea"}
                rows={manual ? 4 : 3}
                maxLength={manual ? undefined : 1000}
                placeholder={manual ? "Enter plates separated by commas or new lines" : "Describe your car, hobby, or inside joke…"}
                autoCapitalize={manual ? "characters" : "sentences"}
                spellCheck={!manual}
                value={editorValue}
                disabled={isChecking}
                onChange={(event) => {
                  if (manual) handleInputChange(event);
                  else setGenerationPrompt(event.target.value);
                  setErrorMessage("");
                }}
                onBlur={manual ? normalizeInputList : undefined}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              {editorValue && !isChecking && (
                <button type="button" className="clear-editor" aria-label="Clear input" onClick={clearEditor}>
                  <X size={17} aria-hidden />
                </button>
              )}
              <div className="composer-actions">
                {isChecking ? (
                  <>
                    <div role="status" className="activity">
                      <LoaderCircle size={17} aria-hidden />
                      {activityLabel()}
                    </div>
                    <button type="button" key="stop" className="stop" onClick={handleStop}>
                      <Square size={12} fill="currentColor" aria-hidden />
                      Stop
                    </button>
                  </>
                ) : (
                  <>
                    {manual ? (
                      <span className="manual-count">
                        {parsedPlates.length
                          ? `${parsedPlates.length} ${parsedPlates.length === 1 ? "plate" : "plates"}`
                          : "2–7 characters each"}
                      </span>
                    ) : (
                      <label className="select-control speed">
                        {quick ? <Zap size={16} aria-hidden /> : <Telescope size={16} aria-hidden />}
                        <span>{quick ? "Quick" : "Explore"}</span>
                        <span className="speed-detail">{quick ? `Up to ${QUICK_IDEA_COUNT}` : "More ideas"}</span>
                        <ChevronDown size={15} aria-hidden />
                        <select
                          aria-label="Number of ideas"
                          value={quick ? "quick" : "explore"}
                          onChange={(e) => setQuick(e.target.value === "quick")}
                        >
                          <option value="quick">Quick · Up to {QUICK_IDEA_COUNT} ideas</option>
                          <option value="explore">Explore · More ideas</option>
                        </select>
                      </label>
                    )}
                    <button type="submit" key="submit" className="primary">
                      {manual ? "Check availability" : "Generate & check"} <ArrowRight size={18} aria-hidden />
                    </button>
                  </>
                )}
              </div>
            </form>
            <span className="sr-only" role="status">
              {hasResults && !isChecking ? `${counts.AVAILABLE} available out of ${plateResults.length} plates.` : ""}
            </span>
            {errorMessage && (
              <p className="notice" role="alert">
                <CircleAlert size={17} aria-hidden />
                {errorMessage}
              </p>
            )}
            {checksUnavailable && (
              <p className="notice" role="status">
                <CircleAlert size={17} aria-hidden />
                DMV checks are temporarily unavailable. Your ideas are saved in Check plates for this session.
              </p>
            )}
            {!compact && !manual && (
              <div className="starters">
                <span>Try</span>
                {promptStarters.map(({ label, icon: Icon, prompt }) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => {
                      setGenerationPrompt(prompt);
                      setErrorMessage("");
                      editor.current?.focus();
                    }}
                  >
                    <Icon size={16} aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            )}
            {!compact && manual && (
              <p className="manual-hint" aria-live="polite">
                {inputHint ?? "Use A–Z and 1–9. A slash adds a half space."}
              </p>
            )}
          </section>
          {hasResults && (
            <section className="results" aria-label="Results">
              <div className="results-heading">
                <h2>
                  Results <span>{plateResults.length}</span>
                </h2>
                <div className="result-actions">
                  <button type="button" onClick={downloadCSV} disabled={!filteredAndSortedResults.length} title="Download filtered results">
                    <Download size={16} aria-hidden /> CSV
                  </button>
                  <button type="button" onClick={handleClear} disabled={isChecking}>
                    <RotateCcw size={15} aria-hidden />
                    Start over
                  </button>
                </div>
              </div>
              <div className="filters">
                <label className="search">
                  <Search size={16} aria-hidden />
                  <input
                    type="search"
                    placeholder="Search results"
                    aria-label="Search results"
                    value={resultQuery}
                    onChange={(event) => setResultQuery(event.target.value)}
                  />
                </label>
                <label className="select-control filter">
                  {filter === "all" ? "All statuses" : statuses[filter].label}
                  <ChevronDown size={15} aria-hidden />
                  <select aria-label="Filter by status" value={filter} onChange={(event) => setFilter(event.target.value as FilterType)}>
                    <option value="all">All statuses ({plateResults.length})</option>
                    {Object.entries(statuses).map(([status, { label }]) => {
                      const key = status as PlateResultStatus;
                      return (
                        (counts[key] > 0 || key === filter) && (
                          <option key={status} value={key}>
                            {label} ({counts[key]})
                          </option>
                        )
                      );
                    })}
                  </select>
                </label>
                <button
                  type="button"
                  className="available-filter"
                  aria-pressed={filter === "AVAILABLE"}
                  onClick={() => setFilter(filter === "AVAILABLE" ? "all" : "AVAILABLE")}
                >
                  {counts.AVAILABLE} available
                </button>
              </div>
              {filteredAndSortedResults.length > 0 ? (
                <PlateResults results={filteredAndSortedResults} sortField={sortField} sortDirection={sortDirection} onSort={handleSort} />
              ) : (
                <p className="no-results">
                  No matching plates.{" "}
                  <button type="button" onClick={resetFilters}>
                    Clear filters
                  </button>
                </p>
              )}
            </section>
          )}
        </main>
        <footer>
          For California 1960s Legacy plates <span aria-hidden>·</span> Independent of the DMV
        </footer>
      </div>
    </>
  );
}
