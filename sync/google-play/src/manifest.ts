// manifest.json at the top of the data directory: what it holds, for readers (analytics.sources.google_play
// in Python). sync_log.jsonl next to it: one line per sync run.

import { existsSync } from "node:fs";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FORMAT_VERSION, parseFileName, type RawIndex } from "./store.js";
import type { TableSummary } from "./tables.js";

export interface Manifest {
  format_version: number;
  updated_at: string;
  bucket: string;
  layout: Record<string, string>;
  /** Stored files per bucket folder: how many, which apps, months, dimensions. */
  reports: Record<string, { files: number; packages: string[]; first_month: string | null; last_month: string | null; dimensions: string[]; other_files: number }>;
  /** Tables by type, then dimension. */
  tables: Record<string, Record<string, TableSummary>>;
}

const LAYOUT = {
  raw:
    "raw/<object name>: the bucket's files as Google wrote them (UTF-16 CSV), the latest generation of each; " +
    "raw/index.json: per file, the generation stored, size, MD5 and when it was written and downloaded",
  tables:
    "tables/<type>/<dimension>.csv: every month and app of a report type and dimension, in UTF-8, with " +
    "Google's columns (dates as YYYY-MM-DD) plus source_file",
  sync_log: "sync_log.jsonl: one line per sync run",
};

export async function readManifest(dataDir: string): Promise<Manifest | undefined> {
  const path = join(dataDir, "manifest.json");
  return existsSync(path) ? (JSON.parse(await readFile(path, "utf8")) as Manifest) : undefined;
}

export async function writeManifest(dataDir: string, index: RawIndex, tables: TableSummary[]): Promise<Manifest> {
  const reports: Manifest["reports"] = {};
  for (const name of Object.keys(index.objects).sort()) {
    const info = parseFileName(name);
    const folder = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
    const r = (reports[folder] ??= { files: 0, packages: [], first_month: null, last_month: null, dimensions: [], other_files: 0 });
    r.files++;
    if (!info) {
      r.other_files++;
      continue;
    }
    if (!r.packages.includes(info.pkg)) r.packages.push(info.pkg);
    const dim = info.dimension || "all";
    if (!r.dimensions.includes(dim)) r.dimensions.push(dim);
    if (r.first_month === null || info.month < r.first_month) r.first_month = info.month;
    if (r.last_month === null || info.month > r.last_month) r.last_month = info.month;
  }
  for (const r of Object.values(reports)) {
    r.packages.sort();
    r.dimensions.sort();
  }
  const byType: Manifest["tables"] = {};
  for (const t of tables) (byType[t.type] ??= {})[t.dimension] = t;
  const manifest: Manifest = {
    format_version: FORMAT_VERSION,
    updated_at: new Date().toISOString(),
    bucket: index.bucket,
    layout: LAYOUT,
    reports,
    tables: byType,
  };
  const path = join(dataDir, "manifest.json");
  await writeFile(`${path}.part`, JSON.stringify(manifest, null, 2) + "\n");
  await rename(`${path}.part`, path);
  return manifest;
}

export async function appendSyncLog(dataDir: string, entry: object): Promise<void> {
  await appendFile(join(dataDir, "sync_log.jsonl"), JSON.stringify(entry) + "\n");
}
