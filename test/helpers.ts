import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultConfig } from "../dist/config.js";
import { createEmptyState, saveState } from "../dist/state.js";
import { evaluateGuards } from "../dist/guards/index.js";
import { appendTelemetry } from "../dist/telemetry.js";
import type {
  BrakesConfig,
  HookPayload,
  SessionState,
  TelemetryRecord,
} from "../dist/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-brakes-"));
  fs.mkdirSync(path.join(dir, ".brakes", "state"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".cursor"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}\n");
  return dir;
}

export function writeFile(
  root: string,
  rel: string,
  contents: string,
): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents, "utf8");
  return abs;
}

export function touchFile(root: string, rel: string, contents: string): void {
  const abs = path.join(root, rel);
  fs.writeFileSync(abs, contents, "utf8");
  // Ensure mtime advances on fast filesystems
  const st = fs.statSync(abs);
  fs.utimesSync(abs, st.atime, new Date(st.mtimeMs + 1000));
}

export function runGuard(
  payload: HookPayload,
  opts: {
    root: string;
    state?: SessionState;
    config?: BrakesConfig;
    conversationId?: string;
  },
) {
  const conversationId = opts.conversationId ?? "sess-test";
  const state = opts.state ?? createEmptyState(conversationId);
  const config = opts.config ?? defaultConfig(false);
  const full: HookPayload = {
    conversation_id: conversationId,
    workspace_roots: [opts.root],
    cwd: opts.root,
    ...payload,
  };
  const result = evaluateGuards(full, state, config, opts.root);
  saveState(opts.root, result.state);
  return result;
}

export function seedTelemetry(
  root: string,
  records: TelemetryRecord[],
): void {
  for (const rec of records) {
    appendTelemetry(root, rec);
  }
}

export function packageRoot(): string {
  return path.resolve(__dirname, "..");
}

export { defaultConfig, createEmptyState };
