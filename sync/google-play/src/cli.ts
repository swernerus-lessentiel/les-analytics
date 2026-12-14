#!/usr/bin/env node
// play-sync: the Google Play Console reports (its Cloud Storage bucket) -> the local data directory (data/google-play/).

import { parseArgs } from "node:util";
import { ApiError, Client, googleAuthHeaders } from "./client.js";
import {
  ConfigError,
  DEFAULT_CONFIG_FILE,
  DEFAULT_KEY_FILE,
  dataDir,
  keyFileAccount,
  loadConfig,
  normBucket,
  normReport,
  resolveKeyFile,
} from "./config.js";
import { readManifest, writeManifest } from "./manifest.js";
import { showStatus } from "./status.js";
import { readIndex } from "./store.js";
import { runSync } from "./sync.js";
import { buildTables } from "./tables.js";

const USAGE = `Usage: npm run play -- <command> [options]

Commands:
  status    (default) The bucket's folders, and for the folders in the sync list: the files, apps,
            months and dimensions in the bucket, and how many are stored up to date. Read-only.
  sync      Download every file of the sync list that is new or was rewritten, rebuild the tables.
            --report FOLDER   only this bucket folder (repeatable) instead of the list, e.g. stats/installs
  tables    Rebuild the tables and manifest from raw/ without calling the API.

Options:
  --key-file PATH   the service account's JSON key (default $GOOGLE_PLAY_KEY_FILE, else
                    ~/.googleplay/service-account.json if it exists, else Application Default Credentials)
  --bucket NAME     the bucket (default: bucket in the config)
  --data-dir DIR    the data directory (default $GOOGLE_PLAY_DATA_DIR, else data/google-play/ at the repo root)
  --config PATH     the config (default sync/google-play/config.yaml)

Credentials: see sync/google-play/README.md and sync/google-play/src/config.ts.`;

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
      "key-file": { type: "string" },
      bucket: { type: "string" },
      "data-dir": { type: "string" },
      config: { type: "string" },
      report: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "status";
  if (values.help || !["status", "sync", "tables"].includes(command)) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const dir = values["data-dir"] ? dataDir({ GOOGLE_PLAY_DATA_DIR: values["data-dir"] }) : dataDir();

  if (command === "tables") {
    const stored = await readManifest(dir);
    const bucket = values.bucket ? normBucket(values.bucket) : stored?.bucket;
    if (!bucket) throw new ConfigError(`nothing stored in ${dir} yet: run sync first`);
    const index = await readIndex(dir, bucket);
    const tables = await buildTables(dir, index);
    for (const t of tables) console.log(`${t.file}: ${t.rows} rows, ${t.first_date ?? "-"} -> ${t.last_date ?? "-"}`);
    await writeManifest(dir, index, tables);
    return 0;
  }

  const config = loadConfig(values.config ?? DEFAULT_CONFIG_FILE);
  const bucket = values.bucket ? normBucket(values.bucket) : config.bucket;
  const reports = values.report?.map(normReport) ?? config.reports;
  const keyFile = resolveKeyFile(values["key-file"] ?? process.env.GOOGLE_PLAY_KEY_FILE);
  console.log(
    keyFile
      ? `Service account ${keyFileAccount(keyFile) ?? "(unknown)"} from ${keyFile}`
      : `No key file at ${DEFAULT_KEY_FILE}: using Application Default Credentials`,
  );
  const client = new Client(bucket, googleAuthHeaders(keyFile));

  if (command === "sync") {
    console.log(`${new Date().toISOString()} sync of ${reports.join(", ")} from gs://${bucket}/ into ${dir}`);
    const result = await runSync({ client, dataDir: dir, reports, packages: config.packages });
    return result.status === "ok" ? 0 : 1;
  }
  await showStatus(client, { dataDir: dir, reports, packages: config.packages });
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
