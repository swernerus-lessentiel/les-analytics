import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Config, parseConfig } from "../src/config.js";
import { storedFiles } from "../src/store.js";
import { runSync, type SyncOptions } from "../src/sync.js";
import { SimApi, simValue } from "./sim.js";

const tempDir = () => mkdtemp(join(tmpdir(), "gemius-sync-test-"));

function config(extra: Partial<Config> = {}): Config {
  return {
    market: "lu",
    start: "2026-01-01",
    periodTypes: ["day", "week", "month"],
    metrics: "all",
    platforms: "all",
    filters: {},
    nodes: [{ id: "100" }, { id: "200" }],
    nodeTypes: [],
    requestIntervalSeconds: 0,
    ...extra,
  };
}

async function sync(api: SimApi, dataDir: string, extra: Partial<SyncOptions> = {}) {
  const lines: string[] = [];
  api.trendRequests = [];
  const result = await runSync({ client: api.client(), config: config(), dataDir, log: (l) => lines.push(l), ...extra });
  return { ...result, out: lines.join("\n") };
}

async function csv(dir: string, type: string): Promise<Record<string, string>[]> {
  const [header, ...lines] = (await readFile(join(dir, "tables", `${type}.csv`), "utf8")).trim().split("\n");
  const cols = header!.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i]!, v])));
}

