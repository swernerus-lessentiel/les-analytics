// Minimal Google Cloud Storage client (JSON API, read only): list a bucket's objects, download one.
// Authentication is a function returning the request headers, so tests can do without Google.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GoogleAuth, JWT } from "google-auth-library";

export const STORAGE_API = "https://storage.googleapis.com/storage/v1";
export const SCOPE = "https://www.googleapis.com/auth/devstorage.read_only";

export class ApiError extends Error {}

/** HTTP 401 or 403: the account may not read the bucket (yet). */
export class AccessDenied extends ApiError {}

export type AuthHeaders = () => Promise<Headers | Record<string, string>>;

/** Request headers from google-auth-library: a service account's JSON key file, or Application Default
 * Credentials. The key file is checked to be a service account key (type service_account) and only its
 * email and private key are used, so a file of another credential type is never followed. */
export function googleAuthHeaders(keyFile: string | undefined): AuthHeaders {
  if (!keyFile) {
    const auth = new GoogleAuth({ scopes: [SCOPE] });
    return () => auth.getRequestHeaders();
  }
  let key: any;
  try {
    key = JSON.parse(readFileSync(keyFile, "utf8"));
  } catch (err) {
    throw new ApiError(`${keyFile}: not a JSON key file (${(err as Error).message})`);
  }
  if (key?.type !== "service_account" || typeof key.client_email !== "string" || typeof key.private_key !== "string") {
    throw new ApiError(`${keyFile}: not a service account key (expected "type": "service_account", client_email and private_key)`);
  }
  const jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: [SCOPE] });
  return () => jwt.getRequestHeaders();
}

/** An object of the bucket, as listed. */
export interface BucketObject {
  name: string; // e.g. stats/installs/installs_lu.example.app_202611_app_version.csv
  generation: string; // changes each time the object is rewritten
  size: number;
  md5: string | null; // base64, as Google gives it (absent for composite objects); of the stored bytes
  encoding: string | null; // Content-Encoding it is stored with: the Play Console stores its reports gzip-compressed
  updated: string; // ISO time of the last write
}

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export const ACCESS_HELP =
  "The account needs, in Play Console > Users and permissions, the account permission " +
  '"View app information and download bulk reports (read-only)"; a new permission can take up to a day ' +
  'to reach the bucket. See sync/google-play/README.md.';

export class Client {
  /** API requests made (each attempt counts), for logs and tests. */
  calls = 0;

  constructor(
    readonly bucket: string,
    private readonly authHeaders: AuthHeaders,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly sleep: Sleep = defaultSleep,
  ) {}

  private async request(url: string): Promise<Response> {
    let lastError = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      let headers: Headers | Record<string, string>;
      try {
        headers = await this.authHeaders();
      } catch (err) {
        throw new ApiError(`authentication failed: ${(err as Error).message}`);
      }
      this.calls++;
      let res: Response;
      try {
        res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(120_000) });
      } catch (err) {
        lastError = (err as Error).message; // network error or timeout: retry
        if (attempt < 4) await this.sleep(2 ** attempt * 1000);
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = `HTTP ${res.status}`;
        await res.body?.cancel();
        if (attempt < 4) await this.sleep(2 ** attempt * 1000);
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new AccessDenied(`HTTP ${res.status}: ${await errorDetail(res)}\n${ACCESS_HELP}`);
      }
      if (res.status >= 400) throw new ApiError(`GET ${url} -> HTTP ${res.status}: ${await errorDetail(res)}`);
      return res;
    }
    throw new ApiError(`GET ${url} -> still failing after retries (${lastError})`);
  }

  /** Objects under `prefix` (every level), and with `delimiter` "/" only that level plus its sub-folders. */
  async list(prefix: string, delimiter?: string): Promise<{ objects: BucketObject[]; folders: string[] }> {
    const objects: BucketObject[] = [];
    const folders: string[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ prefix, maxResults: "1000" });
      if (delimiter) params.set("delimiter", delimiter);
      if (pageToken) params.set("pageToken", pageToken);
      const res = await this.request(`${STORAGE_API}/b/${encodeURIComponent(this.bucket)}/o?${params}`);
      const page: any = await res.json();
      for (const o of page.items ?? []) {
        if (o.name.endsWith("/")) continue; // folder placeholder
        objects.push({ name: o.name, generation: String(o.generation), size: Number(o.size ?? 0), md5: o.md5Hash ?? null, encoding: o.contentEncoding ?? null, updated: o.updated });
      }
      folders.push(...(page.prefixes ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return { objects, folders };
  }

  /** An object's content at the listed generation, checked against its MD5 when Google gives one. A gzip-stored
   * object comes decompressed (by Google or by fetch), while its MD5 is that of the compressed bytes: it can't be
   * checked, and HTTPS and gzip's own checksum are what guard its transfer. */
  async download(obj: BucketObject): Promise<Buffer> {
    const url =
      `${STORAGE_API}/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(obj.name)}` +
      `?alt=media&generation=${encodeURIComponent(obj.generation)}`;
    const content = Buffer.from(await (await this.request(url)).arrayBuffer());
    if (obj.md5 && !obj.encoding && createHash("md5").update(content).digest("base64") !== obj.md5) {
      throw new ApiError(`checksum mismatch for ${obj.name}`);
    }
    return content;
  }
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text();
  try {
    return JSON.parse(text).error?.message ?? text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}
