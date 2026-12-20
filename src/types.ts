/** Cursor hook event names supported by agent-brakes. */
export type HookEventName =
  | "preToolUse"
  | "postToolUse"
  | "postToolUseFailure"
  | "afterShellExecution"
  | "preCompact"
  | "stop";

/** Stdin JSON payload from Cursor hooks (fields may be absent). */
export interface HookPayload {
  hook_event_name?: string;
  conversation_id?: string;
  workspace_roots?: string[];
  cwd?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: ToolInput;
  tool_output?: unknown;
  command?: string;
  output?: string;
  error_message?: string;
  duration?: number;
  model?: string;
  model_id?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  context_tokens?: number;
  context_window_size?: number;
  context_usage_percent?: number;
  status?: string;
  message_count?: number;
  loop_count?: number;
  [key: string]: unknown;
}

export interface ToolInput {
  path?: string;
  file_path?: string;
  target_file?: string;
  command?: string;
  offset?: number;
  limit?: number;
  old_string?: string;
  new_string?: string;
  contents?: string;
  content?: string;
  pattern?: string;
  query?: string;
  [key: string]: unknown;
}

/** Stdout JSON responses Cursor understands. */
export type HookResponse =
  | Record<string, never>
  | {
      permission?: "allow" | "deny" | "ask";
      user_message?: string;
      agent_message?: string;
      additional_context?: string;
    };

export type GuardAction = "warn" | "block";

export interface GuardTrigger {
  rule: string;
  action: GuardAction;
  message: string;
  userMessage?: string;
  at: string;
}

export interface FileReadTracker {
  count: number;
  signature: string;
  slice: string;
}

export interface SessionState {
  conversationId: string;
  createdAt: string;
  updatedAt: string;
  toolCallCount: number;
  readCount: number;
  grepCount: number;
  writeCount: number;
  shellCount: number;
  fileReads: Record<string, FileReadTracker>;
  fileWrites: Record<string, number>;
  consecutiveShellFailures: number;
  lastFailedCommand: string | null;
  identicalCommandFailureStreak: number;
  recentToolCalls: string[];
  /**
   * tool_use_id values we denied in preToolUse. Cursor often emits
   * postToolUseFailure for those denies — they must not feed the
   * shell failure circuit breaker.
   */
  recentHookDenies: string[];
  /** Fingerprints for denies when tool_use_id is absent. */
  recentHookDenyKeys: string[];
  /**
   * Keys for large/noisy shell output warnings already emitted this session
   * (dedupe afterShellExecution vs postToolUse for the same command).
   */
  recentOutputWarnKeys: string[];
  /**
   * Unbounded-read warn dedupe: normalized path → file signature (mtime:size).
   * Same file only warns once per session until the file changes.
   */
  unboundedReadWarns: Record<string, string>;
  terminalPollCount: number;
  compactionCount: number;
  contextPeakPercent: number;
  guardTriggers: GuardTrigger[];
}

export interface ModelPricing {
  /** USD per 1M fresh input tokens */
  inputPerMillion: number;
  /** USD per 1M cache-read tokens */
  cacheReadPerMillion: number;
  /** USD per 1M output tokens */
  outputPerMillion: number;
}

export interface ExplorationBudgetConfig {
  warnAtReads: number;
  warnAtGreps: number;
  warnRepeatedFileReads: number;
  /** null disables blocking */
  blockRepeatedFileReads: number | null;
}

export interface RepeatedFileWritesConfig {
  warnAfter: number;
  blockAfter: number | null;
}

export interface RepeatedShellFailuresConfig {
  warnAfter: number;
  blockIdenticalAfter: number;
  blockAfter: number;
}

export interface LargeToolOutputConfig {
  warnAtChars: number;
}

export interface NoisyCommandsConfig {
  enabled: boolean;
}

/** Preventive preToolUse guard for unbounded large/noisy file Reads. */
export interface UnboundedReadConfig {
  enabled: boolean;
  /** Warn when an unbounded Read exceeds this many lines (default 700). */
  maxLines: number;
  /** Warn when an unbounded Read exceeds this many bytes (default 30_000). */
  maxBytes: number;
  /** When true, deny instead of warn (default false). */
  block: boolean;
}

/** Preventive preToolUse guard for verbose/unfiltered Shell commands. */
export interface VerboseShellConfig {
  enabled: boolean;
  /** When true, deny instead of warn (default false). */
  block: boolean;
}

export interface RepeatedToolCallsConfig {
  windowSize: number;
  warnAfter: number;
  blockAfter: number;
}

export interface SessionBudgetConfig {
  warnAtToolCalls: number;
  blockAtToolCalls: number;
}

export interface ContextGrowthConfig {
  warnAtPercent: number;
  maxCompactions: number;
}

export interface TerminalPollingConfig {
  warnAfter: number;
  blockAfter: number;
}

export interface BrakesConfig {
  /**
   * When false, hooks skip all guard warnings/blocks but still append
   * telemetry to `.brakes/usage.jsonl` (for A/B baselines via `compare`).
   */
  enabled: boolean;
  debug: boolean;
  explorationBudget: ExplorationBudgetConfig;
  repeatedFileWrites: RepeatedFileWritesConfig;
  repeatedShellFailures: RepeatedShellFailuresConfig;
  largeToolOutput: LargeToolOutputConfig;
  noisyCommands: NoisyCommandsConfig;
  unboundedRead: UnboundedReadConfig;
  verboseShell: VerboseShellConfig;
  repeatedToolCalls: RepeatedToolCallsConfig;
  sessionBudget: SessionBudgetConfig;
  contextGrowth: ContextGrowthConfig;
  terminalPolling: TerminalPollingConfig;
  /** Model id → pricing overrides (merged over built-in table) */
  pricing: Record<string, ModelPricing>;
  /** Fallback pricing when model is unknown */
  fallbackPricing: ModelPricing;
}

export interface TelemetryRecord {
  ts: string;
  conversationId: string;
  event: string;
  toolName?: string;
  toolUseId?: string;
  command?: string;
  path?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  contextTokens?: number;
  contextWindowSize?: number;
  contextUsagePercent?: number;
  status?: string;
  duration?: number;
  outputChars?: number;
  guard?: {
    rule: string;
    action: GuardAction;
    message: string;
  };
  /**
   * Observed waste when guards are disabled (`enabled: false`): counted in
   * report Waste without incrementing guardWarnings / guardBlocks.
   */
  wasteSignal?: {
    rule: string;
  };
}

export interface SessionAggregate {
  conversationId: string;
  firstTs: string;
  lastTs: string;
  stopCount: number;
  toolCalls: number;
  reads: number;
  greps: number;
  writes: number;
  shells: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  contextPeakPercent: number;
  models: string[];
  estimatedCostUsd: number;
  guardWarnings: number;
  guardBlocks: number;
  wasteSignals: {
    repeatedFileReads: number;
    repeatedFileWrites: number;
    highGrepCounts: boolean;
    largeOutputs: number;
    shellLoops: number;
  };
  toolBreakdown: Record<string, number>;
}

export interface GuardEvaluation {
  response: HookResponse;
  triggers: GuardTrigger[];
  state: SessionState;
}
