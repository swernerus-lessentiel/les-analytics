// Minimal client for the Gemius E API (https://e-api.gemius.com/docs/index.html):
// bearer API key, JSON POST requests, retries on network errors, HTTP 429 and 5xx, and at most one
// request (attempts included) per `minIntervalMs`, counted from the start of the previous one.

export const API = "https://e-api.gemius.com";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Still HTTP 429 after the retries: stop, and continue at the next run. */
export class RateLimited extends ApiError {}

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const ATTEMPTS = 5;

export interface ClientOptions {
  fetch?: typeof fetch;
  sleep?: Sleep;
  now?: () => number; // ms
  base?: string;
  /** Least time between the starts of two requests, in ms (default 0: no wait). */
  minIntervalMs?: number;
}

export class Client {
  /** API requests made (each attempt counts), for logs and tests. */
  calls = 0;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly base: string;
  private readonly minIntervalMs: number;
  private lastStart: number | undefined;

  constructor(
    private readonly apiKey: string,
    options: ClientOptions = {},
  ) {
    this.fetchFn = options.fetch ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.base = options.base ?? API;
    this.minIntervalMs = options.minIntervalMs ?? 0;
  }

  /** Waits until minIntervalMs has passed since the previous request started. */
  private async throttle(): Promise<void> {
    if (this.lastStart !== undefined) {
      const wait = this.lastStart + this.minIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
    }
    this.lastStart = this.now();
  }

  /** Every endpoint of the API is a POST; those without parameters take no body. */
  async post(path: string, body?: unknown): Promise<any> {
    const url = this.base + path;
    let status = 0;
    let detail = "";
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const last = attempt === ATTEMPTS - 1;
      await this.throttle();
      this.calls++;
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(120_000),
        });
      } catch (err) {
        if (!last) {
          await this.sleep(2 ** attempt * 1000);
          continue;
        }
        throw new ApiError(`POST ${path} -> ${(err as Error).message}`);
      }
      status = res.status;
      if (status === 429 || status >= 500) {
        detail = await errorDetail(res);
        if (!last) await this.sleep(retryAfter(res) ?? 2 ** attempt * 2000);
        continue;
      }
      if (status >= 400) throw new ApiError(`POST ${path} -> HTTP ${status}: ${await errorDetail(res)}`, status);
      const text = await res.text();
      try {
        return text ? JSON.parse(text) : {};
      } catch {
        throw new ApiError(`POST ${path} -> not JSON: ${text.slice(0, 200)}`, status);
      }
    }
    if (status === 429) throw new RateLimited(`API request limit reached (${detail || "HTTP 429"})`, status);
    throw new ApiError(`POST ${path} -> still failing after ${ATTEMPTS} attempts (HTTP ${status}: ${detail})`, status);
  }
}

function retryAfter(res: Response): number | undefined {
  const s = Number(res.headers.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? Math.min(s, 120) * 1000 : undefined;
}

async function errorDetail(res: Response): Promise<string> {
  const text = (await res.text()).trim();
  try {
    const j = JSON.parse(text);
    const msg = j.message ?? j.error ?? j.detail ?? j.title ?? j.errors;
    if (msg !== undefined) return typeof msg === "string" ? msg : JSON.stringify(msg).slice(0, 500);
  } catch {
    // not JSON
  }
  return text.slice(0, 500) || res.statusText;
}
