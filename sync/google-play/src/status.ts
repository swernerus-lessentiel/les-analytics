// `status`: what the bucket holds and what is stored. Read-only.
//
// Lists the bucket's folders (two levels, e.g. stats/installs), then for each configured folder: the files,
// apps, months and dimensions in the bucket, and how many are stored at their latest generation.

import type { Client } from "./client.js";
import { needsDownload, parseFileName, readIndex } from "./store.js";
import { wanted } from "./sync.js";

export interface StatusOptions {
  dataDir: string;
  reports: string[];
  packages: string[];
  log?: (line: string) => void;
}

export async function showStatus(client: Client, o: StatusOptions): Promise<void> {
  const log = o.log ?? console.log;
  log(`Bucket gs://${client.bucket}/`);
  const top = await client.list("", "/");
  for (const f of top.folders) {
    const sub = await client.list(f, "/");
    const children = sub.folders.length ? sub.folders.map((s) => s.slice(f.length)).join(" ") : "";
    log(`  ${f.padEnd(24)} ${sub.objects.length ? `${sub.objects.length} file(s) ` : ""}${children}`);
  }
  for (const obj of top.objects) log(`  ${obj.name}`);

  const index = await readIndex(o.dataDir, client.bucket);
  log("\nSync list (config.yaml):");
  for (const report of o.reports) {
    const { objects } = await client.list(`${report}/`);
    const mine = objects.filter((obj) => wanted(obj, o.packages));
    if (!objects.length) {
      log(`  ${report}: no files in the bucket`);
      continue;
    }
    const infos = mine.map((obj) => parseFileName(obj.name));
    const parsed = infos.filter((i) => i !== undefined);
    const months = parsed.map((i) => i.month).sort();
    const list = (values: string[]) => [...new Set(values)].sort().join(", ");
    const behind = mine.filter((obj) => needsDownload(index, o.dataDir, obj)).length;
    log(`  ${report}: ${mine.length} file(s)${mine.length < objects.length ? ` (of ${objects.length}; others are other apps)` : ""}`);
    if (parsed.length) {
      log(`    months      ${months[0]} -> ${months[months.length - 1]}`);
      log(`    apps        ${list(parsed.map((i) => i.pkg))}`);
      log(`    dimensions  ${list(parsed.map((i) => i.dimension || "(none)"))}`);
    }
    const other = mine.filter((_, n) => infos[n] === undefined);
    if (other.length) log(`    ${other.length} file(s) not named <type>_<package>_<YYYYMM>[_<dimension>].csv, e.g. ${other[0]!.name}`);
    log(`    stored      ${mine.length - behind} up to date, ${behind} new or rewritten since (sync downloads them)`);
  }
}
