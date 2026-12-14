// The tables part of the data directory: one CSV per report and granularity, rebuilt from raw/.
//
//   tables/<report>/<granularity>.csv   e.g. tables/app-opt-in/daily.csv
//
// Columns: Apple's columns as named in the report (the union over all files, in first-seen order;
// a column missing from older files is empty there), then where each row comes from:
//   source_access_type      ONE_TIME_SNAPSHOT or ONGOING
//   source_request_id       the report request
//   source_processing_date  the processing date of the instance (file) holding the row
//
// Each date is taken from one request only, so overlapping requests are never counted twice:
// the newest snapshot first (the full history up to when it was made), then ongoing requests
// for later dates only. All the rows of a date in that request are kept: within a request each
// instance holds new rows. Rows are not aggregated: that is left to the analysis.

import { gunzipSync } from "node:zlib";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join, relative } from "node:path";
import { type StoredInstance, storedInstances } from "./store.js";

export const SOURCE_COLUMNS = ["source_access_type", "source_request_id", "source_processing_date"];

export interface TableSummary {
  granularity: string;
  file: string; // relative to the data directory
  rows: number;
  columns: string[];
  first_date: string | null;
  last_date: string | null;
  /** false if some file has no Date column: then every row is kept and overlaps may repeat. */
  layered: boolean;
  sources: Record<string, { rows: number; first_date: string | null; last_date: string | null }>;
}

