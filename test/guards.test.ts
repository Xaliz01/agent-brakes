import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import {
  createEmptyState,
  defaultConfig,
  makeTempProject,
  runGuard,
  touchFile,
  writeFile,
} from "./helpers.js";

test("unchanged repeated file read is blocked at threshold", () => {
  const root = makeTempProject();
  writeFile(root, "src/app.ts", "export const x = 1;\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 4;
  config.explorationBudget.warnRepeatedFileReads = 3;

  const state = createEmptyState("sess-read");
  for (let i = 0; i < 3; i++) {
    const r = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "src/app.ts" },
      },
      { root, state, config },
    );
    assert.notEqual(r.response.permission, "deny", `attempt ${i + 1}`);
  }

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/app.ts" },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");
  assert.match(
    String(blocked.response.agent_message),
    /has not changed/i,
  );
});

test("modified file resets repeated-read counter", () => {
  const root = makeTempProject();
  writeFile(root, "src/app.ts", "export const x = 1;\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 3;

  const state = createEmptyState("sess-mod");
  for (let i = 0; i < 2; i++) {
    runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "src/app.ts" },
      },
      { root, state, config },
    );
  }

  touchFile(root, "src/app.ts", "export const x = 2;\n");

  const afterChange = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/app.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(afterChange.response.permission, "deny");
  const trackers = Object.values(state.fileReads);
  assert.equal(trackers.length, 1);
  assert.equal(trackers[0]?.count, 1);
});

test("writing a file resets its read tracker", () => {
  const root = makeTempProject();
  writeFile(root, "src/app.ts", "a\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 3;
  const state = createEmptyState("sess-write-reset");

  for (let i = 0; i < 2; i++) {
    runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "src/app.ts" },
      },
      { root, state, config },
    );
  }

  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Write",
      tool_input: { path: "src/app.ts", contents: "b\n" },
    },
    { root, state, config },
  );

  assert.equal(Object.keys(state.fileReads).length, 0);

  const next = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/app.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(next.response.permission, "deny");
});

test("repeated file writes warn via postToolUse additional_context", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.repeatedFileWrites.warnAfter = 4;
  const state = createEmptyState("sess-writes");

  let warned = false;
  for (let i = 0; i < 4; i++) {
    const r = runGuard(
      {
        hook_event_name: "postToolUse",
        tool_name: "StrReplace",
        tool_input: {
          path: "src/app.ts",
          // Vary edit payload so repeatedToolCalls does not fire first
          old_string: `line-${i}`,
          new_string: `line-${i}-next`,
        },
      },
      { root, state, config },
    );
    if (
      r.response.additional_context &&
      /Repeated writes/i.test(String(r.response.additional_context))
    ) {
      warned = true;
    }
  }
  assert.equal(warned, true);
  assert.equal(state.fileWrites["src/app.ts"], 4);
});

test("identical failing shell command is blocked", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.repeatedShellFailures.blockIdenticalAfter = 3;
  config.repeatedShellFailures.warnAfter = 3;
  const state = createEmptyState("sess-shell");
  const cmd = "npm test -- --run failing.spec.ts";

  for (let i = 0; i < 3; i++) {
    runGuard(
      {
        hook_event_name: "afterShellExecution",
        tool_name: "Shell",
        command: cmd,
        status: "1",
        error_message: "exit 1",
      },
      { root, state, config },
    );
  }

  assert.equal(state.identicalCommandFailureStreak, 3);

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: cmd },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");
  assert.match(String(blocked.response.agent_message), /exact command/i);
});

test("noisy / large output warns with guidance", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.largeToolOutput.warnAtChars = 100;
  const state = createEmptyState("sess-noise");

  const large = runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Shell",
      tool_input: { command: "cat package-lock.json" },
      tool_output: "x".repeat(150),
    },
    { root, state, config },
  );

  assert.ok(large.response.additional_context);
  assert.match(String(large.response.additional_context), /Large tool output/i);
  assert.match(String(large.response.additional_context), /lockfile/i);
});

test("session budget blocks at threshold", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.sessionBudget.blockAtToolCalls = 5;
  config.sessionBudget.warnAtToolCalls = 3;
  const state = createEmptyState("sess-budget");
  state.toolCallCount = 4;

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Grep",
      tool_input: { pattern: "foo" },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");
});

test("repeated identical tool calls block after window threshold", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.repeatedToolCalls.windowSize = 8;
  config.repeatedToolCalls.warnAfter = 3;
  config.repeatedToolCalls.blockAfter = 5;
  const state = createEmptyState("sess-repeat");

  for (let i = 0; i < 4; i++) {
    runGuard(
      {
        hook_event_name: "postToolUse",
        tool_name: "Shell",
        tool_input: { command: "echo hi" },
      },
      { root, state, config },
    );
  }

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "echo hi" },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");
});

