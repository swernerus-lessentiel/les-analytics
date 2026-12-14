import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readManifest } from "../src/manifest.js";
import { showStatus } from "../src/status.js";
import { parseFileName, readIndex } from "../src/store.js";
import { runSync, type SyncOptions } from "../src/sync.js";
import { decode, normDate, parseHeader, parseReport } from "../src/tables.js";
import { BUCKET, installsCsv, SimStorage, utf16 } from "./sim.js";

const tempDir = () => mkdtemp(join(tmpdir(), "play-sync-test-"));
const PKG = "lu.example.app";
const OTHER = "lu.example.other";

function setup() {
  const sim = new SimStorage();
  for (const pkg of [PKG, OTHER]) {
    for (const [month, days] of [["2026-10", 31], ["2026-11", 30], ["2026-12", 10]] as const) {
      const ym = month.replace("-", "");
      sim.put(`stats/installs/installs_${pkg}_${ym}_app_version.csv`, installsCsv(pkg, month, days));
      sim.put(`stats/installs/installs_${pkg}_${ym}_overview.csv`, installsCsv(pkg, month, days, [""]));
    }
  }
  sim.put(`stats/ratings/ratings_${PKG}_202612_overview.csv`, "Date,Package Name,Daily Average Rating\n2026-12-01,x,4.5\n");
  sim.put("reviews/reviews_lu.example.app_202612.csv", "Package Name,Review Text\n");
  return sim;
}

async function sync(sim: SimStorage, dataDir: string, extra: Partial<SyncOptions> = {}) {
  const lines: string[] = [];
  const result = await runSync({
    client: sim.client(),
    dataDir,
    reports: ["stats/installs"],
    packages: [],
    log: (l) => lines.push(l),
    ...extra,
  });
  return { ...result, out: lines.join("\n") };
}

test("parseFileName: type, package, month, dimension", () => {
  assert.deepEqual(parseFileName("stats/installs/installs_lu.lessentiel.app_202611_app_version.csv"), {
    name: "stats/installs/installs_lu.lessentiel.app_202611_app_version.csv",
    report: "stats/installs",
    type: "installs",
    pkg: "lu.lessentiel.app",
    month: "2026-11",
    dimension: "app_version",
  });
  assert.equal(parseFileName("stats/installs/installs_com.my_app.x_202601_overview.csv")?.pkg, "com.my_app.x");
  assert.equal(parseFileName("stats/store_performance/store_performance_lu.app_202611_country.csv")?.type, "store_performance");
  assert.equal(parseFileName("reviews/reviews_lu.app_202611.csv")?.dimension, "");
  assert.equal(parseFileName("stats/installs/readme.txt"), undefined);
});

test("decode: UTF-16 with and without byte order mark, UTF-8", () => {
  const text = "Date,Package Name\n2026-11-01,lu.app\n";
  assert.equal(decode(utf16(text)), text);
  assert.equal(decode(Buffer.from(text, "utf16le")), text);
  assert.equal(decode(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()])), text);
  assert.equal(decode(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])), text);
  assert.equal(decode(Buffer.from(text)), text);
  assert.deepEqual(parseReport(utf16('Date,"Name, quoted"\r\n2026-11-01,"a ""b"""\r\n')), {
    header: ["Date", "Name, quoted"],
    rows: [["2026-11-01", 'a "b"']],
  });
  assert.equal(normDate("2026-11-01"), "2026-11-01");
  assert.equal(normDate("Nov 1, 2026"), "2026-11-01");
  assert.equal(normDate("not a date"), "not a date");
});

