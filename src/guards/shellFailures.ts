import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import { extractCommand, isShellTool } from "../utils/tools.js";
import { isShellFailureStatus, normalizeCommand } from "../utils/shell.js";

function recordFailure(
  state: SessionState,
  command: string | undefined,
): void {
  state.consecutiveShellFailures += 1;
  if (!command) {
    state.lastFailedCommand = null;
    state.identicalCommandFailureStreak = 0;
    return;
  }
  const norm = normalizeCommand(command);
  if (state.lastFailedCommand === norm) {
    state.identicalCommandFailureStreak += 1;
  } else {
    state.lastFailedCommand = norm;
    state.identicalCommandFailureStreak = 1;
  }
}

function recordSuccess(state: SessionState): void {
  state.consecutiveShellFailures = 0;
  state.lastFailedCommand = null;
  state.identicalCommandFailureStreak = 0;
}

export function evaluateShellFailuresPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  if (!isShellTool(payload.tool_name) && payload.hook_event_name !== "preToolUse") {
    return { response: {}, triggers };
  }
  if (!isShellTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const command = extractCommand(payload.tool_input, payload.command);
  const cfg = config.repeatedShellFailures;
  const now = new Date().toISOString();

  if (state.consecutiveShellFailures >= cfg.blockAfter) {
    const message =
      `Blocked: ${state.consecutiveShellFailures} consecutive shell failures. ` +
      `Diagnose the root cause before running another command.`;
    const trigger: GuardTrigger = {
      rule: "repeatedShellFailures.blockAfter",
      action: "block",
      message,
      userMessage: "agent-brakes blocked shell after consecutive failures",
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

  if (
    command &&
    state.lastFailedCommand === normalizeCommand(command) &&
    state.identicalCommandFailureStreak >= cfg.blockIdenticalAfter
  ) {
    const message =
      `Blocked: the exact command has failed ` +
      `${state.identicalCommandFailureStreak} consecutive times. ` +
      `Do not repeat it — inspect the error and change approach.\n` +
      `Command: ${normalizeCommand(command)}`;
    const trigger: GuardTrigger = {
      rule: "repeatedShellFailures.blockIdenticalAfter",
      action: "block",
      message,
      userMessage: "agent-brakes blocked identical failing shell command",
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

export function evaluateShellFailuresPost(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
  failed: boolean,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const event = payload.hook_event_name;
  const isShellEvent =
    isShellTool(payload.tool_name) ||
    event === "afterShellExecution" ||
    event === "postToolUseFailure";

  if (!isShellEvent) return { response: {}, triggers };

  if (event === "afterShellExecution" || isShellTool(payload.tool_name)) {
    state.shellCount += 1;
  }

  const command = extractCommand(payload.tool_input, payload.command);
  const now = new Date().toISOString();

  if (failed || event === "postToolUseFailure" || isShellFailureStatus(payload.status)) {
    recordFailure(state, command);
    if (
      state.consecutiveShellFailures === config.repeatedShellFailures.warnAfter
    ) {
      const message =
        `Warning: ${state.consecutiveShellFailures} consecutive shell failures. ` +
        `Stop retrying blindly — read the error and fix the underlying issue.`;
      triggers.push({
        rule: "repeatedShellFailures.warnAfter",
        action: "warn",
        message,
        at: now,
      });
      return {
        response: { additional_context: message },
        triggers,
      };
    }
  } else if (event === "afterShellExecution" || event === "postToolUse") {
    // Successful shell resets streak
    if (!failed && !isShellFailureStatus(payload.status)) {
      recordSuccess(state);
    }
  }

  return { response: {}, triggers };
}
