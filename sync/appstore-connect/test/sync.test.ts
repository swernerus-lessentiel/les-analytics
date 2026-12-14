import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createMissing, findRequests, matchReport, missingAccessTypes, normName, reportSlug } from "../src/requests.js";
import { showStatus } from "../src/status.js";
import { storedInstances } from "../src/store.js";
import { runSync, type SyncOptions } from "../src/sync.js";
import { dateRange, SimApi } from "./sim.js";

const tempDir = () => mkdtemp(join(tmpdir(), "asc-sync-test-"));
const NAMES = ["App Opt In", "app downloads standard", "App Sessions Standard"];

function setup() {
  const api = new SimApi();
  api.requests = [
    { id: "snap", access: "ONE_TIME_SNAPSHOT", days: dateRange("2024-01-01", "2024-03-31") },
    { id: "ong", access: "ONGOING", days: dateRange("2024-03-20", "2024-04-05"), delay: 2 },
  ];
  return api;
}

async function sync(api: SimApi, dataDir: string, extra: Partial<SyncOptions> = {}) {
  const lines: string[] = [];
  const result = await runSync({
    client: api.client(),
    appId: "123",
    dataDir,
    names: NAMES,
    granularities: ["DAILY", "WEEKLY", "MONTHLY"],
    log: (l) => lines.push(l),
    ...extra,
  });
  return { ...result, out: lines.join("\n") };
}

test("names: case, spacing and punctuation ignored; folder names", () => {
  assert.equal(normName("  App Opt-In "), "app opt in");
  assert.equal(reportSlug("App Store Installation and Deletion Standard"), "app-store-installation-and-deletion-standard");
  const reports = [{ id: "a", attributes: { name: "App Opt In" } }, { id: "b", attributes: { name: "App Downloads Standard" } }];
  assert.equal(matchReport(reports, ["App Store Opt-in", "app opt-in"])?.id, "a");
  assert.equal(matchReport(reports, ["App Store Downloads"]), undefined);
});

