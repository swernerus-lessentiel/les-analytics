// The raw part of the data directory: every trendStats answer, as the API returned it, with the
// request that produced it.
//
//   raw/<period type>/<first day>_<last day>_<fetched at>.json
//
// Files are never modified. A period fetched again (--force, a new node, a new metric) gets a new
// file; the tables take, for each node and period, the newest file that requested it.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config, PeriodType } from "./config.js";

export const FORMAT_VERSION = 1;

export interface RawFile {
  format_version: number;
  fetched_at: string;
  market: string;
  /** Identifies the query settings (market, platforms, filters): data fetched with other settings
   * is kept in raw/ but not used for coverage nor tables. */
  signature: string;
  settings: { market: string; platforms: "all" | string[]; filters: Record<string, unknown> };
  period_type: PeriodType;
  periods: { id: string; firstDay: string; lastDay: string }[];
  nodes: string[];
  metrics: string[];
  platforms: string[]; // sent in the request
  request: Record<string, unknown>;
  response: any;
}

export interface StoredFile {
  path: string; // relative to the data directory
  data: RawFile;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical((value as any)[k])]));
  }
  return value;
}

export function settingsOf(config: Config): RawFile["settings"] {
  return {
    market: config.market,
    platforms: config.platforms === "all" ? "all" : [...config.platforms].sort(),
    filters: config.filters,
  };
}

export function signatureOf(config: Config): string {
  return createHash("sha256").update(JSON.stringify(canonical(settingsOf(config)))).digest("hex").slice(0, 12);
}

const stamp = (iso: string) => iso.replace(/[-:]/g, "");

export async function saveRaw(dataDir: string, data: RawFile): Promise<string> {
  const first = data.periods[0]!.firstDay;
  const last = data.periods.at(-1)!.lastDay;
  const base = `${first}_${last}_${stamp(data.fetched_at)}`;
  let rel = join("raw", data.period_type, `${base}.json`);
  for (let n = 1; existsSync(join(dataDir, rel)); n++) rel = join("raw", data.period_type, `${base}-${n}.json`); // never overwrite
  const path = join(dataDir, rel);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(`${path}.part`, JSON.stringify(data, null, 1) + "\n");
  await rename(`${path}.part`, path); // only complete files get the final name
  return rel;
}

/** Every raw file stored, oldest fetch first. */
export async function storedFiles(dataDir: string, periodType?: PeriodType): Promise<StoredFile[]> {
  const root = join(dataDir, "raw");
  if (!existsSync(root)) return [];
  const out: StoredFile[] = [];
  for (const type of periodType ? [periodType] : await readdir(root)) {
    const dir = join(root, type);
    if (!existsSync(dir)) continue;
    for (const name of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
      const data = JSON.parse(await readFile(join(dir, name), "utf8")) as RawFile;
      out.push({ path: join("raw", type, name), data });
    }
  }
  // Same fetch time: x.json, then x-1.json, x-2.json ... (in the order they were written).
  return out.sort(
    (a, b) => a.data.fetched_at.localeCompare(b.data.fetched_at) || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
}

/** Which (node, period) pairs are already stored with the current settings and all the wanted metrics. */
export class Coverage {
  private readonly done = new Set<string>();

  constructor(files: StoredFile[], signature: string, wanted: Record<PeriodType, string[]>) {
    for (const { data } of files) {
      if (data.signature !== signature) continue;
      const metrics = new Set(data.metrics);
      if (!(wanted[data.period_type] ?? []).every((m) => metrics.has(m))) continue;
      for (const p of data.periods) for (const n of data.nodes) this.done.add(`${p.id}|${n}`);
    }
  }

  has(periodId: string, node: string): boolean {
    return this.done.has(`${periodId}|${node}`);
  }
}
