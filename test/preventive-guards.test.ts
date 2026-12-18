import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import {
  createEmptyState,
  defaultConfig,
  makeTempProject,
  runGuard,
  writeFile,
} from "./helpers.js";
import {
  countFileLines,
  hasBoundedReadSlice,
  isNoisyReadTarget,
} from "../dist/guards/unboundedRead.js";
import { evaluateGuards } from "../dist/guards/index.js";
import { detectNoisyCommand, noisyCommandPattern } from "../dist/utils/shell.js";

test("hasBoundedReadSlice detects offset/limit/line ranges", () => {
  assert.equal(hasBoundedReadSlice(undefined), false);
  assert.equal(hasBoundedReadSlice({}), false);
  assert.equal(hasBoundedReadSlice({ offset: 10 }), true);
  assert.equal(hasBoundedReadSlice({ limit: 20 }), true);
  assert.equal(hasBoundedReadSlice({ offset: 0, limit: 50 }), true);
  assert.equal(hasBoundedReadSlice({ start_line: 1, end_line: 10 }), true);
  assert.equal(hasBoundedReadSlice({ line_range: "1-20" }), true);
});

test("isNoisyReadTarget flags lockfiles and minified/map artifacts", () => {
  assert.equal(isNoisyReadTarget("package-lock.json"), true);
  assert.equal(isNoisyReadTarget("pnpm-lock.yaml"), true);
  assert.equal(isNoisyReadTarget("dist/app.min.js"), true);
  assert.equal(isNoisyReadTarget("dist/app.js.map"), true);
  assert.equal(isNoisyReadTarget("src/app.ts"), false);
});

test("unbounded Read of large file warns; bounded slice does not", () => {
  const root = makeTempProject();
  const lines = Array.from({ length: 600 }, (_, i) => `line-${i}`).join("\n") + "\n";
  writeFile(root, "src/big.ts", lines);

  const config = defaultConfig(false);
  config.unboundedRead.maxLines = 500;
  config.unboundedRead.maxBytes = 25_000;

  const state = createEmptyState("sess-unbounded");
  const warned = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/big.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(warned.response.permission, "deny");
  assert.match(String(warned.response.additional_context), /Unbounded Read|offset\/limit/i);
  assert.ok(warned.triggers.some((t) => t.rule.startsWith("unboundedRead")));

  const bounded = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/big.ts", offset: 1, limit: 40 },
    },
    { root, state, config },
  );
  assert.equal(bounded.response.additional_context, undefined);
  assert.ok(!bounded.triggers.some((t) => t.rule.startsWith("unboundedRead")));
});

test("unbounded Read of noisy lockfile warns even when small", () => {
  const root = makeTempProject();
  writeFile(root, "package-lock.json", '{ "lockfileVersion": 3 }\n');
  const config = defaultConfig(false);
  const state = createEmptyState("sess-lock");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "package-lock.json" },
    },
    { root, state, config },
  );
  assert.match(String(r.response.additional_context), /noisy|lock/i);
});

test("unbounded Read over maxBytes warns", () => {
  const root = makeTempProject();
  writeFile(root, "src/fat.txt", "x".repeat(30_000));
  const config = defaultConfig(false);
  config.unboundedRead.maxBytes = 25_000;
  config.unboundedRead.maxLines = 10_000;
  const state = createEmptyState("sess-bytes");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/fat.txt" },
    },
    { root, state, config },
  );
  assert.match(String(r.response.additional_context), /bytes|large file/i);
});

test("unboundedRead block:true denies", () => {
  const root = makeTempProject();
  writeFile(root, "yarn.lock", "a".repeat(100));
  const config = defaultConfig(false);
  config.unboundedRead.block = true;
  const state = createEmptyState("sess-block-read");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "yarn.lock" },
    },
    { root, state, config },
  );
  assert.equal(r.response.permission, "deny");
});

test("missing file fail-open for unbounded Read", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  const state = createEmptyState("sess-missing");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "does-not-exist.ts" },
    },
    { root, state, config },
  );
  assert.deepEqual(r.response, {});
  assert.equal(r.triggers.filter((t) => t.rule.startsWith("unboundedRead")).length, 0);
});

test("verboseShell preToolUse warns before noisy commands", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  const state = createEmptyState("sess-verbose");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_use_id: "tu-1",
      tool_input: { command: "npm test" },
    },
    { root, state, config },
  );
  assert.match(String(r.response.additional_context), /Before running|silent|quiet|targeted/i);
  assert.ok(r.triggers.some((t) => t.rule === "verboseShell.warn"));
  assert.ok(state.recentOutputWarnKeys.length >= 1);

  // Post noisy for same tool_use_id should be deduped
  const post = runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Shell",
      tool_use_id: "tu-1",
      tool_input: { command: "npm test" },
      tool_output: "ok",
    },
    { root, state, config },
  );
  assert.ok(
    !post.triggers.some((t) => t.rule === "noisyCommands"),
    "post should not double-warn after pre verboseShell",
  );
});

