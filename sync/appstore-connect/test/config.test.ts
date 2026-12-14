import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ConfigError,
  DEFAULT_CONFIG_FILE,
  KEY_DIR,
  keyFileFor,
  loadConfig,
  loadKeyFile,
  parseConfig,
  parseKeyFile,
} from "../src/config.js";

test("key file per command: admin only for create", () => {
  assert.equal(keyFileFor("create"), join(KEY_DIR, "admin.env"));
  for (const c of ["status", "sync", "tables"]) assert.equal(keyFileFor(c), join(KEY_DIR, "reports.env"));
});

test("parseKeyFile: comments, export, quotes, $HOME, ${HOME} and ~", () => {
  const parsed = parseKeyFile(
    [
      "# a comment",
      "",
      "ASC_KEY_ID=ABC123",
      "export ASC_ISSUER_ID = 'issuer-uuid'",
      'ASC_PRIVATE_KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_ABC123.p8"',
      "ASC_DATA_DIR=${HOME}/data",
      "OTHER=~/x",
      "NOT_HOME=$HOMEPAGE",
      "not a pair",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    ASC_KEY_ID: "ABC123",
    ASC_ISSUER_ID: "issuer-uuid",
    ASC_PRIVATE_KEY_PATH: `${homedir()}/.appstoreconnect/private_keys/AuthKey_ABC123.p8`,
    ASC_DATA_DIR: `${homedir()}/data`,
    OTHER: `${homedir()}/x`,
    NOT_HOME: "$HOMEPAGE",
  });
});

test("loadKeyFile: file values replace the environment's; a missing file is an error only when required", async () => {
  const dir = await mkdtemp(join(tmpdir(), "asc-sync-test-"));
  const file = join(dir, "reports.env");
  await writeFile(file, "ASC_APP_ID=507\nASC_KEY_ID=FILEKEY\n");
  const env: NodeJS.ProcessEnv = { ASC_KEY_ID: "SHELLKEY", PATH: "/bin" };
  assert.equal(loadKeyFile(file, env), true);
  assert.deepEqual(env, { ASC_KEY_ID: "FILEKEY", ASC_APP_ID: "507", PATH: "/bin" });
  assert.equal(loadKeyFile(join(dir, "missing.env"), env, false), false);
  assert.throws(() => loadKeyFile(join(dir, "missing.env"), env, true), ConfigError);
});

test("parseConfig: the report list, names trimmed, duplicates and bad fields refused", () => {
  const text = "reports:\n  # APP_USAGE\n  - App Opt In\n  # - CarPlay App Usage\n  - ' App Sessions Standard '\n";
  assert.deepEqual(parseConfig(text).reports, ["App Opt In", "App Sessions Standard"]);
  assert.throws(() => parseConfig("reports:\n  - App Opt In\n  - app opt-in\n"), /listed twice/);
  assert.throws(() => parseConfig("reports: []\n"), /non-empty list/);
  assert.throws(() => parseConfig(""), /non-empty list/);
  assert.throws(() => parseConfig("reports:\n  - 12\n"), /reports\[0\]/);
  assert.throws(() => parseConfig("reports: [App Opt In]\nreport: x\n"), /unknown field/);
  assert.throws(() => parseConfig("reports: [App Opt In\n"), ConfigError);
});

test("the config.yaml in the repository is valid", () => {
  assert.ok(loadConfig(DEFAULT_CONFIG_FILE).reports.length > 0);
});
