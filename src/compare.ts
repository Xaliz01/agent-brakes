import { buildReport } from "./report.js";
import { formatUsd } from "./pricing.js";
import type { SessionAggregate } from "./types.js";

export interface CompareOptions {
  sessionA: string;
  sessionB: string;
  json?: boolean;
  projectRoot?: string;
}

export interface CompareMetric {
  key: string;
  label: string;
  a: number;
  b: number;
  delta: number;
  pctChange: number | null;
  format?: "int" | "usd" | "pct";
}

export interface CompareResult {
  sessionA: SessionAggregate;
  sessionB: SessionAggregate;
  metrics: CompareMetric[];
}

function findSession(
  sessions: SessionAggregate[],
  prefix: string,
): SessionAggregate {
  const p = prefix.toLowerCase();
  const matches = sessions.filter((s) =>
    s.conversationId.toLowerCase().startsWith(p),
  );
  if (matches.length === 0) {
    throw new Error(`No session matching prefix "${prefix}"`);
  }
  if (matches.length > 1) {
    const ids = matches.map((m) => m.conversationId).join(", ");
    throw new Error(
      `Ambiguous session prefix "${prefix}" matched ${matches.length} sessions: ${ids}`,
    );
  }
  return matches[0];
}

function metric(
  key: string,
  label: string,
  a: number,
  b: number,
  format: CompareMetric["format"] = "int",
): CompareMetric {
  const delta = b - a;
  const pctChange = a === 0 ? (b === 0 ? 0 : null) : (delta / a) * 100;
  return { key, label, a, b, delta, pctChange, format };
}

export function buildCompare(options: CompareOptions): CompareResult {
  const sessions = buildReport({ projectRoot: options.projectRoot });
  const sessionA = findSession(sessions, options.sessionA);
  const sessionB = findSession(sessions, options.sessionB);

  const metrics: CompareMetric[] = [
    metric("toolCalls", "Total tool calls", sessionA.toolCalls, sessionB.toolCalls),
    metric("reads", "Read", sessionA.reads, sessionB.reads),
    metric("greps", "Grep", sessionA.greps, sessionB.greps),
    metric("writes", "Write", sessionA.writes, sessionB.writes),
    metric("shells", "Shell", sessionA.shells, sessionB.shells),
    metric(
      "inputTokens",
      "Input tokens",
      sessionA.inputTokens,
      sessionB.inputTokens,
    ),
    metric(
      "outputTokens",
      "Output tokens",
      sessionA.outputTokens,
      sessionB.outputTokens,
    ),
    metric(
      "cacheReadTokens",
      "Cache-read tokens",
      sessionA.cacheReadTokens,
      sessionB.cacheReadTokens,
    ),
    metric(
      "estimatedCostUsd",
      "Estimated $ cost",
      sessionA.estimatedCostUsd,
      sessionB.estimatedCostUsd,
      "usd",
    ),
    metric(
      "contextPeakPercent",
      "Context peak %",
      sessionA.contextPeakPercent,
      sessionB.contextPeakPercent,
      "pct",
    ),
    metric(
      "guardTriggers",
      "Guard triggers",
      sessionA.guardWarnings + sessionA.guardBlocks,
      sessionB.guardWarnings + sessionB.guardBlocks,
    ),
  ];

  return { sessionA, sessionB, metrics };
}

function fmtValue(value: number, format: CompareMetric["format"]): string {
  if (format === "usd") return formatUsd(value);
  if (format === "pct") return `${value.toFixed(1)}%`;
  return Math.round(value).toLocaleString();
}

function fmtDelta(m: CompareMetric): string {
  const sign = m.delta > 0 ? "+" : "";
  const abs =
    m.format === "usd"
      ? `${sign}${formatUsd(m.delta)}`
      : m.format === "pct"
        ? `${sign}${m.delta.toFixed(1)}%`
        : `${sign}${Math.round(m.delta).toLocaleString()}`;
  if (m.pctChange === null) return `${abs} (n/a)`;
  const pctSign = m.pctChange > 0 ? "+" : "";
  return `${abs} (${pctSign}${m.pctChange.toFixed(1)}%)`;
}

function pad(str: string, width: number): string {
  if (str.length >= width) return str;
  return str + " ".repeat(width - str.length);
}

function padLeft(str: string, width: number): string {
  if (str.length >= width) return str;
  return " ".repeat(width - str.length) + str;
}

function fit(str: string, width: number): string {
  if (width <= 0) return "";
  if (str.length <= width) return str;
  if (width === 1) return "…";
  return `${str.slice(0, width - 1)}…`;
}

export function formatCompareText(result: CompareResult): string {
  const aId = result.sessionA.conversationId;
  const bId = result.sessionB.conversationId;

  const lines: string[] = [];
  lines.push("agent-brakes compare");
  lines.push(`  A: ${aId}`);
  lines.push(`  B: ${bId}`);
  lines.push("");

  // Wide enough for truncated UUID prefixes; gap keeps A/B from colliding.
  const col = { label: 22, a: 20, b: 20, delta: 24 };
  const gap = "  ";
  const ruleWidth = col.label + col.a + gap.length + col.b + col.delta;
  lines.push(
    `${pad("Metric", col.label)}${padLeft("A", col.a)}${gap}${padLeft("B", col.b)}${padLeft("Δ (B−A)", col.delta)}`,
  );
  lines.push("─".repeat(ruleWidth));

  // Clarifying short ids — right-pad A so truncated UUIDs never run into B.
  lines.push(
    `${pad("", col.label)}${pad(fit(aId, col.a), col.a)}${gap}${pad(fit(bId, col.b), col.b)}${pad("", col.delta)}`,
  );

  for (const m of result.metrics) {
    lines.push(
      `${pad(m.label, col.label)}${padLeft(fmtValue(m.a, m.format), col.a)}${gap}${padLeft(fmtValue(m.b, m.format), col.b)}${padLeft(fmtDelta(m), col.delta)}`,
    );
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function runCompare(options: CompareOptions): string {
  const result = buildCompare(options);
  if (options.json) {
    return `${JSON.stringify(result, null, 2)}\n`;
  }
  return formatCompareText(result);
}
