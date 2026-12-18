import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeTempProject, packageRoot, writeFile } from "./helpers.js";
import { initBrakes } from "../dist/init.js";

function runHookCli(
  payload: unknown,
  cwd: string,
  env: Record<string, string> = {},
  extraArgs: string[] = [],
): { stdout: string; stderr: string; status: number | null } {
  const cli = path.join(packageRoot(), "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, "hook", ...extraArgs], {
    cwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

test("hook fail-open on malformed stdin", () => {
  const root = makeTempProject();
  const cli = path.join(packageRoot(), "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, "hook"], {
    cwd: root,
    input: "not-json{{{",
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), "{}");
});

test("hook fail-open on empty stdin", () => {
  const root = makeTempProject();
  const cli = path.join(packageRoot(), "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, "hook"], {
    cwd: root,
    input: "",
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), "{}");
});

test("hook evaluates guards and appends telemetry", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root });
  writeFile(root, "src/x.ts", "export {}\n");

  const configPath = path.join(root, ".brakes", "config.json");
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    explorationBudget: { blockRepeatedFileReads: number };
  };
  cfg.explorationBudget.blockRepeatedFileReads = 2;
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));

  const payloadBase = {
    conversation_id: "hook-live-1",
    workspace_roots: [root],
    cwd: root,
    tool_name: "Read",
    tool_input: { path: "src/x.ts" },
  };

  const first = runHookCli(
    { ...payloadBase, hook_event_name: "preToolUse" },
    root,
  );
  assert.equal(first.status, 0);
  assert.equal(JSON.parse(first.stdout.trim()).permission, undefined);

  const second = runHookCli(
    { ...payloadBase, hook_event_name: "preToolUse" },
    root,
  );
  assert.equal(second.status, 0);
  const denied = JSON.parse(second.stdout.trim()) as {
    permission?: string;
    agent_message?: string;
  };
  assert.equal(denied.permission, "deny");
  assert.match(String(denied.agent_message), /has not changed/i);

  const usage = fs.readFileSync(
    path.join(root, ".brakes", "usage.jsonl"),
    "utf8",
  );
  assert.ok(usage.includes("hook-live-1"));
  assert.ok(usage.includes("preToolUse"));
});

test("stop events record tokens for later accumulation", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root });

  for (const tokens of [
    { input_tokens: 100, output_tokens: 10, cache_read_tokens: 20 },
    { input_tokens: 50, output_tokens: 5, cache_read_tokens: 10 },
  ]) {
    const result = runHookCli(
      {
        hook_event_name: "stop",
        conversation_id: "stop-acc",
        workspace_roots: [root],
        cwd: root,
        model: "claude-sonnet-4",
        ...tokens,
      },
      root,
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "{}");
  }

  const reportCli = path.join(packageRoot(), "dist", "cli.js");
  const report = spawnSync(
    process.execPath,
    [reportCli, "report", "--session", "stop-acc", "--json"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(report.status, 0);
  const sessions = JSON.parse(report.stdout) as Array<{
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    stopCount: number;
  }>;
  assert.equal(sessions[0].stopCount, 2);
  assert.equal(sessions[0].inputTokens, 150);
  assert.equal(sessions[0].outputTokens, 15);
  assert.equal(sessions[0].cacheReadTokens, 30);
});

test("AGENT_BRAKES_DEBUG writes debug.log", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root });
  runHookCli(
    {
      hook_event_name: "stop",
      conversation_id: "dbg",
      workspace_roots: [root],
      cwd: root,
    },
    root,
    { AGENT_BRAKES_DEBUG: "1" },
  );
  const debugLog = path.join(root, ".brakes", "state", "debug.log");
  assert.ok(fs.existsSync(debugLog));
  assert.match(fs.readFileSync(debugLog, "utf8"), /hook_payload/);
});

test("multi-root hook writes telemetry to configured repo-b, stop follows session", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-brakes-hook-mr-"));
  const repoA = path.join(base, "repo-a");
  const repoB = path.join(base, "repo-b");
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });
  initBrakes({ projectRoot: repoB });
  writeFile(repoB, "src/x.ts", "export {}\n");

  const conversationId = "mr-hook-1";
  const tool = runHookCli(
    {
      hook_event_name: "preToolUse",
      conversation_id: conversationId,
      workspace_roots: [repoA, repoB],
      cwd: repoA,
      tool_name: "Read",
      tool_input: { path: path.join(repoB, "src/x.ts") },
    },
    repoA,
  );
  assert.equal(tool.status, 0);

  assert.ok(fs.existsSync(path.join(repoB, ".brakes", "usage.jsonl")));
  assert.equal(fs.existsSync(path.join(repoA, ".brakes", "usage.jsonl")), false);

  const stop = runHookCli(
    {
      hook_event_name: "stop",
      conversation_id: conversationId,
      workspace_roots: [repoA, repoB],
      cwd: repoA,
      input_tokens: 10,
      output_tokens: 2,
    },
    repoA,
  );
  assert.equal(stop.status, 0);
  const usage = fs.readFileSync(
    path.join(repoB, ".brakes", "usage.jsonl"),
    "utf8",
  );
  assert.match(usage, /preToolUse/);
  assert.match(usage, /"event":"stop"/);
});

