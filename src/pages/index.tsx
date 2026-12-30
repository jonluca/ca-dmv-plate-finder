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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LegacyPlate } from "~/components/LegacyPlate";
import { PlateResults, statuses } from "~/components/PlateResults";
import { plateResultsToCsv } from "~/plateResultCsv";
import {
  sortPlateResults,
  type PlateResultSortDirection as SortDirection,
  type PlateResultSortField as SortField,
  type PlateResultStatus,
  type PlateResult,
} from "~/plateResultSorting";
import {
  formatPlateForDisplay,
  parsePlateCandidates,
  QUICK_IDEA_COUNT,
  canPreviewPlate,
  MAX_PLATE_INPUT_LENGTH,
  MIN_PROMPT_LENGTH,
  MAX_PROMPT_LENGTH,
  validatePlateCandidate,
} from "~/plateRules";
import { searchPlates } from "~/utils/api";

type FilterType = "all" | PlateResultStatus;

const defaultSort: { field: SortField; direction: SortDirection } = { field: "status", direction: "asc" };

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
  const [inputText, setInputText] = useState("");
  const parsedPlates = useMemo(() => parsePlateCandidates(inputText), [inputText]);
  const [manual, setManual] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [quick, setQuick] = useState(true);
  const [generationPrompt, setGenerationPrompt] = useState("");
  const [run, setRun] = useState<AbortController | null>(null);
  const [generated, setGenerated] = useState<number | null>(null);
  const [checksUnavailable, setChecksUnavailable] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [plateResults, setResults] = useState<PlateResult[]>([]);
  const [filter, setFilter] = useState<FilterType>("all");
  const [{ field, direction }, setSort] = useState(defaultSort);
  const [resultQuery, setResultQuery] = useState("");
  const isChecking = run !== null;

  useEffect(() => () => run?.abort(), [run]);

  async function startRun() {
    if (run) return;
    const prompt = generationPrompt.trim();
    if (manual) {
      if (!parsedPlates.length) return setErrorMessage("Enter at least one plate idea.");
      if (parsedPlates.some((plate) => plate.length > MAX_PLATE_INPUT_LENGTH)) {
        return setErrorMessage("One entry is too long. Separate plates with commas or new lines.");
      }
    } else if (prompt.length < MIN_PROMPT_LENGTH) {
      return setErrorMessage(`Describe your idea in at least ${MIN_PROMPT_LENGTH} characters.`);
    }

    const controller = new AbortController();
    const { signal } = controller;
    setRun(controller);
    resetFilters();
    setErrorMessage("");
    setChecksUnavailable(false);
    setGenerated(manual ? null : 0);

    const rows = new Map(plateResults.map((item) => [item.plate, item]));
    const ideas = new Set(parsedPlates);
    const requested = new Set<string>();
    let unavailable = false;
    let note = "The check ended early.";
    let frame = 0;

    // A batch can deliver hundreds of events between paints. Only copy the
    // rows once per frame, retaining unchanged objects for memoized rows.
    function publish() {
      frame = 0;
      setResults([...rows.values()]);
    }
    function scheduleRender() {
      frame ||= requestAnimationFrame(publish);
    }
    function markUnchecked(error: string) {
      for (const [plate, row] of rows) {
        if (row.status === "CHECKING") rows.set(plate, { plate, status: "UNCHECKED", error, timestamp: new Date() });
      }
    }
    function addIdeas(plates: string[]) {
      for (const plate of plates) {
        // The final list repeats deltas. Only reset a previous result once per run.
        if (requested.has(plate)) continue;
        requested.add(plate);
        ideas.add(plate);
        rows.set(plate, {
          plate,
          timestamp: new Date(),
          status: unavailable ? "UNCHECKED" : "CHECKING",
          error: unavailable ? note : undefined,
        });
      }
      scheduleRender();
    }

    if (manual) addIdeas(parsedPlates);
    try {
      const input = manual ? { plates: parsedPlates } : { prompt, quick };
      for await (const event of searchPlates(input, signal)) {
        if (signal.aborted) break;
        switch (event.type) {
          case "result":
            if (event.result.status !== "CHECKING") {
              rows.set(event.result.plate, event.result);
              scheduleRender();
            }
            break;
          case "generation": {
            const progress = event.event;
            if (progress.type === "plate") addIdeas([progress.plate]);
            if (progress.type === "complete") addIdeas(progress.plates);
            setGenerated(progress.type === "complete" ? null : progress.generatedCount);
            break;
          }
          case "generation_error":
            setErrorMessage(event.message);
            setGenerated(null);
            break;
          case "checks_unavailable":
            unavailable = true;
            note = "DMV checks unavailable.";
            setChecksUnavailable(true);
            markUnchecked(note);
            scheduleRender();
            break;
          case "check_error":
            note = event.message;
            setErrorMessage(note);
            break;
        }
      }
    } catch {
      if (!signal.aborted) {
        note = "Connection interrupted.";
        setErrorMessage(
          requested.size
            ? "The connection closed early. Check the remaining ideas in Check plates."
            : "The connection closed before any ideas arrived. Please try again.",
        );
      }
    } finally {
      cancelAnimationFrame(frame);
      markUnchecked(signal.aborted ? "Stopped before completion." : note);
      publish();
      if (!manual) setInputText(formatPlateListForInput([...ideas]));
      setRun(null);
      setGenerated(null);
    }
  }

  function handleClear() {
    setInputText("");
    setChecksUnavailable(false);
    setResults([]);
    setGenerationPrompt("");
    setSort(defaultSort);
    setErrorMessage("");
    resetFilters();
  }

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

  const sorted = useMemo(() => sortPlateResults(plateResults, field, direction), [plateResults, field, direction]);
  const visible = useMemo(() => {
    const query = resultQuery.trim().toUpperCase();
    if (!query && filter === "all") return sorted;
    const isStatus = Object.hasOwn(statuses, query);
    return sorted.filter(({ plate, status, error }) => {
      if (filter !== "all" && filter !== status) return false;
      if (!query) return true;
      if (isStatus) return status === query;
      return formatPlateForDisplay(plate).includes(query) || status.startsWith(query) || error?.toUpperCase().includes(query);
    });
  }, [sorted, filter, resultQuery]);

  const handleSort = useCallback((field: SortField) => {
    setSort((current) => ({ field, direction: current.field === field && current.direction === "asc" ? "desc" : "asc" }));
  }, []);

  function downloadCSV() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([plateResultsToCsv(visible)], { type: "text/csv;charset=utf-8" }));
    link.download = `plate-check-results-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  }

  const hasResults = plateResults.length > 0;
  const compact = hasResults || isChecking;
  const firstPlate = parsedPlates[0] ?? "";
  const example = promptStarters.find((starter) => starter.prompt === generationPrompt)?.plate;
  const preview = manual && firstPlate ? (canPreviewPlate(firstPlate) ? firstPlate : "") : (example ?? "SUNSET");
  const editorValue = manual ? inputText : generationPrompt;
  const inputHint = manual && !compact && parsedPlates.length === 1 ? validatePlateCandidate(firstPlate).errors[0] : undefined;
  function activityLabel() {
    if (generated !== null) {
      if (!generated) return "Generating ideas…";
      return quick ? `Generating · ${generated} of ${QUICK_IDEA_COUNT}` : `Generating · ${generated} ideas`;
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
    if (manual) setInputText("");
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
          <section aria-label="Find a plate">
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
                void startRun();
              }}
            >
              <textarea
                ref={editor}
                key={manual ? "manual" : "generate"}
                aria-label={manual ? "Plate list" : "Describe your plate idea"}
                rows={manual ? 4 : 3}
                maxLength={manual ? undefined : MAX_PROMPT_LENGTH}
                placeholder={manual ? "Enter plates separated by commas or new lines" : "Describe your car, hobby, or inside joke…"}
                autoCapitalize={manual ? "characters" : "sentences"}
                spellCheck={!manual}
                value={editorValue}
                disabled={isChecking}
                onChange={(event) => {
                  if (manual) setInputText(formatPlateForDisplay(event.target.value));
                  else setGenerationPrompt(event.target.value);
                  setErrorMessage("");
                }}
                onBlur={manual ? () => setInputText(formatPlateListForInput(parsedPlates)) : undefined}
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
                    <button type="button" key="stop" className="stop" onClick={() => run.abort()}>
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
                  <button type="button" onClick={downloadCSV} disabled={!visible.length} title="Download filtered results">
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
              {visible.length > 0 ? (
                <PlateResults results={visible} sortField={field} sortDirection={direction} onSort={handleSort} />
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
