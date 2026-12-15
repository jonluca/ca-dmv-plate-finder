import { Agent, request } from "undici";
import userAgents from "top-user-agents";
import { waitForDmvRequest } from "./dmvRequestLimiter";
import { formatPlateForDisplay, MAX_PERSONALIZED_PLATE_LENGTH, normalizePlateCandidate, validatePlateCandidate } from "./plateRules";

const USER_AGENT = userAgents[0];
const REFERER_URL = "https://www.dmv.ca.gov/wasapp/ipp2/initPers.do";
const VALIDATION_ENDPOINT = "https://www.dmv.ca.gov/wasapp/ipp2/checkPers.do";
const MAX_ERROR_RESPONSE_LENGTH = 200;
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
  private agent: Agent;
  private sessionId: string = "";
  private cookies: string = "";
  private request: PlateFinderRequest;
  private readonly signal: AbortSignal;
  private lifecycle = new AbortController();
  public availablePlates: string[];
  public platesChecked = 0;
  private plateGenerator: AsyncGenerator<string>;

  constructor(plateGenerator: AsyncGenerator<string>, options: PlateFinderOptions = {}) {
    this.plateGenerator = plateGenerator;
    this.availablePlates = [];
    this.agent = new Agent({
      keepAliveTimeout: 60000,
      keepAliveMaxTimeout: 600000,
      connections: 1,
      pipelining: 1,
      connect: { timeout: 10000 },
    });
    this.signal = options.signal ? AbortSignal.any([this.lifecycle.signal, options.signal]) : this.lifecycle.signal;
    const timeoutMs = options.requestTimeoutMs ?? 20000;
    const send: PlateFinderRequest =
      options.request ?? ((url, requestOptions) => request(url, requestOptions) as Promise<PlateFinderResponse>);
    const waitForSlot = options.waitForSlot ?? (options.request ? undefined : waitForDmvRequest);
    this.request = async (url, requestOptions) => {
      // Queue time is outside the network timeout. Stop and close still cancel both phases.
      if (waitForSlot) await waitForSlot(this.signal);
      this.signal.throwIfAborted();
      return send(url, {
        ...requestOptions,
        dispatcher: this.agent,
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(timeoutMs)]),
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
    };
  }

  async close(): Promise<void> {
    this.lifecycle.abort();
    // Bun's native Undici shim has no dispatcher lifecycle; its requests are
    // canceled by the signal above. Node owns a real Agent that must be destroyed.
    await this.agent.destroy?.();
  }

  async initialize(): Promise<void> {
    try {
      const startPage = await this.request(REFERER_URL, {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "User-Agent": USER_AGENT,
        },
      });
      const startPageText = await startPage.body.text();
      this.signal.throwIfAborted();
      this.captureCookies(startPage.headers["set-cookie"]);

      if (startPage.statusCode !== 200) {
        throw new DmvHttpError(startPage.statusCode, "start", startPage.headers["retry-after"], {
          headers: startPage.headers,
          bodyText: startPageText,
        });
      }

      const acknowledgment = await this.request(VALIDATION_ENDPOINT, {
        method: "POST",
        headers: {
          Referer: REFERER_URL,
          "User-Agent": USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded",
          ...(this.cookies && { Cookie: this.cookies }),
        },
        body: new URLSearchParams({
          acknowledged: "true",
          _acknowledged: "on",
        }).toString(),
      });
      const acknowledgmentText = await acknowledgment.body.text();
      this.signal.throwIfAborted();
      this.captureCookies(acknowledgment.headers["set-cookie"]);

      if (acknowledgment.statusCode !== 200) {
        throw new DmvHttpError(acknowledgment.statusCode, "acknowledgment", acknowledgment.headers["retry-after"], {
          headers: acknowledgment.headers,
          bodyText: acknowledgmentText,
        });
      }

      if (!this.sessionId) {
        throw new Error("DMV did not return a JSESSIONID cookie");
      }
    } catch (error) {
      if (error instanceof DmvHttpError) {
        if (!this.signal.aborted) logDmvHttpError(error);
        throw error;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to initialize session: ${errorMessage}`, { cause: error });
    }
  }

  private captureCookies(setCookieHeader: string | string[] | undefined): void {
    const cookiePairs = parseSetCookieHeader(setCookieHeader);
    if (cookiePairs.length === 0) {
      return;
    }

    const cookieJar = parseCookieHeader(this.cookies);
    for (const [name, value] of cookiePairs) {
      cookieJar.set(name, value);
      if (name === "JSESSIONID") {
        this.sessionId = value;
      }
    }

    this.cookies = Array.from(cookieJar, ([name, value]) => `${name}=${value}`).join("; ");
  }

  private updatePayload(plateNumber: string): Record<string, string> {
    const normalizedPlate = normalizePlateCandidate(plateNumber);
    const newPayload = {
      plateType: "Z",
      plateName: "California 1960s Legacy",
      plateLength: String(MAX_PERSONALIZED_PLATE_LENGTH),
      vehicleType: "AUTO",
    } as Record<string, string>;

    // Populate the payload with plate characters
    for (let i = 0; i < MAX_PERSONALIZED_PLATE_LENGTH; i++) {
      newPayload[`plateChar${i}`] = normalizedPlate[i] || "";
    }

    return newPayload;
  }

  async getPlateStatus(plate: string): Promise<PlateStatus> {
    const validation = validatePlateCandidate(plate);
    if (!validation.valid) {
      console.error(`Invalid plate ${formatPlateForDisplay(validation.plate || plate)}: ${validation.errors.join("; ")}`);
      return "INVALID";
    }

    const payload = this.updatePayload(validation.plate);

    try {
      const requestHeaders = {
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://www.dmv.ca.gov",
        Referer: REFERER_URL,
        "User-Agent": USER_AGENT,
        Cookie: this.cookies,
      };

      const { statusCode, headers, body } = await this.request(VALIDATION_ENDPOINT, {
        method: "POST",
        headers: requestHeaders,
        body: new URLSearchParams(payload).toString(),
      });

      const responseText = await body.text();
      this.signal.throwIfAborted();
      this.captureCookies(headers["set-cookie"]);

      if (statusCode !== 200) {
        throw new DmvHttpError(statusCode, "availability", headers["retry-after"], { headers, bodyText: responseText });
      }

      const responseData: unknown = JSON.parse(responseText);
      const plateStatus = responseData && typeof responseData === "object" && "code" in responseData ? responseData.code : undefined;

      if (plateStatus === "AVAILABLE") {
        console.log(`${formatPlateForDisplay(validation.plate)} is AVAILABLE`);
        this.availablePlates.push(validation.plate);
        return "AVAILABLE";
      }

      if (plateStatus === "VALIDATION") {
        return "INVALID";
      }

      if (plateStatus === "TAKEN" || plateStatus === "NOT_AVAILABLE") {
        return "UNAVAILABLE";
      }

      throw new Error(`Unrecognized DMV availability response: ${formatResponseSnippet(responseText)}`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (!this.signal.aborted) {
        if (error instanceof DmvHttpError) logDmvHttpError(error);
        else console.error(`Error checking plate ${formatPlateForDisplay(plate)}: ${errorMessage}`);
      }
      if (error instanceof DmvHttpError && (error.statusCode === 403 || error.statusCode === 429)) {
        throw error;
      }
      return "ERROR";
    }
  }

  async run(): Promise<void> {
    if (this.signal.aborted) return;
    for await (const plate of this.plateGenerator) {
      if (this.signal.aborted) return;
      const status = await this.getPlateStatus(plate);
      if (this.signal.aborted) return;
      if (status === "ERROR") {
        console.error(`Failed to check plate ${formatPlateForDisplay(plate)}`);
      }
      this.platesChecked++;
    }
  }

  async *checkPlatesWithResults() {
    if (this.signal.aborted) return;
    for await (const plate of this.plateGenerator) {
      if (this.signal.aborted) return;
      const status = await this.getPlateStatus(plate);
      if (this.signal.aborted) return;
      if (status === "ERROR") {
        console.error(`Failed to check plate ${formatPlateForDisplay(plate)}`);
      }
      this.platesChecked++;
      yield { plate: plate.toUpperCase(), status };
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

function parseSetCookieHeader(setCookieHeader: string | string[] | undefined): Array<[string, string]> {
  if (!setCookieHeader) {
    return [];
  }

  const setCookies = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];

  return setCookies.flatMap((cookie) => {
    const [cookiePair] = cookie.split(";", 1);
    if (!cookiePair) {
      return [];
    }

    const separatorIndex = cookiePair.indexOf("=");
    if (separatorIndex <= 0) {
      return [];
    }

    const name = cookiePair.slice(0, separatorIndex).trim();
    const value = cookiePair.slice(separatorIndex + 1).trim();

    return name ? [[name, value] as [string, string]] : [];
  });
}

function parseCookieHeader(cookieHeader: string): Map<string, string> {
  const cookieJar = new Map<string, string>();
  if (!cookieHeader) {
    return cookieJar;
  }

  for (const cookie of cookieHeader.split(";")) {
    const separatorIndex = cookie.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const name = cookie.slice(0, separatorIndex).trim();
    const value = cookie.slice(separatorIndex + 1).trim();
    if (name) {
      cookieJar.set(name, value);
    }
  }

  return cookieJar;
}

function formatResponseSnippet(responseText: string): string {
  const compactResponseText = responseText.replaceAll(/\s+/g, " ").trim();
  if (!compactResponseText) {
    return "empty response";
  }

  return compactResponseText.length > MAX_ERROR_RESPONSE_LENGTH
    ? `${compactResponseText.slice(0, MAX_ERROR_RESPONSE_LENGTH)}...`
    : compactResponseText;
}
