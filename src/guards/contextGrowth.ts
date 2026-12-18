import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";

export function evaluateContextGrowth(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const now = new Date().toISOString();

  const pct =
    typeof payload.context_usage_percent === "number"
      ? payload.context_usage_percent
      : undefined;

  if (typeof pct === "number" && pct > state.contextPeakPercent) {
    state.contextPeakPercent = pct;
  }

  if (payload.hook_event_name === "preCompact") {
    state.compactionCount += 1;
    const parts: string[] = [];

    if (
      typeof pct === "number" &&
      pct >= config.contextGrowth.warnAtPercent
    ) {
      parts.push(
        `Context usage at ${pct.toFixed(1)}% before compaction. ` +
          `Reduce exploration and avoid re-reading large outputs.`,
      );
    }

    if (state.compactionCount >= config.contextGrowth.maxCompactions) {
      parts.push(
        `This session has compacted ${state.compactionCount} times. ` +
          `Consider summarizing and starting a fresh conversation for remaining work.`,
      );
    }

    if (parts.length === 0) {
      parts.push(
        `Context compaction #${state.compactionCount}. ` +
          `Prefer concise tool use going forward.`,
      );
    }

    const message = parts.join(" ");
    triggers.push({
      rule: "contextGrowth",
      action: "warn",
      message,
      userMessage: message,
      at: now,
    });
    return {
      response: { user_message: message },
      triggers,
    };
  }

  return { response: {}, triggers };
}
