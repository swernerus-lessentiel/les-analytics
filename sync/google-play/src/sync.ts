// Keeps the data directory up to date: lists the configured folders of the bucket, downloads every file
// that is new or was rewritten since the last run, then rebuilds the tables and the manifest. The same run
// does the first download and the daily updates: a file is downloaded again only when Google rewrote it
// (the current month's files, every day).

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { AccessDenied, type BucketObject, type Client } from "./client.js";
import { appendSyncLog, writeManifest } from "./manifest.js";
import { needsDownload, parseFileName, readIndex, store } from "./store.js";
import { buildTables } from "./tables.js";

export type SyncStatus = "ok" | "error" | "access_denied";

export interface SyncOptions {
  client: Client;
  dataDir: string;
  reports: string[]; // bucket folders, e.g. stats/installs
  packages: string[]; // empty: every app
  log?: (line: string) => void;
}

export interface SyncResult {
  status: SyncStatus;
  errors: string[];
  reports: Record<string, { in_bucket: number; downloaded: number; stored: number; latest_month: string | null }>;
}

/** Whether an object belongs to the configured apps (files whose name can't be read are kept). */
export function wanted(obj: BucketObject, packages: string[]): boolean {
  if (!packages.length) return true;
  const info = parseFileName(obj.name);
  return !info || packages.includes(info.pkg);
}

export async function runSync(o: SyncOptions): Promise<SyncResult> {
  const log = o.log ?? console.log;
  const started = new Date();
  const errors: string[] = [];
  let status: SyncStatus = "ok";
  const fail = (message: string) => {
    errors.push(message);
    log(`  Error: ${message}`);
    if (status === "ok") status = "error";
  };
  await mkdir(o.dataDir, { recursive: true });
  const index = await readIndex(o.dataDir, o.client.bucket);
  const result: SyncResult["reports"] = {};
  let downloaded = 0;

  for (const report of o.reports) {
    const r = (result[report] = { in_bucket: 0, downloaded: 0, stored: 0, latest_month: null as string | null });
    log(`${report}:`);
    try {
      const { objects } = await o.client.list(`${report}/`);
      const mine = objects.filter((obj) => wanted(obj, o.packages));
      r.in_bucket = mine.length;
      if (!objects.length) log(`  no files in gs://${o.client.bucket}/${report}/ (\`npm run play -- status\` lists the folders)`);
      for (const obj of mine) {
        if (!needsDownload(index, o.dataDir, obj)) continue;
        try {
          await store(o.client, o.dataDir, index, obj);
          r.downloaded++;
          downloaded++;
        } catch (err) {
          if (err instanceof AccessDenied) throw err;
          fail(`${obj.name}: ${(err as Error).message}`);
        }
      }
      log(`  ${r.in_bucket} file(s) in the bucket, ${r.downloaded} new or rewritten`);
    } catch (err) {
      if (err instanceof AccessDenied) {
        errors.push(err.message);
        log(`  Access denied: ${err.message}`);
        status = "access_denied";
        break;
      }
      fail(`${report}: ${(err as Error).message}`);
    }
  }

  // Tables: rebuilt when something changed, or when there are none yet.
  const names = Object.keys(index.objects);
  let tableCount = 0;
  if (names.length && (downloaded > 0 || !existsSync(join(o.dataDir, "tables")) || !existsSync(join(o.dataDir, "manifest.json")))) {
    try {
      const tables = await buildTables(o.dataDir, index);
      tableCount = tables.length;
      await writeManifest(o.dataDir, index, tables);
    } catch (err) {
      fail(`building the tables failed: ${(err as Error).message}`);
    }
  }

  for (const report of Object.keys(result)) {
    const stored = names.filter((n) => n.startsWith(`${report}/`));
    const months = stored.map((n) => parseFileName(n)?.month).filter((m): m is string => Boolean(m));
    result[report]!.stored = stored.length;
    result[report]!.latest_month = months.length ? months.reduce((a, b) => (b > a ? b : a)) : null;
  }
  log("\nStored:");
  for (const [report, r] of Object.entries(result)) {
    log(`  ${report.padEnd(28)} +${String(r.downloaded).padEnd(5)} ${String(r.stored).padStart(6)} file(s), latest month ${r.latest_month ?? "-"}`);
  }
  if (tableCount) log(`Tables rebuilt: ${tableCount}`);
  log(`Status: ${status} (${o.client.calls} API requests)`);
  await appendSyncLog(o.dataDir, {
    run_at: started.toISOString(),
    seconds: Math.round((Date.now() - started.getTime()) / 1000),
    status,
    api_requests: o.client.calls,
    errors,
    reports: result,
  });
  return { status, errors, reports: result };
}
