#!/usr/bin/env node
// gemius-sync: Gemius E API trend stats for the nodes of config.yaml -> the local data directory (data/gemius/).

import { parseArgs } from "node:util";
import { ApiError, Client } from "./client.js";
import {
  ConfigError,
  DEFAULT_CONFIG_FILE,
  DEFAULT_KEY_FILE,
  dataDir,
  isDate,
  loadApiKey,
  loadConfig,
  PERIOD_TYPES,
  type PeriodType,
} from "./config.js";
import { showInfo, showNodes } from "./discover.js";
import { writeManifest } from "./manifest.js";
import { signatureOf } from "./store.js";
import { runSync } from "./sync.js";
import { buildTables } from "./tables.js";

const USAGE = `Usage: npm run gemius -- <command> [options]

Commands:
  info      The markets, and for the configured market the trendStats metrics, platforms, filters,
            node types, and the published periods. Read-only.
  nodes     The configured nodes as the trees list them (name, type, parents), and how many
            nodes node_types selects. Read-only.
            --search TEXT     nodes whose name contains TEXT (or whose id is TEXT)
            --all             every node of the trees
            --day YYYY-MM-DD  the trees on that day (default: the last published day)
  sync      (default) Fetch what is missing for the configured nodes, rebuild the tables.
            --from YYYY-MM-DD  first day (default: start in config.yaml)
            --to YYYY-MM-DD    last day (default: the last published period)
            --period TYPE      only day, week or month (repeatable; default: period_types)
            --node ID          only this node of config.yaml's nodes or node_types (repeatable)
            --force            fetch the range again even if stored
            --dry-run          only show the requests a sync would make
  tables    Rebuild the tables and manifest from raw/ without calling the API.

Options:
  --config PATH    the config (default sync/gemius/config.yaml)
  --key-file PATH  the key file, a line GEMIUS_API_KEY=... (default $GEMIUS_KEY_FILE, else
                   ~/.gemius/api.env; without a file, the environment variable GEMIUS_API_KEY)
  --data-dir DIR   the data directory (default $GEMIUS_DATA_DIR, else data/gemius/ at the repo root)`;

function date(value: string | undefined, option: string): string | undefined {
  if (value !== undefined && !isDate(value)) throw new ConfigError(`${option}: a date, YYYY-MM-DD`);
  return value;
}

// Node 22 or later: older versions run, but silently wrong (Node 19 ignores readdir's `recursive`).
const NODE_MAJOR = Number(process.versions.node.split(".")[0]);
if (NODE_MAJOR < 22) {
  console.error(`Node 22 or later is needed; this is Node ${process.versions.node} (${process.execPath}).`);
  process.exit(1);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      "key-file": { type: "string" },
      "data-dir": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      period: { type: "string", multiple: true },
      node: { type: "string", multiple: true },
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
      search: { type: "string" },
      all: { type: "boolean" },
      day: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "sync";
  if (values.help || !["info", "nodes", "sync", "tables"].includes(command)) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const config = loadConfig(values.config ?? DEFAULT_CONFIG_FILE);
  const dir = dataDir(values["data-dir"]);

  if (command === "tables") {
    const tables = await buildTables(dir, signatureOf(config));
    await writeManifest(dir, config, tables);
    for (const t of tables) console.log(`${t.file}: ${t.rows} rows, ${t.nodes} node(s), ${t.first_period} -> ${t.last_period}`);
    if (!tables.length) console.log(`No data stored with the current settings in ${dir}`);
    return 0;
  }

  const chosen = values["key-file"] ?? process.env.GEMIUS_KEY_FILE;
  const { key, source } = loadApiKey(chosen ?? DEFAULT_KEY_FILE, Boolean(chosen));
  console.log(`API key from ${source}; at most 1 API request every ${config.requestIntervalSeconds} s`);
  const client = new Client(key, { minIntervalMs: config.requestIntervalSeconds * 1000 });

  if (command === "info") {
    await showInfo(client, config, dir);
    return 0;
  }
  if (command === "nodes") {
    await showNodes(client, config, dir, { search: values.search, all: values.all, day: date(values.day, "--day") });
    return 0;
  }

  const periods = values.period ?? [];
  const bad = periods.filter((p) => !(PERIOD_TYPES as readonly string[]).includes(p));
  if (bad.length) throw new ConfigError(`unknown period type: ${bad.join(", ")} (day, week or month)`);
  const from = date(values.from, "--from");
  const to = date(values.to, "--to");
  if (from && to && from > to) throw new ConfigError("--from is after --to");
  console.log(`${new Date().toISOString()} sync into ${dir}`);
  const result = await runSync({
    client,
    config,
    dataDir: dir,
    from,
    to,
    periodTypes: periods.length ? (periods as PeriodType[]) : undefined,
    nodes: values.node,
    force: values.force,
    dryRun: values["dry-run"],
  });
  return result.status === "error" ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    if (String(err?.code).startsWith("ERR_PARSE_ARGS")) {
      console.error(`${err.message}\n\n${USAGE}`);
      process.exit(2);
    }
    if (err instanceof ConfigError || err instanceof ApiError) {
      console.error(err instanceof ApiError ? `API error: ${err.message}` : err.message);
      process.exit(1);
    }
    throw err;
  },
);
