import fs from "node:fs";
import path from "node:path";
import type {
  BrakesConfig,
  GuardTrigger,
  HookPayload,
  HookResponse,
  SessionState,
} from "../types.js";
import {
  extractFilePath,
  isReadTool,
  normalizeFilePath,
  readSliceKey,
} from "../utils/tools.js";

const NOISY_BASENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "composer.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
  "Gemfile.lock",
  "Pipfile.lock",
]);

/** True when Read specifies a bounded slice/range (offset/limit/line range). */
export function hasBoundedReadSlice(input: HookPayload["tool_input"]): boolean {
  const slice = readSliceKey(input);
  // readSliceKey returns ":" when fully unbounded
  return slice !== ":";
}

export function isNoisyReadTarget(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (NOISY_BASENAMES.has(base)) return true;
  if (base.endsWith(".min.js") || base.endsWith(".min.css")) return true;
  if (/\.(js|css)\.map$/i.test(base)) return true;
  if (/\.map$/i.test(base) && base.includes(".js")) return true;
  if (/\.(lock|sum)$/i.test(base)) return true;
  return false;
}

function resolveAbsolute(
  projectRoot: string,
  filePath: string,
  cwd?: string,
): string {
  if (path.isAbsolute(filePath)) return filePath;
  const base = cwd && fs.existsSync(cwd) ? cwd : projectRoot;
  return path.resolve(base, filePath);
}

function fileSignature(absolutePath: string): string | null {
  try {
    const st = fs.statSync(absolutePath);
    if (!st.isFile()) return null;
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/**
 * Count newlines without loading huge files into a single string when possible.
 * Fail-open: returns null on error.
 */
export function countFileLines(absolutePath: string, maxBytesToScan: number): number | null {
  try {
    const st = fs.statSync(absolutePath);
    if (!st.isFile()) return null;
    if (st.size === 0) return 0;
    // Cap scan so we never hang on huge files
    const fd = fs.openSync(absolutePath, "r");
    try {
      const bufSize = 64 * 1024;
      const buf = Buffer.alloc(bufSize);
      let lines = 0;
      let bytesReadTotal = 0;
      let leftoverHadContent = false;
      for (;;) {
        if (bytesReadTotal >= maxBytesToScan) break;
        const toRead = Math.min(bufSize, maxBytesToScan - bytesReadTotal);
        const n = fs.readSync(fd, buf, 0, toRead, null);
        if (n <= 0) break;
        bytesReadTotal += n;
        for (let i = 0; i < n; i++) {
          if (buf[i] === 10) lines += 1;
        }
        leftoverHadContent = buf[n - 1] !== 10;
      }
      if (leftoverHadContent && bytesReadTotal > 0) lines += 1;
      // If we hit the scan cap and file is larger, treat as "at least" this many
      return lines;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function fileSizeBytes(absolutePath: string): number | null {
  try {
    const st = fs.statSync(absolutePath);
    if (!st.isFile()) return null;
    return st.size;
  } catch {
    return null;
  }
}

/**
 * preToolUse: warn (or optionally block) when an unbounded Read targets a
 * noisy/generated file or a large file that would dump into context.
 * Same path only warns once per session until the file changes.
 * Fail-open on missing/unreadable files.
 */
export function evaluateUnboundedReadPre(
  payload: HookPayload,
  state: SessionState,
  config: BrakesConfig,
  projectRoot: string,
): { response: HookResponse; triggers: GuardTrigger[] } {
  const triggers: GuardTrigger[] = [];
  const cfg = config.unboundedRead;
  if (!cfg.enabled) {
    return { response: {}, triggers };
  }
  if (!isReadTool(payload.tool_name)) {
    return { response: {}, triggers };
  }
  if (hasBoundedReadSlice(payload.tool_input)) {
    return { response: {}, triggers };
  }

  const rawPath = extractFilePath(payload.tool_input);
  if (!rawPath) return { response: {}, triggers };

  const norm = normalizeFilePath(rawPath, payload.cwd);
  const abs = resolveAbsolute(projectRoot, rawPath, payload.cwd);
  const now = new Date().toISOString();

  const noisy = isNoisyReadTarget(norm);
  const size = fileSizeBytes(abs);
  // Missing / unreadable → fail open (no warn)
  if (size === null && !noisy) {
    return { response: {}, triggers };
  }

  let reason: string | null = null;

  if (noisy) {
    reason =
      `Unbounded Read of noisy/generated file "${norm}". ` +
      `Use Grep for symbols or Read with offset/limit — do not dump the whole file into context.`;
  } else if (size !== null && size > cfg.maxBytes) {
    reason =
      `Unbounded Read of large file "${norm}" (${size.toLocaleString()} bytes > ${cfg.maxBytes.toLocaleString()}). ` +
      `Use Grep or Read with offset/limit instead of loading the entire file.`;
  } else if (size !== null) {
    // Only count lines when size is within byte threshold (cheap) or slightly above scan
    const lines = countFileLines(abs, Math.max(cfg.maxBytes * 4, 200_000));
    if (lines !== null && lines > cfg.maxLines) {
      reason =
        `Unbounded Read of long file "${norm}" (~${lines.toLocaleString()} lines > ${cfg.maxLines}). ` +
        `Use Grep or Read with offset/limit instead of dumping the whole file.`;
    }
  }

  if (!reason) {
    return { response: {}, triggers };
  }

  // Session dedupe: same file + unchanged signature → skip repeat warn
  const signature = fileSignature(abs) ?? (noisy ? "noisy" : "unknown");
  const prior = state.unboundedReadWarns[norm];
  if (prior === signature) {
    return { response: {}, triggers };
  }
  state.unboundedReadWarns[norm] = signature;

  const action = cfg.block === true ? "block" : "warn";
  const trigger: GuardTrigger = {
    rule:
      action === "block"
        ? "unboundedRead.block"
        : "unboundedRead.warn",
    action,
    message: reason,
    userMessage:
      action === "block"
        ? `agent-brakes blocked unbounded Read of ${norm}`
        : undefined,
    at: now,
  };
  triggers.push(trigger);

  if (action === "block") {
    return {
      response: {
        permission: "deny",
        user_message: trigger.userMessage,
        agent_message: reason,
      },
      triggers,
    };
  }

  return {
    response: { additional_context: reason },
    triggers,
  };
}
