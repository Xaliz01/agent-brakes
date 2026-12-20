import { loadConfig } from "./config.js";
import { estimateCostUsd, formatUsd, resolvePricing } from "./pricing.js";
import { readTelemetryRecords } from "./telemetry.js";
import type {
  BrakesConfig,
  SessionAggregate,
  TelemetryRecord,
} from "./types.js";
import { categorizeTool, normalizeToolName } from "./utils/tools.js";

export interface ReportOptions {
  last?: number;
  session?: string;
  json?: boolean;
  projectRoot?: string;
}

function emptyAggregate(conversationId: string, ts: string): SessionAggregate {
  return {
    conversationId,
    firstTs: ts,
    lastTs: ts,
    stopCount: 0,
    toolCalls: 0,
    reads: 0,
    greps: 0,
    writes: 0,
    shells: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    contextPeakPercent: 0,
    models: [],
    estimatedCostUsd: 0,
    guardWarnings: 0,
    guardBlocks: 0,
    wasteSignals: {
      repeatedFileReads: 0,
      repeatedFileWrites: 0,
      highGrepCounts: false,
      largeOutputs: 0,
      shellLoops: 0,
    },
    toolBreakdown: {},
  };
}

function addModel(agg: SessionAggregate, model: string | undefined): void {
  if (!model) return;
  if (!agg.models.includes(model)) agg.models.push(model);
}

export function aggregateSessions(
  records: TelemetryRecord[],
  config: BrakesConfig,
): SessionAggregate[] {
  const byId = new Map<string, SessionAggregate>();
  /** Dedupes large-output waste across twin shell events / rule+chars. */
  const largeOutputSeen = new Set<string>();

  function largeOutputKeys(rec: TelemetryRecord, id: string): string[] {
    const keys: string[] = [];
    if (rec.toolUseId) keys.push(`${id}|id:${rec.toolUseId}`);
    if (rec.command) {
      keys.push(
        `${id}|cmd:${rec.command}|${typeof rec.outputChars === "number" ? rec.outputChars : ""}`,
      );
    }
    keys.push(`${id}|${rec.ts}|${rec.event}|${rec.outputChars ?? ""}`);
    return keys;
  }

  function noteLargeOutput(rec: TelemetryRecord, id: string, agg: SessionAggregate): void {
    const keys = largeOutputKeys(rec, id);
    if (keys.some((k) => largeOutputSeen.has(k))) return;
    for (const k of keys) largeOutputSeen.add(k);
    agg.wasteSignals.largeOutputs += 1;
  }

  for (const rec of records) {
    const id = rec.conversationId || "unknown";
    let agg = byId.get(id);
    if (!agg) {
      agg = emptyAggregate(id, rec.ts);
      byId.set(id, agg);
    }
    if (rec.ts < agg.firstTs) agg.firstTs = rec.ts;
    if (rec.ts > agg.lastTs) agg.lastTs = rec.ts;

    addModel(agg, rec.model);

    if (
      typeof rec.contextUsagePercent === "number" &&
      rec.contextUsagePercent > agg.contextPeakPercent
    ) {
      agg.contextPeakPercent = rec.contextUsagePercent;
    }

    const wasteRule = rec.guard?.rule ?? rec.wasteSignal?.rule;
    if (rec.guard) {
      if (rec.guard.action === "block") agg.guardBlocks += 1;
      if (rec.guard.action === "warn") agg.guardWarnings += 1;
    }
    if (wasteRule) {
      if (
        wasteRule.includes("warnRepeatedFileReads") ||
        wasteRule.includes("blockRepeatedFileReads")
      ) {
        agg.wasteSignals.repeatedFileReads += 1;
      }
      if (wasteRule.includes("repeatedFileWrites")) {
        agg.wasteSignals.repeatedFileWrites += 1;
      }
      if (wasteRule.includes("largeToolOutput")) {
        noteLargeOutput(rec, id, agg);
      }
      if (
        wasteRule.includes("repeatedShellFailures") ||
        wasteRule.includes("repeatedToolCalls")
      ) {
        agg.wasteSignals.shellLoops += 1;
      }
    }

    if (rec.event === "stop") {
      // Critical: SUM tokens across every stop — never overwrite
      agg.stopCount += 1;
      agg.inputTokens += rec.inputTokens ?? 0;
      agg.outputTokens += rec.outputTokens ?? 0;
      agg.cacheReadTokens += rec.cacheReadTokens ?? 0;
    }

    const toolEvents = new Set([
      "preToolUse",
      "postToolUse",
      "postToolUseFailure",
      "afterShellExecution",
    ]);

    if (toolEvents.has(rec.event) && rec.toolName) {
      // Count tool calls on postToolUse / afterShellExecution / failure to avoid double-count with pre
      if (
        rec.event === "postToolUse" ||
        rec.event === "postToolUseFailure" ||
        rec.event === "afterShellExecution"
      ) {
        agg.toolCalls += 1;
        const name = rec.toolName;
        agg.toolBreakdown[name] = (agg.toolBreakdown[name] ?? 0) + 1;
        const cat = categorizeTool(name);
        if (cat === "read") agg.reads += 1;
        else if (cat === "grep") agg.greps += 1;
        else if (cat === "write") agg.writes += 1;
        else if (cat === "shell") agg.shells += 1;
      }
    }

    // Fair for enabled:false: count large outputs from outputChars even without a rule
    if (
      typeof rec.outputChars === "number" &&
      rec.outputChars >= config.largeToolOutput.warnAtChars
    ) {
      noteLargeOutput(rec, id, agg);
    }
  }

  for (const agg of byId.values()) {
    agg.wasteSignals.highGrepCounts =
      agg.greps >= config.explorationBudget.warnAtGreps;
    const model = agg.models[0];
    const pricing = resolvePricing(model, config);
    agg.estimatedCostUsd = estimateCostUsd(
      {
        inputTokens: agg.inputTokens,
        outputTokens: agg.outputTokens,
        cacheReadTokens: agg.cacheReadTokens,
      },
      pricing,
    );
  }

  return [...byId.values()].sort((a, b) =>
    a.lastTs < b.lastTs ? 1 : a.lastTs > b.lastTs ? -1 : 0,
  );
}

