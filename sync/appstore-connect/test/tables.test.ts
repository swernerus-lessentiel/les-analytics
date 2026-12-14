import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runSync } from "../src/sync.js";
import { csvField, layerRequests, normDate, parseDelimited } from "../src/tables.js";
import { dateRange, SimApi } from "./sim.js";

const tempDir = () => mkdtemp(join(tmpdir(), "asc-sync-test-"));
const quiet = () => {};

/** Minimal CSV reader for the tables (they quote only when needed). */
function readCsv(text: string): Record<string, string>[] {
  const [header, ...rows] = parseDelimited(text, ",");
  return rows.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
}

test("parseDelimited: tabs, quotes, escaped quotes, CRLF, empty lines", () => {
  assert.deepEqual(parseDelimited("a\tb\n1\t2\n\n", "\t"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseDelimited('a,b\r\n"x, y","say ""hi"""\r\n', ","), [["a", "b"], ["x, y", 'say "hi"']]);
  assert.deepEqual(parseDelimited('a\tb\n"line\nbreak"\t2\n', "\t"), [["a", "b"], ["line\nbreak", "2"]]);
});

test("csvField quotes only when needed", () => {
  assert.equal(csvField("26.10"), "26.10");
  assert.equal(csvField('a,"b"'), '"a,""b"""');
});

test("normDate", () => {
  assert.equal(normDate("2026-12-05"), "2026-12-05");
  assert.equal(normDate("2026-12-05T00:00:00Z"), "2026-12-05");
  assert.equal(normDate("not a date"), "not a date");
});

test("layerRequests: newest snapshot first, then ongoing for later dates only", () => {
  const after = layerRequests([
    { id: "ong", access: "ONGOING", lastProcessing: "2024-04-07", dates: new Set(dateRange("2024-03-20", "2024-04-05")) },
    { id: "snapOld", access: "ONE_TIME_SNAPSHOT", lastProcessing: "2024-02-01", dates: new Set(dateRange("2024-01-01", "2024-01-31")) },
    { id: "snapNew", access: "ONE_TIME_SNAPSHOT", lastProcessing: "2024-03-31", dates: new Set(dateRange("2024-01-01", "2024-03-31")) },
  ]);
  assert.equal(after.get("snapNew"), null);
  assert.equal(after.get("snapOld"), "2024-03-31"); // fully covered by the newer snapshot
  assert.equal(after.get("ong"), "2024-03-31");
});

test("tables: overlap counted once, union of columns, multi-segment files, values kept as text", async () => {
  const dir = await tempDir();
  const api = new SimApi();
  api.requests = [
    { id: "snap", access: "ONE_TIME_SNAPSHOT", days: dateRange("2024-01-01", "2024-03-31") },
    { id: "ong", access: "ONGOING", days: dateRange("2024-03-20", "2024-04-05"), delay: 2 },
  ];
  // Two rows per day; the ongoing files have an extra column, and one value needs quoting.
  api.content = (report, date, rid) =>
    rid === "ong"
      ? `Date\tApp Version\tCounts\tTerritory\n${date}\t26.10\t7\tLU\n${date}\t26.9\t3\t"FR, BE"\n`
      : `Date\tApp Version\tCounts\n${date}\t26.10\t5\n${date}\t26.9\t1\n`;
  api.splitEvery = 7;
  await runSync({ client: api.client(), appId: "123", dataDir: dir, names: ["App Downloads Standard"], granularities: ["DAILY"], log: quiet });

  const rows = readCsv(await readFile(join(dir, "tables/app-downloads-standard/daily.csv"), "utf8"));
  assert.deepEqual(Object.keys(rows[0]!), ["Date", "App Version", "Counts", "Territory", "source_access_type", "source_request_id", "source_processing_date"]);
  const days = new Set(rows.map((r) => r.Date));
  assert.equal(days.size, 96, "2024-01-01 -> 2024-04-05");
  assert.equal(rows.length, 96 * 2, "each day once, from one request");
  const fromOngoing = rows.filter((r) => r.source_access_type === "ONGOING");
  assert.deepEqual([...new Set(fromOngoing.map((r) => r.Date))].sort(), dateRange("2024-04-01", "2024-04-05"));
  assert.ok(fromOngoing.some((r) => r.Territory === "FR, BE"));
  assert.ok(rows.filter((r) => r.source_access_type === "ONE_TIME_SNAPSHOT").every((r) => r.Territory === ""));
  assert.ok(rows.some((r) => r["App Version"] === "26.10"), "versions stay text");
  assert.equal(fromOngoing.find((r) => r.Date === "2024-04-01")!.source_processing_date, "2024-04-03");
  const sorted = rows.map((r) => r.Date);
  assert.deepEqual(sorted, [...sorted].sort(), "rows in date order");

  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  const entry = manifest.reports["app-downloads-standard"];
  assert.equal(entry.name, "App Downloads Standard");
  assert.equal(entry.instances, 91 + 17);
  assert.equal(entry.tables.daily.rows, 192);
  assert.equal(entry.tables.daily.first_date, "2024-01-01");
  assert.equal(entry.tables.daily.last_date, "2024-04-05");
  assert.deepEqual(entry.tables.daily.sources.ONGOING, { rows: 10, first_date: "2024-04-01", last_date: "2024-04-05" });
});
