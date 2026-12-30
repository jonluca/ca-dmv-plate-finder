import { Agent, request } from "undici";
import userAgents from "top-user-agents";
import { waitForDmvRequest } from "./dmvRequestLimiter";
import { formatPlateForDisplay, MAX_PERSONALIZED_PLATE_LENGTH, normalizePlateCandidate, validatePlateCandidate } from "./plateRules";

const USER_AGENT = userAgents[0] ?? "California Plate Finder";
const REFERER_URL = "https://www.dmv.ca.gov/wasapp/ipp2/initPers.do";
const VALIDATION_ENDPOINT = "https://www.dmv.ca.gov/wasapp/ipp2/checkPers.do";
const DMV_DIAGNOSTIC_HEADERS = ["server", "x-cache", "via", "x-amz-cf-id", "x-amz-cf-pop", "retry-after", "age"] as const;
const MAX_DIAGNOSTIC_HEADER_LENGTH = 200;

export type PlateStatus = "AVAILABLE" | "UNAVAILABLE" | "INVALID" | "ERROR";
export type PlateFinderResponse = {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: {
    text(): Promise<string>;
  };
};
export type PlateFinderRequestOptions = NonNullable<Parameters<typeof request>[1]>;
export type PlateFinderRequest = (url: string, options: PlateFinderRequestOptions) => Promise<PlateFinderResponse>;

export type DmvRequestStage = "start" | "acknowledgment" | "availability";
export type DmvHttpDiagnostics = {
  headers: Partial<Record<(typeof DMV_DIAGNOSTIC_HEADERS)[number], string>>;
  responseKind?: "cloudfront_error";
};

export class DmvHttpError extends Error {
  readonly statusCode: number;
  readonly stage: DmvRequestStage;
  readonly retryAfterMs?: number;
  readonly diagnostics: DmvHttpDiagnostics;

  get blocksChecks() {
    return this.statusCode === 403 || this.statusCode === 429;
  }

  constructor(
    statusCode: number,
    stage: DmvRequestStage,
    retryAfter?: string | string[],
    response?: { headers: PlateFinderResponse["headers"]; bodyText: string },
  ) {
    const action = {
      start: "starting a session",
      acknowledgment: "confirming the session",
      availability: "checking availability",
    }[stage];
    const reason =
      statusCode === 403 ? "refused the request" : statusCode === 429 ? "is limiting requests" : "could not complete the request";
    super(`DMV ${reason} while ${action} (HTTP ${statusCode}). Please try again later.`);
    this.name = "DmvHttpError";
    this.statusCode = statusCode;
    this.stage = stage;
    this.diagnostics = captureDmvDiagnostics(response);
    if (statusCode === 429 || statusCode === 503) {
      this.retryAfterMs = parseRetryAfter(Array.isArray(retryAfter) ? retryAfter[0] : retryAfter);
    }
  }
}

interface PlateFinderOptions {
  request?: PlateFinderRequest;
  waitForSlot?: typeof waitForDmvRequest;
  signal?: AbortSignal;
  requestTimeoutMs?: number;
}

export class PlateFinder {
  private readonly agent = new Agent({
    keepAliveTimeout: 60_000,
    keepAliveMaxTimeout: 600_000,
    connections: 1,
    pipelining: 1,
    connect: { timeout: 10_000 },
  });
  private readonly lifecycle = new AbortController();
  private readonly signal: AbortSignal;
  private readonly cookies = new Map<string, string>();
  private readonly send: PlateFinderRequest;
  private readonly waitForSlot?: typeof waitForDmvRequest;
  private readonly timeoutMs: number;
  private readonly plateGenerator: AsyncIterable<string> | Iterable<string>;
  readonly availablePlates: string[] = [];
  platesChecked = 0;

  constructor(plates: AsyncIterable<string> | Iterable<string> = [], options: PlateFinderOptions = {}) {
    this.plateGenerator = plates;
    this.signal = options.signal ? AbortSignal.any([this.lifecycle.signal, options.signal]) : this.lifecycle.signal;
    this.timeoutMs = options.requestTimeoutMs ?? 20_000;
    this.send = options.request ?? request;
    this.waitForSlot = options.waitForSlot ?? (options.request ? undefined : waitForDmvRequest);
  }

  async close(): Promise<void> {
    this.lifecycle.abort();
    // Bun's Undici shim uses the signal and has no dispatcher lifecycle.
    await this.agent.destroy?.();
  }

