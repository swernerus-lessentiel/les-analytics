// The raw part of the data directory: a copy of the bucket's files, as Google wrote them.
//
//   raw/<object name>     e.g. raw/stats/installs/installs_lu.example.app_202611_app_version.csv
//   raw/index.json        per file: the generation stored, size, MD5, when Google wrote it, when downloaded
//
// Google rewrites the current month's files every day (and may restate older ones): a file whose
// generation in the bucket differs from the one stored is downloaded again and replaces it. Each file is
// written whole (to a .part file first), then recorded in index.json; a file not in the index, or whose
// generation differs, is downloaded at the next run. Files removed from the bucket are kept here.

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { BucketObject, Client } from "./client.js";

export const FORMAT_VERSION = 1;

export interface IndexEntry {
  generation: string;
  size: number;
  md5: string | null;
  updated: string; // when Google last wrote it
  downloaded_at: string;
}

export interface RawIndex {
  format_version: number;
  bucket: string;
  objects: Record<string, IndexEntry>; // by object name
}

/** What a report file's name says: <type>_<package>_<YYYYMM>[_<dimension>].csv, e.g.
 * installs_lu.example.app_202611_app_version.csv. */
export interface FileInfo {
  name: string; // the object name
  report: string; // the bucket folder, e.g. stats/installs
  type: string; // e.g. installs
  pkg: string; // the app's package name
  month: string; // YYYY-MM
  dimension: string; // e.g. app_version, country, overview; "" when the name has none
}

/** Reads a report file's name; undefined if it doesn't follow the pattern. The type is expected to be
 * the folder's last part (stats/installs -> installs_...); other names are read with the type as the
 * part before the first underscore. */
export function parseFileName(name: string): FileInfo | undefined {
  const report = dirname(name);
  const file = basename(name);
  const folderType = basename(report);
  const rest = /^(.+?)_(\d{4})(\d{2})(?:_([A-Za-z0-9_]+))?\.csv$/;
  let type: string;
  let tail: string;
  if (file.startsWith(`${folderType}_`)) {
    type = folderType;
    tail = file.slice(folderType.length + 1);
  } else {
    const i = file.indexOf("_");
    if (i <= 0) return undefined;
    type = file.slice(0, i);
    tail = file.slice(i + 1);
  }
  const m = tail.match(rest);
  if (!m) return undefined;
  return { name, report, type, pkg: m[1]!, month: `${m[2]}-${m[3]}`, dimension: m[4] ?? "" };
}

export const rawPath = (dataDir: string, name: string) => join(dataDir, "raw", ...name.split("/"));
const indexPath = (dataDir: string) => join(dataDir, "raw", "index.json");

async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.part`, data);
  await rename(`${path}.part`, path); // only complete files get the final name
}

export async function readIndex(dataDir: string, bucket: string): Promise<RawIndex> {
  const path = indexPath(dataDir);
  if (!existsSync(path)) return { format_version: FORMAT_VERSION, bucket, objects: {} };
  const index = JSON.parse(await readFile(path, "utf8")) as RawIndex;
  if (index.bucket !== bucket) {
    throw new Error(`${path} holds bucket ${index.bucket}, not ${bucket}: use another data directory (--data-dir)`);
  }
  return index;
}

/** True if the object is not stored at this generation. */
export function needsDownload(index: RawIndex, dataDir: string, obj: BucketObject): boolean {
  const entry = index.objects[obj.name];
  return !entry || entry.generation !== obj.generation || !existsSync(rawPath(dataDir, obj.name));
}

/** Downloads one object and records it in the index (written after each file). */
export async function store(client: Client, dataDir: string, index: RawIndex, obj: BucketObject): Promise<void> {
  const content = await client.download(obj);
  await writeAtomic(rawPath(dataDir, obj.name), content);
  index.objects[obj.name] = {
    generation: obj.generation,
    size: content.length,
    md5: obj.md5,
    updated: obj.updated,
    downloaded_at: new Date().toISOString(),
  };
  await writeAtomic(indexPath(dataDir), JSON.stringify(index, null, 2) + "\n");
}
