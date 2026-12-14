// Minimal App Store Connect API client: JWT (ES256) auth, retries, pagination.

import { importPKCS8, SignJWT } from "jose";
import type { Credentials } from "./config.js";

export const API = "https://api.appstoreconnect.apple.com/v1";

export class ApiError extends Error {}

/** Apple's hourly request limit (3600 per key) is used up: stop, and continue at the next run. */
export class RateLimited extends ApiError {}

/** A JSON:API resource as App Store Connect returns it. */
export interface Resource {
  id: string;
  type?: string;
  attributes: Record<string, any>;
}

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export class Client {
  /** API requests made (each attempt counts), for logs and tests. */
  calls = 0;
  private token?: string;
  private tokenExp = 0;
  private key?: Awaited<ReturnType<typeof importPKCS8>>;

  constructor(
    private readonly creds: Credentials,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly sleep: Sleep = defaultSleep,
  ) {}

  async bearer(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (!this.token || now > this.tokenExp - 60) {
      this.key ??= await importPKCS8(this.creds.privateKey, "ES256");
      const exp = now + 15 * 60; // Apple accepts at most 20 minutes
      const jwt = new SignJWT(this.creds.issuerId ? {} : { sub: "user" }) // sub=user: individual key
        .setProtectedHeader({ alg: "ES256", kid: this.creds.keyId, typ: "JWT" })
        .setIssuedAt(now)
        .setExpirationTime(exp)
        .setAudience("appstoreconnect-v1");
      if (this.creds.issuerId) jwt.setIssuer(this.creds.issuerId);
      this.token = await jwt.sign(this.key);
      this.tokenExp = exp;
    }
    return this.token;
  }

  async request(method: string, pathOrUrl: string, opts: { params?: Record<string, string>; body?: unknown } = {}): Promise<any> {
    let url = pathOrUrl.startsWith("http") ? pathOrUrl : API + pathOrUrl;
    if (opts.params) url += (url.includes("?") ? "&" : "?") + new URLSearchParams(opts.params).toString();
    let status = 0;
    let rateLimit: string | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      this.calls++;
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${await this.bearer()}`,
            ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        // network error or timeout: retry
        if (attempt < 4) {
          await this.sleep(2 ** attempt * 1000);
          continue;
        }
        throw new ApiError(`${method} ${url} -> ${(err as Error).message}`);
      }
      status = res.status;
      if (status === 429 || status >= 500) {
        rateLimit = res.headers.get("x-rate-limit");
        await res.body?.cancel();
        if (attempt < 4) await this.sleep(2 ** attempt * 1000);
        continue;
      }
      if (status >= 400) throw new ApiError(`${method} ${url} -> HTTP ${status}: ${await errorDetail(res)}`);
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    }
    if (status === 429) throw new RateLimited(`API request limit reached (${rateLimit ?? "no detail"})`);
    throw new ApiError(`${method} ${url} -> still failing after retries (HTTP ${status})`);
  }

  /** Every item of a paginated list, following links.next. */
  async getAll(path: string, params?: Record<string, string>): Promise<Resource[]> {
    const items: Resource[] = [];
    let next: string | undefined = path;
    let query = params;
    while (next) {
      const page: any = await this.request("GET", next, { params: query });
      items.push(...(page.data ?? []));
      next = page.links?.next;
      query = undefined; // links.next already holds the query
    }
    return items;
  }

  /** A pre-signed segment URL: no auth header. */
  async download(url: string): Promise<Buffer> {
    let lastError = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.fetchFn(url, { signal: AbortSignal.timeout(120_000) });
        if (res.ok) return Buffer.from(await res.arrayBuffer());
        lastError = `HTTP ${res.status}`;
        await res.body?.cancel();
        if (res.status < 500) break;
      } catch (err) {
        lastError = (err as Error).message;
      }
      await this.sleep(2 ** attempt * 1000);
    }
    throw new ApiError(`segment download failed (${lastError})`);
  }
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const errors: any[] = JSON.parse(text).errors ?? [];
    const detail = errors.map((e) => `${e.code}: ${e.detail ?? e.title}`).join("; ");
    return detail || text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}
