// tables/<period type>.csv: one row per node and period, built from raw/ (never from the API).
//
// Columns: period (first day), last_day, node_id, node_name, one column per metric (`#` in the
// API's metric id becomes `_`: unique_browsers#avg_daily -> unique_browsers_avg_daily), then
// platforms (those requested, `+`-separated), fetched_at and source_file.
// For each node and period the newest raw file that requested it wins. Files fetched with other
// settings (see store.ts, signature) are ignored. The API's summary rows (no nodeId: all requested
// nodes together) are left out, since they depend on which nodes were in the request.

import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PERIOD_TYPES, type PeriodType } from "./config.js";
import { periodDay } from "./market.js";
import { storedFiles } from "./store.js";

export interface TableSummary {
  period_type: PeriodType;
  file: string; // relative to the data directory
  rows: number;
  nodes: number;
  first_period: string | null;
  last_period: string | null;
  columns: string[];
}

export const metricColumn = (metric: string) => metric.replaceAll("#", "_");

interface Row {
  period: string;
  last_day: string;
  node_id: string;
  node_name: string;
  values: Record<string, unknown>;
  platforms: string;
  fetched_at: string;
  source_file: string;
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export async function buildTable(dataDir: string, type: PeriodType, signature: string): Promise<TableSummary | undefined> {
  const files = (await storedFiles(dataDir, type)).filter((f) => f.data.signature === signature);
  const rel = join("tables", `${type}.csv`);
  if (!files.length) {
    await rm(join(dataDir, rel), { force: true });
    return undefined;
  }
  const rows = new Map<string, Row>();
  const metricOrder: string[] = [];
  for (const { path, data } of files) {
    const byDay = new Map(data.periods.map((p) => [p.firstDay, p]));
    const requested = new Set(data.nodes);
    for (const m of data.metrics) if (!metricOrder.includes(m)) metricOrder.push(m);
    for (const r of data.response?.trendStats ?? []) {
      if (r.nodeId === undefined || r.nodeId === null) continue; // summary row
      const node = String(r.nodeId);
      if (!requested.has(node)) continue;
      const day = periodDay(String(r.period ?? ""));
      const p = day ? byDay.get(day) : undefined;
      const period = p?.firstDay ?? day ?? String(r.period ?? "");
      for (const m of Object.keys(r.values ?? {})) if (!metricOrder.includes(m)) metricOrder.push(m);
      rows.set(`${period}|${node}`, {
        period,
        last_day: p?.lastDay ?? "",
        node_id: node,
        node_name: r.nodeName ?? "",
        values: r.values ?? {},
        platforms: data.platforms.join("+"),
        fetched_at: data.fetched_at,
        source_file: path,
      });
    }
  }
  const sorted = [...rows.values()].sort(
    (a, b) => a.period.localeCompare(b.period) || Number(a.node_id) - Number(b.node_id) || a.node_id.localeCompare(b.node_id),
  );
  const columns = ["period", "last_day", "node_id", "node_name", ...metricOrder.map(metricColumn), "platforms", "fetched_at", "source_file"];
  const lines = [columns.join(",")];
  for (const r of sorted) {
    lines.push(
      [r.period, r.last_day, r.node_id, r.node_name, ...metricOrder.map((m) => r.values[m]), r.platforms, r.fetched_at, r.source_file]
        .map(csvCell)
        .join(","),
    );
  }
  const path = join(dataDir, rel);
  await mkdir(join(dataDir, "tables"), { recursive: true });
  await writeFile(`${path}.part`, lines.join("\n") + "\n");
  await rename(`${path}.part`, path);
  return {
    period_type: type,
    file: rel,
    rows: sorted.length,
    nodes: new Set(sorted.map((r) => r.node_id)).size,
    first_period: sorted[0]?.period ?? null,
    last_period: sorted.at(-1)?.period ?? null,
    columns,
  };
}

export async function buildTables(dataDir: string, signature: string): Promise<TableSummary[]> {
  const out: TableSummary[] = [];
  for (const type of PERIOD_TYPES) {
    const t = await buildTable(dataDir, type, signature);
    if (t) out.push(t);
  }
  return out;
}
