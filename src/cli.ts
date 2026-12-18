#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setGuardsEnabled } from "./config.js";
import { runHook } from "./hook.js";
import { initBrakes, statusBrakes, uninstallBrakes } from "./init.js";
import { runReport } from "./report.js";
import { runCompare } from "./compare.js";
import { runMap } from "./map/index.js";

const CLI_PATH = fileURLToPath(import.meta.url);

function printHelp(): void {
  const text = `
agent-brakes — real-time guardrails & token telemetry for Cursor agents

Usage:
  agent-brakes init [--strict] [--force] [--dry-run] [--no-map] [--command <cmd>] [--local]
  agent-brakes on | enable
  agent-brakes off | disable
  agent-brakes hook [--root <dir>]
  agent-brakes map [--root <path>] [--out <path>] [--max-chars <n>] [--budget <tokens>] [--stdout | --dry-run]
  agent-brakes report [--last <n>] [--session <id>] [--json]
  agent-brakes compare <sessionA> <sessionB> [--json]
  agent-brakes status
  agent-brakes uninstall
  agent-brakes help

Init flags:
  --command <cmd>  Override the hook command written to .cursor/hooks.json
  --local          Use "<node> <this-cli> hook" (for npm link / local Node)
  --no-map         Skip generating .cursor/rules/agent-brakes-map.mdc

Map flags:
  --root <path>    Project root to scan (default: cwd)
  --out <path>     Output .mdc path (default: .cursor/rules/agent-brakes-map.mdc)
  --max-chars <n>  Hard character budget (default: 8000 ≈ 2k tokens)
  --budget <tokens> Token budget alternative to --max-chars (chars ≈ tokens×4)
  --stdout         Print map to stdout instead of writing a file
  --dry-run        Same as --stdout (no file write)

Toggle:
  on / enable      Set "enabled": true; re-enable map rule alwaysApply
  off / disable    Set "enabled": false (telemetry only); disable map alwaysApply

Aliases: brakes

Environment:
  AGENT_BRAKES_DEBUG=1   Write payload diagnostics to .brakes/state/debug.log
  AGENT_BRAKES_ROOT=<dir>  Force project root for hook (same as --root)
`.trim();
  process.stdout.write(`${text}\n`);
}