test("sync: initial download, nothing twice, then new periods only", async () => {
  const dir = await tempDir();
  const api = new SimApi();

  const first = await sync(api, dir);
  assert.equal(first.status, "ok", first.out);
  // Days: 1 Jan -> 10 Mar = 69 days in runs of 31; weeks from 29 Dec (overlaps 1 Jan); Jan and Feb.
  assert.deepEqual(
    api.trendRequests.map((r) => `${r.periodType} ${r.firstDay} ${r.lastDay}`),
    ["day 2026-01-01 2026-01-31", "day 2026-02-01 2026-03-03", "day 2026-03-04 2026-03-10", "week 2025-12-29 2026-03-08", "month 2026-01-01 2026-02-28"],
  );
  assert.equal(first.types.week!.unpublished_in_range, 1);
  assert.equal(first.types.month!.unpublished_in_range, 1);
  const req = api.trendRequests[4];
  assert.deepEqual(req.publishers, ["100", "200"]);
  assert.deepEqual(req.platforms, ["pc", "mobile"]);
  // metrics: all leaves out ru_share; #avg_daily for weeks and months only.
  assert.deepEqual(req.metrics, ["unique_browsers", "unique_browsers#avg_daily", "unique_apps", "unique_apps#avg_daily", "views"]);
  assert.deepEqual(api.trendRequests[0].metrics, ["unique_browsers", "unique_apps", "views"]);

  const days = await csv(dir, "day");
  assert.equal(days.length, 69 * 2, "summary rows left out");
  assert.deepEqual(Object.keys(days[0]!), ["period", "last_day", "node_id", "node_name", "unique_browsers", "unique_apps", "views", "platforms", "fetched_at", "source_file"]);
  assert.equal(days[0]!.period, "2026-01-01");
  assert.equal(days[0]!.node_name, "Site A");
  assert.equal(Number(days[0]!.views), simValue("100", "2026-01-01", "views"));
  const months = await csv(dir, "month");
  assert.equal(months.length, 4);
  assert.equal(months[2]!.last_day, "2026-02-28");
  assert.equal(Number(months[0]!.unique_browsers_avg_daily), simValue("100", "2026-01-01", "unique_browsers#avg_daily"));
  assert.equal((await csv(dir, "week")).length, 20);

  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.tables.day.rows, 138);
  assert.equal(manifest.tables.day.last_period, "2026-03-10");
  assert.ok(existsSync(join(dir, "meta/market_info.json")) && existsSync(join(dir, "meta/periods.json")));

  api.calls = 0;
  const second = await sync(api, dir);
  assert.equal(api.trendRequests.length, 0, "nothing fetched twice");
  assert.equal(api.calls, 2, "a run with nothing new costs marketInfo + periods");
  assert.equal(second.status, "ok");

  api.lastDay = "2026-03-11";
  await sync(api, dir);
  assert.deepEqual(api.trendRequests.map((r) => `${r.periodType} ${r.firstDay}`), ["day 2026-03-11"]);
  assert.equal((await csv(dir, "day")).length, 70 * 2);

  const log = (await readFile(join(dir, "sync_log.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(log.length, 3);
  assert.equal(log[2].types.day.periods_fetched, 1);
});

test("sync: a node added later is fetched alone; a node with no data is not fetched again", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  await sync(api, dir);
  api.silent.add("300");
  const cfg = config({ nodes: [{ id: "100" }, { id: "200" }, { id: "300" }] });
  const added = await sync(api, dir, { config: cfg });
  assert.equal(api.trendRequests.length, 5);
  assert.ok(api.trendRequests.every((r) => r.publishers.join() === "300"));
  assert.match(added.out, /no data for 1 node\(s\): 300\n/);
  await sync(api, dir, { config: cfg });
  assert.equal(api.trendRequests.length, 0);
});

test("sync: node_types adds every node of those types in the trees, in batches of maxNodes", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  const cfg = config({ nodes: [{ id: "200" }], nodeTypes: ["domain"] });
  const first = await sync(api, dir, { config: cfg, maxNodes: 2, periodTypes: ["month"] });
  assert.equal(first.status, "ok", first.out);
  assert.match(first.out, /Nodes: 1 listed \+ node_types in the trees of 2026-03-10 \(domain 3\) = 3/);
  // The listed node first, then the tree's other domains; 3 nodes in batches of 2.
  assert.deepEqual(api.trendRequests.map((r) => `${r.firstDay} ${r.publishers.join()}`), ["2026-01-01 200,100", "2026-01-01 300"]);
  assert.equal((await csv(dir, "month")).length, 6);
  assert.match(first.out, /month: 2 published period\(s\) in range .*, 2 to fetch in 2 request\(s\)/);
  assert.equal(first.types.month!.periods_fetched, 2);
  assert.ok(existsSync(join(dir, "meta/trees.json")));
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.node_types, ["domain"]);

  // A node that appears in the trees later is fetched alone; the others are stored.
  api.nodes["400"] = "Site D";
  await sync(api, dir, { config: cfg, maxNodes: 2, periodTypes: ["month"] });
  assert.deepEqual(api.trendRequests.map((r) => r.publishers.join()), ["400"]);

  // A long list of nodes without data is shortened in the log.
  for (let i = 0; i < 12; i++) {
    api.nodes[String(500 + i)] = `Empty ${i}`;
    api.silent.add(String(500 + i));
  }
  const quiet = await sync(api, dir, { config: cfg, periodTypes: ["month"] });
  assert.match(quiet.out, /no data for 12 node\(s\): 500, 501, 502, 503, 504, 505, 506, 507, 508, 509 and 2 more/);

  await sync(api, dir, { config: cfg, periodTypes: ["month"], nodes: ["300"], force: true });
  assert.deepEqual(api.trendRequests.map((r) => r.publishers.join()), ["300"]);
  await assert.rejects(sync(api, dir, { config: cfg, nodes: ["999"] }), /--node 999: not in config.yaml's nodes nor of its node_types/);
  await assert.rejects(sync(api, dir, { config: config({ nodeTypes: ["group"] }) }), /node_types: group not accepted by trendStats \(it accepts: domain, application\)/);
  await assert.rejects(sync(api, dir, { config: config({ nodes: [], nodeTypes: ["application"] }) }), /node_types matched no node/);
});

test("sync: --from/--to/--force fetch a range again; the newest file wins", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  await sync(api, dir);
  const r = await sync(api, dir, { from: "2026-02-01", to: "2026-02-28", periodTypes: ["month", "day"], force: true });
  assert.deepEqual(api.trendRequests.map((x) => `${x.periodType} ${x.firstDay} ${x.lastDay}`), ["month 2026-02-01 2026-02-28", "day 2026-02-01 2026-02-28"]);
  assert.equal(r.types.week, undefined);
  const months = await csv(dir, "month");
  assert.equal(months.length, 4);
  const feb = months.filter((m) => m.period === "2026-02-01");
  const jan = months.filter((m) => m.period === "2026-01-01");
  assert.ok(feb[0]!.fetched_at! > jan[0]!.fetched_at!);
  assert.equal((await storedFiles(dir, "month")).length, 2, "raw files are kept");
});

test("sync: a dry run fetches nothing and writes nothing", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  const r = await sync(api, dir, { dryRun: true });
  assert.equal(api.trendRequests.length, 0);
  assert.match(r.out, /2026-01-01 -> 2026-01-31: 31 period\(s\), 2 node\(s\) \(dry run\)/);
  assert.equal(existsSync(dir) && (await readdir(dir)).length, 0);
});

