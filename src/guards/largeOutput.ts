import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import { extractCommand } from "../utils/tools.js";
import { detectNoisyCommand, normalizeCommand } from "../utils/shell.js";

const MAX_OUTPUT_WARN_KEYS = 64;

function outputLength(payload: HookPayload): number {
  if (typeof payload.output === "string") return payload.output.length;
  if (typeof payload.tool_output === "string") return payload.tool_output.length;
  if (payload.tool_output != null) {
    try {
      return JSON.stringify(payload.tool_output).length;
    } catch {
      return 0;
    }
  }
  return 0;
}

function outputWarnKey(payload: HookPayload, kind: string): string {
  const id =
    typeof payload.tool_use_id === "string" && payload.tool_use_id.trim()
      ? payload.tool_use_id.trim()
      : undefined;
  if (id) return `${kind}:id:${id}`;
  const command = extractCommand(payload.tool_input, payload.command);
  const cmd = command ? normalizeCommand(command) : "";
  return `${kind}:cmd:${cmd}`;
}

function alreadyWarned(state: SessionState, key: string): boolean {
  return state.recentOutputWarnKeys.includes(key);
}

function rememberWarned(state: SessionState, key: string): void {
  state.recentOutputWarnKeys.push(key);
  if (state.recentOutputWarnKeys.length > MAX_OUTPUT_WARN_KEYS) {
    state.recentOutputWarnKeys = state.recentOutputWarnKeys.slice(
      -MAX_OUTPUT_WARN_KEYS,
    );
  }
}

export function evaluateLargeOutputAndNoise(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[]; outputChars: number } {
  const triggers: GuardTrigger[] = [];
  const parts: string[] = [];
  const now = new Date().toISOString();
  const chars = outputLength(payload);

  if (chars >= config.largeToolOutput.warnAtChars) {
    const key = outputWarnKey(payload, "large");
    if (!alreadyWarned(state, key)) {
      rememberWarned(state, key);
      const message =
        `Large tool output (${chars.toLocaleString()} chars). ` +
        `Prefer filtered/truncated commands (\`| tail -n 80\`, \`--silent\`, targeted paths) ` +
        `so context is not flooded.`;
      parts.push(message);
      triggers.push({
        rule: "largeToolOutput.warnAtChars",
        action: "warn",
        message,
        at: now,
      });
    }
  }

  if (config.noisyCommands.enabled) {
    const command = extractCommand(payload.tool_input, payload.command);
    if (command) {
      const guidance = detectNoisyCommand(command);
      if (guidance) {
        const key = outputWarnKey(payload, "noisy");
        if (!alreadyWarned(state, key)) {
          rememberWarned(state, key);
          parts.push(guidance);
          triggers.push({
            rule: "noisyCommands",
            action: "warn",
            message: guidance,
            at: now,
          });
        }
      }
    }
  }

  if (parts.length === 0) {
    return { response: {}, triggers, outputChars: chars };
  }
  return {
    response: { additional_context: parts.join(" ") },
    triggers,
    outputChars: chars,
  };
}
