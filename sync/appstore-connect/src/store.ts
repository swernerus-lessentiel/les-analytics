// The raw part of the data directory: every file Apple delivered, as delivered.
//
//   raw/<report>/<access type>/<request id>/<granularity>/
//       <processing date>_<instance id>_<n>.gz   segment n of a report instance (gzipped, tab-separated)
//       <processing date>_<instance id>.json     what the instance is (InstanceMeta); written last,
//                                                 so an instance without it is incomplete and ignored
//
// Apple deletes instances 35 days after creating them: nothing here is ever deleted or rewritten,
// and an instance whose .json exists is never downloaded again.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, type Client, type Resource } from "./client.js";
import { accessType, type Granularity, reportSlug } from "./requests.js";

export const FORMAT_VERSION = 1;

export interface SegmentMeta {
  file: string; // file name, in the same folder
  checksum: string | null; // MD5 given by Apple
  bytes: number;
}

export interface InstanceMeta {
  format_version: number;
  report_name: string; // as the API lists it
  report_slug: string;
  report_id: string;
  category: string | null;
  request_id: string;
  access_type: string;
  granularity: string;
  processing_date: string; // YYYY-MM-DD
  instance_id: string;
  segments: SegmentMeta[];
  downloaded_at: string;
}

/** A stored instance: its metadata and the folder it is in. */
export interface StoredInstance {
  meta: InstanceMeta;
  dir: string;
}

const safe = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_");

export const rawDir = (dataDir: string, slug?: string) => (slug ? join(dataDir, "raw", slug) : join(dataDir, "raw"));

async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  await writeFile(`${path}.part`, data);
  await rename(`${path}.part`, path); // only complete files get the final name
}

/** Downloads every instance of `report` (in request `req`) not stored yet. Returns how many. */
export async function downloadNewInstances(
  client: Client,
  dataDir: string,
  req: Resource,
  report: Resource,
  granularities: readonly Granularity[],
): Promise<number> {
  const name: string = report.attributes.name;
  const slug = reportSlug(name);
  let added = 0;
  for (const granularity of granularities) {
    const instances = await client.getAll(`/analyticsReports/${report.id}/instances`, {
      "filter[granularity]": granularity,
    });
    const dir = join(rawDir(dataDir, slug), safe(accessType(req)), safe(req.id), granularity);
    for (const inst of instances) {
      const pdate: string = inst.attributes.processingDate;
      const prefix = `${pdate}_${safe(inst.id)}`;
      const metaPath = join(dir, `${prefix}.json`);
      if (existsSync(metaPath)) continue; // already downloaded
      // Segment URLs are valid for 5 minutes: list them, then download right away. All segments
      // are fetched and checked before any is written, so an instance is stored whole or not at all.
      const segments = await client.getAll(`/analyticsReportInstances/${inst.id}/segments`);
      const contents: Buffer[] = [];
      for (const seg of segments) {
        const content = await client.download(seg.attributes.url);
        const checksum: string | undefined = seg.attributes.checksum;
        if (checksum && createHash("md5").update(content).digest("hex") !== checksum) {
          throw new ApiError(`checksum mismatch for segment ${seg.id} of instance ${inst.id}`);
        }
        contents.push(content);
      }
      await mkdir(dir, { recursive: true });
      const segMeta: SegmentMeta[] = [];
      for (const [n, content] of contents.entries()) {
        const file = `${prefix}_${n}.gz`;
        await writeAtomic(join(dir, file), content);
        segMeta.push({ file, checksum: segments[n]?.attributes.checksum ?? null, bytes: content.length });
      }
      const meta: InstanceMeta = {
        format_version: FORMAT_VERSION,
        report_name: name,
        report_slug: slug,
        report_id: report.id,
        category: report.attributes.category ?? null,
        request_id: req.id,
        access_type: accessType(req),
        granularity,
        processing_date: pdate,
        instance_id: inst.id,
        segments: segMeta,
        downloaded_at: new Date().toISOString(),
      };
      await writeAtomic(metaPath, JSON.stringify(meta, null, 2) + "\n"); // written last: marks it complete
      added++;
    }
  }
  return added;
}

/** Every complete instance stored for a report. */
export async function storedInstances(dataDir: string, slug: string): Promise<StoredInstance[]> {
  const root = rawDir(dataDir, slug);
  if (!existsSync(root)) return [];
  const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith(".json"));
  const out: StoredInstance[] = [];
  for (const file of files.sort()) {
    const path = join(root, file);
    const meta = JSON.parse(await readFile(path, "utf8")) as InstanceMeta;
    out.push({ meta, dir: join(path, "..") });
  }
  return out;
}

/** The reports (folder names) with stored data. */
export async function storedReports(dataDir: string): Promise<string[]> {
  const root = rawDir(dataDir);
  if (!existsSync(root)) return [];
  return (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}
