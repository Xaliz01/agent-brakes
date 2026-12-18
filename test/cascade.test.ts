import assert from "node:assert/strict";
import test from "node:test";
import {
  createEmptyState,
  defaultConfig,
  makeTempProject,
  runGuard,
  writeFile,
} from "./helpers.js";

/**
 * Reproduces the real Cursor A/B failure mode:
 * Read denials → postToolUseFailure → shell failure streak → Shell locked out.
 */
test("self-denied Read postToolUseFailure does not feed shell circuit breaker", () => {
  const root = makeTempProject();
  writeFile(root, "src/service.ts", "export const a = 1;\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 2;
  config.repeatedShellFailures.blockAfter = 3;
  config.repeatedShellFailures.warnAfter = 2;
  const state = createEmptyState("cascade-read");

  // First read allowed
  const first = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_use_id: "read-1",
      tool_input: { path: "src/service.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(first.response.permission, "deny");

  // Many denied re-reads + matching postToolUseFailure (as Cursor emits)
  for (let i = 0; i < 8; i++) {
    const id = `read-deny-${i}`;
    const denied = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_use_id: id,
        tool_input: { path: "src/service.ts" },
      },
      { root, state, config },
    );
    assert.equal(denied.response.permission, "deny");

    const failure = runGuard(
      {
        hook_event_name: "postToolUseFailure",
        tool_name: "Read",
        tool_use_id: id,
        tool_input: { path: "src/service.ts" },
        error_message: "Blocked by agent-brakes",
        status: "denied",
      },
      { root, state, config },
    );
    assert.equal(failure.response.permission, undefined);
  }

  assert.equal(state.consecutiveShellFailures, 0);
  assert.equal(state.identicalCommandFailureStreak, 0);

  // Shell verification must remain available
  const shell = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_use_id: "shell-typecheck",
      tool_input: { command: "npm run typecheck" },
    },
    { root, state, config },
  );
  assert.notEqual(shell.response.permission, "deny");
});

test("self-denied Edit postToolUseFailure does not lock out Shell", () => {
  const root = makeTempProject();
  writeFile(root, "src/service.ts", "export const a = 1;\n");
  const config = defaultConfig(false);
  // Force write hard-block for this test only
  config.repeatedFileWrites.blockAfter = 2;
  config.repeatedFileWrites.warnAfter = 1;
  config.repeatedShellFailures.blockAfter = 3;
  const state = createEmptyState("cascade-edit");

  // Seed write count via successful posts
  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "StrReplace",
      tool_use_id: "edit-ok-1",
      tool_input: {
        path: "src/service.ts",
        old_string: "a = 1",
        new_string: "a = 2",
      },
    },
    { root, state, config },
  );

  for (let i = 0; i < 5; i++) {
    const id = `edit-deny-${i}`;
    const denied = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "StrReplace",
        tool_use_id: id,
        tool_input: {
          path: "src/service.ts",
          old_string: `a = ${i + 2}`,
          new_string: `a = ${i + 3}`,
        },
      },
      { root, state, config },
    );
    assert.equal(denied.response.permission, "deny");

    runGuard(
      {
        hook_event_name: "postToolUseFailure",
        tool_name: "StrReplace",
        tool_use_id: id,
        tool_input: {
          path: "src/service.ts",
          old_string: `a = ${i + 2}`,
          new_string: `a = ${i + 3}`,
        },
        error_message: "agent-brakes blocked excessive writes",
      },
      { root, state, config },
    );
  }

  assert.equal(state.consecutiveShellFailures, 0);

  const shell = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm test" },
    },
    { root, state, config },
  );
  assert.notEqual(shell.response.permission, "deny");
});

test("non-shell postToolUseFailure without self-deny still does not count as shell failure", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.repeatedShellFailures.blockAfter = 2;
  const state = createEmptyState("nonshell-fail");

  for (let i = 0; i < 5; i++) {
    runGuard(
      {
        hook_event_name: "postToolUseFailure",
        tool_name: "Read",
        tool_use_id: `genuine-read-fail-${i}`,
        tool_input: { path: "missing.ts" },
        error_message: "ENOENT",
        status: "error",
      },
      { root, state, config },
    );
  }

  assert.equal(state.consecutiveShellFailures, 0);

  const shell = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm run build" },
    },
    { root, state, config },
  );
  assert.notEqual(shell.response.permission, "deny");
});

