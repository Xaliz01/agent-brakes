import fs from "node:fs";
import path from "node:path";
import { DEFAULT_MAP_OUT, runMap } from "./index.js";

export function mapRulePath(projectRoot: string): string {
  return path.join(projectRoot, DEFAULT_MAP_OUT);
}

/**
 * Generate the project map rule file. Respects dryRun (no write).
 * Returns the absolute path that was (or would be) written.
 */
export function generateMapRule(
  projectRoot: string,
  options: { dryRun?: boolean; alwaysApply?: boolean } = {},
): { path: string; written: boolean; content: string } {
  const outPath = mapRulePath(projectRoot);
  const result = runMap({
    root: projectRoot,
    out: DEFAULT_MAP_OUT,
    dryRun: true, // always generate content first
  });
  let content = result.content;
  if (options.alwaysApply === false) {
    content = setAlwaysApplyInMdc(content, false);
  } else {
    content = setAlwaysApplyInMdc(content, true);
  }

  if (options.dryRun === true) {
    return { path: outPath, written: false, content };
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");
  return { path: outPath, written: true, content };
}

/**
 * Toggle `alwaysApply` in an existing `.mdc` map rule.
 * No-op (returns false) when the file is missing.
 */
export function setMapAlwaysApply(
  projectRoot: string,
  alwaysApply: boolean,
): boolean {
  const outPath = mapRulePath(projectRoot);
  if (!fs.existsSync(outPath)) return false;
  try {
    const raw = fs.readFileSync(outPath, "utf8");
    const next = setAlwaysApplyInMdc(raw, alwaysApply);
    if (next !== raw) {
      fs.writeFileSync(outPath, next, "utf8");
    }
    return true;
  } catch {
    return false;
  }
}

/** Remove the generated map rule if present. Returns true when deleted. */
export function removeMapRule(projectRoot: string): boolean {
  const outPath = mapRulePath(projectRoot);
  try {
    if (!fs.existsSync(outPath)) return false;
    fs.unlinkSync(outPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rewrite YAML frontmatter `alwaysApply` boolean. If frontmatter is missing,
 * prepends a minimal frontmatter block.
 */
export function setAlwaysApplyInMdc(content: string, alwaysApply: boolean): string {
  const value = alwaysApply ? "true" : "false";
  if (content.startsWith("---")) {
    const end = content.indexOf("\n---", 3);
    if (end !== -1) {
      const frontBlock = content.slice(0, end);
      const rest = content.slice(end); // begins with \n---
      if (/^alwaysApply:\s*(true|false)\s*$/m.test(frontBlock)) {
        const updatedFront = frontBlock.replace(
          /^alwaysApply:\s*(true|false)\s*$/m,
          `alwaysApply: ${value}`,
        );
        return `${updatedFront}${rest}`;
      }
      // Insert before closing ---
      return `${frontBlock}\nalwaysApply: ${value}${rest}`;
    }
  }

  return `---\ndescription: Compact project map for agent orientation (agent-brakes).\nalwaysApply: ${value}\n---\n\n${content}`;
}

/** Read alwaysApply from map rule; null if missing/unreadable. */
export function readMapAlwaysApply(projectRoot: string): boolean | null {
  const outPath = mapRulePath(projectRoot);
  if (!fs.existsSync(outPath)) return null;
  try {
    const raw = fs.readFileSync(outPath, "utf8");
    const m = raw.match(/^alwaysApply:\s*(true|false)\s*$/m);
    if (!m) return null;
    return m[1] === "true";
  } catch {
    return null;
  }
}
