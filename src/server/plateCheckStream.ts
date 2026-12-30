import { MAX_DMV_SESSIONS } from "../dmvRequestLimiter";
import { DmvHttpError, PlateFinder, type PlateStatus } from "../plateFinder";
import { MAX_PLATES_PER_CHECK, validatePlateCandidate } from "../plateRules";
import { eventQueue } from "./eventQueue";

export type PlateCheckEvent = {
  plate: string;
  status: "CHECKING" | PlateStatus;
  timestamp: Date;
  error?: string;
};

export type PlateCheckFinder = Pick<PlateFinder, "initialize" | "getPlateStatus" | "close">;

export type PlateCheckOptions = {
  signal?: AbortSignal;
  warmup?: boolean;
  concurrency?: number;
  minQueuedForExtraSession?: number;
  createFinder?: (options: { signal: AbortSignal }) => PlateCheckFinder;
};

export async function* checkPlateCandidates(
  candidates: AsyncIterable<string>,
  {
    signal: parent,
    warmup,
    concurrency = 1,
    minQueuedForExtraSession = 1,
    createFinder = (options) => new PlateFinder([], options),
  }: PlateCheckOptions = {},
): AsyncGenerator<PlateCheckEvent> {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_DMV_SESSIONS) {
    throw new Error(`Plate check concurrency must be an integer between 1 and ${MAX_DMV_SESSIONS}.`);
  }
  if (parent?.aborted) return;

  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const source = candidates[Symbol.asyncIterator]();
  const events = eventQueue<PlateCheckEvent>();
  const seen = new Set<string>();
  const pending: string[] = [];
  const sessions = new Set<PlateCheckFinder>();
  const idle: PlateCheckFinder[] = [];
  const closing = new Set<Promise<void>>();
  let initializing = false;
  let checking = 0;
  let sourceDone = false;
  let failure: { error: unknown } | undefined;

  function emit(plate: string, status: PlateCheckEvent["status"], error?: string) {
    events.push({ plate, status, timestamp: new Date(), ...(error && { error }) });
  }

  function close(finder: PlateCheckFinder) {
    sessions.delete(finder);
    const done = Promise.resolve()
      .then(() => finder.close())
      .catch(() => undefined);
    closing.add(done);
    return done.finally(() => closing.delete(done));
  }

  // Stop immediately, even while the consumer is between reads. An upstream
  // iterator waiting on a remote service must not hold up session cleanup.
  signal.addEventListener(
    "abort",
    () => {
      events.close();
      for (const session of sessions) void close(session);
      void Promise.resolve()
        .then(() => source.return?.())
        .catch(() => undefined);
    },
    { once: true },
  );

  function stopped(error: unknown) {
    if (!signal.aborted && error instanceof DmvHttpError && error.blocksChecks) {
      failure = { error };
      controller.abort();
    }
    return signal.aborted;
  }

  async function check(finder: PlateCheckFinder, plate: string) {
    checking++;
    try {
      const status = await finder.getPlateStatus(plate);
      const note =
        status === "INVALID" ? "DMV rejected the plate configuration." : status === "ERROR" ? "Failed to check plate." : undefined;
      emit(plate, status, note);
    } catch (error) {
      if (!stopped(error)) emit(plate, "ERROR", "Failed to check plate.");
    } finally {
      checking--;
      idle.push(finder);
      queueMicrotask(dispatch);
    }
  }

  async function initialize() {
    initializing = true;
    let finder: PlateCheckFinder | undefined;
    try {
      finder = createFinder({ signal });
      sessions.add(finder);
      await finder.initialize();
      idle.push(finder);
    } catch (error) {
      if (stopped(error)) return;
      const plate = pending.shift();
      if (plate) emit(plate, "ERROR", error instanceof DmvHttpError ? error.message : "Failed to initialize DMV session.");
      // The failed session still owns its connection until close finishes.
      if (finder) await close(finder);
    } finally {
      initializing = false;
      queueMicrotask(dispatch);
    }
  }

  // Start real checks before spending a shared request slot on another session.
  // Never run two checks on the same session or initialize two at once.
  function dispatch() {
    if (signal.aborted) return;
    while (pending.length && idle.length) void check(idle.pop()!, pending.shift()!);
    if (!pending.length) {
      if (sourceDone && checking === 0) events.close();
    } else if (!initializing && sessions.size < concurrency && (!sessions.size || pending.length >= minQueuedForExtraSession)) {
      void initialize();
    }
  }

  async function produce() {
    try {
      while (!signal.aborted) {
        const next = await source.next();
        if (next.done || signal.aborted) break;
        const { plate, valid, errors } = validatePlateCandidate(next.value);
        if (!plate || seen.has(plate)) continue;
        if (seen.size >= MAX_PLATES_PER_CHECK) throw new Error(`A search can check at most ${MAX_PLATES_PER_CHECK} unique plates.`);
        seen.add(plate);
        if (!valid) {
          emit(plate, "INVALID", errors.join(" "));
          continue;
        }
        emit(plate, "CHECKING");
        pending.push(plate);
        dispatch();
      }
    } catch (error) {
      if (!signal.aborted) failure = { error };
    } finally {
      sourceDone = true;
      dispatch();
    }
  }

  try {
    if (warmup) void initialize();
    void produce();
    for await (const event of events) {
      if (parent?.aborted) return;
      yield event;
    }
    if (failure && !parent?.aborted) throw failure.error;
  } finally {
    controller.abort();
    await Promise.all(closing);
  }
}
