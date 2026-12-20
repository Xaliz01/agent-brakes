import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import {
  initBrakes,
  uninstallBrakes,
  statusBrakes,
  ensureGitignore,
  resolveHookCommand,
  resolveLocalHookCommand,
  shellQuote,
} from "../dist/init.js";
import { makeTempProject, packageRoot } from "./helpers.js";

test("init installs hooks, config, and gitignore idempotently", () => {
  const root = makeTempProject();
  // Pre-existing unrelated hook
  fs.writeFileSync(
    path.join(root, ".cursor", "hooks.json"),
    JSON.stringify(
      {
        version: 1,
        hooks: {
          preToolUse: [{ command: "echo custom-hook" }],
        },
      },
      null,
      2,
    ),
  );

  const first = initBrakes({ projectRoot: root });
  assert.equal(first.dryRun, false);

  const hooks1 = JSON.parse(
    fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
  ) as {
    version: number;
    hooks: Record<string, Array<{ command: string }>>;
  };
  assert.equal(hooks1.version, 1);
  for (const event of [
    "preToolUse",
    "postToolUse",
    "postToolUseFailure",
    "afterShellExecution",
    "preCompact",
    "stop",
  ]) {
    assert.ok(hooks1.hooks[event]?.length);
    assert.ok(
      hooks1.hooks[event].some((h) => h.command.includes("agent-brakes")),
    );
  }
  // Preserved custom hook
  assert.ok(
    hooks1.hooks.preToolUse.some((h) => h.command === "echo custom-hook"),
  );

  assert.ok(fs.existsSync(path.join(root, ".brakes", "config.json")));
  const gi = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
  assert.match(gi, /\.brakes\/state\//);
  assert.match(gi, /\.brakes\/usage\.jsonl/);

  // Second init is idempotent — no duplicate agent-brakes entries
  initBrakes({ projectRoot: root });
  const hooks2 = JSON.parse(
    fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
  ) as {
    hooks: Record<string, Array<{ command: string }>>;
  };
  for (const entries of Object.values(hooks2.hooks)) {
    const ours = entries.filter((h) => h.command.includes("agent-brakes"));
    assert.equal(ours.length, 1);
  }
  // Custom still present once
  assert.equal(
    hooks2.hooks.preToolUse.filter((h) => h.command === "echo custom-hook")
      .length,
    1,
  );

  // gitignore not duplicated
  ensureGitignore(root);
  const gi2 = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
  assert.equal(
    gi2.split("\n").filter((l) => l.trim() === ".brakes/state/").length,
    1,
  );
});

test("init --strict writes lower block thresholds", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root, strict: true });
  const cfg = JSON.parse(
    fs.readFileSync(path.join(root, ".brakes", "config.json"), "utf8"),
  ) as { explorationBudget: { blockRepeatedFileReads: number } };
  assert.equal(cfg.explorationBudget.blockRepeatedFileReads, 3);
});

test("init --dry-run does not write files", () => {
  const root = makeTempProject();
  fs.rmSync(path.join(root, ".cursor"), { recursive: true, force: true });
  const result = initBrakes({ projectRoot: root, dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(fs.existsSync(path.join(root, ".cursor", "hooks.json")), false);
  assert.equal(fs.existsSync(path.join(root, ".brakes", "config.json")), false);
});

test("uninstall removes only agent-brakes hooks", () => {
  const root = makeTempProject();
  fs.writeFileSync(
    path.join(root, ".cursor", "hooks.json"),
    JSON.stringify(
      {
        version: 1,
        hooks: {
          preToolUse: [
            { command: "echo keep-me" },
            { command: "npx -y agent-brakes hook" },
          ],
          stop: [{ command: "npx -y agent-brakes hook" }],
        },
      },
      null,
      2,
    ),
  );

  const result = uninstallBrakes(root);
  assert.equal(result.removed, 2);
  const hooks = JSON.parse(
    fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
  ) as { hooks: Record<string, Array<{ command: string }>> };
  assert.deepEqual(hooks.hooks.preToolUse, [{ command: "echo keep-me" }]);
  assert.equal(hooks.hooks.stop, undefined);

  // Idempotent second uninstall
  const second = uninstallBrakes(root);
  assert.equal(second.removed, 0);
});

test("status reports installation and session count", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root });
  fs.writeFileSync(
    path.join(root, ".brakes", "usage.jsonl"),
    `${JSON.stringify({ conversationId: "s1", event: "stop", ts: "t" })}\n` +
      `${JSON.stringify({ conversationId: "s2", event: "stop", ts: "t" })}\n`,
  );
  const s = statusBrakes(root);
  assert.equal(s.hooksInstalled, true);
  assert.equal(s.configExists, true);
  assert.equal(s.sessionCount, 2);
  assert.ok(s.hookEvents.includes("preToolUse"));
});

test("init --force refreshes config", () => {
  const root = makeTempProject();
  initBrakes({ projectRoot: root, strict: false });
  const cfgPath = path.join(root, ".brakes", "config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
    explorationBudget: { warnAtReads: number };
  };
  cfg.explorationBudget.warnAtReads = 999;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  initBrakes({ projectRoot: root, force: true, strict: true });
  const next = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
    explorationBudget: { warnAtReads: number; blockRepeatedFileReads: number };
  };
  assert.equal(next.explorationBudget.warnAtReads, 30);
  assert.equal(next.explorationBudget.blockRepeatedFileReads, 3);
});

test("init --command overrides hook command in hooks.json", () => {
  const root = makeTempProject();
  const custom = "/opt/custom-node /opt/agent-brakes/dist/cli.js hook";
  const result = initBrakes({ projectRoot: root, command: custom });
  assert.equal(result.hookCommand, custom);

  const hooks = JSON.parse(
    fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
  ) as { hooks: Record<string, Array<{ command: string }>> };
  for (const entries of Object.values(hooks.hooks)) {
    const ours = entries.filter((h) => h.command.includes("agent-brakes"));
    assert.equal(ours.length, 1);
    assert.equal(ours[0].command, custom);
  }

  assert.equal(
    resolveHookCommand(root, { command: "echo agent-brakes hook" }),
    "echo agent-brakes hook",
  );
});

test("init --local writes quoted node + cli hook command", () => {
  const root = makeTempProject();
  const cliPath = path.join(packageRoot(), "dist", "cli.js");
  const expected = resolveLocalHookCommand(cliPath);
  const result = initBrakes({
    projectRoot: root,
    local: true,
    localCliPath: cliPath,
  });
  assert.equal(result.hookCommand, expected);
  assert.match(result.hookCommand, /hook$/);
  assert.ok(result.hookCommand.includes(shellQuote(process.execPath)) || result.hookCommand.includes(process.execPath));
  assert.ok(result.hookCommand.includes("cli.js"));

  const hooks = JSON.parse(
    fs.readFileSync(path.join(root, ".cursor", "hooks.json"), "utf8"),
  ) as { hooks: { preToolUse: Array<{ command: string }> } };
  assert.equal(hooks.hooks.preToolUse.at(-1)?.command, expected);
});

test("shellQuote wraps paths with spaces", () => {
  assert.equal(shellQuote("simple"), "simple");
  assert.equal(shellQuote("/path/with space/node"), "'/path/with space/node'");
  assert.equal(
    resolveLocalHookCommand("/tmp/my cli/cli.js"),
    `${shellQuote(process.execPath)} '/tmp/my cli/cli.js' hook`,
  );
});

test("default resolveHookCommand stays npx when no local bin", () => {
  const root = makeTempProject();
  assert.equal(resolveHookCommand(root), "npx -y agent-brakes hook");
});
