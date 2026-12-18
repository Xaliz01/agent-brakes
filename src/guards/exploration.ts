import fs from "node:fs";
import path from "node:path";
import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import {
  clearFileReadTrackers,
  extractFilePath,
  fileReadTrackKey,
  isGrepTool,
  isReadTool,
  isWriteTool,
  normalizeFilePath,
  readSliceKey,
} from "../utils/tools.js";

function fileSignature(absolutePath: string): string | null {
  try {
    const st = fs.statSync(absolutePath);
    if (!st.isFile()) return null;
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

function resolveAbsolute(
  projectRoot: string,
  filePath: string,
  cwd?: string,
): string {
  if (path.isAbsolute(filePath)) return filePath;
  const base = cwd && fs.existsSync(cwd) ? cwd : projectRoot;
  return path.resolve(base, filePath);
}

export function evaluateExplorationPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
  projectRoot: string,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const toolName = payload.tool_name;
  const now = new Date().toISOString();

  if (!isReadTool(toolName)) {
    return { response: {}, triggers };
  }

  const rawPath = extractFilePath(payload.tool_input);
  if (!rawPath) return { response: {}, triggers };

  const norm = normalizeFilePath(rawPath, payload.cwd);
  const abs = resolveAbsolute(projectRoot, rawPath, payload.cwd);
  const signature = fileSignature(abs) ?? "unknown";
  const slice = readSliceKey(payload.tool_input);
  const trackKey = fileReadTrackKey(norm, slice);
  const existing = state.fileReads[trackKey];

  let nextCount = 1;
  if (existing && existing.signature === signature && existing.slice === slice) {
    nextCount = existing.count + 1;
  } else {
    nextCount = 1;
  }

  // Persist tentative count for this evaluation (caller saves state)
  state.fileReads[trackKey] = { count: nextCount, signature, slice };

  const blockAt = config.explorationBudget.blockRepeatedFileReads;
  if (blockAt !== null && nextCount >= blockAt) {
    const message =
      `File "${norm}" has not changed since your last read ` +
      `(same slice ${slice || "full"}, signature unchanged). ` +
      `Do not re-read it; use information you already have.`;
    const trigger: GuardTrigger = {
      rule: "explorationBudget.blockRepeatedFileReads",
      action: "block",
      message,
      userMessage: `agent-brakes blocked repeated unchanged read of ${norm}`,
      at: now,
    };
    triggers.push(trigger);
    return {
      response: {
        permission: "deny",
        user_message: trigger.userMessage,
        agent_message: message,
      },
      triggers,
    };
  }

  return { response: {}, triggers };
}

export function evaluateExplorationPost(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const toolName = payload.tool_name;
  const now = new Date().toISOString();
  const parts: string[] = [];

  if (isReadTool(toolName)) {
    state.readCount += 1;
    const rawPath = extractFilePath(payload.tool_input);
    if (rawPath) {
      const norm = normalizeFilePath(rawPath, payload.cwd);
      const slice = readSliceKey(payload.tool_input);
      const tracker = state.fileReads[fileReadTrackKey(norm, slice)];
      if (
        tracker &&
        tracker.count >= config.explorationBudget.warnRepeatedFileReads
      ) {
        const msg =
          `Repeated read of "${norm}" (${tracker.count}x, unchanged` +
          `${slice && slice !== ":" ? `, slice ${slice}` : ""}). ` +
          `Prefer recalling prior contents over re-reading.`;
        parts.push(msg);
        triggers.push({
          rule: "explorationBudget.warnRepeatedFileReads",
          action: "warn",
          message: msg,
          at: now,
        });
      }
    }

    if (state.readCount === config.explorationBudget.warnAtReads) {
      const msg =
        `Exploration budget: ${state.readCount} file reads in this session. ` +
        `Narrow your search before continuing.`;
      parts.push(msg);
      triggers.push({
        rule: "explorationBudget.warnAtReads",
        action: "warn",
        message: msg,
        at: now,
      });
    }
  }

  if (isGrepTool(toolName)) {
    state.grepCount += 1;
    if (state.grepCount === config.explorationBudget.warnAtGreps) {
      const msg =
        `Exploration budget: ${state.grepCount} searches in this session. ` +
        `Use more specific patterns or open known files directly.`;
      parts.push(msg);
      triggers.push({
        rule: "explorationBudget.warnAtGreps",
        action: "warn",
        message: msg,
        at: now,
      });
    }
  }

  if (isWriteTool(toolName)) {
    const rawPath = extractFilePath(payload.tool_input);
    if (rawPath) {
      const norm = normalizeFilePath(rawPath, payload.cwd);
      clearFileReadTrackers(state.fileReads, norm);
    }
  }

  if (parts.length === 0) return { response: {}, triggers };
  return {
    response: { additional_context: parts.join(" ") },
    triggers,
  };
}

/** Reset read tracking when a write lands (also called from write guard). */
export function resetFileReadOnWrite(
  state: SessionState,
  filePath: string,
  cwd?: string,
): void {
  const norm = normalizeFilePath(filePath, cwd);
  clearFileReadTrackers(state.fileReads, norm);
}
