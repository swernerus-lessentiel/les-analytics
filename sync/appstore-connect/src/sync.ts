// Keeps the data directory up to date: downloads every new instance of the listed reports, then
// rebuilds their tables and the manifest. The same run does the initial download and the updates:
// nothing is downloaded twice.
//
// Apple allows 3600 API requests per hour per key; the initial download of a report's history takes
// about 1100. When the limit is reached the run stops cleanly and the next run continues. Ongoing
// files are fetched first for every report (they expire first), then the snapshot history.

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Client, RateLimited, type Resource } from "./client.js";
import { appendSyncLog, writeManifest } from "./manifest.js";
import {
  accessType,
  findRequests,
  type Granularity,
  isStopped,
  listReports,
  matchReport,
  missingAccessTypes,
  reportSlug,
} from "./requests.js";
import { downloadNewInstances, storedInstances } from "./store.js";
import { buildTables, type TableSummary } from "./tables.js";

export type SyncStatus = "ok" | "rate_limited" | "error" | "no_requests";

export interface SyncOptions {
  client: Client;
  appId: string;
  dataDir: string;
  names: string[];
  granularities: readonly Granularity[];
  log?: (line: string) => void;
}

export interface SyncResult {
  status: SyncStatus;
  errors: string[];
  reports: Record<string, { report: string | null; folder: string; new_instances: number; instances: number; latest_processing_date: string | null }>;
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

  let reqs: Resource[] = [];
  try {
    reqs = await findRequests(o.client, o.appId);
  } catch (err) {
    fail(`could not list the report requests: ${(err as Error).message}`);
  }
  if (!reqs.length && status === "ok") {
    status = "no_requests";
    log("No report requests: create them once with `npm run asc -- create` (Admin key).");
  }
  for (const access of reqs.length ? missingAccessTypes(reqs) : []) {
    log(`Warning: no active ${access} request (create one with \`npm run asc -- create\`, Admin key).`);
  }
  for (const r of reqs.filter(isStopped)) {
    log(`Warning: ${accessType(r)} request ${r.id} was stopped by Apple for inactivity.`);
  }

  // A configured name and the API's name of the same report always share a folder (matching
  // ignores case, spacing and punctuation), so new files are counted from the folder: a run
  // stopped half-way still counts what it saved.
  const before = new Map<string, number>();
  for (const name of o.names) before.set(name, (await storedInstances(o.dataDir, reportSlug(name))).length);
  const reportsCache = new Map<string, Resource[]>();
  const apiName = new Map<string, string>(); // configured name -> name the API uses
  outer: for (const access of ["ONGOING", "ONE_TIME_SNAPSHOT"]) {
    const subset = reqs.filter((r) => accessType(r) === access);
    if (!subset.length) continue;
    for (const name of o.names) {
      log(`${name} (${access.toLowerCase()}):`);
      for (const req of subset) {
        try {
          if (!reportsCache.has(req.id)) reportsCache.set(req.id, await listReports(o.client, req.id));
          const report = matchReport(reportsCache.get(req.id)!, [name]);
          if (!report) {
            log(`  ${req.id}: no report named '${name}' (new requests take 24-48 hours; \`npm run asc -- status\` lists the names)`);
            continue;
          }
          apiName.set(name, report.attributes.name);
          const n = await downloadNewInstances(o.client, o.dataDir, req, report, o.granularities);
          log(`  ${req.id}: ${n} new file(s)`);
        } catch (err) {
          if (err instanceof RateLimited) {
            log(`  Stopped: ${err.message}. What was downloaded is kept; the next run continues.`);
            status = "rate_limited";
            break outer;
          }
          fail(`${name}, ${access} request ${req.id}: ${(err as Error).message}`);
        }
      }
    }
  }

  // Tables: rebuilt for the reports that got new files, or that have none yet.
  const rebuilt = new Map<string, TableSummary[]>();
  const result: SyncResult["reports"] = {};
  for (const name of o.names) {
    const folder = reportSlug(name);
    const instances = await storedInstances(o.dataDir, folder);
    const newInstances = instances.length - (before.get(name) ?? 0);
    if (instances.length && (newInstances > 0 || !existsSync(join(o.dataDir, "tables", folder)))) {
      try {
        rebuilt.set(folder, await buildTables(o.dataDir, folder));
      } catch (err) {
        fail(`${name}: building the tables failed: ${(err as Error).message}`);
      }
    }
    const latest = instances.reduce<string | null>(
      (m, i) => (m === null || i.meta.processing_date > m ? i.meta.processing_date : m),
      null,
    );
    result[name] = {
      report: apiName.get(name) ?? instances[0]?.meta.report_name ?? null,
      folder,
      new_instances: newInstances,
      instances: instances.length,
      latest_processing_date: latest,
    };
  }
  await writeManifest(o.dataDir, o.appId, rebuilt);

  log("\nStored:");
  for (const [name, r] of Object.entries(result)) {
    log(`  ${name.padEnd(48)} +${String(r.new_instances).padEnd(5)} ${String(r.instances).padStart(6)} file(s), latest ${r.latest_processing_date ?? "-"}`);
  }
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
