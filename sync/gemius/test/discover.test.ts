import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { showInfo, showNodes } from "../src/discover.js";
import { SimApi } from "./sim.js";

const config = parseConfig("market: lu\nstart: 2026-01-01\nnodes: [{id: 200, name: App}, 999]\n");

test("info: markets, metrics with what `all` fetches, periods", async () => {
  const lines: string[] = [];
  await showInfo(new SimApi().client(), config, await mkdtemp(join(tmpdir(), "gemius-")), (l) => lines.push(l));
  const out = lines.join("\n");
  assert.match(out, /LU\s+Luxembourg\s+<- config.yaml/);
  assert.match(out, /\* unique_browsers\s+unique_browsers\s+normal, avg_daily/);
  assert.match(out, /ru_share .*\(depends on the nodes in the request\)/);
  assert.match(out, /day\s+100 published, 2025-12-01 -> 2026-03-10; 1 not published yet/);
});

test("nodes: configured nodes with their parents; search", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gemius-"));
  const lines: string[] = [];
  await showNodes(new SimApi().client(), config, dir, {}, (l) => lines.push(l));
  assert.match(lines.join("\n"), /200\s+domain\s+App B\s+\[Group\] <- config.yaml/);
  assert.match(lines.join("\n"), /999\s+not found in the trees/);
  lines.length = 0;
  await showNodes(new SimApi().client(), config, dir, { search: "site" }, (l) => lines.push(l));
  assert.match(lines.join("\n"), /2 node\(s\) matching "site"/);
  lines.length = 0;
  const byType = parseConfig("market: lu\nstart: 2026-01-01\nnodes: [200]\nnode_types: [domain]\n");
  await showNodes(new SimApi().client(), byType, dir, {}, (l) => lines.push(l));
  assert.match(lines.join("\n"), /domain\s+3 node\(s\)\n  4 node\(s\) in the trees; a sync takes 3 \(with the 1 listed under nodes\)/);
});
