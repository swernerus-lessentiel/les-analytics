// What the market offers: marketInfo (metrics, platforms, filters), periods, the node trees.
// These calls are cheap; their last answers are saved in <data dir>/meta/ for reference.

import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "./client.js";
import { type Config, ConfigError, type PeriodType } from "./config.js";

export const ENDPOINT = "trendStats";

/** A period as /periods lists it. lastDay is filled in when the API leaves it out. */
export interface Period {
  id: string; // e.g. day_20260101
  periodType: PeriodType;
  firstDay: string;
  lastDay: string;
  published: boolean;
  availablePlatforms: string[];
}

/** Metrics whose value depends on which nodes are in the same request, or on a reference group:
 * left out of `metrics: all`, since the sync fetches nodes in varying groups. */
export function isSelectionRelative(metric: string): boolean {
  return /(_composition|_share)$|^relative_|^affinity_index|^exclusive_|^(min|max)_dup_users/.test(metric);
}

const enc = (market: string) => encodeURIComponent(market);

export async function getMarkets(client: Client): Promise<any> {
  return client.post("/api/markets");
}

export async function getMarketInfo(client: Client, market: string): Promise<any> {
  return client.post(`/api/${enc(market)}/marketInfo`);
}

/** The trees on a day (the API requires one). */
export async function getTrees(client: Client, market: string, day: string): Promise<any> {
  return client.post(`/api/${enc(market)}/trees`, { day });
}

/** A node of the media tree or of an aggregate tree (custom trees need publisherGroups: not listed). */
export interface TreeNode {
  id: string;
  parentId?: string;
  name: string;
  type: string;
  tree: string; // "media", or `aggregate tree "<name>"`
}

export function treeNodes(trees: any): TreeNode[] {
  const out: TreeNode[] = [];
  const node = (n: any, tree: string): TreeNode => ({
    id: String(n.id),
    parentId: n.parentId == null ? undefined : String(n.parentId),
    name: n.name ?? "",
    type: n.nodeTypeId ?? "",
    tree,
  });
  for (const n of trees?.mediaTree?.nodes ?? []) out.push(node(n, "media"));
  for (const t of trees?.aggregateTrees ?? []) for (const n of t.nodes ?? []) out.push(node(n, `aggregate tree "${t.name}"`));
  return out;
}

export interface NodeSelection {
  /** The node ids to sync: those listed in `nodes`, then those of `node_types` in tree order. */
  ids: string[];
  /** How many tree nodes each of `node_types` adds (before removing the ids already listed). */
  byType: Record<string, number>;
}

/** The nodes to sync: `nodes` of the config, plus every node of the trees whose type is in
 * `node_types`. `supportedTypes` is what trendStats accepts (marketInfo); empty: not checked. */
export function selectNodes(config: Config, trees: any, supportedTypes: string[]): NodeSelection {
  const unsupported = config.nodeTypes.filter((t) => supportedTypes.length && !supportedTypes.includes(t));
  if (unsupported.length) {
    throw new ConfigError(`node_types: ${unsupported.join(", ")} not accepted by ${ENDPOINT} (it accepts: ${supportedTypes.join(", ")})`);
  }
  const ids = config.nodes.map((n) => n.id);
  const seen = new Set(ids);
  const byType: Record<string, number> = Object.fromEntries(config.nodeTypes.map((t) => [t, 0]));
  if (config.nodeTypes.length) {
    for (const n of treeNodes(trees)) {
      if (!(n.type in byType)) continue;
      byType[n.type]!++;
      if (!seen.has(n.id)) {
        seen.add(n.id);
        ids.push(n.id);
      }
    }
  }
  return { ids, byType };
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
}

function endOfMonth(day: string): string {
  const d = new Date(Date.parse(day));
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

/** "day_20260101" -> "2026-01-01"; a YYYY-MM-DD date is returned as it is; anything else: undefined. */
export function periodDay(p: string): string | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  const m = /_(\d{4})(\d{2})(\d{2})$/.exec(p);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}

