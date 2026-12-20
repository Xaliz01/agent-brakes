import type { HookPayload, TelemetryRecord } from "./types.js";
import { loadConfig } from "./config.js";
import { resolveProjectRoot } from "./paths.js";
import { loadState, saveState } from "./state.js";
import { appendTelemetry, writeDebugLog } from "./telemetry.js";
import { evaluateGuards } from "./guards/index.js";
import { extractCommand, extractFilePath, categorizeTool } from "./utils/tools.js";
import { failOpen, writeHookResponse } from "./failOpen.js";

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
    process.stdin.on("error", reject);
  });
}

function parsePayload(raw: string): HookPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as HookPayload;
  } catch {
    return null;
  }
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export interface RunHookOptions {
  /** Explicit project root from `--root` (overrides payload resolution). */
  root?: string;
}

export async function runHook(options: RunHookOptions = {}): Promise<void> {
  try {
    const raw = await readStdin();
    const payload = parsePayload(raw);
    if (!payload) {
      failOpen();
      return;
    }

    const projectRoot = resolveProjectRoot(payload, options.root);
    const config = loadConfig(projectRoot);
    const debug =
      config.debug === true || process.env.AGENT_BRAKES_DEBUG === "1";
    const guardsDisabled = config.enabled === false;

    if (debug) {
      writeDebugLog(projectRoot, "hook_payload", {
        event: payload.hook_event_name,
        tool: payload.tool_name,
        conversation: payload.conversation_id,
        keys: Object.keys(payload),
      });
    }

    const conversationId =
      typeof payload.conversation_id === "string" && payload.conversation_id
        ? payload.conversation_id
        : "unknown";

    const state = loadState(projectRoot, conversationId);
    // When disabled: observe state/outputChars/waste, return {} (no warn/block).
    const result = evaluateGuards(payload, state, config, projectRoot, {
      observeOnly: guardsDisabled,
    });

    // Refresh context peak from any event that carries it
    const pct = toNumber(payload.context_usage_percent);
    if (typeof pct === "number" && pct > state.contextPeakPercent) {
      state.contextPeakPercent = pct;
    }

    saveState(projectRoot, state);

    const event = payload.hook_event_name ?? "unknown";
    const isStop = event === "stop";
    const model =
      (typeof payload.model === "string" && payload.model) ||
      (typeof payload.model_id === "string" && payload.model_id) ||
      undefined;

    const record: TelemetryRecord = {
      ts: new Date().toISOString(),
      conversationId,
      event,
      toolName: payload.tool_name,
      toolUseId: payload.tool_use_id,
      command: extractCommand(payload.tool_input, payload.command),
      path: extractFilePath(payload.tool_input),
      model,
      status: payload.status,
      duration: toNumber(payload.duration),
      outputChars: result.outputChars,
    };

    // Multi-stop accumulation: ONLY attach token fields on stop events
    if (isStop) {
      record.inputTokens = toNumber(payload.input_tokens) ?? 0;
      record.outputTokens = toNumber(payload.output_tokens) ?? 0;
      record.cacheReadTokens = toNumber(payload.cache_read_tokens) ?? 0;
      record.contextTokens = toNumber(payload.context_tokens);
      record.contextWindowSize = toNumber(payload.context_window_size);
      record.contextUsagePercent = toNumber(payload.context_usage_percent);
    } else {
      // Still capture context % for peak tracking in aggregates
      const ctxPct = toNumber(payload.context_usage_percent);
      if (ctxPct !== undefined) record.contextUsagePercent = ctxPct;
    }

    if (!guardsDisabled && result.triggers.length > 0) {
      const primary = result.triggers[result.triggers.length - 1];
      record.guard = {
        rule: primary.rule,
        action: primary.action,
        message: primary.message,
      };
    } else if (guardsDisabled && result.triggers.length > 0) {
      const primary = result.triggers[result.triggers.length - 1];
      record.wasteSignal = { rule: primary.rule };
    }

    // Annotate tool category lightly for report waste signals
    if (payload.tool_name) {
      const cat = categorizeTool(payload.tool_name);
      if (debug) {
        writeDebugLog(projectRoot, "tool_category", { cat, tool: payload.tool_name });
      }
    }

    appendTelemetry(projectRoot, record);

    if (guardsDisabled) {
      // Extra waste lines for remaining observed triggers (no guardWarnings)
      for (const trigger of result.triggers) {
        if (
          record.wasteSignal &&
          record.wasteSignal.rule === trigger.rule
        ) {
          continue;
        }
        appendTelemetry(projectRoot, {
          ts: record.ts,
          conversationId,
          event: "waste",
          model,
          toolName: payload.tool_name,
          toolUseId: payload.tool_use_id,
          command: record.command,
          path: record.path,
          outputChars: result.outputChars,
          wasteSignal: { rule: trigger.rule },
        });
      }
    } else {
      // Emit one telemetry line per guard trigger for easy aggregation
      for (const trigger of result.triggers) {
        if (
          record.guard &&
          record.guard.rule === trigger.rule &&
          record.guard.action === trigger.action
        ) {
          continue;
        }
        appendTelemetry(projectRoot, {
          ts: record.ts,
          conversationId,
          event: "guard",
          model,
          guard: {
            rule: trigger.rule,
            action: trigger.action,
            message: trigger.message,
          },
        });
      }
    }

    writeHookResponse(guardsDisabled ? {} : result.response);
  } catch (err) {
    if (process.env.AGENT_BRAKES_DEBUG === "1") {
      try {
        process.stderr.write(
          `[agent-brakes] hook error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      } catch {
        // ignore
      }
    }
    failOpen();
  }
}