test("sync: other filters fetch everything again; tables use the current settings only", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  await sync(api, dir);
  const cfg = config({ filters: { geoTypes: ["domestic"] } });
  await sync(api, dir, { config: cfg });
  assert.equal(api.trendRequests.length, 5);
  assert.deepEqual(api.trendRequests[0].geoTypes, ["domestic"]);
  assert.equal((await csv(dir, "day")).length, 138);
  assert.equal((await storedFiles(dir, "day")).length, 6);
});

test("sync: stopped by HTTP 429 keeps what was fetched, the next run continues", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  api.limit = 4; // marketInfo, periods, 2 trendStats
  const first = await sync(api, dir);
  assert.equal(first.status, "rate_limited");
  assert.match(first.out, /Stopped: API request limit reached \(Too many requests\)/);
  assert.equal((await storedFiles(dir)).length, 2);
  assert.equal((await csv(dir, "day")).length, 62 * 2);

  api.limit = Infinity;
  await sync(api, dir);
  assert.deepEqual(api.trendRequests.map((r) => `${r.periodType} ${r.firstDay}`), ["day 2026-03-04", "week 2025-12-29", "month 2026-01-01"]);
});

test("sync: an API error stops the run with status error", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  api.rejectMetric = "views";
  const r = await sync(api, dir);
  assert.equal(r.status, "error");
  assert.equal(api.trendRequests.length, 1);
  assert.match(r.errors[0]!, /HTTP 400: Metric views not allowed/);
});

test("sync: explicit metrics and platforms are checked against marketInfo", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  await assert.rejects(sync(api, dir, { config: config({ metrics: ["reach"] }) }), /metrics: reach is not offered/);
  await assert.rejects(sync(api, dir, { config: config({ metrics: ["views#avg_daily"] }) }), /views has no modifier avg_daily/);
  await assert.rejects(sync(api, dir, { config: config({ platforms: ["tv-home"] }) }), /platforms: tv-home not offered/);
  await sync(api, dir, { config: config({ metrics: ["unique_browsers", "unique_browsers#avg_daily"], platforms: ["mobile"] }) });
  assert.deepEqual(api.trendRequests[0].metrics, ["unique_browsers"]);
  assert.deepEqual(api.trendRequests.at(-1).metrics, ["unique_browsers", "unique_browsers#avg_daily"]);
  assert.deepEqual(api.trendRequests[0].platforms, ["mobile"]);
});

test("config: parsing and checks", () => {
  const c = parseConfig("market: LU\nstart: 2026-01-01\nnodes:\n  - id: 123\n    name: Site\n  - 456\n");
  assert.equal(c.market, "lu");
  assert.equal(c.start, "2026-01-01");
  assert.deepEqual(c.periodTypes, ["day", "week", "month"]);
  assert.deepEqual(c.nodes, [{ id: "123", name: "Site" }, { id: "456", name: undefined }]);
  assert.equal(c.metrics, "all");
  assert.throws(() => parseConfig("market: lu\nstart: 2026-13-01"), /start: a date/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nperiod_types: [year]"), /period_types/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nnodes: [1, 1]"), /listed twice/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nnodes: [abc]"), /numeric node id/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nfilters: {publishers: [1]}"), /set by gemius-sync/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nmetrics: []"), /metrics/);
  assert.deepEqual(c.nodeTypes, []);
  assert.equal(c.requestIntervalSeconds, 5);
  assert.equal(parseConfig("market: lu\nstart: 2026-01-01\nrequest_interval_seconds: 0.5").requestIntervalSeconds, 0.5);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nrequest_interval_seconds: -1"), /request_interval_seconds/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nrequest_interval_seconds: five"), /request_interval_seconds/);
  assert.deepEqual(parseConfig("market: lu\nstart: 2026-01-01\nnode_types: [domain, service_3]").nodeTypes, ["domain", "service_3"]);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nnode_types: domain"), /node_types: a list/);
  assert.throws(() => parseConfig("market: lu\nstart: 2026-01-01\nnode_types: [domain, domain]"), /listed twice/);
  const many = Array.from({ length: 1200 }, (_, i) => i + 1).join(", ");
  assert.equal(parseConfig(`market: lu\nstart: 2026-01-01\nnodes: [${many}]`).nodes.length, 1200, "more than 1000 nodes: sent in batches");
});
