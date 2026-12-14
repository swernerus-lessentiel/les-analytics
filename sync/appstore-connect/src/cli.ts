#!/usr/bin/env node
// asc-sync: App Store Connect analytics reports -> the local data directory (data/appstore-connect/).

import { parseArgs } from "node:util";
import { ApiError, Client } from "./client.js";
import {
  ConfigError,
  credentialsFromEnv,
  DEFAULT_CONFIG_FILE,
  dataDir,
  keyFileFor,
  loadConfig,
  loadKeyFile,
} from "./config.js";
import { writeManifest } from "./manifest.js";
import { createMissing, findRequests, GRANULARITIES, type Granularity, reportSlug } from "./requests.js";
import { showStatus } from "./status.js";
import { storedReports } from "./store.js";
import { runSync } from "./sync.js";
import { buildTables, type TableSummary } from "./tables.js";

const USAGE = `Usage: npm run asc -- <command> [options]

Commands:
  status    (default) The app's report requests, every report the API offers (exact names),
            and for the reports in the sync list, the files available and stored. Read-only.
  create    Create the missing report requests (snapshot and ongoing). Admin key; once.
            --new-snapshot  also request a new snapshot if one exists (e.g. to fill a gap)
  sync      Download every new file of the reports in the sync list, rebuild their tables.
            --report NAME        only this report (repeatable) instead of the list
            --granularity G      only DAILY, WEEKLY or MONTHLY (repeatable; default all)
  tables    Rebuild the tables and manifest from raw/ without calling the API.
            --report NAME        only this report (repeatable; default every stored report)

Options:
  --key-file PATH      the key file (default $ASC_KEY_FILE, else ~/.appstoreconnect/admin.env for
                       create and ~/.appstoreconnect/reports.env for the others; without a file,
                       the environment variables of the same names are used)
  --app-id ID          the app's Apple ID (default $ASC_APP_ID)
  --data-dir DIR       the data directory (default $ASC_DATA_DIR, else data/appstore-connect/ at the repo root)
  --config PATH        the config with the sync list (default sync/appstore-connect/config.yaml)
  --filter TEXT        status: only list reports whose name contains TEXT

Key files and credentials: see sync/appstore-connect/src/config.ts.`;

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
      "app-id": { type: "string" },
      "key-file": { type: "string" },
      "data-dir": { type: "string" },
      config: { type: "string" },
      report: { type: "string", multiple: true },
      granularity: { type: "string", multiple: true },
      filter: { type: "string" },
      "new-snapshot": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "status";
  if (values.help || !["status", "create", "sync", "tables"].includes(command)) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  // The key file: chosen with --key-file or ASC_KEY_FILE (then it must exist), else the default
  // for the command (used if it exists). `tables` doesn't call the API, but reads ASC_APP_ID from it.
  const chosen = values["key-file"] ?? process.env.ASC_KEY_FILE;
  const keyFile = chosen ?? keyFileFor(command);
  const keyLoaded = loadKeyFile(keyFile, process.env, Boolean(chosen));
  const dir = values["data-dir"] ? dataDir({ ASC_DATA_DIR: values["data-dir"] }) : dataDir();

  if (command === "tables") {
    const slugs = values.report?.map(reportSlug) ?? (await storedReports(dir));
    const rebuilt = new Map<string, TableSummary[]>();
    for (const slug of slugs) {
      const tables = await buildTables(dir, slug);
      rebuilt.set(slug, tables);
      for (const t of tables) console.log(`${t.file}: ${t.rows} rows, ${t.first_date ?? "-"} -> ${t.last_date ?? "-"}`);
    }
    await writeManifest(dir, values["app-id"] ?? process.env.ASC_APP_ID, rebuilt);
    return 0;
  }

  const appId = values["app-id"] ?? process.env.ASC_APP_ID;
  const where = keyLoaded ? `the key file ${keyFile}` : `the environment (no key file at ${keyFile})`;
  if (!appId) throw new ConfigError(`ASC_APP_ID not found in ${where}; or pass --app-id`);
  let creds;
  try {
    creds = credentialsFromEnv();
  } catch (err) {
    throw err instanceof ConfigError ? new ConfigError(`${err.message} (read from ${where})`) : err;
  }
  console.log(`Key ${creds.keyId} from ${keyLoaded ? keyFile : "the environment"}`);
  const client = new Client(creds);
  const syncList = values.report ?? loadConfig(values.config ?? DEFAULT_CONFIG_FILE).reports;

  if (command === "sync") {
    const bad = (values.granularity ?? []).filter((g) => !(GRANULARITIES as readonly string[]).includes(g));
    if (bad.length) throw new ConfigError(`unknown granularity: ${bad.join(", ")} (DAILY, WEEKLY or MONTHLY)`);
    if (!syncList.length) throw new ConfigError("no report to sync: the list is empty");
    console.log(`${new Date().toISOString()} sync of ${syncList.length} report(s) for app ${appId} into ${dir}`);
    const result = await runSync({
      client,
      appId,
      dataDir: dir,
      names: syncList,
      granularities: (values.granularity as Granularity[] | undefined) ?? GRANULARITIES,
    });
    return result.status === "error" || result.status === "no_requests" ? 1 : 0;
  }

  if (command === "create") {
    const { created, errors } = await createMissing(client, appId, values["new-snapshot"]);
    for (const r of created) {
      console.log(`Created ${r.attributes.accessType} report request ${r.id}. Apple generates the first data within 24-48 hours.`);
    }
    for (const e of errors) console.error(e);
    if (!created.length && !errors.length) console.log("Nothing to create: the app already has an active snapshot and ongoing request.");
    console.log();
  }
  await showStatus(client, appId, await findRequests(client, appId), { dataDir: dir, syncList, filter: values.filter });
  return 0;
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