test("preCompact emits user_message warning", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.contextGrowth.warnAtPercent = 75;
  const state = createEmptyState("sess-ctx");

  const r = runGuard(
    {
      hook_event_name: "preCompact",
      context_usage_percent: 80,
    },
    { root, state, config },
  );
  assert.ok(r.response.user_message);
  assert.match(String(r.response.user_message), /80/);
  assert.equal(state.compactionCount, 1);
});

test("terminal polling warns then blocks", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.terminalPolling.warnAfter = 2;
  config.terminalPolling.blockAfter = 3;
  const state = createEmptyState("sess-poll");

  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Await",
      tool_input: {},
    },
    { root, state, config },
  );
  const warn = runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Await",
      tool_input: {},
    },
    { root, state, config },
  );
  assert.match(String(warn.response.additional_context ?? ""), /polling/i);

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Await",
      tool_input: {},
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");
});

test("exploration warnAtReads fires once at threshold", () => {
  const root = makeTempProject();
  writeFile(root, "a.ts", "1\n");
  writeFile(root, "b.ts", "2\n");
  const config = defaultConfig(false);
  config.explorationBudget.warnAtReads = 2;
  config.explorationBudget.blockRepeatedFileReads = null;
  const state = createEmptyState("sess-expl");

  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Read",
      tool_input: { path: "a.ts" },
    },
    { root, state, config },
  );
  const second = runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Read",
      tool_input: { path: "b.ts" },
    },
    { root, state, config },
  );
  assert.match(String(second.response.additional_context ?? ""), /Exploration budget/i);
});

test("strict defaults hard-block at 3; default config is warn-only", () => {
  const strict = defaultConfig(true);
  const normal = defaultConfig(false);
  assert.equal(strict.explorationBudget.blockRepeatedFileReads, 3);
  assert.equal(normal.explorationBudget.blockRepeatedFileReads, null);
});

test("different read slices of the same file do not share a counter", () => {
  const root = makeTempProject();
  writeFile(root, "src/big.ts", `${"line\n".repeat(200)}`);
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 2;
  const state = createEmptyState("sess-slices");

  for (let i = 0; i < 3; i++) {
    const r = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "src/big.ts", offset: 1, limit: 20 },
      },
      { root, state, config },
    );
    if (i < 1) assert.notEqual(r.response.permission, "deny");
    if (i >= 1) assert.equal(r.response.permission, "deny");
  }

  // Different slice must not be blocked by the other slice's streak
  // (string offset/limit as some hosts send)
  const other = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: {
        path: "src/big.ts",
        offset: "40" as unknown as number,
        limit: "20" as unknown as number,
      },
    },
    { root, state, config },
  );
  assert.notEqual(other.response.permission, "deny");

  const lineRange = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/big.ts", start_line: 80, end_line: 100 },
    },
    { root, state, config },
  );
  assert.notEqual(lineRange.response.permission, "deny");
});

test("default config never hard-blocks repeated unchanged reads", () => {
  const root = makeTempProject();
  writeFile(root, "src/app.ts", "export {}\n");
  const config = defaultConfig(false);
  assert.equal(config.explorationBudget.blockRepeatedFileReads, null);
  const state = createEmptyState("sess-warn-only");

  for (let i = 0; i < 8; i++) {
    const r = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "src/app.ts" },
      },
      { root, state, config },
    );
    assert.notEqual(r.response.permission, "deny");
  }
});

test("large/noisy shell output warns once across afterShellExecution + postToolUse", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.largeToolOutput.warnAtChars = 50;
  const state = createEmptyState("sess-dedupe-out");
  const big = "x".repeat(80);
  const payloadBase = {
    tool_name: "Shell",
    tool_use_id: "shell-verbose-1",
    tool_input: { command: "npm test -- --verbose" },
    tool_output: big,
  };

  const first = runGuard(
    { ...payloadBase, hook_event_name: "afterShellExecution", status: "0" },
    { root, state, config },
  );
  assert.match(String(first.response.additional_context ?? ""), /Large tool output/i);

  const second = runGuard(
    { ...payloadBase, hook_event_name: "postToolUse" },
    { root, state, config },
  );
  assert.equal(second.response.additional_context, undefined);
  assert.equal(
    state.guardTriggers.filter((t) => t.rule.includes("largeToolOutput")).length,
    1,
  );
});

test("state files are created under .brakes/state", () => {
  const root = makeTempProject();
  writeFile(root, "f.ts", "x\n");
  const state = createEmptyState("abc/def");
  runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "f.ts" },
    },
    { root, state, config: defaultConfig(false), conversationId: "abc/def" },
  );
  const files = fs.readdirSync(path.join(root, ".brakes", "state"));
  assert.ok(files.some((f) => f.endsWith(".json")));
});
