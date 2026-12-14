// A simulated App Store Connect API (the subset asc-sync uses), as a fetch function.

import { createHash, generateKeyPairSync } from "node:crypto";
import { gzipSync } from "node:zlib";
import { API, Client } from "../src/client.js";
import type { Credentials } from "../src/config.js";
import { reportSlug } from "../src/requests.js";

export function testCredentials(issuerId: string | null = "issuer-uuid"): Credentials {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { keyId: "TESTKEY", issuerId: issuerId ?? undefined, privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}

export interface SimRequest {
  id: string;
  access: "ONE_TIME_SNAPSHOT" | "ONGOING";
  stopped?: boolean;
  /** Data dates delivered, one daily instance each. */
  days: string[];
  /** Processing date = data date + this many days. */
  delay?: number;
}

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export class SimApi {
  requests: SimRequest[] = [];
  reports: { name: string; category: string }[] = [
    { name: "App Opt In", category: "APP_USAGE" },
    { name: "App Downloads Standard", category: "COMMERCE" },
    { name: "App Downloads Detailed", category: "COMMERCE" },
    { name: "App Sessions Standard", category: "APP_USAGE" },
  ];
  /** TSV content of a report for one data date (header included). */
  content: (report: string, date: string, requestId: string) => string = (report, date) =>
    `Date\tApp Name\tReport\tCounts\n${date}\tX\t${report}\t10\n`;
  /** Instances whose content is split into two segments (by index). */
  splitEvery = 0;
  /** API requests allowed before HTTP 429 (Infinity: no limit). */
  limit = Infinity;
  calls = 0;
  failReport?: string;
  corruptInstance?: string;
  posts: string[] = [];
  pageSize = 50;
  private blobs = new Map<string, Buffer>();
  private nextId = 1;

  client(creds = testCredentials()): Client {
    return new Client(creds, this.fetch, async () => {});
  }

  private json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }

  private page(items: unknown[], url: URL): Response {
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = start + this.pageSize;
    const next = end < items.length ? `${url.origin}${url.pathname}?cursor=${end}` : undefined;
    return this.json(200, { data: items.slice(start, end), links: next ? { next } : {} });
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "sim.example") {
      const blob = this.blobs.get(url.pathname);
      return blob ? new Response(new Uint8Array(blob)) : new Response("gone", { status: 404 });
    }
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return this.json(401, { errors: [{ code: "NOT_AUTHORIZED" }] });
    this.calls++;
    if (this.calls > this.limit) {
      return this.json(429, { errors: [{ code: "RATE_LIMIT_EXCEEDED" }] }, { "x-rate-limit": "user-hour-lim:3600;user-hour-rem:0;" });
    }
    const path = url.pathname.replace(new URL(API).pathname, "");
    const method = init?.method ?? "GET";
    let m: RegExpMatchArray | null;
    if (method === "POST" && path === "/analyticsReportRequests") {
      const access = JSON.parse(String(init?.body)).data.attributes.accessType;
      this.posts.push(access);
      if (this.requests.some((r) => r.access === access && !r.stopped)) {
        return this.json(409, { errors: [{ code: "ENTITY_ERROR", detail: "already exists" }] });
      }
      const req: SimRequest = { id: `req${this.nextId++}`, access, days: [] };
      this.requests.push(req);
      return this.json(201, { data: { id: req.id, type: "analyticsReportRequests", attributes: { accessType: access } } });
    }
    if ((m = path.match(/^\/apps\/(\w+)\/analyticsReportRequests$/))) {
      return this.page(
        this.requests.map((r) => ({ id: r.id, attributes: { accessType: r.access, stoppedDueToInactivity: Boolean(r.stopped) } })),
        url,
      );
    }
    if ((m = path.match(/^\/analyticsReportRequests\/([^/]+)\/reports$/))) {
      const rid = m[1]!;
      return this.page(this.reports.map((r) => ({ id: `${rid}~${reportSlug(r.name)}`, attributes: r })), url);
    }
    if ((m = path.match(/^\/analyticsReports\/([^/]+)\/instances$/))) {
      const [rid, slug] = m[1]!.split("~") as [string, string];
      if (this.failReport && slug === reportSlug(this.failReport)) {
        return this.json(500, { errors: [{ code: "UNEXPECTED_ERROR" }] });
      }
      const req = this.requests.find((r) => r.id === rid)!;
      if (url.searchParams.get("filter[granularity]") !== "DAILY" && !url.searchParams.get("cursor")) return this.page([], url);
      return this.page(
        req.days.map((d) => ({ id: `${rid}~${slug}~${d}`, attributes: { granularity: "DAILY", processingDate: addDays(d, req.delay ?? 0) } })),
        url,
      );
    }
    if ((m = path.match(/^\/analyticsReportInstances\/([^/]+)\/segments$/))) {
      const iid = m[1]!;
      const [rid, slug, date] = iid.split("~") as [string, string, string];
      const name = this.reports.find((r) => reportSlug(r.name) === slug)!.name;
      const text = this.content(name, date, rid);
      const index = this.requests.find((r) => r.id === rid)!.days.indexOf(date);
      let parts = [text];
      if (this.splitEvery && index % this.splitEvery === 0) {
        const lines = text.trimEnd().split("\n");
        const half = Math.ceil(lines.length / 2);
        parts = [lines.slice(0, half).join("\n") + "\n", [lines[0], ...lines.slice(half)].join("\n") + "\n"];
      }
      const segs = parts.map((part, n) => {
        const gz = gzipSync(part);
        const blobPath = `/${iid}/${n}.gz`;
        this.blobs.set(blobPath, gz);
        const checksum = createHash("md5").update(gz).digest("hex");
        return {
          id: `${iid}-s${n}`,
          attributes: { url: `https://sim.example${blobPath}`, checksum: iid === this.corruptInstance ? "0".repeat(32) : checksum },
        };
      });
      return this.page(segs, url);
    }
    return this.json(404, { errors: [{ code: "NOT_FOUND", detail: path }] });
  };
}