/** Rows of a delimited text (quotes handled), without empty lines. */
export function parseDelimited(text: string, sep: string): string[][] {
  if (!text.includes('"')) {
    return text
      .split(/\r?\n/)
      .filter((line) => line !== "")
      .map((line) => line.split(sep));
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (!(row.length === 1 && row[0] === "")) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (!(row.length === 1 && row[0] === "")) rows.push(row);
  return rows;
}

/** A segment's header and rows. Apple's files are tab-separated; comma is accepted too. */
export function parseSegment(gz: Buffer): { header: string[]; rows: string[][] } {
  const text = gunzipSync(gz).toString("utf8").replace(/^﻿/, "");
  const firstLine = text.slice(0, text.indexOf("\n") === -1 ? undefined : text.indexOf("\n"));
  const rows = parseDelimited(text, firstLine.includes("\t") ? "\t" : ",");
  const header = (rows.shift() ?? []).map((h) => h.trim());
  return { header, rows };
}

/** A date as YYYY-MM-DD when it can be read as one; otherwise unchanged. */
export function normDate(value: string): string {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const t = Date.parse(v);
  return Number.isNaN(t) ? v : new Date(t).toISOString().slice(0, 10);
}

export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export interface RequestDates {
  id: string;
  access: string;
  lastProcessing: string;
  dates: Set<string>;
}

/** For each request, the date after which its rows are used (null: all of them). See the top. */
export function layerRequests(reqs: RequestDates[]): Map<string, string | null> {
  const snapshots = reqs
    .filter((r) => r.access === "ONE_TIME_SNAPSHOT")
    .sort((a, b) => b.lastProcessing.localeCompare(a.lastProcessing));
  const others = reqs
    .filter((r) => r.access !== "ONE_TIME_SNAPSHOT")
    .sort((a, b) => a.lastProcessing.localeCompare(b.lastProcessing));
  const after = new Map<string, string | null>();
  let covered = null as string | null;
  for (const r of [...snapshots, ...others]) {
    after.set(r.id, covered);
    const threshold: string | null = covered;
    const kept: string[] = [...r.dates].filter((d) => threshold === null || d > threshold);
    if (kept.length) {
      const max: string = kept.reduce((a: string, b: string) => (b > a ? b : a));
      covered = covered === null || max > covered ? max : covered;
    }
  }
  return after;
}

async function* readInstance(inst: StoredInstance) {
  for (const seg of inst.meta.segments) yield parseSegment(await readFile(join(inst.dir, seg.file)));
}

const dateIndex = (header: string[]) => header.findIndex((h) => h.toLowerCase() === "date");

/** Rebuilds every table of a report from its raw files. */
export async function buildTables(dataDir: string, slug: string): Promise<TableSummary[]> {
  const byGranularity = new Map<string, StoredInstance[]>();
  for (const inst of await storedInstances(dataDir, slug)) {
    const list = byGranularity.get(inst.meta.granularity) ?? [];
    list.push(inst);
    byGranularity.set(inst.meta.granularity, list);
  }
  const summaries: TableSummary[] = [];
  for (const [granularity, instances] of [...byGranularity].sort()) {
    summaries.push(await buildTable(dataDir, slug, granularity, instances));
  }
  return summaries;
}

async function buildTable(dataDir: string, slug: string, granularity: string, instances: StoredInstance[]) {
  // Pass 1: columns, and the dates each request covers.
  const columns: string[] = [];
  const columnIndex = new Map<string, number>(); // lower-case name -> position
  const requests = new Map<string, RequestDates>();
  const minDate = new Map<StoredInstance, string>();
  let layered = true;
  for (const inst of instances) {
    const req = requests.get(inst.meta.request_id) ?? {
      id: inst.meta.request_id,
      access: inst.meta.access_type,
      lastProcessing: "",
      dates: new Set<string>(),
    };
    requests.set(req.id, req);
    if (inst.meta.processing_date > req.lastProcessing) req.lastProcessing = inst.meta.processing_date;
    for await (const { header, rows } of readInstance(inst)) {
      for (const h of header) {
        if (!columnIndex.has(h.toLowerCase())) {
          columnIndex.set(h.toLowerCase(), columns.length);
          columns.push(h);
        }
      }
      const di = dateIndex(header);
      if (di === -1) {
        if (rows.length) layered = false;
        continue;
      }
      for (const row of rows) {
        const d = normDate(row[di] ?? "");
        req.dates.add(d);
        const m = minDate.get(inst);
        if (m === undefined || d < m) minDate.set(inst, d);
      }
    }
  }
  const after = layered ? layerRequests([...requests.values()]) : new Map<string, string | null>();

  // Pass 2: write the rows kept, roughly in date order (one date per daily file).
  const dir = join(dataDir, "tables", slug);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${granularity.toLowerCase()}.csv`);
  const out = await open(`${path}.part`, "w");
  const dateCol = columnIndex.get("date");
  const summary: TableSummary = {
    granularity,
    file: relative(dataDir, path),
    rows: 0,
    columns: [...columns, ...SOURCE_COLUMNS],
    first_date: null,
    last_date: null,
    layered,
    sources: {},
  };
  try {
    await out.write(summary.columns.map(csvField).join(",") + "\n");
    const ordered = [...instances].sort(
      (a, b) =>
        (minDate.get(a) ?? "").localeCompare(minDate.get(b) ?? "") ||
        a.meta.processing_date.localeCompare(b.meta.processing_date) ||
        a.meta.request_id.localeCompare(b.meta.request_id),
    );
    for (const inst of ordered) {
      const threshold = after.get(inst.meta.request_id) ?? null;
      const source = [inst.meta.access_type, inst.meta.request_id, inst.meta.processing_date];
      const lines: string[] = [];
      for await (const { header, rows } of readInstance(inst)) {
        const positions = header.map((h) => columnIndex.get(h.toLowerCase())!);
        const di = dateIndex(header);
        for (const row of rows) {
          const values = new Array<string>(columns.length).fill("");
          positions.forEach((p, i) => (values[p] = row[i] ?? ""));
          if (dateCol !== undefined && di !== -1) {
            const d = normDate(row[di] ?? "");
            if (layered && threshold !== null && !(d > threshold)) continue;
            values[dateCol] = d;
            if (summary.first_date === null || d < summary.first_date) summary.first_date = d;
            if (summary.last_date === null || d > summary.last_date) summary.last_date = d;
            const s = (summary.sources[inst.meta.access_type] ??= { rows: 0, first_date: null, last_date: null });
            s.rows++;
            if (s.first_date === null || d < s.first_date) s.first_date = d;
            if (s.last_date === null || d > s.last_date) s.last_date = d;
          }
          lines.push([...values, ...source].map(csvField).join(","));
          summary.rows++;
        }
      }
      if (lines.length) await out.write(lines.join("\n") + "\n");
    }
  } finally {
    await out.close();
  }
  await rename(`${path}.part`, path);
  return summary;
}