export function normalisePeriods(response: any): Period[] {
  const out: Period[] = [];
  for (const r of response?.results ?? []) {
    const type = r.periodType as PeriodType;
    if (!["day", "week", "month"].includes(type)) continue;
    const firstDay: string | undefined = r.firstDay ?? periodDay(String(r.id ?? ""));
    if (!firstDay) continue;
    const lastDay: string = r.lastDay || (type === "day" ? firstDay : type === "week" ? addDays(firstDay, 6) : endOfMonth(firstDay));
    out.push({
      id: r.id ?? `${type}_${firstDay.replaceAll("-", "")}`,
      periodType: type,
      firstDay,
      lastDay,
      published: r.published !== false,
      availablePlatforms: r.availablePlatforms ?? [],
    });
  }
  return out.sort((a, b) => a.periodType.localeCompare(b.periodType) || a.firstDay.localeCompare(b.firstDay));
}

export async function getPeriods(client: Client, market: string): Promise<Period[]> {
  return normalisePeriods(await client.post(`/api/${enc(market)}/periods`));
}

/** The trendStats part of marketInfo, or an error if the account can't use it on this market. */
export function trendEndpoint(info: any): any {
  const ep = info?.statsEndpoints?.[ENDPOINT];
  if (!ep) throw new ConfigError(`the market offers no ${ENDPOINT} endpoint (\`npm run gemius -- info\` shows what it offers)`);
  if (ep.accessible === false) throw new ConfigError(`${ENDPOINT} is not accessible to this API key on this market`);
  return ep;
}

export interface MetricChoice {
  id: string;
  label: string;
  modifiers: string[];
  accessible: boolean;
  inAll: boolean; // part of `metrics: all`
}

/** Every metric the trendStats endpoint lists, with what `metrics: all` does with it. */
export function endpointMetrics(info: any): MetricChoice[] {
  const ep = trendEndpoint(info);
  const defs = new Map<string, any>((info?.metrics?.values ?? []).map((m: any) => [m.id, m]));
  return (ep.metrics ?? []).map((m: any) => {
    const def = defs.get(m.id);
    const accessible = def?.accessible !== false;
    return {
      id: m.id,
      label: def?.label ?? m.id,
      modifiers: m.modifiers ?? def?.availableModifiers ?? [],
      accessible,
      inAll: accessible && !isSelectionRelative(m.id),
    };
  });
}

/** The metric strings to request, per period type. Days never get `#avg_daily` (it equals the value). */
export function resolveMetrics(info: any, config: Config): Record<PeriodType, string[]> {
  const available = endpointMetrics(info);
  let base: string[];
  if (config.metrics === "all") {
    base = available.filter((m) => m.inAll).flatMap((m) => [m.id, ...(m.modifiers.includes("avg_daily") ? [`${m.id}#avg_daily`] : [])]);
    if (!base.length) throw new ConfigError(`no metric accessible on ${ENDPOINT} (\`npm run gemius -- info\` lists them)`);
  } else {
    const byId = new Map(available.map((m) => [m.id, m]));
    for (const s of config.metrics) {
      const [id, modifier] = s.split("#") as [string, string | undefined];
      const m = byId.get(id);
      if (!m) throw new ConfigError(`metrics: ${id} is not offered by ${ENDPOINT} on this market (\`info\` lists them)`);
      if (!m.accessible) throw new ConfigError(`metrics: ${id} is not accessible to this API key`);
      if (modifier && modifier !== "normal" && !m.modifiers.includes(modifier)) {
        throw new ConfigError(`metrics: ${id} has no modifier ${modifier} (it has: ${m.modifiers.join(", ") || "none"})`);
      }
    }
    base = config.metrics;
  }
  const days = base.filter((m) => !m.includes("#"));
  return { day: days, week: base, month: base };
}

/** The platforms to request: the configured ones, or every accessible platform of trendStats. */
export function resolvePlatforms(info: any, config: Config): string[] {
  const ep = trendEndpoint(info);
  const blocked = new Set((info?.platforms ?? []).filter((p: any) => p.accessible === false).map((p: any) => p.id));
  const offered: string[] = (ep.platforms ?? []).filter((p: string) => !blocked.has(p));
  if (config.platforms === "all") {
    if (!offered.length) throw new ConfigError(`no platform accessible on ${ENDPOINT}`);
    return offered;
  }
  const bad = config.platforms.filter((p) => !offered.includes(p));
  if (bad.length) throw new ConfigError(`platforms: ${bad.join(", ")} not offered by ${ENDPOINT} (it offers: ${offered.join(", ")})`);
  return config.platforms;
}

export async function saveMeta(dataDir: string, name: string, data: unknown): Promise<void> {
  const dir = join(dataDir, "meta");
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(`${path}.part`, JSON.stringify(data, null, 2) + "\n");
  await rename(`${path}.part`, path);
}
