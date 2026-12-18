import type { ToolInput } from "../types.js";

const READ_TOOLS = new Set([
  "read",
  "read_file",
  "readfile",
  "read_text_file",
]);

const GREP_TOOLS = new Set([
  "grep",
  "rg",
  "search",
  "search_code",
  "codebase_search",
  "semantic_search",
]);

const WRITE_TOOLS = new Set([
  "write",
  "edit",
  "strreplace",
  "search_replace",
  "apply_patch",
  "edit_file",
  "write_file",
  "create_file",
  "delete_file",
  "notebook_edit",
  "editnotebook",
]);

const SHELL_TOOLS = new Set([
  "shell",
  "bash",
  "run_terminal_cmd",
  "run_terminal_command",
  "execute",
  "exec",
]);

const LIST_TOOLS = new Set([
  "list",
  "ls",
  "glob",
  "list_dir",
  "listdir",
  "list_directory",
  "read_dir",
]);

const POLL_TOOLS = new Set([
  "await",
  "awaitshell",
  "read_terminal",
  "get_terminal_output",
  "terminal_output",
]);

/**
 * Tools ignored by the repeated identical tool-call sliding window.
 * Writes are excluded so legitimate iterative Edit/StrReplace/Write fixes
 * are not hard-blocked; thrash is handled by repeatedFileWrites (warn-only
 * by default).
 */
const IGNORED_FOR_REPEAT = new Set([
  ...READ_TOOLS,
  ...GREP_TOOLS,
  ...LIST_TOOLS,
  ...POLL_TOOLS,
  ...WRITE_TOOLS,
]);

export function normalizeToolName(toolName: string | undefined): string {
  if (!toolName) return "";
  return toolName.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function isReadTool(toolName: string | undefined): boolean {
  return READ_TOOLS.has(normalizeToolName(toolName));
}

export function isGrepTool(toolName: string | undefined): boolean {
  return GREP_TOOLS.has(normalizeToolName(toolName));
}

export function isWriteTool(toolName: string | undefined): boolean {
  return WRITE_TOOLS.has(normalizeToolName(toolName));
}

export function isShellTool(toolName: string | undefined): boolean {
  const n = normalizeToolName(toolName);
  return SHELL_TOOLS.has(n) || n.includes("shell") || n.includes("terminal_cmd");
}

export function isListTool(toolName: string | undefined): boolean {
  return LIST_TOOLS.has(normalizeToolName(toolName));
}

export function isPollTool(toolName: string | undefined): boolean {
  const n = normalizeToolName(toolName);
  return POLL_TOOLS.has(n) || n.includes("await") || n.includes("poll");
}

export function ignoreForRepeatedToolCalls(toolName: string | undefined): boolean {
  const n = normalizeToolName(toolName);
  if (!n) return true;
  return IGNORED_FOR_REPEAT.has(n) || isPollTool(toolName) || isListTool(toolName);
}

export function extractFilePath(input: ToolInput | undefined): string | undefined {
  if (!input) return undefined;
  const candidates = [input.path, input.file_path, input.target_file];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0) return c.trim();
  }
  return undefined;
}

export function extractCommand(
  input: ToolInput | undefined,
  payloadCommand?: string,
): string | undefined {
  if (typeof payloadCommand === "string" && payloadCommand.trim()) {
    return payloadCommand.trim();
  }
  if (input && typeof input.command === "string" && input.command.trim()) {
    return input.command.trim();
  }
  return undefined;
}

export function normalizeFilePath(filePath: string, cwd?: string): string {
  // Keep relative paths stable; normalize separators and strip trailing slash.
  let p = filePath.replace(/\\/g, "/");
  if (cwd) {
    const normalizedCwd = cwd.replace(/\\/g, "/").replace(/\/$/, "");
    if (p.startsWith(normalizedCwd + "/")) {
      p = p.slice(normalizedCwd.length + 1);
    }
  }
  if (p.startsWith("./")) p = p.slice(2);
  return p.replace(/\/$/, "") || p;
}

function numericField(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return String(n);
    return value.trim();
  }
  return "";
}

/**
 * Identity for a file read slice/range. Different chunks must not share a
 * counter with a full-file read or with each other.
 */
export function readSliceKey(input: ToolInput | undefined): string {
  if (!input) return ":";
  const offset = numericField(input.offset);
  const limit = numericField(input.limit);
  const start =
    numericField(input.start_line) ||
    numericField(input.startLine) ||
    numericField(input.start);
  const end =
    numericField(input.end_line) ||
    numericField(input.endLine) ||
    numericField(input.end);
  const lineRange =
    typeof input.line_range === "string"
      ? input.line_range.trim()
      : typeof input.range === "string"
        ? input.range.trim()
        : "";
  if (start || end) return `lines:${start}-${end}`;
  if (lineRange) return `range:${lineRange}`;
  return `${offset}:${limit}`;
}

/** Composite fileReads map key: path + slice (different slices track separately). */
export function fileReadTrackKey(normPath: string, slice: string): string {
  return `${normPath}\u0000${slice || ":"}`;
}

export function clearFileReadTrackers(
  fileReads: Record<string, { count: number; signature: string; slice: string }>,
  normPath: string,
): void {
  delete fileReads[normPath];
  const prefix = `${normPath}\u0000`;
  for (const key of Object.keys(fileReads)) {
    if (key.startsWith(prefix)) delete fileReads[key];
  }
}

/** Short stable digest so different edit payloads do not collide. */
function contentDigest(input: ToolInput | undefined): string {
  if (!input) return "";
  const parts: string[] = [];
  for (const key of ["old_string", "new_string", "contents", "content"] as const) {
    const value = input[key];
    if (typeof value === "string" && value.length > 0) {
      parts.push(`${key}:${value.length}:${value.slice(0, 64)}`);
    }
  }
  return parts.join("~");
}

/** Fingerprint for repeated identical tool-call detection. */
export function toolCallFingerprint(
  toolName: string | undefined,
  input: ToolInput | undefined,
): string {
  const name = normalizeToolName(toolName);
  if (!name) return "";
  const pathKey = extractFilePath(input) ?? "";
  const cmd = extractCommand(input) ?? "";
  const slice = readSliceKey(input);
  const pattern =
    typeof input?.pattern === "string"
      ? input.pattern
      : typeof input?.query === "string"
        ? input.query
        : "";
  const content = contentDigest(input);
  return `${name}|${pathKey}|${cmd}|${slice}|${pattern}|${content}`;
}

export function categorizeTool(
  toolName: string | undefined,
): "read" | "grep" | "write" | "shell" | "other" {
  if (isReadTool(toolName)) return "read";
  if (isGrepTool(toolName)) return "grep";
  if (isWriteTool(toolName)) return "write";
  if (isShellTool(toolName)) return "shell";
  return "other";
}
