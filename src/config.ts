import fs from "node:fs";
import path from "node:path";
import type { BrakesConfig, ModelPricing } from "./types.js";
import { BRAKES_DIR, CONFIG_FILE } from "./paths.js";
import { setMapAlwaysApply } from "./map/lifecycle.js";

/** Built-in pricing for popular models (USD per 1M tokens). */
export const BUILTIN_PRICING: Record<string, ModelPricing> = {
  // Claude
  "claude-opus-4": {
    inputPerMillion: 15,
    cacheReadPerMillion: 1.5,
    outputPerMillion: 75,
  },
  "claude-opus-4-20250514": {
    inputPerMillion: 15,
    cacheReadPerMillion: 1.5,
    outputPerMillion: 75,
  },
  "claude-sonnet-4": {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  },
  "claude-sonnet-4-20250514": {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  },
  "claude-3-5-sonnet": {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.3,
    outputPerMillion: 15,
  },
  "claude-3-5-haiku": {
    inputPerMillion: 0.8,
    cacheReadPerMillion: 0.08,
    outputPerMillion: 4,
  },
  "claude-haiku-4": {
    inputPerMillion: 0.8,
    cacheReadPerMillion: 0.08,
    outputPerMillion: 4,
  },
  // GPT
  "gpt-4.1": {
    inputPerMillion: 2,
    cacheReadPerMillion: 0.5,
    outputPerMillion: 8,
  },
  "gpt-4.1-mini": {
    inputPerMillion: 0.4,
    cacheReadPerMillion: 0.1,
    outputPerMillion: 1.6,
  },
  "gpt-4o": {
    inputPerMillion: 2.5,
    cacheReadPerMillion: 1.25,
    outputPerMillion: 10,
  },
  "gpt-4o-mini": {
    inputPerMillion: 0.15,
    cacheReadPerMillion: 0.075,
    outputPerMillion: 0.6,
  },
  "o3": {
    inputPerMillion: 2,
    cacheReadPerMillion: 0.5,
    outputPerMillion: 8,
  },
  "o4-mini": {
    inputPerMillion: 1.1,
    cacheReadPerMillion: 0.275,
    outputPerMillion: 4.4,
  },
  // Gemini
  "gemini-2.5-pro": {
    inputPerMillion: 1.25,
    cacheReadPerMillion: 0.315,
    outputPerMillion: 10,
  },
  "gemini-2.5-flash": {
    inputPerMillion: 0.15,
    cacheReadPerMillion: 0.0375,
    outputPerMillion: 0.6,
  },
  "gemini-2.0-flash": {
    inputPerMillion: 0.1,
    cacheReadPerMillion: 0.025,
    outputPerMillion: 0.4,
  },
  // Grok
  "grok-3": {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.75,
    outputPerMillion: 15,
  },
  "grok-4": {
    inputPerMillion: 3,
    cacheReadPerMillion: 0.75,
    outputPerMillion: 15,
  },
  "grok-2": {
    inputPerMillion: 2,
    cacheReadPerMillion: 0.5,
    outputPerMillion: 10,
  },
};

export const DEFAULT_FALLBACK_PRICING: ModelPricing = {
  inputPerMillion: 3,
  cacheReadPerMillion: 0.3,
  outputPerMillion: 15,
};

export function defaultConfig(strict = false): BrakesConfig {
  return {
    enabled: true,
    debug: false,
    explorationBudget: {
      warnAtReads: 30,
      warnAtGreps: 10,
      warnRepeatedFileReads: 3,
      // Default: warn-only. Hard-block only in --strict (or explicit config).
      blockRepeatedFileReads: strict ? 3 : null,
    },
    repeatedFileWrites: {
      warnAfter: 4,
      blockAfter: null,
    },
    repeatedShellFailures: {
      warnAfter: 3,
      blockIdenticalAfter: 3,
      blockAfter: 6,
    },
    largeToolOutput: {
      warnAtChars: 40_000,
    },
    noisyCommands: {
      enabled: true,
    },
    unboundedRead: {
      enabled: true,
      maxLines: 500,
      maxBytes: 25_000,
      block: false,
    },
    verboseShell: {
      enabled: true,
      block: false,
    },
    repeatedToolCalls: {
      windowSize: 8,
      warnAfter: 3,
      blockAfter: 5,
    },
    sessionBudget: {
      warnAtToolCalls: 120,
      blockAtToolCalls: 250,
    },
    contextGrowth: {
      warnAtPercent: 75,
      maxCompactions: 4,
    },
    terminalPolling: {
      warnAfter: 10,
      blockAfter: 15,
    },
    pricing: {},
    fallbackPricing: { ...DEFAULT_FALLBACK_PRICING },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeDeep<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const existing = result[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = mergeDeep(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

export function loadConfig(projectRoot: string): BrakesConfig {
  const configPath = path.join(projectRoot, BRAKES_DIR, CONFIG_FILE);
  const base = defaultConfig(false);
  if (!fs.existsSync(configPath)) {
    return base;
  }
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return base;
    }
    return mergeDeep(
      base as unknown as Record<string, unknown>,
      parsed,
    ) as unknown as BrakesConfig;
  } catch {
    return base;
  }
}

export function writeConfig(
  projectRoot: string,
  config: BrakesConfig,
  dryRun = false,
): string {
  const dir = path.join(projectRoot, BRAKES_DIR);
  const configPath = path.join(dir, CONFIG_FILE);
  const body = `${JSON.stringify(config, null, 2)}\n`;
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configPath, body, "utf8");
  }
  return configPath;
}

export interface SetGuardsEnabledResult {
  configPath: string;
  enabled: boolean;
  created: boolean;
  /** Whether the generated map rule's alwaysApply was updated. */
  mapUpdated: boolean;
}

/**
 * Toggle top-level `enabled` in `.brakes/config.json`.
 * Creates a default config when missing; otherwise preserves all existing keys.
 * Also toggles `alwaysApply` on `.cursor/rules/agent-brakes-map.mdc` when present
 * so A/B `off` baselines do not benefit from the map rule.
 */
export function setGuardsEnabled(
  projectRoot: string,
  enabled: boolean,
): SetGuardsEnabledResult {
  const dir = path.join(projectRoot, BRAKES_DIR);
  const configPath = path.join(dir, CONFIG_FILE);
  fs.mkdirSync(dir, { recursive: true });

  let created = false;
  if (!fs.existsSync(configPath)) {
    const config = defaultConfig(false);
    config.enabled = enabled;
    writeConfig(projectRoot, config);
    created = true;
  } else {
    let parsed: Record<string, unknown> = {};
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (isPlainObject(raw)) {
        parsed = { ...raw };
      }
    } catch {
      parsed = {};
    }
    parsed.enabled = enabled;
    fs.writeFileSync(configPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  }

  const mapUpdated = setMapAlwaysApply(projectRoot, enabled);
  return { configPath, enabled, created, mapUpdated };
}
