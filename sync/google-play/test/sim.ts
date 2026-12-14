// A simulated Google Cloud Storage JSON API (the subset play-sync uses), as a fetch function,
// with report files like the Play Console's (UTF-16 CSV with a byte order mark).

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Client, STORAGE_API } from "../src/client.js";

export const BUCKET = "pubsite_prod_rev_01234567890987654321";

/** UTF-16 little endian with a byte order mark, as Google writes its report files. */
export function utf16(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
}

/** An installs file: one row per day of the month and app version. */
export function installsCsv(pkg: string, month: string, days: number, versions = ["26111", "26112"]): string {
  const lines = ["Date,Package Name,App Version Code,Daily Device Installs,Daily Device Upgrades,Install events,Update events"];
  for (let d = 1; d <= days; d++) {
    for (const v of versions) lines.push(`${month}-${String(d).padStart(2, "0")},${pkg},${v},${d},${d * 10},${d + 1},${d * 10 + 1}`);
  }
  return lines.join("\n") + "\n";
}

interface SimObject {
  content: Buffer; // as served: decompressed
  stored: Buffer; // as stored, which size and MD5 describe: gzip-compressed when gzip
  gzip: boolean;
  generation: number;
  updated: string;
}

export class SimStorage {
  objects = new Map<string, SimObject>();
  /** Objects listed per page (small, to exercise pagination). */
  pageSize = 3;
  /** Answer every request with HTTP 403. */
  denied = false;
  /** Store new objects gzip-compressed (Content-Encoding: gzip), as the Play Console does. */
  gzip = false;
  /** An object served with content that doesn't match its MD5. */
  corrupt?: string;
  calls = 0;
  private generation = 1000;

  put(name: string, content: Buffer | string): void {
    const bytes = typeof content === "string" ? utf16(content) : content;
    this.objects.set(name, {
      content: bytes,
      stored: this.gzip ? gzipSync(bytes) : bytes,
      gzip: this.gzip,
      generation: this.generation++,
      updated: new Date().toISOString(),
    });
  }

  client(bucket = BUCKET): Client {
    return new Client(bucket, async () => ({ Authorization: "Bearer test-token" }), this.fetch, async () => {});
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  fetch: typeof fetch = async (input, init) => {
    this.calls++;
    const url = new URL(String(input));
    if (new Headers(init?.headers).get("authorization") !== "Bearer test-token") {
      return this.json(401, { error: { code: 401, message: "Anonymous caller" } });
    }
    if (this.denied) {
      return this.json(403, { error: { code: 403, message: "play-reports@x.iam.gserviceaccount.com does not have storage.objects.list access" } });
    }
    const base = new URL(STORAGE_API).pathname;
    const path = url.pathname.slice(base.length);
    const m = path.match(/^\/b\/([^/]+)\/o(?:\/(.+))?$/);
    if (!m || decodeURIComponent(m[1]!) !== BUCKET) return this.json(404, { error: { code: 404, message: "The specified bucket does not exist." } });
    if (m[2]) {
      const name = decodeURIComponent(m[2]);
      const obj = this.objects.get(name);
      if (!obj || url.searchParams.get("alt") !== "media") return this.json(404, { error: { code: 404, message: "No such object" } });
      if (url.searchParams.get("generation") !== String(obj.generation)) return this.json(404, { error: { code: 404, message: "No such object (generation)" } });
      const body = name === this.corrupt ? Buffer.concat([obj.content, Buffer.from("x")]) : obj.content;
      return new Response(new Uint8Array(body));
    }
    const prefix = url.searchParams.get("prefix") ?? "";
    const delimiter = url.searchParams.get("delimiter");
    const names = [...this.objects.keys()].filter((n) => n.startsWith(prefix)).sort();
    const items: string[] = [];
    const prefixes = new Set<string>();
    for (const n of names) {
      const rest = n.slice(prefix.length);
      if (delimiter && rest.includes(delimiter)) prefixes.add(prefix + rest.slice(0, rest.indexOf(delimiter) + 1));
      else items.push(n);
    }
    const start = Number(url.searchParams.get("pageToken") ?? 0);
    const end = start + this.pageSize;
    return this.json(200, {
      kind: "storage#objects",
      items: items.slice(start, end).map((n) => {
        const o = this.objects.get(n)!;
        return {
          name: n,
          bucket: BUCKET,
          generation: String(o.generation),
          size: String(o.stored.length),
          md5Hash: createHash("md5").update(o.stored).digest("base64"),
          ...(o.gzip ? { contentEncoding: "gzip" } : {}),
          updated: o.updated,
        };
      }),
      ...(start === 0 && prefixes.size ? { prefixes: [...prefixes] } : {}),
      ...(end < items.length ? { nextPageToken: String(end) } : {}),
    });
  };
}