test("enabled:false skips guard blocks but still logs telemetry", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root });
  writeFile(root, "src/x.ts", "export {}\n");

  const configPath = path.join(root, ".brakes", "config.json");
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    enabled?: boolean;
    explorationBudget: { blockRepeatedFileReads: number | null };
    largeToolOutput: { warnAtChars: number };
    explorationBudgetWarn?: unknown;
  };
  cfg.enabled = false;
  cfg.explorationBudget.blockRepeatedFileReads = 2;
  cfg.largeToolOutput.warnAtChars = 50;
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));

  const payloadBase = {
    conversation_id: "disabled-guards",
    workspace_roots: [root],
    cwd: root,
    tool_name: "Read",
    tool_input: { path: "src/x.ts" },
  };

  for (let i = 0; i < 3; i++) {
    const result = runHookCli(
      { ...payloadBase, hook_event_name: "preToolUse" },
      root,
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "{}");
  }

  // Repeated writes observed as waste (no agent-visible warn)
  for (let i = 0; i < 4; i++) {
    const w = runHookCli(
      {
        conversation_id: "disabled-guards",
        workspace_roots: [root],
        cwd: root,
        hook_event_name: "postToolUse",
        tool_name: "StrReplace",
        tool_input: {
          path: "src/x.ts",
          old_string: `v${i}`,
          new_string: `v${i + 1}`,
        },
      },
      root,
    );
    assert.equal(w.stdout.trim(), "{}");
  }

  const large = runHookCli(
    {
      conversation_id: "disabled-guards",
      workspace_roots: [root],
      cwd: root,
      hook_event_name: "afterShellExecution",
      tool_name: "Shell",
      tool_use_id: "shell-large-off",
      tool_input: { command: "npm test" },
      tool_output: "y".repeat(80),
      status: "0",
    },
    root,
  );
  assert.equal(large.stdout.trim(), "{}");

  const stop = runHookCli(
    {
      hook_event_name: "stop",
      conversation_id: "disabled-guards",
      workspace_roots: [root],
      cwd: root,
      input_tokens: 42,
      output_tokens: 7,
      cache_read_tokens: 3,
    },
    root,
  );
  assert.equal(stop.status, 0);
  assert.equal(stop.stdout.trim(), "{}");

  const usage = fs.readFileSync(
    path.join(root, ".brakes", "usage.jsonl"),
    "utf8",
  );
  assert.match(usage, /disabled-guards/);
  assert.match(usage, /preToolUse/);
  assert.match(usage, /"event":"stop"/);
  assert.match(usage, /"inputTokens":42/);
  assert.doesNotMatch(usage, /"guard"/);
  assert.match(usage, /"wasteSignal"/);
  assert.match(usage, /"outputChars":80/);

  const reportCli = path.join(packageRoot(), "dist", "cli.js");
  const report = spawnSync(
    process.execPath,
    [reportCli, "report", "--session", "disabled-guards", "--json"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(report.status, 0);
  const sessions = JSON.parse(report.stdout) as Array<{
    guardWarnings: number;
    guardBlocks: number;
    wasteSignals: {
      repeatedFileReads: number;
      repeatedFileWrites: number;
      largeOutputs: number;
    };
  }>;
  assert.equal(sessions[0].guardWarnings, 0);
  assert.equal(sessions[0].guardBlocks, 0);
  assert.ok(sessions[0].wasteSignals.repeatedFileReads >= 1);
  assert.ok(sessions[0].wasteSignals.repeatedFileWrites >= 1);
  assert.ok(sessions[0].wasteSignals.largeOutputs >= 1);
});

test("hook --root overrides workspace_roots[0]", () => {
  const repoA = makeTempProject();
  const repoB = makeTempProject();
  initBrakes({ projectRoot: repoA });
  initBrakes({ projectRoot: repoB });

  const result = runHookCli(
    {
      hook_event_name: "stop",
      conversation_id: "root-flag",
      workspace_roots: [repoA, repoB],
      cwd: repoA,
      input_tokens: 1,
      output_tokens: 1,
    },
    repoA,
    {},
    ["--root", repoB],
  );
  assert.equal(result.status, 0);
  assert.ok(fs.existsSync(path.join(repoB, ".brakes", "usage.jsonl")));
  const usageB = fs.readFileSync(
    path.join(repoB, ".brakes", "usage.jsonl"),
    "utf8",
  );
  assert.match(usageB, /root-flag/);
});
