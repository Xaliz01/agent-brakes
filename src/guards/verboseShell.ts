import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import { extractCommand, isShellTool } from "../utils/tools.js";
import {
  detectNoisyCommand,
  noisyCommandPattern,
  normalizeCommand,
} from "../utils/shell.js";

const MAX_OUTPUT_WARN_KEYS = 64;

function idOrCmdKey(command: string, toolUseId?: string): string {
  if (toolUseId && toolUseId.trim()) {
    return `noisy:id:${toolUseId.trim()}`;
  }
  return `noisy:cmd:${normalizeCommand(command)}`;
}

function patternKey(command: string): string {
  return `noisy:pattern:${noisyCommandPattern(command)}`;
}

function alreadyWarned(state: SessionState, key: string): boolean {
  return state.recentOutputWarnKeys.includes(key);
}

function rememberWarned(state: SessionState, key: string): void {
  if (state.recentOutputWarnKeys.includes(key)) return;
  state.recentOutputWarnKeys.push(key);
  if (state.recentOutputWarnKeys.length > MAX_OUTPUT_WARN_KEYS) {
    state.recentOutputWarnKeys = state.recentOutputWarnKeys.slice(
      -MAX_OUTPUT_WARN_KEYS,
    );
  }
}

/**
 * preToolUse: warn before running shell commands known to dump huge output
 * when unfiltered/unquiet. Warn-only by default (never blocks unless configured).
 *
 * Rate-limited by coarse command *pattern* (at most once per pattern per session)
 * so repeated `npm test` / build runs do not spam. Also records the tool_use_id
 * key so postToolUse noisyCommands does not double-fire for the same invocation.
 */
export function evaluateVerboseShellPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const cfg = config.verboseShell;
  if (!cfg.enabled) {
    return { response: {}, triggers };
  }
  if (!isShellTool(payload.tool_name)) {
    return { response: {}, triggers };
  }

  const command = extractCommand(payload.tool_input, payload.command);
  if (!command) return { response: {}, triggers };

  const guidance = detectNoisyCommand(command);
  if (!guidance) return { response: {}, triggers };

  const toolUseId =
    typeof payload.tool_use_id === "string" ? payload.tool_use_id : undefined;
  const idKey = idOrCmdKey(command, toolUseId);
  const patKey = patternKey(command);

  // Always mark this invocation so post-tool noisy dedupe still works
  rememberWarned(state, idKey);

  // Pattern already warned this session → silent (no agent spam)
  if (alreadyWarned(state, patKey)) {
    return { response: {}, triggers };
  }
  rememberWarned(state, patKey);

  const now = new Date().toISOString();
  const message = `Before running: ${guidance}`;
  const action = cfg.block === true ? "block" : "warn";
  const trigger: GuardTrigger = {
    rule: action === "block" ? "verboseShell.block" : "verboseShell.warn",
    action,
    message,
    userMessage:
      action === "block"
        ? "agent-brakes blocked verbose/unfiltered shell command"
        : undefined,
    at: now,
  };
  triggers.push(trigger);

  if (action === "block") {
    return {
      response: {
        permission: "deny",
        user_message: trigger.userMessage,
        agent_message: message,
      },
      triggers,
    };
  }

  return {
    response: { additional_context: message },
    triggers,
  };
}
