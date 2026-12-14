import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, DEFAULT_CONFIG_FILE, keyFileAccount, loadConfig, parseConfig, resolveKeyFile } from "../src/config.js";

test("parseConfig: bucket as pasted from Play Console, folders normalised, apps", () => {
  const config = parseConfig(
    "bucket: gs://pubsite_prod_rev_01234567890987654321/stats/installs/\nreports:\n  - /stats/installs/\n  # - stats/crashes\npackages: [lu.example.app]\n",
  );
  assert.deepEqual(config, {
    bucket: "pubsite_prod_rev_01234567890987654321",
    reports: ["stats/installs"],
    packages: ["lu.example.app"],
  });
  assert.deepEqual(parseConfig("bucket: b_1x\nreports: [stats/installs]\n").packages, []);
});

test("parseConfig: missing or bad fields refused", () => {
  assert.throws(() => parseConfig("reports: [stats/installs]\n"), /bucket/);
  assert.throws(() => parseConfig("bucket: 'not a bucket!'\nreports: [stats/installs]\n"), /not a bucket name/);
  assert.throws(() => parseConfig("bucket: b_1x\nreports: []\n"), /non-empty list/);
  assert.throws(() => parseConfig("bucket: b_1x\nreports: [stats/installs, stats/installs/]\n"), /listed twice/);
  assert.throws(() => parseConfig("bucket: b_1x\nreports: [stats/installs]\npackages: lu.app\n"), /packages: a list/);
  assert.throws(() => parseConfig("bucket: b_1x\nreports: [stats/installs]\nreport: x\n"), /unknown field/);
  assert.throws(() => parseConfig("bucket: [b\n"), ConfigError);
});

test("resolveKeyFile: a chosen file must exist; the default one only if it exists; else none (ADC)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "play-sync-test-"));
  const file = join(dir, "key.json");
  await writeFile(file, JSON.stringify({ type: "service_account", client_email: "play-reports@p.iam.gserviceaccount.com" }));
  assert.equal(resolveKeyFile(file), file);
  assert.throws(() => resolveKeyFile(join(dir, "missing.json")), /key file not found/);
  assert.equal(resolveKeyFile(undefined, file), file);
  assert.equal(resolveKeyFile(undefined, join(dir, "missing.json")), undefined);
  assert.equal(keyFileAccount(file), "play-reports@p.iam.gserviceaccount.com");
  assert.equal(keyFileAccount(join(dir, "missing.json")), null);
});

test("the config.yaml in the repository is valid", () => {
  const config = loadConfig(DEFAULT_CONFIG_FILE);
  assert.ok(config.bucket.startsWith("pubsite_prod"));
  assert.ok(config.reports.includes("stats/installs"));
});

test("googleAuthHeaders: only a service account key is accepted", async () => {
  const { googleAuthHeaders } = await import("../src/client.js");
  const dir = await mkdtemp(join(tmpdir(), "play-sync-test-"));
  const other = join(dir, "user.json");
  await writeFile(other, JSON.stringify({ type: "external_account", audience: "x", credential_source: { url: "http://example" } }));
  assert.throws(() => googleAuthHeaders(other), /not a service account key/);
  const broken = join(dir, "broken.json");
  await writeFile(broken, "{not json");
  assert.throws(() => googleAuthHeaders(broken), /not a JSON key file/);
});
