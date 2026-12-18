import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import {
  defaultConfig,
  loadConfig,
  setGuardsEnabled,
} from "../dist/config.js";
import { statusBrakes } from "../dist/init.js";
import { makeTempProject } from "./helpers.js";

test("setGuardsEnabled creates default config when missing", () => {
  const root = makeTempProject();
  fs.rmSync(path.join(root, ".brakes"), { recursive: true, force: true });

  const result = setGuardsEnabled(root, false);
  assert.equal(result.created, true);
  assert.equal(result.enabled, false);
  assert.ok(fs.existsSync(result.configPath));

  const cfg = loadConfig(root);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.explorationBudget.warnAtReads, 30);
});

test("setGuardsEnabled preserves existing user settings", () => {
  const root = makeTempProject();
  const configPath = path.join(root, ".brakes", "config.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        debug: true,
        explorationBudget: { warnAtReads: 99 },
        customUserKey: "keep-me",
      },
      null,
      2,
    ),
  );

  setGuardsEnabled(root, false);
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    enabled: boolean;
    debug: boolean;
    explorationBudget: { warnAtReads: number };
    customUserKey: string;
  };
  assert.equal(raw.enabled, false);
  assert.equal(raw.debug, true);
  assert.equal(raw.explorationBudget.warnAtReads, 99);
  assert.equal(raw.customUserKey, "keep-me");

  setGuardsEnabled(root, true);
  const again = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    enabled: boolean;
    customUserKey: string;
  };
  assert.equal(again.enabled, true);
  assert.equal(again.customUserKey, "keep-me");
});

test("loadConfig defaults enabled to true when unset", () => {
  const root = makeTempProject();
  const configPath = path.join(root, ".brakes", "config.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ debug: false }, null, 2));
  assert.equal(loadConfig(root).enabled, true);
  assert.equal(defaultConfig().enabled, true);
});

test("statusBrakes reports guardsEnabled", () => {
  const root = makeTempProject();
  setGuardsEnabled(root, true);
  assert.equal(statusBrakes(root).guardsEnabled, true);
  setGuardsEnabled(root, false);
  assert.equal(statusBrakes(root).guardsEnabled, false);
});
