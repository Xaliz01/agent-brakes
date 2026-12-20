import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeTempProject, packageRoot } from "./helpers.js";

function runCli(
  args: string[],
  cwd: string,
): { stdout: string; stderr: string; status: number | null } {
  const cli = path.join(packageRoot(), "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

test("cli help and status work", () => {
  const root = makeTempProject();
  const help = runCli(["help"], root);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /agent-brakes/);

  const init = runCli(["init"], root);
  assert.equal(init.status, 0);
  assert.match(init.stdout, /Installed Cursor hooks/);

  const status = runCli(["status"], root);
  assert.equal(status.status, 0);
  assert.match(status.stdout, /installed/);
});

test("cli compare requires two sessions", () => {
  const root = makeTempProject();
  const bad = runCli(["compare", "only-one"], root);
  assert.notEqual(bad.status, 0);
});

test("cli init --command and --local", () => {
  const root = makeTempProject();
  const custom = runCli(
    ["init", "--command", "node /tmp/agent-brakes/dist/cli.js hook"],
    root,
  );
  assert.equal(custom.status, 0);
  assert.match(custom.stdout, /node \/tmp\/agent-brakes\/dist\/cli\.js hook/);

  const localRoot = makeTempProject();
  const local = runCli(["init", "--local"], localRoot);
  assert.equal(local.status, 0);
  assert.match(local.stdout, /Hook command:/);
  assert.match(local.stdout, /cli\.js hook/);
});

test("cli help documents --command and --local", () => {
  const root = makeTempProject();
  const help = runCli(["help"], root);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--command/);
  assert.match(help.stdout, /--local/);
  assert.match(help.stdout, /--root/);
  assert.match(help.stdout, /\bon\b/);
  assert.match(help.stdout, /\boff\b/);
  assert.match(help.stdout, /enable/);
  assert.match(help.stdout, /disable/);
});

test("cli on/off and enable/disable toggle guards in config", () => {
  const root = makeTempProject();
  runCli(["init"], root);

  const off = runCli(["off"], root);
  assert.equal(off.status, 0);
  assert.match(off.stdout, /guardrails disabled/);
  assert.match(off.stdout, /telemetry/);

  const cfgOff = JSON.parse(
    fs.readFileSync(path.join(root, ".brakes", "config.json"), "utf8"),
  ) as { enabled: boolean; explorationBudget: { warnAtReads: number } };
  assert.equal(cfgOff.enabled, false);
  assert.equal(cfgOff.explorationBudget.warnAtReads, 30);

  const statusOff = runCli(["status"], root);
  assert.equal(statusOff.status, 0);
  assert.match(statusOff.stdout, /guards:\s+disabled \(telemetry only\)/);

  const on = runCli(["on"], root);
  assert.equal(on.status, 0);
  assert.match(on.stdout, /guardrails enabled/);

  const cfgOn = JSON.parse(
    fs.readFileSync(path.join(root, ".brakes", "config.json"), "utf8"),
  ) as { enabled: boolean };
  assert.equal(cfgOn.enabled, true);

  const disable = runCli(["disable"], root);
  assert.equal(disable.status, 0);
  assert.match(disable.stdout, /disabled/);

  const enable = runCli(["enable"], root);
  assert.equal(enable.status, 0);
  assert.match(enable.stdout, /enabled/);

  const statusOn = runCli(["status"], root);
  assert.match(statusOn.stdout, /guards:\s+enabled/);
});
