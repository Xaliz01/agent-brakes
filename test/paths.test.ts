import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isPathInside,
  longestMatchingRoot,
  resolveProjectRoot,
  sanitizeConversationId,
} from "../dist/paths.js";
import { makeTempProject, writeFile } from "./helpers.js";

function makeMultiRootFixture(): {
  base: string;
  repoA: string;
  repoB: string;
} {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-brakes-mr-"));
  const repoA = path.join(base, "repo-a");
  const repoB = path.join(base, "repo-b");
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });
  return { base, repoA, repoB };
}

function writeConfig(root: string): void {
  fs.mkdirSync(path.join(root, ".brakes", "state"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".brakes", "config.json"),
    JSON.stringify({ debug: false }, null, 2),
  );
}

function writeState(root: string, conversationId: string): void {
  const dir = path.join(root, ".brakes", "state");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${sanitizeConversationId(conversationId)}.json`),
    JSON.stringify({ conversationId }, null, 2),
  );
}

test("isPathInside rejects sibling prefix paths", () => {
  assert.equal(isPathInside("/tmp/app", "/tmp/app"), true);
  assert.equal(isPathInside("/tmp/app", "/tmp/app/src/x.ts"), true);
  assert.equal(isPathInside("/tmp/app", "/tmp/app-two"), false);
  assert.equal(isPathInside("/tmp/app", "/tmp/app-two/file.ts"), false);
});

test("longestMatchingRoot prefers the deepest matching root", () => {
  const roots = ["/tmp/workspace", "/tmp/workspace/pkg"];
  assert.equal(
    longestMatchingRoot(roots, "/tmp/workspace/pkg/src/a.ts"),
    "/tmp/workspace/pkg",
  );
  assert.equal(longestMatchingRoot(roots, "/tmp/elsewhere"), null);
});

test("multi-root: only repo-b configured → resolves to repo-b on tool + stop", () => {
  const { repoA, repoB } = makeMultiRootFixture();
  writeConfig(repoB);
  writeFile(repoB, "src/main.ts", "export {}\n");
  fs.writeFileSync(path.join(repoA, "readme.md"), "a\n");

  const conversationId = "conv-only-b";
  const toolRoot = resolveProjectRoot({
    conversation_id: conversationId,
    workspace_roots: [repoA, repoB],
    cwd: repoA,
    hook_event_name: "preToolUse",
    tool_input: { path: path.join(repoB, "src/main.ts") },
  });
  assert.equal(toolRoot, repoB);

  // Simulate session state written under the resolved root
  writeState(repoB, conversationId);

  const stopRoot = resolveProjectRoot({
    conversation_id: conversationId,
    workspace_roots: [repoA, repoB],
    cwd: repoA,
    hook_event_name: "stop",
  });
  assert.equal(stopRoot, repoB);
});

test("multi-root: both configured, tool path in repo-b; stop follows session state", () => {
  const { repoA, repoB } = makeMultiRootFixture();
  writeConfig(repoA);
  writeConfig(repoB);
  writeFile(repoB, "lib/util.ts", "export const x = 1;\n");

  const conversationId = "conv-both";
  const toolRoot = resolveProjectRoot({
    conversation_id: conversationId,
    workspace_roots: [repoA, repoB],
    cwd: repoA,
    hook_event_name: "preToolUse",
    tool_input: { path: path.join(repoB, "lib/util.ts") },
  });
  assert.equal(toolRoot, repoB);

  writeState(repoB, conversationId);

  const stopRoot = resolveProjectRoot({
    conversation_id: conversationId,
    workspace_roots: [repoA, repoB],
    cwd: repoA,
    hook_event_name: "stop",
  });
  assert.equal(stopRoot, repoB);
});

test("multi-root: relative tool path resolves via workspace root", () => {
  const { repoA, repoB } = makeMultiRootFixture();
  writeConfig(repoA);
  writeConfig(repoB);
  writeFile(repoB, "nested/file.ts", "export {}\n");

  const root = resolveProjectRoot({
    conversation_id: "rel-path",
    workspace_roots: [repoA, repoB],
    cwd: repoA,
    tool_input: { target_file: "nested/file.ts" },
  });
  assert.equal(root, repoB);
});

test("prefix safety: /tmp/app vs /tmp/app-two", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-brakes-pfx-"));
  const app = path.join(base, "app");
  const appTwo = path.join(base, "app-two");
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(appTwo, { recursive: true });
  writeConfig(app);
  writeConfig(appTwo);
  writeFile(appTwo, "index.ts", "export {}\n");

  const root = resolveProjectRoot({
    conversation_id: "pfx",
    workspace_roots: [app, appTwo],
    cwd: app,
    tool_input: { file_path: path.join(appTwo, "index.ts") },
  });
  assert.equal(root, appTwo);
});

test("--root / AGENT_BRAKES_ROOT override wins over workspace_roots[0]", () => {
  const { repoA, repoB } = makeMultiRootFixture();
  writeConfig(repoA);
  writeConfig(repoB);

  const viaArg = resolveProjectRoot(
    {
      conversation_id: "ovr",
      workspace_roots: [repoA, repoB],
      cwd: repoA,
      tool_input: { path: path.join(repoA, "x.ts") },
    },
    repoB,
  );
  assert.equal(viaArg, repoB);

  const prev = process.env.AGENT_BRAKES_ROOT;
  process.env.AGENT_BRAKES_ROOT = repoB;
  try {
    const viaEnv = resolveProjectRoot({
      conversation_id: "ovr-env",
      workspace_roots: [repoA, repoB],
      cwd: repoA,
    });
    assert.equal(viaEnv, repoB);
  } finally {
    if (prev === undefined) delete process.env.AGENT_BRAKES_ROOT;
    else process.env.AGENT_BRAKES_ROOT = prev;
  }
});

test("single configured root among workspace_roots is chosen without tool path", () => {
  const { repoA, repoB } = makeMultiRootFixture();
  writeConfig(repoB);

  const root = resolveProjectRoot({
    conversation_id: "single-cfg",
    workspace_roots: [repoA, repoB],
    cwd: "/tmp",
    hook_event_name: "preCompact",
  });
  assert.equal(root, repoB);
});

test("explicit root that does not exist falls through to normal resolution", () => {
  const root = makeTempProject();
  writeConfig(root);
  const resolved = resolveProjectRoot(
    {
      conversation_id: "missing-ovr",
      workspace_roots: [root],
      cwd: root,
    },
    path.join(root, "does-not-exist"),
  );
  assert.equal(resolved, root);
});
