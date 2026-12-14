// A simulated Gemius E API (the subset gemius-sync uses), as a fetch function.

import { Client } from "../src/client.js";
import { addDays } from "../src/market.js";

export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

const compact = (d: string) => d.replaceAll("-", "");

/** A deterministic value per node, period and metric. */
export function simValue(node: string, period: string, metric: string): number {
  let h = 7;
  for (const c of `${node}|${period}|${metric}`) h = (h * 31 + c.charCodeAt(0)) % 100_000;
  return h;
}

export class SimApi {
  /** Last published day; weeks and months are published once complete. */
  lastDay = "2026-03-10";
  firstDay = "2025-12-01";
  platforms = ["pc", "mobile"];
  metrics = [
    { id: "unique_browsers", modifiers: ["normal", "avg_daily"] },
    { id: "unique_apps", modifiers: ["normal", "avg_daily"] },
    { id: "views", modifiers: ["normal"] },
    { id: "ru_share", modifiers: ["normal"] },
  ];
  nodes: Record<string, string> = { "100": "Site A", "200": "App B", "300": "Site C" };
  /** Nodes with no data (absent from answers). */
  silent = new Set<string>();
  /** Requests allowed before HTTP 429 (Infinity: no limit). */
  limit = Infinity;
  /** HTTP 400 for trendStats requests asking this metric. */
  rejectMetric?: string;
  calls = 0;
  trendRequests: any[] = [];

  client(): Client {
    return new Client("test-key", { fetch: this.fetch, sleep: async () => {} });
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  periods() {
    const out: any[] = [];
    for (const d of dateRange(this.firstDay, addDays(this.lastDay, 1))) {
      out.push({ id: `day_${compact(d)}`, periodType: "day", firstDay: d, lastDay: d, published: d <= this.lastDay, availablePlatforms: this.platforms });
      if (new Date(d).getUTCDay() === 1) {
        const last = addDays(d, 6);
        out.push({ id: `week_${compact(d)}`, periodType: "week", firstDay: d, lastDay: last, published: last <= this.lastDay, availablePlatforms: this.platforms });
      }
      if (d.endsWith("-01")) {
        const dt = new Date(d);
        const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        out.push({ id: `month_${compact(d)}`, periodType: "month", firstDay: d, lastDay: last, published: last <= this.lastDay, availablePlatforms: this.platforms });
      }
    }
    return { count: out.length, results: out };
  }

  fetch: typeof fetch = async (input, init) => {
    this.calls++;
    if (this.calls > this.limit) return this.json(429, { message: "Too many requests" });
    const url = new URL(String(input));
    if ((init?.headers as Record<string, string>)?.Authorization !== "Bearer test-key") return this.json(401, { message: "Unauthorized" });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const m = /^\/api\/(?:([a-z]+)\/)?(\w+)$/.exec(url.pathname);
    if (!m) return this.json(404, { message: "Not found" });
    const [, market, endpoint] = m;
    if (endpoint === "markets") return this.json(200, [{ iso: "LU", name: "Luxembourg" }]);
    if (market !== "lu") return this.json(404, { message: "Unknown market" });
    switch (endpoint) {
      case "marketInfo":
        return this.json(200, {
          metrics: { values: this.metrics.map((x) => ({ id: x.id, label: x.id, accessible: true, availableModifiers: x.modifiers })) },
          platforms: this.platforms.map((id) => ({ id, accessible: true })),
          statsEndpoints: { trendStats: { accessible: true, metrics: this.metrics, platforms: this.platforms, nodeTypes: ["domain", "application"], filterTypes: ["geoTypes"] } },
        });
      case "periods":
        return this.json(200, this.periods());
      case "trees":
        return this.json(200, {
          mediaTree: { id: 1, name: "Media", nodes: [{ id: 1, name: "Group", nodeTypeId: "group" }, ...Object.entries(this.nodes).map(([id, name]) => ({ id: Number(id), parentId: 1, name, nodeTypeId: "domain" }))] },
          aggregateTrees: [],
          customTrees: [],
        });
      case "trendStats":
        return this.trend(body);
    }
    return this.json(404, { message: "Not found" });
  };

  private trend(body: any): Response {
    this.trendRequests.push(body);
    for (const f of ["firstDay", "lastDay", "periodType", "metrics", "platforms"]) {
      if (!body?.[f]) return this.json(400, { message: `${f} is required` });
    }
    if (this.rejectMetric && body.metrics.includes(this.rejectMetric)) return this.json(400, { message: `Metric ${this.rejectMetric} not allowed` });
    const periods = this.periods().results.filter(
      (p: any) => p.periodType === body.periodType && p.firstDay >= body.firstDay && p.lastDay <= body.lastDay && p.published,
    );
    const rows: any[] = [];
    for (const p of periods) {
      rows.push({ nodeName: "All selected media channels", period: p.firstDay, values: Object.fromEntries(body.metrics.map((x: string) => [x, 1])) });
      for (const n of body.publishers ?? []) {
        if (this.silent.has(n)) continue;
        rows.push({
          nodeId: n,
          nodeName: this.nodes[n] ?? `Node ${n}`,
          period: p.firstDay,
          values: Object.fromEntries(body.metrics.map((x: string) => [x, simValue(n, p.firstDay, x)])),
        });
      }
    }
    return this.json(200, { trendStats: rows });
  }
}
