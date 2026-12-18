import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import { isPollTool } from "../utils/tools.js";

export function evaluateTerminalPollingPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!isPollTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const next = state.terminalPollCount + 1;
  const now = new Date().toISOString();

  if (next >= config.terminalPolling.blockAfter) {
    const message =
      `Blocked: ${next} terminal polls this session. ` +
      `Stop polling — wait with a longer interval or inspect logs another way.`;
    const trigger: GuardTrigger = {
      rule: "terminalPolling.blockAfter",
      action: "block",
      message,
      userMessage: "agent-brakes blocked excessive terminal polling",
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

export function evaluateTerminalPollingPost(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!isPollTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  state.terminalPollCount += 1;
  if (state.terminalPollCount === config.terminalPolling.warnAfter) {
    const message =
      `Terminal polling warning: ${state.terminalPollCount} polls. ` +
      `Prefer longer waits instead of tight polling loops.`;
    triggers.push({
      rule: "terminalPolling.warnAfter",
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
