// Paths, credentials and config.yaml.
//
// Credentials never come from the repository. play-sync reads the Google Cloud Storage bucket of the
// Play Console as a service account, with (in this order):
//   --key-file PATH or $GOOGLE_PLAY_KEY_FILE   the service account's JSON key (must exist)
//   ~/.googleplay/service-account.json         the default key file, used if it exists
//   Application Default Credentials            otherwise: $GOOGLE_APPLICATION_CREDENTIALS, or
//                                              `gcloud auth application-default login`, e.g. with
//                                              --impersonate-service-account (no key file)
// GOOGLE_PLAY_DATA_DIR: optional, the data directory (default: data/google-play/ at the repository root).

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** sync/google-play/, whether running from src/ (tsx) or dist/ (built). */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");
export const DEFAULT_CONFIG_FILE = resolve(PACKAGE_DIR, "config.yaml");
export const DEFAULT_KEY_FILE = join(homedir(), ".googleplay", "service-account.json");

export class ConfigError extends Error {}

export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(expandHome(env.GOOGLE_PLAY_DATA_DIR || resolve(REPO_ROOT, "data", "google-play")));
}

/** The key file to use, or undefined for Application Default Credentials. A key file chosen
 * explicitly (option or environment) must exist; the default one is used only if it exists. */
export function resolveKeyFile(chosen: string | undefined, fallback = DEFAULT_KEY_FILE): string | undefined {
  if (chosen) {
    const file = resolve(expandHome(chosen));
    if (!existsSync(file)) throw new ConfigError(`key file not found: ${file}`);
    return file;
  }
  return existsSync(fallback) ? fallback : undefined;
}

/** The service account's email in a JSON key file, for messages (null if unreadable). */
export function keyFileAccount(file: string): string | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")).client_email ?? null;
  } catch {
    return null;
  }
}

export interface Config {
  /** The bucket's name, e.g. pubsite_prod_rev_01234567890987654321 (no gs:// and no folder). */
  bucket: string;
  /** Folders of the bucket to keep a copy of, e.g. stats/installs (no leading or trailing slash). */
  reports: string[];
  /** Only the files of these apps (package names); empty: every app in the bucket. */
  packages: string[];
}

/** A bucket name as Play Console's "Copy Cloud Storage URI" gives it: gs:// and any folder removed. */
export function normBucket(value: string): string {
  return value.trim().replace(/^gs:\/\//, "").split("/")[0]!;
}

/** A folder of the bucket: no leading or trailing slash. */
export function normReport(value: string): string {
  return value.trim().replace(/^\/+|\/+$/g, "");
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
  const unknown = Object.keys(raw).filter((k) => !["bucket", "reports", "packages"].includes(k));
  if (unknown.length) fail(`unknown field(s): ${unknown.join(", ")}`);
  if (typeof raw.bucket !== "string" || !normBucket(raw.bucket)) {
    fail("bucket: the bucket's name, e.g. pubsite_prod_rev_01234567890987654321 (Play Console > Download reports)");
  }
  const bucket = normBucket(raw.bucket);
  if (!/^[a-z0-9][a-z0-9._-]{1,221}[a-z0-9]$/.test(bucket)) fail(`bucket: not a bucket name: ${raw.bucket}`);
  const list = (field: string, example: string): string[] => {
    const value = raw[field] ?? [];
    if (!Array.isArray(value)) fail(`${field}: a list, e.g. [${example}]`);
    const out: string[] = [];
    for (const [i, item] of (value as unknown[]).entries()) {
      if (typeof item !== "string" || !item.trim()) fail(`${field}[${i}]: e.g. ${example}`);
      const v = field === "reports" ? normReport(item as string) : (item as string).trim();
      if (out.includes(v)) fail(`${field}: ${v} is listed twice`);
      out.push(v);
    }
    return out;
  };
  const reports = list("reports", "stats/installs");
  if (!reports.length) fail("reports: a non-empty list of folders, e.g. [stats/installs]");
  return { bucket, reports, packages: list("packages", "lu.example.app") };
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