export function filterSessions(
  sessions: SessionAggregate[],
  options: ReportOptions,
): SessionAggregate[] {
  let result = sessions;
  if (options.session) {
    const prefix = options.session.toLowerCase();
    result = result.filter((s) =>
      s.conversationId.toLowerCase().startsWith(prefix),
    );
  }
  if (typeof options.last === "number" && options.last > 0) {
    result = result.slice(0, options.last);
  }
  return result;
}

export function buildReport(
  options: ReportOptions = {},
): SessionAggregate[] {
  const projectRoot = options.projectRoot ?? process.cwd();
  const config = loadConfig(projectRoot);
  const records = readTelemetryRecords(projectRoot);
  const sessions = aggregateSessions(records, config);
  return filterSessions(sessions, options);
}

function pad(str: string, width: number): string {
  if (str.length >= width) return str;
  return str + " ".repeat(width - str.length);
}

function padLeft(str: string, width: number): string {
  if (str.length >= width) return str;
  return " ".repeat(width - str.length) + str;
}

export function formatReportText(sessions: SessionAggregate[]): string {
  if (sessions.length === 0) {
    return "No sessions found in .brakes/usage.jsonl\n";
  }

  const lines: string[] = [];
  lines.push(`agent-brakes report — ${sessions.length} session(s)\n`);

  for (const s of sessions) {
    const shortId =
      s.conversationId.length > 36
        ? `${s.conversationId.slice(0, 36)}…`
        : s.conversationId;
    lines.push("─".repeat(64));
    lines.push(`Session  ${shortId}`);
    lines.push(`Range    ${s.firstTs} → ${s.lastTs}`);
    lines.push(`Stops    ${s.stopCount} turn(s)  |  Model(s): ${s.models.join(", ") || "—"}`);
    lines.push("");
    lines.push("Tool calls");
    lines.push(
      `  total ${s.toolCalls}   Read ${s.reads}   Grep ${s.greps}   Write ${s.writes}   Shell ${s.shells}`,
    );

    const breakdown = Object.entries(s.toolBreakdown).sort(
      (a, b) => b[1] - a[1],
    );
    if (breakdown.length > 0) {
      lines.push("  breakdown:");
      for (const [name, count] of breakdown.slice(0, 12)) {
        lines.push(`    ${pad(name, 28)} ${padLeft(String(count), 5)}`);
      }
    }

    lines.push("");
    lines.push("Tokens (summed across all stop events)");
    lines.push(
      `  input ${s.inputTokens.toLocaleString()}   output ${s.outputTokens.toLocaleString()}   cache-read ${s.cacheReadTokens.toLocaleString()}`,
    );
    lines.push(
      `  estimated cost ${formatUsd(s.estimatedCostUsd)}   context peak ${s.contextPeakPercent.toFixed(1)}%`,
    );

    lines.push("");
    lines.push(
      `Guards   warnings ${s.guardWarnings}   blocks ${s.guardBlocks}`,
    );

    const waste: string[] = [];
    if (s.wasteSignals.repeatedFileReads)
      waste.push(`repeated reads ×${s.wasteSignals.repeatedFileReads}`);
    if (s.wasteSignals.repeatedFileWrites)
      waste.push(`repeated writes ×${s.wasteSignals.repeatedFileWrites}`);
    if (s.wasteSignals.highGrepCounts) waste.push("high grep count");
    if (s.wasteSignals.largeOutputs)
      waste.push(`large outputs ×${s.wasteSignals.largeOutputs}`);
    if (s.wasteSignals.shellLoops)
      waste.push(`shell/tool loops ×${s.wasteSignals.shellLoops}`);
    lines.push(`Waste    ${waste.length ? waste.join(", ") : "none flagged"}`);
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

export function runReport(options: ReportOptions = {}): string {
  const sessions = buildReport(options);
  if (options.json) {
    return `${JSON.stringify(sessions, null, 2)}\n`;
  }
  return formatReportText(sessions);
}

/** Exported for tests — resolve a Read-like tool from breakdown keys. */
export function countToolFamily(
  breakdown: Record<string, number>,
  family: "read" | "grep" | "write" | "shell",
): number {
  let total = 0;
  for (const [name, count] of Object.entries(breakdown)) {
    if (categorizeTool(name) === family) total += count;
    else if (family === "read" && normalizeToolName(name) === "read")
      total += count;
  }
  return total;
}
