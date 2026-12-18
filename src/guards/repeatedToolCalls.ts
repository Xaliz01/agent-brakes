import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import {
  ignoreForRepeatedToolCalls,
  toolCallFingerprint,
} from "../utils/tools.js";

export function evaluateRepeatedToolCallsPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (ignoreForRepeatedToolCalls(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const fp = toolCallFingerprint(payload.tool_name, payload.tool_input);
  if (!fp) return { response: {}, triggers };

  const window = state.recentToolCalls.slice(-config.repeatedToolCalls.windowSize);
  const identical = window.filter((x) => x === fp).length;
  // identical is count already in window; upcoming call would be identical+1
  const nextCount = identical + 1;
  const now = new Date().toISOString();

  if (nextCount >= config.repeatedToolCalls.blockAfter) {
    const message =
      `Blocked: identical tool call repeated ${nextCount} times in the last ` +
      `${config.repeatedToolCalls.windowSize} calls. Change approach instead of looping.`;
    const trigger: GuardTrigger = {
      rule: "repeatedToolCalls.blockAfter",
      action: "block",
      message,
      userMessage: "agent-brakes blocked repeated identical tool call",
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

export function trackToolCall(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (ignoreForRepeatedToolCalls(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const fp = toolCallFingerprint(payload.tool_name, payload.tool_input);
  if (!fp) return { response: {}, triggers };

  state.recentToolCalls.push(fp);
  const maxKeep = Math.max(config.repeatedToolCalls.windowSize * 2, 16);
  if (state.recentToolCalls.length > maxKeep) {
    state.recentToolCalls = state.recentToolCalls.slice(-maxKeep);
  }

  const window = state.recentToolCalls.slice(-config.repeatedToolCalls.windowSize);
  const identical = window.filter((x) => x === fp).length;
  if (identical === config.repeatedToolCalls.warnAfter) {
    const message =
      `Identical tool call seen ${identical} times in the recent window. ` +
      `Avoid looping on the same action.`;
    triggers.push({
      rule: "repeatedToolCalls.warnAfter",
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
