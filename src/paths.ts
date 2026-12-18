import fs from "node:fs";
import path from "node:path";
import type { HookPayload, ToolInput } from "./types.js";

export const BRAKES_DIR = ".brakes";
export const CONFIG_FILE = "config.json";
export const STATE_DIR = "state";
export const USAGE_FILE = "usage.jsonl";
export const DEBUG_LOG = "debug.log";
export const HOOKS_JSON = path.join(".cursor", "hooks.json");

export const AGENT_BRAKES_MARKER = "agent-brakes";

/** Sanitize conversation id for use as a filename. */
export function sanitizeConversationId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  return cleaned.length > 0 ? cleaned : "unknown";
}

function looksLikeProjectRoot(dir: string): boolean {
  return (
    fs.existsSync(path.join(dir, ".git")) ||
    fs.existsSync(path.join(dir, ".cursor")) ||
    fs.existsSync(path.join(dir, BRAKES_DIR)) ||
    fs.existsSync(path.join(dir, "package.json"))
  );
}

function firstExistingPath(candidates: Array<string | undefined>): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) return path.resolve(candidate);
    } catch {
      // ignore
    }
  }
  return null;
}

function pathFromToolInput(input: ToolInput | undefined): string | undefined {
  if (!input) return undefined;
  const raw = input.path ?? input.file_path ?? input.target_file;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

/** True when `child` is `parent` or a path under it (never `/repo` vs `/repo-other`). */
export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

/** Longest matching workspace root that contains `candidate`, or null. */
export function longestMatchingRoot(
  roots: string[],
  candidate: string,
): string | null {
  let best: string | null = null;
  let bestLen = -1;
  const resolved = path.resolve(candidate);
  for (const root of roots) {
    if (isPathInside(root, resolved) && root.length > bestLen) {
      best = root;
      bestLen = root.length;
    }
  }
  return best;
}

function normalizeWorkspaceRoots(
  roots: HookPayload["workspace_roots"],
): string[] {
  if (!Array.isArray(roots)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of roots) {
    if (typeof entry !== "string" || entry.length === 0) continue;
    try {
      const resolved = path.resolve(entry);
      if (!fs.existsSync(resolved)) continue;
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      out.push(resolved);
    } catch {
      // ignore
    }
  }
  return out;
}

function hooksJsonReferencesAgentBrakes(projectRoot: string): boolean {
  const hooksPath = path.join(projectRoot, HOOKS_JSON);
  if (!fs.existsSync(hooksPath)) return false;
  try {
    const raw = fs.readFileSync(hooksPath, "utf8");
    return (
      raw.includes(AGENT_BRAKES_MARKER) && /\bhook\b/.test(raw)
    );
  } catch {
    return false;
  }
}

export function isConfiguredRoot(projectRoot: string): boolean {
  return (
    fs.existsSync(path.join(projectRoot, BRAKES_DIR, CONFIG_FILE)) ||
    hooksJsonReferencesAgentBrakes(projectRoot)
  );
}

function resolveToolAbsolutePath(payload: HookPayload): string | null {
  const toolPath = pathFromToolInput(payload.tool_input);
  if (!toolPath) return null;

  if (path.isAbsolute(toolPath)) {
    return firstExistingPath([toolPath]);
  }

  const candidates: Array<string | undefined> = [];
  if (typeof payload.cwd === "string" && payload.cwd.length > 0) {
    candidates.push(path.resolve(payload.cwd, toolPath));
  }
  if (Array.isArray(payload.workspace_roots)) {
    for (const root of payload.workspace_roots) {
      if (typeof root === "string" && root.length > 0) {
        candidates.push(path.resolve(root, toolPath));
      }
    }
  }
  candidates.push(path.resolve(toolPath));
  return firstExistingPath(candidates);
}

function matchWorkspaceRootByToolPath(
  payload: HookPayload,
  workspaceRoots: string[],
): string | null {
  if (workspaceRoots.length === 0) return null;
  const absoluteTool = resolveToolAbsolutePath(payload);
  if (!absoluteTool) return null;
  return longestMatchingRoot(workspaceRoots, absoluteTool);
}

function matchWorkspaceRootBySessionState(
  workspaceRoots: string[],
  conversationId: string,
): string | null {
  const filename = `${sanitizeConversationId(conversationId)}.json`;
  for (const root of workspaceRoots) {
    const statePath = path.join(root, BRAKES_DIR, STATE_DIR, filename);
    if (fs.existsSync(statePath)) return root;
  }
  return null;
}

function walkUpForProjectRoot(start: string): string | null {
  if (!fs.existsSync(start)) return null;
  let current = fs.statSync(start).isDirectory() ? start : path.dirname(start);
  for (let i = 0; i < 12; i++) {
    if (looksLikeProjectRoot(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function fallbackResolve(
  payload: HookPayload,
  workspaceRoots: string[],
): string {
  if (typeof payload.cwd === "string" && payload.cwd.length > 0) {
    const cwd = path.resolve(payload.cwd);
    if (fs.existsSync(cwd)) {
      return walkUpForProjectRoot(cwd) ?? cwd;
    }
  }

  const absoluteTool = resolveToolAbsolutePath(payload);
  if (absoluteTool) {
    const walked = walkUpForProjectRoot(absoluteTool);
    if (walked) return walked;
  }

  if (workspaceRoots.length > 0) return workspaceRoots[0];

  return process.cwd();
}

/**
 * Resolve the project root from Cursor hook payload fields.
 *
 * Priority:
 * 1. Explicit `--root` / `AGENT_BRAKES_ROOT` (if set and exists)
 * 2. Normalize `workspace_roots`
 * 3. Tool path inside a workspace root (longest prefix)
 * 4. Existing `.brakes/state/<conversation>.json` in a workspace root
 * 5. Configured roots (`.brakes/config.json` or hooks referencing agent-brakes)
 * 6. cwd walk-up → tool path ancestor → workspace_roots[0] → process.cwd()
 */
export function resolveProjectRoot(
  payload: HookPayload,
  explicitRoot?: string,
): string {
  const overrideRaw =
    (typeof explicitRoot === "string" && explicitRoot.trim().length > 0
      ? explicitRoot.trim()
      : undefined) ??
    (typeof process.env.AGENT_BRAKES_ROOT === "string" &&
    process.env.AGENT_BRAKES_ROOT.trim().length > 0
      ? process.env.AGENT_BRAKES_ROOT.trim()
      : undefined);

  if (overrideRaw) {
    try {
      const resolved = path.resolve(overrideRaw);
      if (fs.existsSync(resolved)) return resolved;
    } catch {
      // fall through
    }
  }

  const workspaceRoots = normalizeWorkspaceRoots(payload.workspace_roots);

  const toolMatch = matchWorkspaceRootByToolPath(payload, workspaceRoots);
  if (toolMatch) return toolMatch;

  if (typeof payload.conversation_id === "string" && payload.conversation_id) {
    const stateMatch = matchWorkspaceRootBySessionState(
      workspaceRoots,
      payload.conversation_id,
    );
    if (stateMatch) return stateMatch;
  }

  const configured = workspaceRoots.filter(isConfiguredRoot);
  if (configured.length > 0) {
    if (typeof payload.cwd === "string" && payload.cwd.length > 0) {
      const fromPayloadCwd = longestMatchingRoot(
        configured,
        path.resolve(payload.cwd),
      );
      if (fromPayloadCwd) return fromPayloadCwd;
    }

    const fromProcessCwd = longestMatchingRoot(configured, process.cwd());
    if (fromProcessCwd) return fromProcessCwd;

    if (configured.length === 1) return configured[0];

    return configured[0];
  }

  return fallbackResolve(payload, workspaceRoots);
}

export function brakesPaths(projectRoot: string) {
  const root = path.join(projectRoot, BRAKES_DIR);
  return {
    root,
    config: path.join(root, CONFIG_FILE),
    stateDir: path.join(root, STATE_DIR),
    usage: path.join(root, USAGE_FILE),
    debugLog: path.join(root, STATE_DIR, DEBUG_LOG),
  };
}

export function stateFilePath(projectRoot: string, conversationId: string): string {
  const { stateDir } = brakesPaths(projectRoot);
  return path.join(stateDir, `${sanitizeConversationId(conversationId)}.json`);
}
