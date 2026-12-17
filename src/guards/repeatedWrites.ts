import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import {
  extractFilePath,
  isWriteTool,
  normalizeFilePath,
} from "../utils/tools.js";
import { resetFileReadOnWrite } from "./exploration.js";

export function evaluateRepeatedWritesPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!isWriteTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const rawPath = extractFilePath(payload.tool_input);
  if (!rawPath) return { response: {}, triggers };

  const norm = normalizeFilePath(rawPath, payload.cwd);
  const count = state.fileWrites[norm] ?? 0;
  const blockAfter = config.repeatedFileWrites.blockAfter;

  if (blockAfter !== null && count + 1 >= blockAfter) {
    const message =
      `You have written to "${norm}" ${count} times already this session. ` +
      `Plan a clean edit instead of thrashing the same file.`;
    const trigger: GuardTrigger = {
      rule: "repeatedFileWrites.blockAfter",
      action: "block",
      message,
      userMessage: `agent-brakes blocked excessive writes to ${norm}`,
      at: new Date().toISOString(),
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

export function evaluateRepeatedWritesPost(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!isWriteTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const rawPath = extractFilePath(payload.tool_input);
  if (!rawPath) return { response: {}, triggers };

  const norm = normalizeFilePath(rawPath, payload.cwd);
  const next = (state.fileWrites[norm] ?? 0) + 1;
  state.fileWrites[norm] = next;
  state.writeCount += 1;
  resetFileReadOnWrite(state, rawPath, payload.cwd);

  if (next === config.repeatedFileWrites.warnAfter) {
    const message =
      `Repeated writes to "${norm}" (${next}x this session). ` +
      `Batch related edits and avoid thrashing the same file.`;
    triggers.push({
      rule: "repeatedFileWrites.warnAfter",
      action: "warn",
      message,
      at: new Date().toISOString(),
    });
    return {
      response: { additional_context: message },
      triggers,
    };
  }

  return { response: {}, triggers };
}
