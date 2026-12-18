import fs from "node:fs";
import path from "node:path";

/**
 * Minimal .gitignore matcher (zero deps). Supports:
 * - blank / comment lines
 * - trailing `/` (directories only)
 * - leading `/` (root-anchored)
 * - `*` and `**` wildcards
 * - negation with `!`
 * Nested `.gitignore` files are not walked; root + always-skip set cover agent needs.
 */

export interface GitIgnoreRules {
  /** Absolute project root */
  root: string;
  patterns: Array<{ negated: boolean; dirOnly: boolean; anchored: boolean; raw: string; re: RegExp }>;
}

const ALWAYS_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "coverage",
  ".brakes",
  ".next",
  ".nuxt",
  ".turbo",
  ".nx",
  ".cache",
  ".parcel-cache",
  ".svelte-kit",
  ".vercel",
  ".output",
  "vendor",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".tox",
  ".venv",
  "venv",
  "target", // Rust
  "Pods",
  // Low-orientation noise (migrations, fixtures, generated artifacts)
  "migrations",
  "seeds",
  "fixtures",
  "__mocks__",
  "generated",
  "snapshots",
  "__snapshots__",
]);

const ALWAYS_SKIP_FILES = new Set([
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
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".otf",
  ".mp3",
  ".mp4",
  ".webm",
  ".mov",
  ".avi",
  ".wasm",
  ".so",
  ".dylib",
  ".dll",
  ".exe",
  ".bin",
  ".o",
  ".a",
  ".class",
  ".jar",
  ".pyc",
  ".pyo",
  ".db",
  ".sqlite",
  ".sqlite3",
]);

function escapeRegex(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/** Convert a single gitignore glob to a RegExp matching relative POSIX paths. */
function globToRegExp(glob: string, anchored: boolean): RegExp {
  let g = glob;
  // Collapse ** and translate
  let pattern = "";
  let i = 0;
  while (i < g.length) {
    if (g.startsWith("**/", i)) {
      pattern += "(?:.*/)?";
      i += 3;
      continue;
    }
    if (g === "**" || (g.startsWith("**", i) && i + 2 === g.length)) {
      pattern += ".*";
      i += 2;
      continue;
    }
    if (g[i] === "*") {
      pattern += "[^/]*";
      i += 1;
      continue;
    }
    if (g[i] === "?") {
      pattern += "[^/]";
      i += 1;
      continue;
    }
    pattern += escapeRegex(g[i]!);
    i += 1;
  }

  if (anchored) {
    return new RegExp(`^${pattern}(?:/.*)?$`);
  }
  // Unanchored: match any path segment suffix
  return new RegExp(`(?:^|/)${pattern}(?:/.*)?$`);
}

function parseIgnoreLine(
  line: string,
): { negated: boolean; dirOnly: boolean; anchored: boolean; raw: string; re: RegExp } | null {
  let trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  let negated = false;
  if (trimmed.startsWith("!")) {
    negated = true;
    trimmed = trimmed.slice(1);
  }

  let dirOnly = false;
  if (trimmed.endsWith("/")) {
    dirOnly = true;
    trimmed = trimmed.slice(0, -1);
  }

  let anchored = false;
  if (trimmed.startsWith("/")) {
    anchored = true;
    trimmed = trimmed.slice(1);
  }

  if (!trimmed) return null;
  return {
    negated,
    dirOnly,
    anchored,
    raw: trimmed,
    re: globToRegExp(trimmed, anchored),
  };
}

export function loadGitIgnore(root: string): GitIgnoreRules {
  const patterns: GitIgnoreRules["patterns"] = [];
  const giPath = path.join(root, ".gitignore");
  try {
    if (fs.existsSync(giPath)) {
      const raw = fs.readFileSync(giPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const parsed = parseIgnoreLine(line);
        if (parsed) patterns.push(parsed);
      }
    }
  } catch {
    // fail-open: proceed with always-skip only
  }
  return { root, patterns };
}

function toPosixRel(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join("/");
}

/**
 * Whether a path should be skipped for the repo map.
 * `isDirectory` matters for dir-only gitignore rules.
 */
export function shouldSkipPath(
  rules: GitIgnoreRules,
  absolutePath: string,
  isDirectory: boolean,
): boolean {
  const base = path.basename(absolutePath);
  if (base === "." || base === "..") return true;

  if (isDirectory && ALWAYS_SKIP_DIRS.has(base)) return true;
  if (!isDirectory && ALWAYS_SKIP_FILES.has(base)) return true;

  if (!isDirectory) {
    const ext = path.extname(base).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) return true;
    if (base.endsWith(".min.js") || base.endsWith(".min.css")) return true;
    if (ext === ".map" && /\.(js|css)\.map$/i.test(base)) return true;
  }

  const rel = toPosixRel(rules.root, absolutePath);
  if (!rel || rel === "." || rel.startsWith("..")) {
    // Outside root or root itself
    return rel.startsWith("..");
  }

  // Segment-based always-skip (nested node_modules etc.)
  const segments = rel.split("/");
  for (const seg of segments) {
    if (ALWAYS_SKIP_DIRS.has(seg)) return true;
  }

  let ignored = false;
  for (const p of rules.patterns) {
    if (p.dirOnly && !isDirectory) {
      // Directory-only patterns also ignore files under matching dirs via (?:/.*)
      // but the basename file itself shouldn't match dir-only unless under a matched dir.
      // Match if any parent directory matches.
      const parentMatch = p.re.test(rel) || segments.some((_, idx) => {
        if (idx === segments.length - 1) return false;
        const parent = segments.slice(0, idx + 1).join("/");
        return p.re.test(parent);
      });
      if (!parentMatch) continue;
    } else if (!p.re.test(rel)) {
      continue;
    }

    ignored = !p.negated;
  }

  return ignored;
}

export { ALWAYS_SKIP_DIRS, ALWAYS_SKIP_FILES, BINARY_EXTENSIONS };
