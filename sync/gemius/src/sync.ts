// Keeps the data directory up to date: works out the nodes (those listed in config.yaml, plus every
// node of the trees of `node_types`), then for each period type fetches the published periods of the
// date range that miss a node (or a metric, or were fetched with other settings), then rebuilds
// the tables and the manifest. The same run does the initial download and the daily updates:
// nothing stored is fetched again, unless --force.

import { ApiError, type Client, RateLimited } from "./client.js";
import { type Config, ConfigError, type PeriodType } from "./config.js";
import { appendSyncLog, writeManifest } from "./manifest.js";
import {
  addDays,
  ENDPOINT,
  getMarketInfo,
  getPeriods,
  getTrees,
  resolveMetrics,
  resolvePlatforms,
  saveMeta,
  selectNodes,
  trendEndpoint,
} from "./market.js";
import { MAX_NODES, MAX_PERIODS, periodsInRange, planChunks } from "./plan.js";
import { Coverage, FORMAT_VERSION, type RawFile, saveRaw, settingsOf, signatureOf, storedFiles } from "./store.js";
import { buildTables, type TableSummary } from "./tables.js";

export type SyncStatus = "ok" | "rate_limited" | "error";

export interface SyncOptions {
  client: Client;
  config: Config;
  dataDir: string;
  from?: string; // default: config.start
  to?: string; // default: the last published period
  periodTypes?: PeriodType[]; // default: config.periodTypes
  nodes?: string[]; // only these of the configured nodes (default: all of them)
  force?: boolean; // fetch the range again even if stored
  dryRun?: boolean; // only say what would be fetched
  maxNodes?: number; // nodes per request (default MAX_NODES, the API's limit)
  log?: (line: string) => void;
}

export interface TypeResult {
  published_in_range: number;
  requests: number;
  periods_fetched: number;
  last_published: string | null;
  unpublished_in_range: number;
}

export interface SyncResult {
  status: SyncStatus;
  errors: string[];
  types: Partial<Record<PeriodType, TypeResult>>;
  tables: TableSummary[];
  api_requests: number;
}

