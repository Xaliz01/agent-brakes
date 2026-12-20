import fs from "node:fs";
import path from "node:path";
import { defaultConfig, writeConfig } from "./config.js";
import {
  AGENT_BRAKES_MARKER,
  BRAKES_DIR,
  HOOKS_JSON,
  STATE_DIR,
  USAGE_FILE,
  brakesPaths,
} from "./paths.js";
import { generateMapRule, removeMapRule } from "./map/lifecycle.js";

const HOOK_EVENTS = [
  "preToolUse",
  "postToolUse",
  "postToolUseFailure",
  "afterShellExecution",
  "preCompact",
  "stop",
] as const;

export interface InitOptions {
  strict?: boolean;
  force?: boolean;
  dryRun?: boolean;
  projectRoot?: string;
  /** Override the hook command written into `.cursor/hooks.json`. */
  command?: string;
  /**
   * Write an absolute `"<node> <cli.js> hook"` command so local / npm-link
   * installs work inside Cursor without relying on nvm/`npx` on PATH.
   */
  local?: boolean;
  /** Absolute path to this package's CLI entry (used with `local`). */
  localCliPath?: string;
  /** Skip generating `.cursor/rules/agent-brakes-map.mdc` (default: generate). */
  noMap?: boolean;
}

export interface InitResult {
  hooksPath: string;
  configPath: string;
  hookCommand: string;
  createdHooks: boolean;
  updatedGitignore: boolean;
  dryRun: boolean;
  /** Absolute path of the map rule when generated (or would be, on dry-run). */
  mapPath: string | null;
  mapWritten: boolean;
}

interface HookEntry {
  command: string;
  [key: string]: unknown;
}

interface HooksFile {
  version: number;
  hooks: Record<string, HookEntry[]>;
}

function isAgentBrakesCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  return (
    command.includes(AGENT_BRAKES_MARKER) &&
    /\bhook\b/.test(command)
  );
}

