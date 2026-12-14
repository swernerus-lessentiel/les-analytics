// Read-only commands to set up config.yaml: `info` (markets, metrics, platforms, filters, periods)
// and `nodes` (find node ids in the trees).

import type { Client } from "./client.js";
import type { Config } from "./config.js";
import {
  addDays,
  endpointMetrics,
  ENDPOINT,
  getMarketInfo,
  getMarkets,
  getPeriods,
  getTrees,
  saveMeta,
  selectNodes,
  type TreeNode,
  treeNodes,
  trendEndpoint,
} from "./market.js";
import { PERIOD_TYPES } from "./config.js";

type Log = (line: string) => void;

function marketList(r: any): any[] {
  return Array.isArray(r) ? r : (r?.results ?? r?.markets ?? r?.data ?? []);
}

export async function showInfo(client: Client, config: Config, dataDir: string, log: Log = console.log): Promise<void> {
  const markets = await getMarkets(client);
  const list = marketList(markets);
  log("Markets:");
  if (!list.length) log(`  ${JSON.stringify(markets).slice(0, 500)}`);
  for (const m of list) {
    const iso = String(m.iso ?? m.marketIso ?? m.isoCode ?? m.code ?? m.id ?? "?");
    log(`  ${iso.padEnd(6)} ${m.name ?? m.label ?? ""}${iso.toLowerCase() === config.market ? "   <- config.yaml" : ""}`);
  }

  const info = await getMarketInfo(client, config.market);
  await saveMeta(dataDir, "market_info.json", info);
  log(`\nMarket ${config.market}, endpoints: ${Object.keys(info?.statsEndpoints ?? {}).join(", ") || "-"}`);
  const ep = trendEndpoint(info);
  log(`\n${ENDPOINT} metrics (* = fetched by \`metrics: all\`; #avg_daily also fetched for weeks and months):`);
  for (const m of endpointMetrics(info)) {
    const flags = m.inAll ? "*" : m.accessible ? " " : "x";
    const why = !m.accessible ? "  (not accessible)" : !m.inAll ? "  (depends on the nodes in the request)" : "";
    log(`  ${flags} ${m.id.padEnd(28)} ${m.label.padEnd(28)} ${m.modifiers.join(", ")}${why}`);
  }
  log(`\n${ENDPOINT} platforms: ${(ep.platforms ?? []).join(", ") || "-"}`);
  const blocked = (info?.platforms ?? []).filter((p: any) => p.accessible === false).map((p: any) => p.id);
  if (blocked.length) log(`  not accessible: ${blocked.join(", ")}`);
  log(`${ENDPOINT} node types: ${(ep.nodeTypes ?? []).join(", ") || "-"}`);
  log(`${ENDPOINT} filters: ${(ep.filterTypes ?? []).join(", ") || "-"}`);
  for (const f of info?.filters ?? []) {
    if (!(ep.filterTypes ?? []).includes(f.id) || !f.values?.length) continue;
    const values = f.values.map((v: any) => `${v.id}${v.accessible === false ? " (x)" : ""}`).join(", ");
    log(`  ${f.id}: ${values}`);
  }

  const periods = await getPeriods(client, config.market);
  await saveMeta(dataDir, "periods.json", periods);
  log("\nPeriods:");
  for (const type of PERIOD_TYPES) {
    const ps = periods.filter((p) => p.periodType === type);
    const pub = ps.filter((p) => p.published);
    log(
      `  ${type.padEnd(6)} ${String(pub.length).padStart(5)} published, ${pub[0]?.firstDay ?? "-"} -> ${pub.at(-1)?.firstDay ?? "-"}` +
        `${ps.length > pub.length ? `; ${ps.length - pub.length} not published yet` : ""}`,
    );
    const last = pub.at(-1);
    if (last?.availablePlatforms.length) log(`         platforms of ${last.id}: ${last.availablePlatforms.join(", ")}`);
  }
}

export async function showNodes(
  client: Client,
  config: Config,
  dataDir: string,
  opts: { search?: string; day?: string; all?: boolean },
  log: Log = console.log,
): Promise<void> {
  // Default day: the last published day (the trees need one), else yesterday.
  const day =
    opts.day ??
    (await getPeriods(client, config.market)).filter((p) => p.periodType === "day" && p.published).at(-1)?.firstDay ??
    addDays(new Date().toISOString().slice(0, 10), -1);
  const [trees, info] = await Promise.all([getTrees(client, config.market, day), getMarketInfo(client, config.market)]);
  await saveMeta(dataDir, "trees.json", trees);
  let supported: string[] = [];
  try {
    supported = trendEndpoint(info).nodeTypes ?? [];
  } catch {
    // shown by `info`
  }
  const nodes = treeNodes(trees);
  const byId = new Map<string, TreeNode>();
  for (const n of nodes) if (n.tree === "media" || !byId.has(n.id)) byId.set(n.id, n);
  const configured = new Map(config.nodes.map((n) => [n.id, n]));
  const path = (n: TreeNode) => {
    const names: string[] = [];
    let p = n.parentId ? byId.get(n.parentId) : undefined;
    for (let i = 0; p && i < 20; i++, p = p.parentId ? byId.get(p.parentId) : undefined) names.unshift(p.name);
    return names.join(" > ");
  };
  const line = (n: TreeNode) => {
    const unsupported = supported.length && n.type && !supported.includes(n.type) ? ` (type not supported by ${ENDPOINT})` : "";
    const mark = configured.has(n.id) ? " <- config.yaml" : "";
    const where = path(n);
    return `  ${n.id.padStart(9)}  ${n.type.padEnd(22)} ${n.name}${where ? `   [${where}]` : ""}${n.tree !== "media" ? `   (${n.tree})` : ""}${unsupported}${mark}`;
  };
  log(`${nodes.length} node(s) in the trees of ${config.market} on ${day} (saved in meta/trees.json)`);
  if ((trees?.customTrees ?? []).length) {
    log(`${trees.customTrees.length} custom tree(s) not listed: their nodes need publisherGroups, which gemius-sync doesn't use yet.`);
  }

  if (opts.all || opts.search) {
    const q = opts.search?.toLowerCase();
    const hits = q ? nodes.filter((n) => n.name.toLowerCase().includes(q) || n.id === q) : nodes;
    log(`\n${hits.length} node(s)${q ? ` matching "${opts.search}"` : ""}:`);
    for (const n of hits) log(line(n));
    return;
  }

  log(`\nNodes in config.yaml (${config.nodes.length}):`);
  if (!config.nodes.length) log("  none listed: find ids with --search TEXT, then add them under `nodes:`");
  for (const c of config.nodes) {
    const n = byId.get(c.id);
    log(n ? line(n) : `  ${c.id.padStart(9)}  not found in the trees${c.name ? ` (${c.name})` : ""}`);
  }
  if (config.nodeTypes.length) {
    log(`\nnode_types in config.yaml (${config.nodeTypes.join(", ")}):`);
    try {
      const selection = selectNodes(config, trees, supported);
      for (const [t, count] of Object.entries(selection.byType)) log(`  ${t.padEnd(22)} ${String(count).padStart(6)} node(s)`);
      log(`  ${nodes.length} node(s) in the trees; a sync takes ${selection.ids.length} (with the ${config.nodes.length} listed under nodes)`);
    } catch (err) {
      log(`  ${(err as Error).message}`);
    }
  }
}
