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
  const raw =
    input.path ??
    input.file_path ??
    input.target_file ??
    (typeof input.command === "string" ? undefined : undefined);
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

/**
 * Resolve the project root from Cursor hook payload fields.
 * Preference: workspace_roots[0] → cwd → tool path ancestors → process.cwd().
 */
export function resolveProjectRoot(payload: HookPayload): string {
  const roots = payload.workspace_roots;
  if (Array.isArray(roots) && roots.length > 0 && typeof roots[0] === "string") {
    const root = path.resolve(roots[0]);
    if (fs.existsSync(root)) return root;
  }

  if (typeof payload.cwd === "string" && payload.cwd.length > 0) {
    const cwd = path.resolve(payload.cwd);
    if (fs.existsSync(cwd)) {
      let current = cwd;
      for (let i = 0; i < 12; i++) {
        if (looksLikeProjectRoot(current)) return current;
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
      return cwd;
    }
  }

  const toolPath = pathFromToolInput(payload.tool_input);
  const absoluteTool = firstExistingPath([
    toolPath,
    toolPath && payload.cwd ? path.resolve(payload.cwd, toolPath) : undefined,
  ]);
  if (absoluteTool) {
    let current = fs.statSync(absoluteTool).isDirectory()
      ? absoluteTool
      : path.dirname(absoluteTool);
    for (let i = 0; i < 12; i++) {
      if (looksLikeProjectRoot(current)) return current;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  return process.cwd();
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
