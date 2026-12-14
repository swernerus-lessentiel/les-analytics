// Paths, the API key and config.yaml.
//
// The API key never comes from the repository: it is read from a key file outside it
// (~/.gemius/api.env by default, KEY=VALUE lines), or else from the environment:
//   GEMIUS_API_KEY    the Audience API key, generated at https://e.gemius.com/account/api
//   GEMIUS_DATA_DIR   optional: the data directory (default: data/gemius/ at the repository root)

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** sync/gemius/, whether running from src/ (tsx) or dist/ (built). */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");
export const DEFAULT_CONFIG_FILE = resolve(PACKAGE_DIR, "config.yaml");
export const DEFAULT_KEY_FILE = join(homedir(), ".gemius", "api.env");

export class ConfigError extends Error {}

export const PERIOD_TYPES = ["day", "week", "month"] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];

export interface NodeConfig {
  id: string;
  name?: string;
}

export interface Config {
  market: string;
  start: string; // YYYY-MM-DD
  periodTypes: PeriodType[];
  metrics: "all" | string[];
  platforms: "all" | string[];
  filters: Record<string, unknown>;
  nodes: NodeConfig[];
  /** Node types (e.g. domain, service_3): every node of these types in the trees is synced too. */
  nodeTypes: string[];
  /** Least time between two API requests, in seconds. */
  requestIntervalSeconds: number;
}

export const DEFAULT_REQUEST_INTERVAL_SECONDS = 5;

export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

export function dataDir(override?: string, env: NodeJS.ProcessEnv = process.env): string {
  return resolve(expandHome(override || env.GEMIUS_DATA_DIR || resolve(REPO_ROOT, "data", "gemius")));
}

/** KEY=VALUE pairs. Blank lines, # comments and an `export ` prefix are allowed; quotes are removed. */
export function parseKeyFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

/** The API key: from the key file if it exists (it must when `required`), else GEMIUS_API_KEY. */
export function loadApiKey(path: string, required: boolean, env: NodeJS.ProcessEnv = process.env): { key: string; source: string } {
  const file = expandHome(path);
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    if (required) throw new ConfigError(`key file not found: ${file}`);
  }
  if (text !== undefined) {
    const key = parseKeyFile(text).GEMIUS_API_KEY;
    if (!key) throw new ConfigError(`GEMIUS_API_KEY not found in ${file}`);
    return { key, source: file };
  }
  if (env.GEMIUS_API_KEY) return { key: env.GEMIUS_API_KEY, source: "the environment (GEMIUS_API_KEY)" };
  throw new ConfigError(`no API key: create ${file} with a line GEMIUS_API_KEY=..., or set GEMIUS_API_KEY`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isDate(s: unknown): s is string {
  return typeof s === "string" && DATE.test(s) && !Number.isNaN(Date.parse(s));
}

function stringList(value: unknown, field: string): "all" | string[] {
  if (value === undefined || value === "all") return "all";
  if (Array.isArray(value) && value.length && value.every((v) => typeof v === "string" && v)) return value;
  throw new ConfigError(`${field}: \`all\` or a non-empty list of names`);
}

/** Checks config.yaml's content and returns it in a normalised form. */
export function parseConfig(text: string, source = "config.yaml"): Config {
  let raw: any;
  try {
    raw = parse(text) ?? {};
  } catch (err) {
    throw new ConfigError(`${source}: ${(err as Error).message}`);
  }
  const fail = (msg: string): never => {
    throw new ConfigError(`${source}: ${msg}`);
  };
  if (typeof raw !== "object" || Array.isArray(raw)) fail("expected a mapping of fields");
  if (typeof raw.market !== "string" || !/^[a-z]{2,3}$/i.test(raw.market)) fail("market: an ISO code such as lu");
  // YAML reads an unquoted 2026-01-01 as a date.
  const start = raw.start instanceof Date ? raw.start.toISOString().slice(0, 10) : raw.start;
  if (!isDate(start)) fail("start: a date, YYYY-MM-DD");
  const periodTypes = raw.period_types ?? [...PERIOD_TYPES];
  if (!Array.isArray(periodTypes) || !periodTypes.length || periodTypes.some((p) => !PERIOD_TYPES.includes(p))) {
    fail(`period_types: a list of ${PERIOD_TYPES.join(", ")}`);
  }
  const filters = raw.filters ?? {};
  if (typeof filters !== "object" || Array.isArray(filters)) fail("filters: a mapping, e.g. {geoTypes: [domestic]}");
  for (const key of ["publishers", "publisherGroups", "metrics", "platforms", "firstDay", "lastDay", "periodType"]) {
    if (key in filters) fail(`filters: ${key} is set by gemius-sync, not in filters`);
  }
  const nodesRaw = raw.nodes ?? [];
  if (!Array.isArray(nodesRaw)) fail("nodes: a list of {id, name}");
  const nodes: NodeConfig[] = nodesRaw.map((n: any, i: number) => {
    const id = typeof n === "object" && n !== null ? n.id : n;
    if (!(typeof id === "number" || (typeof id === "string" && /^\d+$/.test(id)))) fail(`nodes[${i}]: id must be a numeric node id`);
    const name = typeof n === "object" && n !== null && n.name != null ? String(n.name) : undefined;
    return { id: String(id), name };
  });
  const seen = new Set<string>();
  for (const n of nodes) {
    if (seen.has(n.id)) fail(`nodes: ${n.id} is listed twice`);
    seen.add(n.id);
  }
  const nodeTypes = raw.node_types ?? [];
  if (!Array.isArray(nodeTypes) || nodeTypes.some((t) => typeof t !== "string" || !t)) {
    fail("node_types: a list of node types, e.g. [domain, application, service_3]");
  }
  if (new Set(nodeTypes).size !== nodeTypes.length) fail("node_types: a type is listed twice");
  const interval = raw.request_interval_seconds ?? DEFAULT_REQUEST_INTERVAL_SECONDS;
  if (typeof interval !== "number" || !Number.isFinite(interval) || interval < 0) {
    fail("request_interval_seconds: a number of seconds, 0 or more");
  }
  return {
    market: raw.market.toLowerCase(),
    start,
    periodTypes: PERIOD_TYPES.filter((p) => periodTypes.includes(p)),
    metrics: stringList(raw.metrics, "metrics"),
    platforms: stringList(raw.platforms, "platforms"),
    filters,
    nodes,
    nodeTypes,
    requestIntervalSeconds: interval,
  };
}

export function loadConfig(path: string): Config {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`config file not found: ${path}`);
  }
  return parseConfig(text, path);
}
