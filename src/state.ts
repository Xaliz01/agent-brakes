import fs from "node:fs";
import type { SessionState } from "./types.js";
import { brakesPaths, stateFilePath } from "./paths.js";

export function createEmptyState(conversationId: string): SessionState {
  const now = new Date().toISOString();
  return {
    conversationId,
    createdAt: now,
    updatedAt: now,
    toolCallCount: 0,
    readCount: 0,
    grepCount: 0,
    writeCount: 0,
    shellCount: 0,
    fileReads: {},
    fileWrites: {},
    consecutiveShellFailures: 0,
    lastFailedCommand: null,
    identicalCommandFailureStreak: 0,
    recentToolCalls: [],
    recentHookDenies: [],
    recentHookDenyKeys: [],
    recentOutputWarnKeys: [],
    unboundedReadWarns: {},
    terminalPollCount: 0,
    compactionCount: 0,
    contextPeakPercent: 0,
    guardTriggers: [],
  };
}

export function loadState(
  projectRoot: string,
  conversationId: string,
): SessionState {
  const file = stateFilePath(projectRoot, conversationId);
  if (!fs.existsSync(file)) {
    return createEmptyState(conversationId);
  }
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw) as SessionState;
    if (!parsed || typeof parsed !== "object") {
      return createEmptyState(conversationId);
    }
    return {
      ...createEmptyState(conversationId),
      ...parsed,
      conversationId,
      fileReads: parsed.fileReads ?? {},
      fileWrites: parsed.fileWrites ?? {},
      recentToolCalls: parsed.recentToolCalls ?? [],
      recentHookDenies: parsed.recentHookDenies ?? [],
      recentHookDenyKeys: parsed.recentHookDenyKeys ?? [],
      recentOutputWarnKeys: parsed.recentOutputWarnKeys ?? [],
      unboundedReadWarns: parsed.unboundedReadWarns ?? {},
      guardTriggers: parsed.guardTriggers ?? [],
    };
  } catch {
    return createEmptyState(conversationId);
  }
}

export function saveState(projectRoot: string, state: SessionState): void {
  const { stateDir } = brakesPaths(projectRoot);
  fs.mkdirSync(stateDir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  const file = stateFilePath(projectRoot, state.conversationId);
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