/** Quote a path for use in a Cursor hooks command string. */
export function shellQuote(value: string): string {
  if (value.length === 0) return "''";
  if (!/[^\w@%+=:,./-]/u.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function resolveLocalHookCommand(cliPath: string): string {
  const node = shellQuote(process.execPath);
  const cli = shellQuote(path.resolve(cliPath));
  return `${node} ${cli} hook`;
}

export function resolveHookCommand(
  projectRoot: string,
  options: Pick<InitOptions, "command" | "local" | "localCliPath"> = {},
): string {
  if (typeof options.command === "string" && options.command.trim().length > 0) {
    return options.command.trim();
  }
  if (options.local === true) {
    const cliPath = options.localCliPath;
    if (!cliPath) {
      throw new Error(
        "init --local requires the CLI path (run via the agent-brakes binary)",
      );
    }
    return resolveLocalHookCommand(cliPath);
  }
  const localUnix = path.join(
    projectRoot,
    "node_modules",
    ".bin",
    "agent-brakes",
  );
  const localWin = `${localUnix}.cmd`;
  if (fs.existsSync(localUnix) || fs.existsSync(localWin)) {
    // Relative path keeps hooks portable across machines when deps are installed
    return "node_modules/.bin/agent-brakes hook";
  }
  return "npx -y agent-brakes hook";
}

function loadHooksFile(hooksPath: string): HooksFile {
  if (!fs.existsSync(hooksPath)) {
    return { version: 1, hooks: {} };
  }
  try {
    const raw = fs.readFileSync(hooksPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return { version: 1, hooks: {} };
    }
    const obj = parsed as Record<string, unknown>;
    const hooks =
      typeof obj.hooks === "object" &&
      obj.hooks !== null &&
      !Array.isArray(obj.hooks)
        ? (obj.hooks as Record<string, HookEntry[]>)
        : {};
    return {
      version: typeof obj.version === "number" ? obj.version : 1,
      hooks,
    };
  } catch {
    return { version: 1, hooks: {} };
  }
}

function mergeHooks(
  existing: HooksFile,
  hookCommand: string,
  force: boolean,
): HooksFile {
  const hooks: Record<string, HookEntry[]> = { ...existing.hooks };

  for (const event of HOOK_EVENTS) {
    const current = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    const withoutOurs = current.filter((h) => !isAgentBrakesCommand(h?.command));
    const alreadyPresent = current.some((h) => isAgentBrakesCommand(h?.command));

    if (alreadyPresent && !force) {
      // Refresh our entry command in place, preserve others
      hooks[event] = current.map((h) =>
        isAgentBrakesCommand(h?.command) ? { ...h, command: hookCommand } : h,
      );
    } else {
      hooks[event] = [...withoutOurs, { command: hookCommand }];
    }
  }

  return { version: 1, hooks };
}

export function ensureGitignore(
  projectRoot: string,
  dryRun = false,
): boolean {
  const gitignorePath = path.join(projectRoot, ".gitignore");
  const required = [`.brakes/${STATE_DIR}/`, `.brakes/${USAGE_FILE}`];

  let content = "";
  let existed = false;
  if (fs.existsSync(gitignorePath)) {
    existed = true;
    content = fs.readFileSync(gitignorePath, "utf8");
  }

  const lines = content.split(/\r?\n/);
  const missing = required.filter((entry) => {
    return !lines.some((line) => {
      const t = line.trim();
      return t === entry || t === entry.replace(/\/$/, "");
    });
  });

  if (missing.length === 0) return false;

  let next = content;
  if (next.length > 0 && !next.endsWith("\n")) next += "\n";
  if (!next.includes("# agent-brakes")) {
    next += `${next.endsWith("\n") || next.length === 0 ? "" : "\n"}# agent-brakes\n`;
  }
  for (const entry of missing) {
    next += `${entry}\n`;
  }

  if (!dryRun) {
    fs.writeFileSync(gitignorePath, next, "utf8");
  }
  return !existed || missing.length > 0;
}

export function initBrakes(options: InitOptions = {}): InitResult {
  const projectRoot = options.projectRoot ?? process.cwd();
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const strict = options.strict === true;

  const hookCommand = resolveHookCommand(projectRoot, {
    command: options.command,
    local: options.local,
    localCliPath: options.localCliPath,
  });
  const hooksPath = path.join(projectRoot, HOOKS_JSON);
  const existing = loadHooksFile(hooksPath);
  const merged = mergeHooks(existing, hookCommand, force);

  if (!dryRun) {
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      `${JSON.stringify(merged, null, 2)}\n`,
      "utf8",
    );
    const paths = brakesPaths(projectRoot);
    fs.mkdirSync(paths.stateDir, { recursive: true });
    if (!fs.existsSync(paths.usage)) {
      fs.writeFileSync(paths.usage, "", "utf8");
    }
  }

  const config = defaultConfig(strict);
  // Preserve user config unless --force
  const configPath = path.join(projectRoot, BRAKES_DIR, "config.json");
  let writtenConfigPath = configPath;
  if (force || !fs.existsSync(configPath)) {
    writtenConfigPath = writeConfig(projectRoot, config, dryRun);
  }

  const updatedGitignore = ensureGitignore(projectRoot, dryRun);

  let mapPath: string | null = null;
  let mapWritten = false;
  if (options.noMap !== true) {
    const map = generateMapRule(projectRoot, { dryRun });
    mapPath = map.path;
    mapWritten = map.written;
  }

  return {
    hooksPath,
    configPath: writtenConfigPath,
    hookCommand,
    createdHooks: !fs.existsSync(hooksPath) || dryRun,
    updatedGitignore,
    dryRun,
    mapPath,
    mapWritten,
  };
}

export function uninstallBrakes(projectRoot = process.cwd()): {
  hooksPath: string;
  removed: number;
  mapRemoved: boolean;
} {
  const hooksPath = path.join(projectRoot, HOOKS_JSON);
  let removed = 0;

  if (fs.existsSync(hooksPath)) {
    const existing = loadHooksFile(hooksPath);
    const hooks: Record<string, HookEntry[]> = {};

    for (const [event, entries] of Object.entries(existing.hooks)) {
      if (!Array.isArray(entries)) {
        hooks[event] = entries;
        continue;
      }
      const kept = entries.filter((h) => {
        if (isAgentBrakesCommand(h?.command)) {
          removed += 1;
          return false;
        }
        return true;
      });
      if (kept.length > 0) hooks[event] = kept;
    }

    const next: HooksFile = { version: existing.version || 1, hooks };
    fs.writeFileSync(hooksPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  }

  const mapRemoved = removeMapRule(projectRoot);
  return { hooksPath, removed, mapRemoved };
}

export function statusBrakes(projectRoot = process.cwd()): {
  hooksInstalled: boolean;
  hookEvents: string[];
  configExists: boolean;
  sessionCount: number;
  hookCommand: string | null;
  strictMode: boolean | null;
  /** Guardrails on/off (telemetry always runs). Defaults to true when unset. */
  guardsEnabled: boolean;
} {
  const hooksPath = path.join(projectRoot, HOOKS_JSON);
  const existing = loadHooksFile(hooksPath);
  const hookEvents: string[] = [];
  let hookCommand: string | null = null;

  for (const event of HOOK_EVENTS) {
    const entries = existing.hooks[event];
    if (!Array.isArray(entries)) continue;
    const ours = entries.find((h) => isAgentBrakesCommand(h?.command));
    if (ours) {
      hookEvents.push(event);
      if (typeof ours.command === "string") hookCommand = ours.command;
    }
  }

  const paths = brakesPaths(projectRoot);
  const configExists = fs.existsSync(paths.config);
  let sessionCount = 0;
  if (fs.existsSync(paths.usage)) {
    const raw = fs.readFileSync(paths.usage, "utf8");
    const ids = new Set<string>();
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as { conversationId?: string };
        if (rec.conversationId) ids.add(rec.conversationId);
      } catch {
        // skip
      }
    }
    sessionCount = ids.size;
  }

  let strictMode: boolean | null = null;
  let guardsEnabled = true;
  if (configExists) {
    try {
      const cfg = JSON.parse(fs.readFileSync(paths.config, "utf8")) as {
        enabled?: boolean;
        explorationBudget?: { blockRepeatedFileReads?: number | null };
      };
      if (cfg.enabled === false) guardsEnabled = false;
      const block = cfg.explorationBudget?.blockRepeatedFileReads;
      // --strict sets blockRepeatedFileReads to 3; default is null (warn-only)
      strictMode = block === 3;
    } catch {
      strictMode = null;
    }
  }

  return {
    hooksInstalled: hookEvents.length > 0,
    hookEvents,
    configExists,
    sessionCount,
    hookCommand,
    strictMode,
    guardsEnabled,
  };
}