test("editing a file resets unchanged-read state so reads are allowed again", () => {
  const root = makeTempProject();
  writeFile(root, "src/service.ts", "export const a = 1;\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 2;
  const state = createEmptyState("edit-reset-read");

  runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/service.ts" },
    },
    { root, state, config },
  );
  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/service.ts" },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");

  writeFile(root, "src/service.ts", "export const a = 2;\n");
  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "StrReplace",
      tool_input: {
        path: "src/service.ts",
        old_string: "a = 1",
        new_string: "a = 2",
      },
    },
    { root, state, config },
  );

  assert.equal(state.fileReads["src/service.ts"], undefined);

  const afterEdit = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "src/service.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(afterEdit.response.permission, "deny");
});

test("iterative different edits + Shell typecheck remain unblocked by default", () => {
  const root = makeTempProject();
  writeFile(root, "src/service.ts", "export const a = 0;\n");
  const config = defaultConfig(false);
  // Defaults: write blockAfter null; repeatedToolCalls ignores writes
  const state = createEmptyState("iterative-edits");

  for (let i = 0; i < 10; i++) {
    const edit = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "StrReplace",
        tool_use_id: `edit-${i}`,
        tool_input: {
          path: "src/service.ts",
          old_string: `a = ${i}`,
          new_string: `a = ${i + 1}`,
        },
      },
      { root, state, config },
    );
    assert.notEqual(
      edit.response.permission,
      "deny",
      `edit ${i} should not be hard-blocked`,
    );

    runGuard(
      {
        hook_event_name: "postToolUse",
        tool_name: "StrReplace",
        tool_use_id: `edit-${i}`,
        tool_input: {
          path: "src/service.ts",
          old_string: `a = ${i}`,
          new_string: `a = ${i + 1}`,
        },
      },
      { root, state, config },
    );

    const shell = runGuard(
      {
        hook_event_name: "preToolUse",
        tool_name: "Shell",
        tool_use_id: `test-${i}`,
        tool_input: { command: "npm run typecheck" },
      },
      { root, state, config },
    );
    assert.notEqual(shell.response.permission, "deny");

    runGuard(
      {
        hook_event_name: "afterShellExecution",
        tool_name: "Shell",
        tool_input: { command: "npm run typecheck" },
        status: "0",
      },
      { root, state, config },
    );
  }

  assert.equal(state.consecutiveShellFailures, 0);
  assert.ok(state.writeCount >= 10);
});

test("real consecutive shell failures still block Shell; success resets streak", () => {
  const root = makeTempProject();
  const config = defaultConfig(false);
  config.repeatedShellFailures.blockAfter = 3;
  config.repeatedShellFailures.warnAfter = 2;
  const state = createEmptyState("real-shell");

  for (let i = 0; i < 3; i++) {
    runGuard(
      {
        hook_event_name: "afterShellExecution",
        tool_name: "Shell",
        tool_input: { command: "npm test -- --run boom.spec.ts" },
        status: "1",
        error_message: "exit 1",
      },
      { root, state, config },
    );
  }
  assert.equal(state.consecutiveShellFailures, 3);

  const blocked = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm test -- --run boom.spec.ts" },
    },
    { root, state, config },
  );
  assert.equal(blocked.response.permission, "deny");

  // Successful different command path via postToolUse resets
  state.consecutiveShellFailures = 2; // simulate below block
  runGuard(
    {
      hook_event_name: "postToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm run typecheck" },
      status: "ok",
    },
    { root, state, config },
  );
  assert.equal(state.consecutiveShellFailures, 0);

  const allowed = runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm test -- --run boom.spec.ts" },
    },
    { root, state, config },
  );
  assert.notEqual(allowed.response.permission, "deny");
});

test("self-deny without tool_use_id still ignored via fingerprint", () => {
  const root = makeTempProject();
  writeFile(root, "a.ts", "1\n");
  const config = defaultConfig(false);
  config.explorationBudget.blockRepeatedFileReads = 2;
  config.repeatedShellFailures.blockAfter = 2;
  const state = createEmptyState("fp-deny");

  runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "a.ts" },
    },
    { root, state, config },
  );
  runGuard(
    {
      hook_event_name: "preToolUse",
      tool_name: "Read",
      tool_input: { path: "a.ts" },
    },
    { root, state, config },
  );

  runGuard(
    {
      hook_event_name: "postToolUseFailure",
      tool_name: "Read",
      tool_input: { path: "a.ts" },
      error_message: "permission deny",
    },
    { root, state, config },
  );

  assert.equal(state.consecutiveShellFailures, 0);
});