test("sync: initial download stopped by the hourly limit, continued by the next runs", async () => {
  const dir = await tempDir();
  const api = setup();

  api.limit = 40;
  const first = await sync(api, dir);
  assert.equal(first.status, "rate_limited");
  assert.match(first.out, /Stopped: API request limit reached \(user-hour-lim:3600;user-hour-rem:0;\)/);
  // Ongoing files come first for every report.
  assert.equal(first.reports["App Opt In"]!.new_instances, 17);
  assert.ok(first.reports["App Opt In"]!.latest_processing_date === "2024-04-07");
  const totalFirst = Object.values(first.reports).reduce((s, r) => s + r.new_instances, 0);
  assert.ok(totalFirst > 17 && totalFirst < 3 * 108);
  assert.ok(existsSync(join(dir, "tables/app-opt-in/daily.csv")), "tables built from what was saved");

  api.limit = Infinity;
  api.calls = 0;
  const second = await sync(api, dir);
  assert.equal(second.status, "ok");
  for (const r of Object.values(second.reports)) assert.equal(r.instances, 91 + 17);
  assert.equal(second.reports["app downloads standard"]!.folder, "app-downloads-standard");
  assert.equal(second.reports["app downloads standard"]!.report, "App Downloads Standard");

  api.calls = 0;
  const third = await sync(api, dir);
  assert.ok(Object.values(third.reports).every((r) => r.new_instances === 0));
  assert.ok(api.calls < 25, `a run with nothing new is cheap (${api.calls} requests)`);

  api.requests[1]!.days.push("2024-04-06");
  const nextDay = await sync(api, dir);
  assert.ok(Object.values(nextDay.reports).every((r) => r.new_instances === 1));
  const table = await readFile(join(dir, "tables/app-opt-in/daily.csv"), "utf8");
  assert.match(table, /^2024-04-06,/m, "table rebuilt with the new day");

  const log = (await readFile(join(dir, "sync_log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => l.status), ["rate_limited", "ok", "ok", "ok"]);
});

test("sync: one report failing does not stop the others; it is retried next run", async () => {
  const dir = await tempDir();
  const api = setup();
  api.failReport = "App Sessions Standard";
  const run = await sync(api, dir);
  assert.equal(run.status, "error");
  assert.equal(run.reports["App Sessions Standard"]!.instances, 0);
  assert.equal(run.reports["App Opt In"]!.instances, 108);
  assert.match(run.errors.join("\n"), /App Sessions Standard, ONGOING request ong/);

  api.failReport = undefined;
  const again = await sync(api, dir);
  assert.equal(again.status, "ok");
  assert.equal(again.reports["App Sessions Standard"]!.new_instances, 108);
});

test("sync: a checksum mismatch stores nothing for that instance", async () => {
  const dir = await tempDir();
  const api = setup();
  api.corruptInstance = "ong~app-opt-in~2024-03-25";
  const run = await sync(api, dir, { names: ["App Opt In"] });
  assert.equal(run.status, "error");
  assert.match(run.errors[0]!, /checksum mismatch/);
  const files = await readdir(join(dir, "raw/app-opt-in/ONGOING/ong/DAILY"));
  assert.ok(files.some((f) => f.includes("ong_app-opt-in_2024-03-24")), "instances before it are kept");
  assert.ok(!files.some((f) => f.includes("ong_app-opt-in_2024-03-25")), "no partial files");
  assert.ok(files.every((f) => !f.endsWith(".part")));
});

test("sync: instance metadata", async () => {
  const dir = await tempDir();
  const api = setup();
  api.splitEvery = 5;
  await sync(api, dir, { names: ["App Opt In"] });
  const stored = await storedInstances(dir, "app-opt-in");
  assert.equal(stored.length, 108);
  const meta = stored.find((s) => s.meta.instance_id === "snap~app-opt-in~2024-01-01")!.meta;
  assert.equal(meta.report_name, "App Opt In");
  assert.equal(meta.category, "APP_USAGE");
  assert.equal(meta.access_type, "ONE_TIME_SNAPSHOT");
  assert.equal(meta.granularity, "DAILY");
  assert.equal(meta.processing_date, "2024-01-01");
  assert.equal(meta.segments.length, 2);
  assert.ok(meta.segments.every((s) => /^[0-9a-f]{32}$/.test(s.checksum!) && s.bytes > 0));
});

test("sync: no requests", async () => {
  const api = new SimApi();
  const run = await sync(api, await tempDir());
  assert.equal(run.status, "no_requests");
  assert.match(run.out, /npm run asc -- create/);
});

test("create: missing requests, nothing to do, stopped request replaced, second snapshot refused", async () => {
  const api = new SimApi();
  const client = api.client();
  let r = await createMissing(client, "123");
  assert.deepEqual(r.created.map((c) => c.attributes.accessType), ["ONE_TIME_SNAPSHOT", "ONGOING"]);
  r = await createMissing(client, "123");
  assert.deepEqual(r, { created: [], errors: [] });
  api.requests[1]!.stopped = true;
  assert.deepEqual(missingAccessTypes(await findRequests(client, "123")), ["ONGOING"]);
  r = await createMissing(client, "123");
  assert.deepEqual(r.created.map((c) => c.attributes.accessType), ["ONGOING"]);
  r = await createMissing(client, "123", true);
  assert.equal(r.created.length, 0);
  assert.match(r.errors[0]!, /ONE_TIME_SNAPSHOT.*409.*already exists/);
});

test("status: requests, reports by category, sync list with files available and stored", async () => {
  const dir = await tempDir();
  const api = setup();
  api.requests[1]!.stopped = true;
  await sync(api, dir, { names: ["App Opt In"] });
  const lines: string[] = [];
  const client = api.client();
  await showStatus(client, "123", await findRequests(client, "123"), {
    dataDir: dir,
    syncList: ["App Opt In", "App Store Downloads"],
    filter: undefined,
    log: (l) => lines.push(l),
  });
  const out = lines.join("\n");
  assert.match(out, /ONGOING\s+ong\s+STOPPED by Apple for inactivity/);
  assert.match(out, /Missing: ONGOING/);
  assert.match(out, /APP_USAGE\n\s+App Opt In   <- synced\n\s+App Sessions Standard/);
  assert.match(out, /App Opt In: 108 file\(s\) stored/);
  assert.match(out, /ONE_TIME_SNAPSHOT\s+snap\s+91 daily file\(s\) available, processed 2024-01-01 -> 2024-03-31/);
  assert.match(out, /App Store Downloads: not listed by the API/);
});