test("verboseShell warns at most once per command pattern per session", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  const state = createEmptyState("sess-verbose-dedupe");

  const first = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_use_id: "tu-a",
      tool_input: { command: "npm test" },
    },
    { root, state, config },
  );
  assert.ok(first.triggers.some((t) => t.rule === "verboseShell.warn"));

  const second = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_use_id: "tu-b",
      tool_input: { command: "npm test -- --runInBand" },
    },
    { root, state, config },
  );
  assert.equal(second.response.additional_context, undefined);
  assert.ok(!second.triggers.some((t) => t.rule.startsWith("verboseShell")));

  // Different pattern family can still warn once
  const install = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_use_id: "tu-c",
      tool_input: { command: "npm install" },
    },
    { root, state, config },
  );
  assert.ok(install.triggers.some((t) => t.rule === "verboseShell.warn"));
});

test("unboundedRead warns once per file until modified", () => {
  const root = makeTempProject();
  const lines = Array.from({ length: 800 }, (_, i) => `line-${i}`).join("\n") + "\n";
  writeFile(root, "src/huge.ts", lines);
  const config = defaultConfig(false);
  // Explicit thresholds so the test is stable if defaults change
  config.unboundedRead.maxLines = 700;
  config.unboundedRead.maxBytes = 30_000;
  const state = createEmptyState("sess-read-dedupe");

  const first = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/huge.ts" },
    },
    { root, state, config },
  );
  assert.ok(first.triggers.some((t) => t.rule === "unboundedRead.warn"));

  const second = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/huge.ts" },
    },
    { root, state, config },
  );
  assert.equal(second.response.additional_context, undefined);
  assert.ok(!second.triggers.some((t) => t.rule.startsWith("unboundedRead")));

  // Modify file → warn again
  writeFile(root, "src/huge.ts", lines + "extra\n");
  // Ensure mtime advances
  const abs = path.join(root, "src/huge.ts");
  const st = fs.statSync(abs);
  fs.utimesSync(abs, st.atime, new Date(st.mtimeMs + 2000));

  const third = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/huge.ts" },
    },
    { root, state, config },
  );
  assert.ok(third.triggers.some((t) => t.rule === "unboundedRead.warn"));
});

test("default unboundedRead thresholds do not fire on ~600-line medium files", () => {
  const root = makeTempProject();
  const lines = Array.from({ length: 600 }, (_, i) => `line-${i}`).join("\n") + "\n";
  writeFile(root, "src/medium.ts", lines);
  const config = defaultConfig(false);
  assert.equal(config.unboundedRead.maxLines, 700);
  assert.equal(config.unboundedRead.maxBytes, 30_000);
  const state = createEmptyState("sess-medium");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/medium.ts" },
    },
    { root, state, config },
  );
  assert.ok(!r.triggers.some((t) => t.rule.startsWith("unboundedRead")));
});

test("verboseShell does not warn for quiet/targeted commands", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  const state = createEmptyState("sess-quiet");
  const r = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm test --silent" },
    },
    { root, state, config },
  );
  assert.ok(!r.triggers.some((t) => t.rule.startsWith("verboseShell")));
});

test("enabled:false observe-only still records waste for preventive guards", () => {
  const root = makeTempProject();
  writeFile(root, "package-lock.json", "{}\n");
  const config = defaultConfig(false);
  config.enabled = false;
  const state = createEmptyState("sess-observe");
  const result = evaluateGuards(
    {
      hook_event_name: "preToolUse",
      conversation_id: "sess-observe",
      workspace_roots: [root],
      cwd: root,
      tool_name: "Read",
      tool_input: { path: "package-lock.json" },
    },
    state,
    config,
    root,
    { observeOnly: true },
  );
  assert.deepEqual(result.response, {});
  assert.ok(result.triggers.some((t) => t.rule.startsWith("unboundedRead")));

  const shell = evaluateGuards(
    {
      hook_event_name: "preToolUse",
      conversation_id: "sess-observe",
      workspace_roots: [root],
      cwd: root,
      tool_name: "Shell",
      tool_input: { command: "pytest" },
    },
    state,
    config,
    root,
    { observeOnly: true },
  );
  assert.deepEqual(shell.response, {});
  assert.ok(shell.triggers.some((t) => t.rule.startsWith("verboseShell")));
});

test("detectNoisyCommand covers installs and chained lint/test", () => {
  assert.match(String(detectNoisyCommand("npm install")), /install|silent|quiet/i);
  assert.match(
    String(detectNoisyCommand("npm run lint && npm test")),
    /quiet|Chained|Verbose/i,
  );
  assert.equal(detectNoisyCommand("find src -maxdepth 2"), null);
  assert.equal(noisyCommandPattern("npm test"), "test-suite");
  assert.equal(noisyCommandPattern("npm test --silent"), "test-suite");
  assert.equal(noisyCommandPattern("npm install lodash"), "pkg-install");
});

test("countFileLines counts newlines fail-open", () => {
  const root = makeTempProject();
  const abs = writeFile(root, "a.txt", "a\nb\nc\n");
  assert.equal(countFileLines(abs, 10_000), 3);
  assert.equal(countFileLines(path.join(root, "missing.txt"), 10_000), null);
  // Ensure helper does not throw on directories
  fs.mkdirSync(path.join(root, "subdir"), { recursive: true });
  assert.equal(countFileLines(path.join(root, "subdir"), 10_000), null);
});
