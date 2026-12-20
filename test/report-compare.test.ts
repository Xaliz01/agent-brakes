import assert from "node:assert/strict";
import test from "node:test";
import { aggregateSessions, buildReport, runReport } from "../dist/report.js";
import { buildCompare, runCompare } from "../dist/compare.js";
import { estimateCostUsd, resolvePricing } from "../dist/pricing.js";
import { defaultConfig } from "../dist/config.js";
import { makeTempProject, seedTelemetry } from "./helpers.js";
import type { TelemetryRecord } from "../dist/types.js";

test("multi-stop token accumulation sums across turns", () => {
  const config = defaultConfig(false);
  const records: TelemetryRecord[] = [
    {
      ts: "2026-01-01T00:00:00.000Z",
      conversationId: "conv-multi",
      event: "postToolUse",
      toolName: "Read",
      // token fields on non-stop must be ignored by aggregator even if present
      inputTokens: 999999,
      outputTokens: 999999,
    },
    {
      ts: "2026-01-01T00:01:00.000Z",
      conversationId: "conv-multi",
      event: "stop",
      model: "claude-sonnet-4",
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadTokens: 200,
      contextUsagePercent: 40,
    },
    {
      ts: "2026-01-01T00:02:00.000Z",
      conversationId: "conv-multi",
      event: "stop",
      model: "claude-sonnet-4",
      inputTokens: 2500,
      outputTokens: 50,
      cacheReadTokens: 800,
      contextUsagePercent: 55,
    },
  ];

  const [session] = aggregateSessions(records, config);
  assert.equal(session.stopCount, 2);
  assert.equal(session.inputTokens, 3500);
  assert.equal(session.outputTokens, 150);
  assert.equal(session.cacheReadTokens, 1000);
  assert.equal(session.contextPeakPercent, 55);
  assert.equal(session.reads, 1);
});

test("$ cost math separates fresh input, cache-read, and output", () => {
  const pricing = {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  };
  // input 1000, cache 200 → fresh 800
  const cost = estimateCostUsd(
    { inputTokens: 1000, cacheReadTokens: 200, outputTokens: 100 },
    pricing,
  );
  const expected =
    (800 / 1_000_000) * 3 + (200 / 1_000_000) * 0.3 + (100 / 1_000_000) * 15;
  assert.ok(Math.abs(cost - expected) < 1e-9);
});

test("cache-read tokens exceeding input clamps fresh input to 0", () => {
  const pricing = {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  };
  const cost = estimateCostUsd(
    { inputTokens: 100, cacheReadTokens: 500, outputTokens: 0 },
    pricing,
  );
  const expected = (500 / 1_000_000) * 0.3;
  assert.ok(Math.abs(cost - expected) < 1e-9);
});

test("resolvePricing matches versioned model ids", () => {
  const config = defaultConfig(false);
  const p = resolvePricing("claude-sonnet-4-20250514", config);
  assert.equal(p.inputPerMillion, 3);
});

test("compare renders A/B deltas and supports --json", () => {
  const root = makeTempProject();
  seedTelemetry(root, [
    {
      ts: "2026-01-01T00:00:00.000Z",
      conversationId: "aaaa-baseline",
      event: "postToolUse",
      toolName: "Read",
    },
    {
      ts: "2026-01-01T00:00:01.000Z",
      conversationId: "aaaa-baseline",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:02.000Z",
      conversationId: "aaaa-baseline",
      event: "stop",
      model: "claude-sonnet-4",
      inputTokens: 4950000,
      outputTokens: 46700,
      cacheReadTokens: 0,
      contextUsagePercent: 70,
    },
    {
      ts: "2026-01-02T00:00:00.000Z",
      conversationId: "bbbb-brakes",
      event: "postToolUse",
      toolName: "Read",
    },
    {
      ts: "2026-01-02T00:00:02.000Z",
      conversationId: "bbbb-brakes",
      event: "stop",
      model: "claude-sonnet-4",
      inputTokens: 2590000,
      outputTokens: 29200,
      cacheReadTokens: 0,
      contextUsagePercent: 50,
    },
  ]);

  const result = buildCompare({
    sessionA: "aaaa",
    sessionB: "bbbb",
    projectRoot: root,
  });
  assert.equal(result.metrics.find((m) => m.key === "reads")?.a, 1);
  assert.equal(result.metrics.find((m) => m.key === "reads")?.b, 1);
  assert.equal(
    result.metrics.find((m) => m.key === "inputTokens")?.delta,
    2590000 - 4950000,
  );

  const text = runCompare({
    sessionA: "aaaa",
    sessionB: "bbbb",
    projectRoot: root,
  });
  assert.match(text, /Total tool calls/);
  assert.match(text, /Input tokens/);
  assert.match(text, /Estimated \$ cost/);

  const json = runCompare({
    sessionA: "aaaa",
    sessionB: "bbbb",
    projectRoot: root,
    json: true,
  });
  const parsed = JSON.parse(json) as { metrics: unknown[] };
  assert.ok(Array.isArray(parsed.metrics));
});