test("sync: first download, nothing the second time, a rewritten month downloaded again", async () => {
  const dir = await tempDir();
  const sim = setup();
  const first = await sync(sim, dir);
  assert.equal(first.status, "ok");
  assert.deepEqual(first.reports["stats/installs"], { in_bucket: 12, downloaded: 12, stored: 12, latest_month: "2026-12" });
  assert.ok(existsSync(join(dir, `raw/stats/installs/installs_${PKG}_202611_app_version.csv`)));
  assert.ok(!existsSync(join(dir, "raw/stats/ratings")), "only the folders in the list");

  // The table joins every month and app, in UTF-8, with the source file of each row.
  const table = await readFile(join(dir, "tables/installs/app_version.csv"), "utf8");
  const lines = table.trim().split("\n");
  assert.equal(lines[0], "Date,Package Name,App Version Code,Daily Device Installs,Daily Device Upgrades,Install events,Update events,source_file");
  assert.equal(lines.length, 1 + 2 * 2 * (31 + 30 + 10));
  assert.equal(lines[1], `2026-10-01,${PKG},26111,1,10,2,11,stats/installs/installs_${PKG}_202610_app_version.csv`);
  const manifest = (await readManifest(dir))!;
  assert.equal(manifest.bucket, BUCKET);
  assert.deepEqual(Object.keys(manifest.tables.installs!).sort(), ["app_version", "overview"]);
  const summary = manifest.tables.installs!.app_version!;
  assert.deepEqual([summary.first_date, summary.last_date, summary.files, summary.packages], ["2026-10-01", "2026-12-10", 6, [PKG, OTHER].sort()]);
  assert.deepEqual(manifest.reports["stats/installs"], {
    files: 12, packages: [PKG, OTHER].sort(), first_month: "2026-10", last_month: "2026-12", dimensions: ["app_version", "overview"], other_files: 0,
  });

  sim.calls = 0;
  const second = await sync(sim, dir);
  assert.equal(second.reports["stats/installs"]!.downloaded, 0);
  assert.equal(sim.calls, 4, "a run with nothing new only lists the folder (12 files, 3 per page)");

  // Google rewrites the current month's files: only those are downloaded again.
  sim.put(`stats/installs/installs_${PKG}_202612_app_version.csv`, installsCsv(PKG, "2026-12", 11));
  const third = await sync(sim, dir);
  assert.equal(third.reports["stats/installs"]!.downloaded, 1);
  assert.match(await readFile(join(dir, "tables/installs/app_version.csv"), "utf8"), new RegExp(`^2026-12-11,${PKG},`, "m"));
  assert.equal((await readManifest(dir))!.tables.installs!.app_version!.last_date, "2026-12-11");

  const log = (await readFile(join(dir, "sync_log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => l.status), ["ok", "ok", "ok"]);
  assert.deepEqual(log.map((l) => l.reports["stats/installs"].downloaded), [12, 0, 1]);
});

test("sync: only the configured apps", async () => {
  const dir = await tempDir();
  const run = await sync(setup(), dir, { packages: [PKG] });
  assert.equal(run.reports["stats/installs"]!.downloaded, 6);
  const index = await readIndex(dir, BUCKET);
  assert.ok(Object.keys(index.objects).every((n) => n.includes(PKG)));
});

test("sync: access denied stops the run and says which permission is needed", async () => {
  const dir = await tempDir();
  const sim = setup();
  sim.denied = true;
  const run = await sync(sim, dir, { reports: ["stats/installs", "stats/ratings"] });
  assert.equal(run.status, "access_denied");
  assert.match(run.out, /HTTP 403: .*storage\.objects\.list/);
  assert.match(run.out, /View app information and download bulk reports/);
  assert.equal(run.reports["stats/ratings"], undefined, "stops at the first folder");
  assert.ok(!existsSync(join(dir, "raw")));
});

test("sync: a checksum mismatch stores nothing for that file; the next run gets it", async () => {
  const dir = await tempDir();
  const sim = setup();
  const bad = `stats/installs/installs_${PKG}_202611_overview.csv`;
  sim.corrupt = bad;
  const run = await sync(sim, dir);
  assert.equal(run.status, "error");
  assert.match(run.errors[0]!, /checksum mismatch/);
  assert.equal(run.reports["stats/installs"]!.downloaded, 11);
  assert.ok(!existsSync(join(dir, "raw", ...bad.split("/"))));
  assert.ok(!existsSync(join(dir, "raw", ...bad.split("/")) + ".part"));

  sim.corrupt = undefined;
  const again = await sync(sim, dir);
  assert.equal(again.status, "ok");
  assert.equal(again.reports["stats/installs"]!.downloaded, 1);
});

test("sync: gzip-stored files, as the Play Console writes them, are stored decompressed", async () => {
  const dir = await tempDir();
  const sim = new SimStorage();
  sim.gzip = true;
  const name = `stats/installs/installs_${PKG}_202611_overview.csv`;
  sim.put(name, installsCsv(PKG, "2026-11", 30, [""]));
  const run = await sync(sim, dir);
  assert.equal(run.status, "ok", run.out);
  assert.equal(run.reports["stats/installs"]!.downloaded, 1);
  assert.deepEqual(await readFile(join(dir, "raw", ...name.split("/"))), utf16(installsCsv(PKG, "2026-11", 30, [""])));
});

test("sync: the data directory belongs to one bucket", async () => {
  const dir = await tempDir();
  await sync(setup(), dir);
  await assert.rejects(readIndex(dir, "pubsite_prod_rev_other"), /holds bucket/);
});

test("status: folders, then per folder of the list: months, apps, dimensions, stored", async () => {
  const dir = await tempDir();
  const sim = setup();
  await sync(sim, dir, { packages: [PKG] });
  sim.put(`stats/installs/installs_${PKG}_202612_app_version.csv`, installsCsv(PKG, "2026-12", 11));
  const lines: string[] = [];
  await showStatus(sim.client(), { dataDir: dir, reports: ["stats/installs", "stats/crashes"], packages: [PKG], log: (l) => lines.push(l) });
  const out = lines.join("\n");
  assert.match(out, new RegExp(`Bucket gs://${BUCKET}/`));
  assert.match(out, /^ {2}reviews\/ +1 file\(s\)/m);
  assert.match(out, /^ {2}stats\/ +installs\/ ratings\//m);
  assert.match(out, /stats\/installs: 6 file\(s\) \(of 12; others are other apps\)/);
  assert.match(out, /months +2026-10 -> 2026-12/);
  assert.match(out, new RegExp(`apps +${PKG.replace(/\./g, "\\.")}\\n`));
  assert.match(out, /dimensions +app_version, overview/);
  assert.match(out, /stored +5 up to date, 1 new or rewritten since/);
  assert.match(out, /stats\/crashes: no files in the bucket/);
});

test("tables: parseHeader reads the header line as parseReport does, from UTF-16 or UTF-8", () => {
  const csv = installsCsv(PKG, "2026-11", 30);
  for (const buf of [utf16(csv), Buffer.from(csv, "utf8"), utf16(csv.replace(/\n/g, "\r\n")), utf16("A,B")]) {
    assert.deepEqual(parseHeader(buf), parseReport(buf).header);
  }
});