export async function runSync(o: SyncOptions): Promise<SyncResult> {
  const log = o.log ?? console.log;
  const started = new Date();
  const { config, client } = o;
  const from = o.from ?? config.start;
  const types = o.periodTypes ?? config.periodTypes;
  const errors: string[] = [];
  let status: SyncStatus = "ok";
  const result: SyncResult["types"] = {};
  if (!config.nodes.length && !config.nodeTypes.length) {
    throw new ConfigError("no node to sync: add nodes or node_types to config.yaml (`npm run gemius -- nodes --search TEXT` finds node ids)");
  }
  let nodes: string[] = [];

  try {
    const info = await getMarketInfo(client, config.market);
    const periods = await getPeriods(client, config.market);
    if (!o.dryRun) {
      await saveMeta(o.dataDir, "market_info.json", info);
      await saveMeta(o.dataDir, "periods.json", periods);
    }
    const metrics = resolveMetrics(info, config);
    const platforms = resolvePlatforms(info, config);
    nodes = config.nodes.map((n) => n.id);
    if (config.nodeTypes.length) {
      // The trees of the last published day of the range: nodes are added and removed over time.
      const lastDay = periods.filter((p) => p.periodType === "day" && p.published && (!o.to || p.firstDay <= o.to)).at(-1)?.firstDay;
      const treeDay = lastDay ?? addDays(new Date().toISOString().slice(0, 10), -1);
      const trees = await getTrees(client, config.market, treeDay);
      if (!o.dryRun) await saveMeta(o.dataDir, "trees.json", trees);
      const selection = selectNodes(config, trees, trendEndpoint(info).nodeTypes ?? []);
      nodes = selection.ids;
      const counts = Object.entries(selection.byType).map(([t, n]) => `${t} ${n}`).join(", ");
      log(`Nodes: ${config.nodes.length} listed + node_types in the trees of ${treeDay} (${counts}) = ${nodes.length}`);
    }
    if (o.nodes) {
      const unknown = o.nodes.filter((n) => !nodes.includes(n));
      if (unknown.length) throw new ConfigError(`--node ${unknown.join(", ")}: not in config.yaml's nodes nor of its node_types`);
      nodes = nodes.filter((n) => o.nodes!.includes(n));
    }
    if (!nodes.length) throw new ConfigError("no node to sync: node_types matched no node in the trees");
    const signature = signatureOf(config);
    const coverage = new Coverage(await storedFiles(o.dataDir), signature, metrics);
    log(`Market ${config.market}, ${nodes.length} node(s), from ${from}${o.to ? ` to ${o.to}` : ""}${o.force ? " (force)" : ""}`);
    log(`Platforms: ${platforms.join(", ")}`);

    outer: for (const type of types) {
      const all = periods.filter((p) => p.periodType === type);
      const lastPublished = all.filter((p) => p.published).at(-1)?.firstDay ?? null;
      const plan = planChunks(
        periodsInRange(periods, type, from, o.to),
        nodes,
        platforms,
        o.force ? () => false : (id, n) => coverage.has(id, n),
        MAX_PERIODS[type],
        o.maxNodes ?? MAX_NODES,
      );
      const r: TypeResult = {
        published_in_range: plan.inRange.length,
        requests: 0,
        periods_fetched: 0,
        last_published: lastPublished,
        unpublished_in_range: plan.unpublished.length,
      };
      result[type] = r;
      const todo = new Set(plan.chunks.flatMap((c) => c.periods.map((p) => p.id))).size; // a run's batches share its periods
      const fetched = new Set<string>();
      log(
        `\n${type}: ${plan.inRange.length} published period(s) in range (last published ${lastPublished ?? "-"}), ` +
          `${todo} to fetch in ${plan.chunks.length} request(s); ${metrics[type].length} metric(s)`,
      );
      if (plan.noPlatform.length) {
        log(`  Skipped ${plan.noPlatform.length} period(s) where none of the platforms is available, e.g. ${plan.noPlatform[0]!.id}`);
      }
      for (const chunk of plan.chunks) {
        const firstDay = chunk.periods[0]!.firstDay;
        const lastDay = chunk.periods.at(-1)!.lastDay;
        const label = `  ${firstDay} -> ${lastDay}: ${chunk.periods.length} period(s), ${chunk.nodes.length} node(s)`;
        if (o.dryRun) {
          log(`${label} (dry run)`);
          continue;
        }
        const request = {
          ...config.filters,
          firstDay,
          lastDay,
          periodType: type,
          metrics: metrics[type],
          platforms: chunk.platforms,
          publishers: chunk.nodes,
        };
        try {
          const response = await client.post(`/api/${encodeURIComponent(config.market)}/${ENDPOINT}`, request);
          if (!Array.isArray(response?.trendStats)) throw new ApiError(`${ENDPOINT}: unexpected answer, no trendStats list`);
          const data: RawFile = {
            format_version: FORMAT_VERSION,
            fetched_at: new Date().toISOString(),
            market: config.market,
            signature,
            settings: settingsOf(config),
            period_type: type,
            periods: chunk.periods.map((p) => ({ id: p.id, firstDay: p.firstDay, lastDay: p.lastDay })),
            nodes: chunk.nodes,
            metrics: metrics[type],
            platforms: chunk.platforms,
            request,
            response,
          };
          await saveRaw(o.dataDir, data);
          r.requests++;
          for (const p of chunk.periods) fetched.add(p.id);
          r.periods_fetched = fetched.size;
          const rows = response.trendStats.filter((s: any) => s.nodeId != null);
          const seen = new Set(rows.map((s: any) => String(s.nodeId)));
          const absent = chunk.nodes.filter((n) => !seen.has(n));
          const listed = absent.length > 10 ? `${absent.slice(0, 10).join(", ")} and ${absent.length - 10} more` : absent.join(", ");
          log(`${label}, ${rows.length} row(s)${absent.length ? `; no data for ${absent.length} node(s): ${listed}` : ""}`);
          if (response.statsInfo?.privilegeFilteredResult) {
            log("  Note: the API filtered out media channels this key has no access to (statsInfo.privilegeFilteredResult).");
          }
        } catch (err) {
          if (err instanceof RateLimited) {
            log(`  Stopped: ${err.message}. What was fetched is kept; the next run continues.`);
            status = "rate_limited";
          } else {
            errors.push(`${type} ${firstDay} -> ${lastDay}: ${(err as Error).message}`);
            log(`  Error: ${(err as Error).message}`);
            status = "error";
          }
          break outer; // an error here is usually the same for every request: stop
        }
      }
    }
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    errors.push((err as Error).message);
    log(`Error: ${(err as Error).message}`);
    status = "error";
  }

  let tables: TableSummary[] = [];
  if (!o.dryRun) {
    tables = await buildTables(o.dataDir, signatureOf(config));
    await writeManifest(o.dataDir, config, tables);
    log("\nTables:");
    for (const t of tables) {
      log(`  ${t.file.padEnd(20)} ${String(t.rows).padStart(7)} row(s), ${t.nodes} node(s), ${t.first_period} -> ${t.last_period}`);
    }
    if (!tables.length) log("  none yet");
    await appendSyncLog(o.dataDir, {
      run_at: started.toISOString(),
      seconds: Math.round((Date.now() - started.getTime()) / 1000),
      status,
      api_requests: client.calls,
      from,
      to: o.to ?? null,
      force: Boolean(o.force),
      nodes: nodes.length,
      errors,
      types: result,
    });
  }
  log(`Status: ${status} (${client.calls} API requests)`);
  return { status, errors, types: result, tables, api_requests: client.calls };
}
