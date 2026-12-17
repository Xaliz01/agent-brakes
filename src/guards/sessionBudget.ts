import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";

export function evaluateSessionBudgetPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  // Only count real tool events
  if (!payload.tool_name) return { response: {}, triggers };

  const next = state.toolCallCount + 1;
  const now = new Date().toISOString();

  if (next >= config.sessionBudget.blockAtToolCalls) {
    const message =
      `Session tool-call budget exceeded (${next}/${config.sessionBudget.blockAtToolCalls}). ` +
      `Summarize progress and stop or ask the user how to proceed.`;
    const trigger: GuardTrigger = {
      rule: "sessionBudget.blockAtToolCalls",
      action: "block",
      message,
      userMessage: "agent-brakes blocked further tools — session budget reached",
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

export function evaluateSessionBudgetPost(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!payload.tool_name) return { response: {}, triggers };

  state.toolCallCount += 1;
  if (state.toolCallCount === config.sessionBudget.warnAtToolCalls) {
    const message =
      `Session budget warning: ${state.toolCallCount} tool calls. ` +
      `Prefer finishing with fewer steps.`;
    triggers.push({
      rule: "sessionBudget.warnAtToolCalls",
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
