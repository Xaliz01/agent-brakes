import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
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
});
