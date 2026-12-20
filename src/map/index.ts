import fs from "node:fs";
import path from "node:path";
import {
  budgetToMaxChars,
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_CHARS,
  formatRepoMap,
} from "./format.js";
import { scanRepo } from "./scan.js";

export const DEFAULT_MAP_OUT = path.join(
  ".cursor",
  "rules",
  "agent-brakes-map.mdc",
);

export interface RunMapOptions {
  root?: string;
  out?: string;
  maxChars?: number;
  budgetTokens?: number;
  /** Write to stdout instead of a file */
  stdout?: boolean;
  /** Alias for stdout — do not write file */
  dryRun?: boolean;
}

export interface RunMapResult {
  root: string;
  outPath: string | null;
  content: string;
  chars: number;
  written: boolean;
}

/**
 * Scan the project and produce a compact Cursor `.mdc` map.
 */
export function runMap(options: RunMapOptions = {}): RunMapResult {
  const root = path.resolve(options.root ?? process.cwd());
  const maxChars = budgetToMaxChars(options.maxChars, options.budgetTokens);
  const scan = scanRepo(root);
  const content = formatRepoMap(scan, { maxChars });
  const toStdout = options.stdout === true || options.dryRun === true;
  const outRel = options.out ?? DEFAULT_MAP_OUT;
  const outPath = path.isAbsolute(outRel) ? outRel : path.join(root, outRel);

  if (toStdout) {
    return {
      root,
      outPath: null,
      content,
      chars: content.length,
      written: false,
    };
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");
  return {
    root,
    outPath,
    content,
    chars: content.length,
    written: true,
  };
}

export {
  scanRepo,
  formatRepoMap,
  budgetToMaxChars,
  DEFAULT_MAX_CHARS,
  DEFAULT_BUDGET_TOKENS,
};
export type { RepoScan } from "./scan.js";
