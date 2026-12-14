// Paths and credentials. Credentials never come from the repository: they are read from a key file
// outside it (KEY=VALUE lines, see keyFileFor), or else from environment variables of the same names:
//   ASC_KEY_ID            API key ID, e.g. 2X9R4HXF34
//   ASC_ISSUER_ID         issuer ID (team keys; leave unset for an individual key)
//   ASC_PRIVATE_KEY_PATH  path to the AuthKey_<KEY_ID>.p8 file downloaded from App Store Connect
//   ASC_APP_ID            the app's Apple ID (numeric, App Store Connect > App Information)
//   ASC_DATA_DIR          optional: the data directory (default: data/appstore-connect/ at the repository root)

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** sync/appstore-connect/, whether running from src/ (tsx) or dist/ (built). */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");
export const DEFAULT_CONFIG_FILE = resolve(PACKAGE_DIR, "config.yaml");

export class ConfigError extends Error {}

/** Where the key files are: one per API key, ~/.appstoreconnect/<name>.env. */
export const KEY_DIR = join(homedir(), ".appstoreconnect");

/** The key file a command uses unless told otherwise: the Admin key only to create requests,
 * the Sales and Reports key for everything else. */
export function keyFileFor(command: string): string {
  return join(KEY_DIR, command === "create" ? "admin.env" : "reports.env");
}

/** KEY=VALUE pairs of a key file. Blank lines, # comments and an `export ` prefix are allowed;
 * quotes around a value are removed; $HOME, ${HOME} and a leading ~ are expanded. */
export function parseKeyFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    value = expandHome(value.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, homedir()));
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

/** Loads a key file into `env`: its values replace those already there (the command chose that key).
 * With `required` false, a missing file is not an error: the environment is used as it is. */
export function loadKeyFile(path: string, env: NodeJS.ProcessEnv = process.env, required = true): boolean {
  const file = expandHome(path);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    if (required) throw new ConfigError(`key file not found: ${file}`);
    return false;
  }
  Object.assign(env, parseKeyFile(text));
  return true;
}

export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(expandHome(env.ASC_DATA_DIR || resolve(REPO_ROOT, "data", "appstore-connect")));
}

export interface Credentials {
  keyId: string;
  issuerId?: string; // undefined for an individual key
  privateKey: string; // PEM (PKCS#8), the content of the .p8 file
}

export function credentialsFromEnv(env: NodeJS.ProcessEnv = process.env): Credentials {
  const missing = ["ASC_KEY_ID", "ASC_PRIVATE_KEY_PATH"].filter((v) => !env[v]);
  if (missing.length) throw new ConfigError(`Missing environment variable(s): ${missing.join(", ")}`);
  const keyPath = expandHome(env.ASC_PRIVATE_KEY_PATH!);
  let isFile = false;
  try {
    isFile = statSync(keyPath).isFile();
  } catch {
    // reported below
  }
  if (!isFile) throw new ConfigError(`ASC_PRIVATE_KEY_PATH: no such file: ${keyPath}`);
  return {
    keyId: env.ASC_KEY_ID!,
    issuerId: env.ASC_ISSUER_ID || undefined,
    privateKey: readFileSync(keyPath, "utf8"),
  };
}

export interface Config {
  /** The reports to sync, by the names the API lists them under. */
  reports: string[];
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
  const unknown = Object.keys(raw).filter((k) => k !== "reports");
  if (unknown.length) fail(`unknown field(s): ${unknown.join(", ")}`);
  const reports = raw.reports;
  if (!Array.isArray(reports) || !reports.length) fail("reports: a non-empty list of report names");
  const seen = new Map<string, string>();
  for (const [i, name] of reports.entries()) {
    if (typeof name !== "string" || !name.trim()) fail(`reports[${i}]: a report name, e.g. App Opt In`);
    // The same report however it is written (case, spacing and punctuation ignored, as when matching names).
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key)) fail(`reports: ${name.trim()} is listed twice (also as ${seen.get(key)})`);
    seen.set(key, name.trim());
  }
  return { reports: [...seen.values()] };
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