function parseArgs(argv: string[]): {
  command: string;
  flags: Record<string, string | boolean>;
  positionals: string[];
} {
  const [command = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (
      arg === "--strict" ||
      arg === "--force" ||
      arg === "--dry-run" ||
      arg === "--json" ||
      arg === "--local" ||
      arg === "--no-map" ||
      arg === "--stdout"
    ) {
      flags[arg.slice(2)] = true;
      continue;
    }
    if (
      arg === "--last" ||
      arg === "--session" ||
      arg === "--command" ||
      arg === "--root" ||
      arg === "--out" ||
      arg === "--max-chars" ||
      arg === "--budget"
    ) {
      const value = rest[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      flags[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`);
    }
    positionals.push(arg);
  }

  return { command, flags, positionals };
}

function parsePositiveInt(raw: string, label: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
  return n;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const { command, flags, positionals } = parsed;

  switch (command) {
    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;

    case "hook": {
      const rootFlag =
        typeof flags.root === "string" ? path.resolve(flags.root) : undefined;
      await runHook({ root: rootFlag });
      return;
    }

    case "map": {
      try {
        const maxChars =
          typeof flags["max-chars"] === "string"
            ? parsePositiveInt(flags["max-chars"], "--max-chars")
            : undefined;
        const budgetTokens =
          typeof flags.budget === "string"
            ? parsePositiveInt(flags.budget, "--budget")
            : undefined;
        const result = runMap({
          root:
            typeof flags.root === "string"
              ? path.resolve(flags.root)
              : process.cwd(),
          out: typeof flags.out === "string" ? flags.out : undefined,
          maxChars,
          budgetTokens,
          stdout: flags.stdout === true,
          dryRun: flags["dry-run"] === true,
        });
        if (!result.written) {
          process.stdout.write(result.content);
          if (!result.content.endsWith("\n")) process.stdout.write("\n");
        } else {
          process.stdout.write(
            `Wrote project map → ${result.outPath} (${result.chars} chars)\n`,
          );
        }
      } catch (err) {
        process.stderr.write(
          `Error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exitCode = 1;
      }
      return;
    }

    case "init": {
      if (flags.command !== undefined && flags.local === true) {
        process.stderr.write(
          "Error: --command and --local are mutually exclusive\n",
        );
        process.exitCode = 1;
        return;
      }
      const result = initBrakes({
        strict: flags.strict === true,
        force: flags.force === true,
        dryRun: flags["dry-run"] === true,
        noMap: flags["no-map"] === true,
        command:
          typeof flags.command === "string" ? flags.command : undefined,
        local: flags.local === true,
        localCliPath: CLI_PATH,
      });
      if (result.dryRun) {
        process.stdout.write(
          `[dry-run] would install hooks → ${result.hooksPath}\n`,
        );
        process.stdout.write(
          `[dry-run] hook command: ${result.hookCommand}\n`,
        );
        process.stdout.write(
          `[dry-run] would write config → ${result.configPath}\n`,
        );
        if (result.mapPath) {
          process.stdout.write(
            `[dry-run] would write project map → ${result.mapPath}\n`,
          );
        }
      } else {
        process.stdout.write(`Installed Cursor hooks → ${result.hooksPath}\n`);
        process.stdout.write(`Hook command: ${result.hookCommand}\n`);
        process.stdout.write(`Config → ${result.configPath}\n`);
        if (result.mapWritten && result.mapPath) {
          process.stdout.write(`Project map → ${result.mapPath}\n`);
        } else if (flags["no-map"] === true) {
          process.stdout.write("Project map skipped (--no-map)\n");
        }
        if (result.updatedGitignore) {
          process.stdout.write("Updated .gitignore for .brakes state/usage\n");
        }
      }
      return;
    }

    case "on":
    case "enable": {
      const r = setGuardsEnabled(process.cwd(), true);
      process.stdout.write("agent-brakes: guardrails enabled\n");
      if (r.mapUpdated) {
        process.stdout.write(
          "agent-brakes: project map alwaysApply re-enabled\n",
        );
      }
      return;
    }

    case "off":
    case "disable": {
      const r = setGuardsEnabled(process.cwd(), false);
      process.stdout.write(
        "agent-brakes: guardrails disabled (telemetry logging remains active for report/compare)\n",
      );
      if (r.mapUpdated) {
        process.stdout.write(
          "agent-brakes: project map alwaysApply disabled (fair A/B baseline)\n",
        );
      }
      return;
    }

    case "report": {
      const lastRaw = flags.last;
      const last =
        typeof lastRaw === "string" ? Number.parseInt(lastRaw, 10) : undefined;
      if (lastRaw !== undefined && (!last || last < 1)) {
        process.stderr.write("Error: --last must be a positive integer\n");
        process.exitCode = 1;
        return;
      }
      const out = runReport({
        last,
        session: typeof flags.session === "string" ? flags.session : undefined,
        json: flags.json === true,
      });
      process.stdout.write(out);
      return;
    }

    case "compare": {
      const [sessionA, sessionB] = positionals;
      if (!sessionA || !sessionB) {
        process.stderr.write(
          "Usage: agent-brakes compare <sessionA> <sessionB> [--json]\n",
        );
        process.exitCode = 1;
        return;
      }
      try {
        const out = runCompare({
          sessionA,
          sessionB,
          json: flags.json === true,
        });
        process.stdout.write(out);
      } catch (err) {
        process.stderr.write(
          `Error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exitCode = 1;
      }
      return;
    }

    case "status": {
      const s = statusBrakes();
      process.stdout.write("agent-brakes status\n");
      process.stdout.write(
        `  hooks:   ${s.hooksInstalled ? "installed" : "not installed"}\n`,
      );
      if (s.hookEvents.length) {
        process.stdout.write(`  events:  ${s.hookEvents.join(", ")}\n`);
      }
      if (s.hookCommand) {
        process.stdout.write(`  command: ${s.hookCommand}\n`);
      }
      process.stdout.write(
        `  config:  ${s.configExists ? "present" : "missing"}\n`,
      );
      process.stdout.write(
        `  guards:  ${s.guardsEnabled ? "enabled" : "disabled (telemetry only)"}\n`,
      );
      if (s.strictMode !== null) {
        process.stdout.write(
          `  mode:    ${s.strictMode ? "strict" : "default"}\n`,
        );
      }
      process.stdout.write(`  sessions logged: ${s.sessionCount}\n`);
      return;
    }

    case "uninstall": {
      const result = uninstallBrakes();
      process.stdout.write(
        `Removed ${result.removed} agent-brakes hook entr${result.removed === 1 ? "y" : "ies"} from ${result.hooksPath}\n`,
      );
      if (result.mapRemoved) {
        process.stdout.write(
          "Removed project map → .cursor/rules/agent-brakes-map.mdc\n",
        );
      }
      return;
    }

    default:
      process.stderr.write(`Unknown command: ${command}\n\n`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Fatal: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