  private async request(stage: DmvRequestStage, form?: URLSearchParams): Promise<string> {
    // All session traffic shares the limiter. Queue time is outside the network timeout.
    if (this.waitForSlot) await this.waitForSlot(this.signal);
    this.signal.throwIfAborted();
    const headers: Record<string, string> = { "User-Agent": USER_AGENT };
    if (form) {
      headers.Referer = REFERER_URL;
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      if (this.cookies.size) headers.Cookie = Array.from(this.cookies, ([name, value]) => `${name}=${value}`).join("; ");
    } else {
      headers.Accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    }
    if (stage === "availability") {
      headers.Accept = "*/*";
      headers["Accept-Language"] = "en-US,en;q=0.9";
      headers.Origin = "https://www.dmv.ca.gov";
    }

    const {
      statusCode,
      headers: responseHeaders,
      body,
    } = await this.send(form ? VALIDATION_ENDPOINT : REFERER_URL, {
      method: form ? "POST" : "GET",
      headers,
      body: form?.toString(),
      dispatcher: this.agent,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(this.timeoutMs)]),
      headersTimeout: this.timeoutMs,
      bodyTimeout: this.timeoutMs,
    });
    // Drain errors for connection reuse. A truncated error page must not hide a 403 or 429.
    const bodyText = statusCode === 200 ? await body.text() : await body.text().catch(() => "");
    this.signal.throwIfAborted();
    if (statusCode !== 200) {
      const error = new DmvHttpError(statusCode, stage, responseHeaders["retry-after"], { headers: responseHeaders, bodyText });
      logDmvHttpError(error);
      throw error;
    }

    const setCookie = responseHeaders["set-cookie"];
    for (const cookie of typeof setCookie === "string" ? [setCookie] : (setCookie ?? [])) {
      const pair = cookie.split(";", 1)[0]!;
      const separator = pair.indexOf("=");
      const name = separator > 0 && pair.slice(0, separator).trim();
      if (name) this.cookies.set(name, pair.slice(separator + 1).trim());
    }
    return bodyText;
  }

  async initialize(): Promise<void> {
    try {
      await this.request("start");
      await this.request("acknowledgment", new URLSearchParams({ acknowledged: "true", _acknowledged: "on" }));
      if (!this.cookies.get("JSESSIONID")) throw new Error("DMV did not return a JSESSIONID cookie");
    } catch (error) {
      if (error instanceof DmvHttpError) throw error;
      throw new Error(`Failed to initialize session: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  async getPlateStatus(plate: string): Promise<PlateStatus> {
    const validation = validatePlateCandidate(plate);
    if (!validation.valid) return "INVALID";

    const form = new URLSearchParams({
      plateType: "Z",
      plateName: "California 1960s Legacy",
      plateLength: String(MAX_PERSONALIZED_PLATE_LENGTH),
      vehicleType: "AUTO",
    });
    for (let i = 0; i < MAX_PERSONALIZED_PLATE_LENGTH; i++) {
      form.set(`plateChar${i}`, validation.plate[i] ?? "");
    }

    try {
      const data: unknown = JSON.parse(await this.request("availability", form));
      const code = data && typeof data === "object" && "code" in data ? data.code : undefined;
      switch (code) {
        case "AVAILABLE":
          this.availablePlates.push(validation.plate);
          return "AVAILABLE";
        case "VALIDATION":
          return "INVALID";
        case "TAKEN":
        case "NOT_AVAILABLE":
          return "UNAVAILABLE";
        default:
          return "ERROR";
      }
    } catch (error) {
      if (error instanceof DmvHttpError && error.blocksChecks) throw error;
      return "ERROR";
    }
  }

  async run(): Promise<void> {
    for await (const { plate, status } of this.checkPlatesWithResults()) {
      if (status === "AVAILABLE") console.log(`${formatPlateForDisplay(plate)} is available`);
      if (status === "ERROR") throw new Error(`Failed to check plate ${formatPlateForDisplay(plate)}`);
    }
  }

  async *checkPlatesWithResults() {
    if (this.signal.aborted) return;
    for await (const plate of this.plateGenerator) {
      if (this.signal.aborted) return;
      const status = await this.getPlateStatus(plate);
      if (this.signal.aborted) return;
      this.platesChecked++;
      yield { plate: normalizePlateCandidate(plate), status };
    }
  }
}

function captureDmvDiagnostics(response?: { headers: PlateFinderResponse["headers"]; bodyText: string }): DmvHttpDiagnostics {
  const diagnostics: DmvHttpDiagnostics = { headers: {} };
  if (!response) return diagnostics;
  const entries = Object.entries(response.headers);
  for (const headerName of DMV_DIAGNOSTIC_HEADERS) {
    const value = entries.find(([name]) => name.toLowerCase() === headerName)?.[1];
    if (value === undefined) continue;
    const text = (Array.isArray(value) ? value.join(", ") : value).replaceAll(/\s+/g, " ").trim();
    diagnostics.headers[headerName] = text.slice(0, MAX_DIAGNOSTIC_HEADER_LENGTH);
  }
  if (response.bodyText.toLowerCase().includes("generated by cloudfront")) diagnostics.responseKind = "cloudfront_error";
  return diagnostics;
}

function logDmvHttpError(error: DmvHttpError): void {
  console.error(
    JSON.stringify({
      event: "dmv_http_error",
      statusCode: error.statusCode,
      stage: error.stage,
      ...error.diagnostics,
      ...(error.retryAfterMs !== undefined && { retryAfterMs: error.retryAfterMs }),
    }),
  );
}

function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const trimmedValue = value.trim();
  if (/^\d+$/.test(trimmedValue)) {
    const milliseconds = Number(trimmedValue) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }
  const retryAt = Date.parse(trimmedValue);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined;
}
