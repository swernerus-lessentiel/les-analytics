// The tables part of the data directory: one CSV per report type and dimension, rebuilt from raw/.
//
//   tables/<type>/<dimension>.csv   e.g. tables/installs/app_version.csv, tables/installs/overview.csv
//                                   (files whose name has no dimension: tables/<type>/all.csv)
//
// Each table joins the monthly files of every app (package) in the data directory, converted from
// Google's UTF-16 to UTF-8. Columns: Google's, as named in the files (the union over all files, in
// first-seen order; a column missing from some files is empty there), then source_file (the object
// name the row comes from). A day is in one monthly file only, so rows are never repeated. Dates are
// written YYYY-MM-DD. Rows are not aggregated: that is left to the analysis.

import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join, relative } from "node:path";
import { type FileInfo, parseFileName, type RawIndex, rawPath } from "./store.js";

export const SOURCE_COLUMNS = ["source_file"];

export interface TableSummary {
  type: string;
  dimension: string;
  file: string; // relative to the data directory
  rows: number;
  columns: string[];
  first_date: string | null;
  last_date: string | null;
  packages: string[];
  files: number;
  first_month: string;
  last_month: string;
}

/** Text of a report file: UTF-16 (little or big endian, with or without a byte order mark) or UTF-8. */
export function decode(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString("utf16le");
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString("utf8");
  if (buf.length >= 2 && buf.length % 2 === 0 && buf[1] === 0 && buf[0] !== 0) return buf.toString("utf16le");
  if (buf.length >= 2 && buf.length % 2 === 0 && buf[0] === 0 && buf[1] !== 0) return Buffer.from(buf).swap16().toString("utf16le");
  return buf.toString("utf8");
}

/** Rows of a delimited text (quotes handled), without empty lines. */
export function parseDelimited(text: string, sep: string): string[][] {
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

/** A report file's header and rows. Google's files are comma-separated; tab is accepted too. */
export function parseReport(buf: Buffer): { header: string[]; rows: string[][] } {
  const text = decode(buf);
  const firstLine = text.slice(0, text.indexOf("\n") === -1 ? undefined : text.indexOf("\n"));
  const rows = parseDelimited(text, firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",");
  const header = (rows.shift() ?? []).map((h) => h.trim());
  return { header, rows };
}

/** A date as YYYY-MM-DD when it can be read as one; otherwise unchanged. */
export function normDate(value: string): string {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const t = Date.parse(`${v} UTC`);
  return Number.isNaN(t) ? v : new Date(t).toISOString().slice(0, 10);
}

export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The stored files that follow the report naming pattern, by table (type/dimension). */
export function tableGroups(index: RawIndex): Map<string, FileInfo[]> {
  const groups = new Map<string, FileInfo[]>();
  for (const name of Object.keys(index.objects).sort()) {
    const info = parseFileName(name);
    if (!info) continue;
    const key = `${info.type}/${info.dimension || "all"}`;
    groups.set(key, [...(groups.get(key) ?? []), info]);
  }
  return groups;
}

/** Rebuilds every table from the raw files in the index. */
export async function buildTables(dataDir: string, index: RawIndex): Promise<TableSummary[]> {
  const out: TableSummary[] = [];
  for (const [key, files] of tableGroups(index)) out.push(await buildTable(dataDir, key, files));
  return out;
}

/** A report file's header line only, as parseReport would read it. */
export function parseHeader(buf: Buffer): string[] {
  // The header is in the first few hundred bytes; read up to the first line break (an even byte count, for UTF-16).
  for (let n = 4096; ; n *= 2) {
    const head = buf.length <= n ? buf : buf.subarray(0, n);
    const text = decode(head);
    const end = text.search(/[\r\n]/);
    if (end !== -1 || head === buf) return parseReport(Buffer.from(text.slice(0, end === -1 ? undefined : end), "utf8")).header;
  }
}

/** Writes one table. Two passes, so that only one raw file is in memory at a time (the device dimension of a
 * long-lived app is over a gigabyte): the headers first, for the columns, then each file's rows. */
async function buildTable(dataDir: string, key: string, files: FileInfo[]): Promise<TableSummary> {
  const ordered = [...files].sort((a, b) => a.month.localeCompare(b.month) || a.pkg.localeCompare(b.pkg));
  const columns: string[] = [];
  const columnIndex = new Map<string, number>(); // lower-case name -> position
  for (const f of ordered) {
    for (const h of parseHeader(await readFile(rawPath(dataDir, f.name)))) {
      if (!columnIndex.has(h.toLowerCase())) {
        columnIndex.set(h.toLowerCase(), columns.length);
        columns.push(h);
      }
    }
  }
  const [type, dimension] = key.split("/") as [string, string];
  const path = join(dataDir, "tables", type, `${dimension}.csv`);
  const summary: TableSummary = {
    type,
    dimension,
    file: relative(dataDir, path),
    rows: 0,
    columns: [...columns, ...SOURCE_COLUMNS],
    first_date: null,
    last_date: null,
    packages: [...new Set(ordered.map((f) => f.pkg))].sort(),
    files: ordered.length,
    first_month: ordered[0]!.month,
    last_month: ordered[ordered.length - 1]!.month,
  };
  const dateCol = columnIndex.get("date");
  await mkdir(join(dataDir, "tables", type), { recursive: true });
  const out = await open(`${path}.part`, "w");
  try {
    await out.write(summary.columns.map(csvField).join(",") + "\n");
    for (const f of ordered) {
      const { header, rows } = parseReport(await readFile(rawPath(dataDir, f.name)));
      const positions = header.map((h) => columnIndex.get(h.toLowerCase())!);
      const lines: string[] = [];
      for (const row of rows) {
        const values = new Array<string>(columns.length).fill("");
        positions.forEach((p, i) => (values[p] = (row[i] ?? "").trim()));
        if (dateCol !== undefined && values[dateCol]) {
          const d = normDate(values[dateCol]!);
          values[dateCol] = d;
          if (summary.first_date === null || d < summary.first_date) summary.first_date = d;
          if (summary.last_date === null || d > summary.last_date) summary.last_date = d;
        }
        lines.push([...values, f.name].map(csvField).join(","));
        summary.rows++;
      }
      if (lines.length) await out.write(lines.join("\n") + "\n");
    }
  } finally {
    await out.close();
  }
  await rename(`${path}.part`, path);
  return summary;
}
