// What the API has for the app: its report requests, every report available (with the exact
// names the API uses), and for the reports in the sync list, the files available and stored.

import type { Client, Resource } from "./client.js";
import {
  ACCESS_TYPES,
  accessType,
  isStopped,
  listReports,
  matchReport,
  missingAccessTypes,
  normName,
  reportSlug,
} from "./requests.js";
import { storedInstances } from "./store.js";

export async function showStatus(
  client: Client,
  appId: string,
  reqs: Resource[],
  opts: { dataDir: string; syncList: string[]; filter?: string; log?: (line: string) => void },
): Promise<void> {
  const log = opts.log ?? console.log;
  log(`App ${appId}`);
  if (!reqs.length) {
    log("No report requests yet: run `npm run asc -- create` with an Admin key.");
    return;
  }
  log("Report requests:");
  const rank = (r: Resource) => {
    const i = (ACCESS_TYPES as readonly string[]).indexOf(accessType(r));
    return i === -1 ? ACCESS_TYPES.length : i;
  };
  for (const r of [...reqs].sort((a, b) => rank(a) - rank(b))) {
    log(`  ${accessType(r).padEnd(18)} ${r.id}  ${isStopped(r) ? "STOPPED by Apple for inactivity: no new data" : "active"}`);
  }
  const missing = missingAccessTypes(reqs);
  if (missing.length) log(`  Missing: ${missing.join(", ")} -> \`npm run asc -- create\` (Admin key)`);

  // Every request lists the same reports: take them from an active one, ongoing first.
  const source = [...reqs].sort(
    (a, b) =>
      Number(isStopped(a)) - Number(isStopped(b)) ||
      Number(accessType(a) !== "ONGOING") - Number(accessType(b) !== "ONGOING"),
  )[0]!;
  const reports = await listReports(client, source.id);
  if (!reports.length) {
    log("\nNo reports listed yet: Apple takes 24-48 hours after a request is created.");
    return;
  }
  const synced = new Set(opts.syncList.map(normName));
  const shown = reports.filter((r) => !opts.filter || r.attributes.name.toLowerCase().includes(opts.filter.toLowerCase()));
  const byCategory = new Map<string, Resource[]>();
  for (const r of shown) {
    const c = r.attributes.category ?? "OTHER";
    byCategory.set(c, [...(byCategory.get(c) ?? []), r]);
  }
  log(`\nReports ${opts.filter ? `matching '${opts.filter}'` : "available"} (${shown.length} of ${reports.length}), as listed by request ${source.id}:`);
  for (const category of [...byCategory.keys()].sort()) {
    log(`  ${category}`);
    const list = byCategory.get(category)!.sort((a, b) => a.attributes.name.toLowerCase().localeCompare(b.attributes.name.toLowerCase()));
    for (const r of list) log(`    ${r.attributes.name}${synced.has(normName(r.attributes.name)) ? "   <- synced" : ""}`);
  }

  log("\nReports in the sync list:");
  for (const name of opts.syncList) {
    const stored = (await storedInstances(opts.dataDir, reportSlug(name))).length;
    if (!matchReport(reports, [name])) {
      log(`  ${name}: not listed by the API (check the name against the list above); ${stored} file(s) stored`);
      continue;
    }
    log(`  ${name}: ${stored} file(s) stored`);
    for (const req of reqs) {
      const report = matchReport(req.id === source.id ? reports : await listReports(client, req.id), [name]);
      if (!report) continue;
      const instances = await client.getAll(`/analyticsReports/${report.id}/instances`, { "filter[granularity]": "DAILY" });
      const dates = instances.map((i) => i.attributes.processingDate as string).sort();
      const span = dates.length ? `processed ${dates[0]} -> ${dates[dates.length - 1]}` : "none yet";
      log(`    ${accessType(req).padEnd(18)} ${req.id}  ${dates.length} daily file(s) available, ${span}`);
    }
  }
}
