import fs from "node:fs";
import path from "node:path";
import { loadGitIgnore, shouldSkipPath } from "./gitignore.js";
import { extractSymbols, isSourceFile } from "./symbols.js";

const KEY_SCRIPT_NAMES = [
  "build",
  "typecheck",
  "check",
  "test",
  "lint",
  "format",
  "fmt",
  "dev",
  "start",
  "prepare",
  "prepublishOnly",
] as const;

const LAYOUT_DIR_NAMES = new Set([
  "apps",
  "packages",
  "services",
  "libs",
  "lib",
  "src",
  "test",
  "tests",
  "scripts",
  "bin",
  "cmd",
  "internal",
  "pkg",
  "web",
  "api",
  "server",
  "client",
  "frontend",
  "backend",
  "docs",
  "examples",
]);

const ENTRY_FILE_NAMES = new Set([
  "index.ts",
  "index.js",
  "index.mjs",
  "index.cjs",
  "index.tsx",
  "main.ts",
  "main.js",
  "main.go",
  "main.rs",
  "main.py",
  "app.ts",
  "app.js",
  "app.tsx",
  "cli.ts",
  "cli.js",
  "mod.rs",
  "lib.rs",
  "__init__.py",
  "server.ts",
  "server.js",
]);

export interface PackageScripts {
  path: string;
  name?: string;
  scripts: Record<string, string>;
}

export interface FileSymbols {
  path: string;
  symbols: string[];
  priority: number;
}

export interface LayoutNode {
  path: string;
  kind: "dir" | "file";
}

export interface RepoScan {
  root: string;
  rootName: string;
  layout: LayoutNode[];
  packages: PackageScripts[];
  files: FileSymbols[];
  skippedDirs: number;
  scannedFiles: number;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

function pickKeyScripts(
  scripts: Record<string, unknown> | undefined,
): Record<string, string> {
  if (!scripts || typeof scripts !== "object") return {};
  const out: Record<string, string> = {};
  const names = new Set<string>(KEY_SCRIPT_NAMES);
  // Also include any script whose name contains key verbs
  for (const [key, value] of Object.entries(scripts)) {
    if (typeof value !== "string") continue;
    const lower = key.toLowerCase();
    if (
      names.has(key as (typeof KEY_SCRIPT_NAMES)[number]) ||
      /^(test|lint|build|typecheck|check|format|fmt)(:|$)/i.test(lower) ||
      /:(test|lint|build|typecheck|check|format)$/i.test(lower)
    ) {
      out[key] = value;
    }
  }
  // Stable key order
  const ordered: Record<string, string> = {};
  for (const k of Object.keys(out).sort((a, b) => a.localeCompare(b))) {
    ordered[k] = out[k]!;
  }
  return ordered;
}

function filePriority(relPosix: string): number {
  const base = path.posix.basename(relPosix);
  const depth = relPosix.split("/").length;
  let score = 100 - depth * 5;
  if (ENTRY_FILE_NAMES.has(base)) score += 40;
  if (relPosix.startsWith("src/")) score += 15;
  if (/\/(routes?|controllers?|handlers?|services?|api)\//i.test(relPosix)) {
    score += 20;
  }
  if (/test|spec|__tests__/i.test(relPosix)) score -= 25;
  if (/\.d\.ts$/i.test(relPosix)) score -= 40;
  return score;
}

function collectPackageJson(
  root: string,
  abs: string,
  packages: PackageScripts[],
): void {
  const json = readJsonSafe(abs);
  if (!json) return;
  const scriptsRaw = json.scripts;
  const scripts =
    typeof scriptsRaw === "object" && scriptsRaw !== null && !Array.isArray(scriptsRaw)
      ? pickKeyScripts(scriptsRaw as Record<string, unknown>)
      : {};
  if (Object.keys(scripts).length === 0 && abs !== path.join(root, "package.json")) {
    // Still record workspace package names for layout when workspaces matter
    if (typeof json.name !== "string") return;
  }
  const rel = path.relative(root, abs).split(path.sep).join("/");
  packages.push({
    path: rel,
    name: typeof json.name === "string" ? json.name : undefined,
    scripts,
  });
}

/**
 * Walk the project tree statically. Deterministic: paths sorted.
 */
export function scanRepo(root: string): RepoScan {
  const resolved = path.resolve(root);
  const rules = loadGitIgnore(resolved);
  const layout: LayoutNode[] = [];
  const packages: PackageScripts[] = [];
  const files: FileSymbols[] = [];
  let skippedDirs = 0;
  let scannedFiles = 0;

  // Top-level layout
  try {
    const top = fs.readdirSync(resolved, { withFileTypes: true });
    const sorted = top
      .map((d) => d)
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of sorted) {
      if (ent.name.startsWith(".") && ent.name !== ".cursor") continue;
      const abs = path.join(resolved, ent.name);
      if (shouldSkipPath(rules, abs, ent.isDirectory())) {
        if (ent.isDirectory()) skippedDirs += 1;
        continue;
      }
      if (ent.isDirectory()) {
        if (LAYOUT_DIR_NAMES.has(ent.name) || !ent.name.startsWith(".")) {
          layout.push({ path: ent.name, kind: "dir" });
        }
      } else if (
        /^(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Makefile|README)/i.test(
          ent.name,
        )
      ) {
        layout.push({ path: ent.name, kind: "file" });
      }
    }
  } catch {
    // empty scan
  }

  const queue: string[] = [resolved];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const dir = queue.shift()!;
    if (visited.has(dir)) continue;
    visited.add(dir);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const ent of entries) {
      if (ent.name === "." || ent.name === "..") continue;
      // Skip hidden except .cursor (rules) — but we skip scanning into .cursor content noise
      if (ent.name.startsWith(".") && ent.name !== ".cursor") continue;

      const abs = path.join(dir, ent.name);
      const isDir = ent.isDirectory();

      if (shouldSkipPath(rules, abs, isDir)) {
        if (isDir) skippedDirs += 1;
        continue;
      }

      if (isDir) {
        // Don't descend into .cursor beyond noting it exists
        if (ent.name === ".cursor") {
          layout.push({
            path: path.relative(resolved, abs).split(path.sep).join("/"),
            kind: "dir",
          });
          continue;
        }
        queue.push(abs);
        continue;
      }

      scannedFiles += 1;
      const rel = path.relative(resolved, abs).split(path.sep).join("/");

      if (ent.name === "package.json") {
        collectPackageJson(resolved, abs, packages);
        continue;
      }

      if (!isSourceFile(rel)) continue;

      let source = "";
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 200_000) continue;
        source = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }

      const symbols = extractSymbols(rel, source);
      const priority = filePriority(rel);
      // Keep entry points even without symbols; skip empty deep files
      if (symbols.length === 0 && priority < 90) continue;

      files.push({ path: rel, symbols, priority });
    }
  }

  packages.sort((a, b) => a.path.localeCompare(b.path));
  files.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.path.localeCompare(b.path);
  });

  // Deduplicate layout entries
  const layoutSeen = new Set<string>();
  const layoutUnique = layout.filter((n) => {
    const key = `${n.kind}:${n.path}`;
    if (layoutSeen.has(key)) return false;
    layoutSeen.add(key);
    return true;
  });
  layoutUnique.sort((a, b) => a.path.localeCompare(b.path));

  return {
    root: resolved,
    rootName: path.basename(resolved),
    layout: layoutUnique,
    packages,
    files,
    skippedDirs,
    scannedFiles,
  };
}
