import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import { extractCommand } from "../utils/tools.js";
import { detectNoisyCommand } from "../utils/shell.js";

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

export function evaluateLargeOutputAndNoise(
  payload: HookPayload,
  _state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[]; outputChars: number } {
  const triggers: GuardTrigger[] = [];
  const parts: string[] = [];
  const now = new Date().toISOString();
  const chars = outputLength(payload);

  if (chars >= config.largeToolOutput.warnAtChars) {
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

  if (config.noisyCommands.enabled) {
    const command = extractCommand(payload.tool_input, payload.command);
    if (command) {
      const guidance = detectNoisyCommand(command);
      if (guidance) {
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

  if (parts.length === 0) {
    return { response: {}, triggers, outputChars: chars };
  }
  return {
    response: { additional_context: parts.join(" ") },
    triggers,
    outputChars: chars,
  };
}
