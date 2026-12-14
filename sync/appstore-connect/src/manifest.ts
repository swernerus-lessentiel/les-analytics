// manifest.json at the top of the data directory: what it holds, for readers (analytics.sources.asc in Python).
// sync_log.jsonl next to it: one line per sync run.

import { existsSync } from "node:fs";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FORMAT_VERSION, storedInstances, storedReports } from "./store.js";
import type { TableSummary } from "./tables.js";

export interface ReportEntry {
  name: string; // as the API lists it
  category: string | null;
  instances: number;
  latest_processing_date: string | null;
  requests: Record<string, { access_type: string; instances: number; first_processing_date: string; last_processing_date: string }>;
  tables: Record<string, TableSummary>; // by granularity, lower case
}

export interface Manifest {
  format_version: number;
  updated_at: string;
  app_id: string | null;
  layout: Record<string, string>;
  reports: Record<string, ReportEntry>; // by folder name (slug)
}

const LAYOUT = {
  raw:
    "raw/<report>/<access type>/<request id>/<granularity>/<processing date>_<instance id>_<n>.gz: the files " +
    "as Apple delivered them (gzipped, tab-separated); <processing date>_<instance id>.json describes each " +
    "instance and is written last (an instance without it is incomplete)",
  tables:
    "tables/<report>/<granularity>.csv: Apple's columns plus source_access_type, source_request_id, " +
    "source_processing_date; each date from one request only (newest snapshot, then ongoing for later dates)",
  sync_log: "sync_log.jsonl: one line per sync run",
};

export async function readManifest(dataDir: string): Promise<Manifest | undefined> {
  const path = join(dataDir, "manifest.json");
  return existsSync(path) ? (JSON.parse(await readFile(path, "utf8")) as Manifest) : undefined;
}

/** Rewrites manifest.json from the raw files; tables not rebuilt this time are kept from the previous one. */
export async function writeManifest(
  dataDir: string,
  appId: string | undefined,
  rebuilt: Map<string, TableSummary[]>,
): Promise<Manifest> {
  const previous = await readManifest(dataDir);
  const reports: Record<string, ReportEntry> = {};
  for (const slug of await storedReports(dataDir)) {
    const instances = await storedInstances(dataDir, slug);
    if (!instances.length) continue;
    const first = instances[0]!.meta;
    const entry: ReportEntry = {
      name: first.report_name,
      category: first.category,
      instances: instances.length,
      latest_processing_date: null,
      requests: {},
      tables: {},
    };
    for (const { meta } of instances) {
      if (!entry.latest_processing_date || meta.processing_date > entry.latest_processing_date) {
        entry.latest_processing_date = meta.processing_date;
      }
      const r = (entry.requests[meta.request_id] ??= {
        access_type: meta.access_type,
        instances: 0,
        first_processing_date: meta.processing_date,
        last_processing_date: meta.processing_date,
      });
      r.instances++;
      if (meta.processing_date < r.first_processing_date) r.first_processing_date = meta.processing_date;
      if (meta.processing_date > r.last_processing_date) r.last_processing_date = meta.processing_date;
    }
    const tables = rebuilt.get(slug);
    if (tables) for (const t of tables) entry.tables[t.granularity.toLowerCase()] = t;
    else entry.tables = previous?.reports[slug]?.tables ?? {};
    reports[slug] = entry;
  }
  const manifest: Manifest = {
    format_version: FORMAT_VERSION,
    updated_at: new Date().toISOString(),
    app_id: appId ?? previous?.app_id ?? null,
    layout: LAYOUT,
    reports,
  };
  const path = join(dataDir, "manifest.json");
  await writeFile(`${path}.part`, JSON.stringify(manifest, null, 2) + "\n");
  await rename(`${path}.part`, path);
  return manifest;
}

export async function appendSyncLog(dataDir: string, entry: object): Promise<void> {
  await appendFile(join(dataDir, "sync_log.jsonl"), JSON.stringify(entry) + "\n");
}