test("report --json aggregates sessions from usage.jsonl", () => {
  const root = makeTempProject();
  seedTelemetry(root, [
    {
      ts: "2026-01-01T00:00:00.000Z",
      conversationId: "report-sess-1",
      event: "stop",
      model: "gpt-4o",
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 10,
    },
  ]);
  const sessions = buildReport({ projectRoot: root });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].inputTokens, 100);

  const out = runReport({ projectRoot: root, json: true });
  const parsed = JSON.parse(out) as Array<{ conversationId: string }>;
  assert.equal(parsed[0].conversationId, "report-sess-1");
});

test("user pricing overrides apply", () => {
  const config = defaultConfig(false);
  config.pricing["claude-sonnet-4"] = {
    inputPerMillion: 1,
    cacheReadPerMillion: 0.1,
    outputPerMillion: 5,
  };
  const p = resolvePricing("claude-sonnet-4", config);
  assert.equal(p.inputPerMillion, 1);
  assert.equal(p.outputPerMillion, 5);
});

test("waste signals count from wasteSignal and deduped outputChars", () => {
  const config = defaultConfig(false);
  config.largeToolOutput.warnAtChars = 100;
  const records: TelemetryRecord[] = [
    {
      ts: "2026-01-01T00:00:00.000Z",
      conversationId: "waste-off",
      event: "preToolUse",
      toolName: "Read",
      wasteSignal: { rule: "explorationBudget.blockRepeatedFileReads" },
    },
    {
      ts: "2026-01-01T00:00:01.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "StrReplace",
      wasteSignal: { rule: "repeatedFileWrites.warnAfter" },
    },
    {
      ts: "2026-01-01T00:00:02.000Z",
      conversationId: "waste-off",
      event: "afterShellExecution",
      toolName: "Shell",
      toolUseId: "same-shell",
      command: "npm test",
      outputChars: 500,
    },
    {
      ts: "2026-01-01T00:00:02.100Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Shell",
      toolUseId: "same-shell",
      command: "npm test",
      outputChars: 500,
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
    {
      ts: "2026-01-01T00:00:03.000Z",
      conversationId: "waste-off",
      event: "postToolUse",
      toolName: "Grep",
    },
  ];

  const [session] = aggregateSessions(records, config);
  assert.equal(session.guardWarnings, 0);
  assert.equal(session.guardBlocks, 0);
  assert.equal(session.wasteSignals.repeatedFileReads, 1);
  assert.equal(session.wasteSignals.repeatedFileWrites, 1);
  assert.equal(session.wasteSignals.largeOutputs, 1);
  assert.equal(session.wasteSignals.highGrepCounts, true);
});

test("compare header keeps spacing between truncated session ids", () => {
  const root = makeTempProject();
  const idA = "d4dcffc9-dd6d-407b-b111-aaaaaaaaaaaa";
  const idB = "ab10d32c-54ac-4ad0-b222-bbbbbbbbbbbb";
  seedTelemetry(root, [
    {
      ts: "2026-01-01T00:00:00.000Z",
      conversationId: idA,
      event: "stop",
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 0,
    },
    {
      ts: "2026-01-02T00:00:00.000Z",
      conversationId: idB,
      event: "stop",
      inputTokens: 5,
      outputTokens: 1,
      cacheReadTokens: 0,
    },
  ]);

  const text = runCompare({
    sessionA: "d4dcffc9",
    sessionB: "ab10d32c",
    projectRoot: root,
  });
  const idRow = text
    .split("\n")
    .find((line) => line.includes("d4dcffc9") && line.includes("ab10d32c"));
  assert.ok(idRow, "expected short-id header row");
  assert.match(idRow!, /d4dcffc9-\S+\s{2,}ab10d32c-/);
  assert.doesNotMatch(idRow!, /…ab10d32c/);
});
