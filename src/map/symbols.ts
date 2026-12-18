/**
 * Lightweight regex/heuristic symbol extraction — zero AST deps.
 * Deterministic: symbols sorted, capped per file.
 */

/** Extract a few extra so format can show 5 + ellipsis when truncated. */
export const MAX_SYMBOLS_PER_FILE = 8;
/** How many symbols to show in the map line (plus `…` when more exist). */
export const MAP_SYMBOL_DISPLAY_CAP = 5;
const MAX_READ_BYTES = 64_000;

export type SourceKind = "ts" | "js" | "py" | "go" | "rs" | "other";

export function detectSourceKind(filePath: string): SourceKind {
  const lower = filePath.toLowerCase();
  if (/\.(tsx?|mts|cts)$/.test(lower)) return "ts";
  if (/\.(jsx?|mjs|cjs)$/.test(lower)) return "js";
  if (/\.py$/.test(lower)) return "py";
  if (/\.go$/.test(lower)) return "go";
  if (/\.rs$/.test(lower)) return "rs";
  return "other";
}

function uniqueSorted(names: string[]): string[] {
  return [...new Set(names.filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function extractTsJs(source: string): string[] {
  const names: string[] = [];
  const patterns: RegExp[] = [
    /\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+class\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+interface\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+type\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+enum\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+const\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /\bexport\s+default\s+class\s+([A-Za-z_$][\w$]*)/g,
    // Common route / component heuristics
    /\b(?:app|router|Router)\.(?:get|post|put|patch|delete|use)\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\b(?:export\s+)?(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)\s*\(/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (m[1]) names.push(m[1]);
    }
  }
  return uniqueSorted(names).slice(0, MAX_SYMBOLS_PER_FILE);
}

function extractPython(source: string): string[] {
  const names: string[] = [];
  const patterns: RegExp[] = [
    /^def\s+([A-Za-z_][\w]*)\s*\(/gm,
    /^class\s+([A-Za-z_][\w]*)\s*[:(]/gm,
    /^async\s+def\s+([A-Za-z_][\w]*)\s*\(/gm,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (m[1] && !m[1].startsWith("_")) names.push(m[1]);
    }
  }
  return uniqueSorted(names).slice(0, MAX_SYMBOLS_PER_FILE);
}

function extractGo(source: string): string[] {
  const names: string[] = [];
  const patterns: RegExp[] = [
    /^func\s+(?:\([^)]+\)\s+)?([A-Z][\w]*)\s*\(/gm,
    /^type\s+([A-Z][\w]*)\s+/gm,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (m[1]) names.push(m[1]);
    }
  }
  return uniqueSorted(names).slice(0, MAX_SYMBOLS_PER_FILE);
}

function extractRust(source: string): string[] {
  const names: string[] = [];
  const patterns: RegExp[] = [
    /\bpub\s+(?:async\s+)?fn\s+([A-Za-z_][\w]*)/g,
    /\bpub\s+struct\s+([A-Za-z_][\w]*)/g,
    /\bpub\s+enum\s+([A-Za-z_][\w]*)/g,
    /\bpub\s+trait\s+([A-Za-z_][\w]*)/g,
    /\bpub\s+type\s+([A-Za-z_][\w]*)/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (m[1]) names.push(m[1]);
    }
  }
  return uniqueSorted(names).slice(0, MAX_SYMBOLS_PER_FILE);
}

export function extractSymbols(
  filePath: string,
  source: string,
): string[] {
  const kind = detectSourceKind(filePath);
  const truncated =
    source.length > MAX_READ_BYTES ? source.slice(0, MAX_READ_BYTES) : source;
  switch (kind) {
    case "ts":
    case "js":
      return extractTsJs(truncated);
    case "py":
      return extractPython(truncated);
    case "go":
      return extractGo(truncated);
    case "rs":
      return extractRust(truncated);
    default:
      return [];
  }
}

export function isSourceFile(filePath: string): boolean {
  return detectSourceKind(filePath) !== "other";
}
