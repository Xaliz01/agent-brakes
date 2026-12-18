import type { HookPayload, SessionState } from "../types.js";
import {
  extractCommand,
  extractFilePath,
  normalizeToolName,
} from "../utils/tools.js";

const MAX_DENY_TRACK = 64;

/** Stable key when Cursor omits tool_use_id on the follow-up failure event. */
export function denyFingerprint(payload: HookPayload): string {
  const tool = normalizeToolName(payload.tool_name) || "unknown";
  const pathKey = extractFilePath(payload.tool_input) ?? "";
  const cmd = extractCommand(payload.tool_input, payload.command) ?? "";
  return `${tool}|${pathKey}|${cmd}`;
}

export function rememberHookDeny(
  state: SessionState,
  payload: HookPayload,
): void {
  const id =
    typeof payload.tool_use_id === "string" && payload.tool_use_id.trim()
      ? payload.tool_use_id.trim()
      : undefined;
  if (id) {
    state.recentHookDenies.push(id);
    if (state.recentHookDenies.length > MAX_DENY_TRACK) {
      state.recentHookDenies = state.recentHookDenies.slice(-MAX_DENY_TRACK);
    }
  }
  const key = denyFingerprint(payload);
  if (key && key !== "unknown||") {
    state.recentHookDenyKeys.push(key);
    if (state.recentHookDenyKeys.length > MAX_DENY_TRACK) {
      state.recentHookDenyKeys = state.recentHookDenyKeys.slice(-MAX_DENY_TRACK);
    }
  }
}

/**
 * Returns true when this failure corresponds to a preToolUse deny we issued.
 * Consumes the matching id/key so it is only ignored once.
 */
export function consumeSelfDeny(
  state: SessionState,
  payload: HookPayload,
): boolean {
  const id =
    typeof payload.tool_use_id === "string" && payload.tool_use_id.trim()
      ? payload.tool_use_id.trim()
      : undefined;
  if (id) {
    const idx = state.recentHookDenies.indexOf(id);
    if (idx !== -1) {
      state.recentHookDenies.splice(idx, 1);
      // Also drop a matching fingerprint if present
      const key = denyFingerprint(payload);
      const keyIdx = state.recentHookDenyKeys.lastIndexOf(key);
      if (keyIdx !== -1) state.recentHookDenyKeys.splice(keyIdx, 1);
      return true;
    }
  }

  const key = denyFingerprint(payload);
  const keyIdx = state.recentHookDenyKeys.lastIndexOf(key);
  if (keyIdx !== -1) {
    state.recentHookDenyKeys.splice(keyIdx, 1);
    return true;
  }

  // Heuristic: Cursor sometimes surfaces our deny text as the failure reason
  const err = [
    typeof payload.error_message === "string" ? payload.error_message : "",
    typeof payload.status === "string" ? payload.status : "",
  ].join(" ");
  if (/agent-brakes/i.test(err) && /block|denied|permission/i.test(err)) {
    return true;
  }

  return false;
}
