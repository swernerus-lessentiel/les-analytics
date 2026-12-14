// manifest.json at the top of the data directory: what it holds, for readers (analysis scripts).
// sync_log.jsonl next to it: one line per sync run.

import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import { FORMAT_VERSION, settingsOf, signatureOf } from "./store.js";
import type { TableSummary } from "./tables.js";

const LAYOUT = {
  raw:
    "raw/<period type>/<first day>_<last day>_<fetched at>.json: each trendStats request and the API's answer, " +
    "as returned; never modified",
  tables:
    "tables/<period type>.csv: one row per node and period (period = first day), one column per metric " +
    "(# in metric ids becomes _), from the newest raw file with the current settings",
  meta: "meta/: the last marketInfo, periods and trees answers",
  sync_log: "sync_log.jsonl: one line per sync run",
};

export async function writeManifest(dataDir: string, config: Config, tables: TableSummary[]): Promise<void> {
  const manifest = {
    format_version: FORMAT_VERSION,
    updated_at: new Date().toISOString(),
    source: "Gemius E API (https://e-api.gemius.com), trendStats",
    settings: settingsOf(config),
    signature: signatureOf(config),
    nodes: config.nodes,
    node_types: config.nodeTypes,
    layout: LAYOUT,
    tables: Object.fromEntries(tables.map((t) => [t.period_type, t])),
  };
  await mkdir(dataDir, { recursive: true });
  const path = join(dataDir, "manifest.json");
  await writeFile(`${path}.part`, JSON.stringify(manifest, null, 2) + "\n");
  await rename(`${path}.part`, path);
}

export async function appendSyncLog(dataDir: string, entry: object): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await appendFile(join(dataDir, "sync_log.jsonl"), JSON.stringify(entry) + "\n");
}
