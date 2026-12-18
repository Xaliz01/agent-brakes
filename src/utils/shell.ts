/** Normalize shell commands for identical-failure matching. */
export function normalizeCommand(command: string): string {
  return command
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\\\n/g, " ");
}

/**
 * Coarse pattern key for rate-limiting verboseShell pre-warnings.
 * Same family of command (e.g. any unfiltered `npm test`) shares one key.
 */
export function noisyCommandPattern(command: string): string {
  const cmd = normalizeCommand(command);
  const lower = cmd.toLowerCase();

  if (/\b(cat|type|get-content)\b/i.test(cmd) && /\block\b/i.test(lower)) {
    return "cat-lockfile";
  }
  if (/\bcat\b/i.test(cmd)) return "cat-large";
  if (/\bgit\s+log\b/i.test(cmd)) return "git-log";
  if (/\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b/i.test(cmd)) {
    return "pkg-install";
  }
  if (
    /\b(npm|pnpm|yarn|bun)\s+(test|run\s+test)\b/i.test(cmd) ||
    /\b(pytest|jest|vitest|mocha)\b/i.test(cmd)
  ) {
    return "test-suite";
  }
  if (
    /\b(npm|pnpm|yarn|bun)\s+(build|run\s+build|run\s+typecheck|run\s+lint|run\s+format)\b/i.test(
      cmd,
    ) ||
    /\b(tsc|eslint|prettier)\b/i.test(cmd)
  ) {
    return "build-lint";
  }
  if (/\b(cargo\s+test|go\s+test|mvn\s+test|gradle\s+test)\b/i.test(cmd)) {
    return "test-suite";
  }
  if (/&&/.test(cmd) && /\b(lint|typecheck|test|tsc|eslint)\b/i.test(cmd)) {
    return "chained-verify";
  }
  if (/\bfind\b/i.test(cmd)) return "find-tree";

  // Fallback: first two tokens (stable, short)
  const tokens = lower.split(/\s+/).slice(0, 2);
  return tokens.join(" ") || "shell";
}

/**
 * Detect noisy / unbounded shell commands that tend to flood context.
 * Returns a short guidance string when noisy, otherwise null.
 */
export function detectNoisyCommand(command: string): string | null {
  const cmd = command.trim();
  if (!cmd) return null;
  const lower = cmd.toLowerCase();

  // cat / type of huge lockfiles or generated artifacts
  if (
    /\b(cat|type|Get-Content)\b/i.test(cmd) &&
    /(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock|Cargo\.lock|poetry\.lock|bun\.lockb?|go\.sum|uv\.lock)/i.test(
      cmd,
    )
  ) {
    return "Avoid dumping lockfiles into context. Prefer targeted reads (head/tail) or package-manager queries.";
  }

  // cat of large source/log files without head/tail
  if (
    /\bcat\b/i.test(cmd) &&
    !/\b(head|tail|less|more|rg|grep|wc)\b/i.test(cmd) &&
    /\.(log|txt|json|sql|csv|out|err)(\s|$|"|')/i.test(cmd)
  ) {
    return "Large file dump detected. Prefer `tail -n 80`, `head`, or ripgrep instead of full `cat`.";
  }

  // unfiltered git log / git show dumps
  if (
    /\bgit\s+log\b/i.test(cmd) &&
    !/(-n\s*\d+|--max-count|--oneline|-p\b)/i.test(cmd)
  ) {
    return "Unfiltered `git log` can flood context. Add `--oneline -n 20` or a path limiter.";
  }

  // verbose installs
  if (
    /\b(npm|pnpm|yarn|bun)\s+(i|install|ci|add)\b/i.test(cmd) &&
    !/(--silent|--quiet|-q)\b/i.test(cmd)
  ) {
    return "Verbose install output can bloat context. Prefer `--silent`/`--quiet`, or pipe to `tail -n 40`.";
  }

  // verbose test / build / typecheck / format chains without quiet/filter
  const isTestOrBuild =
    /\b(npm|pnpm|yarn|bun)\s+(test|run\s+test|run\s+build|build|run\s+typecheck|run\s+lint|run\s+format)\b/i.test(
      cmd,
    ) ||
    /\b(pytest|jest|vitest|mocha|cargo\s+test|go\s+test|mvn\s+test|gradle\s+test|tsc|eslint|prettier)\b/i.test(
      cmd,
    );
  const hasFilter =
    /(?:^|[\s"'=])(--silent|--quiet|--reporter|-q)\b/i.test(cmd) ||
    // Targeted single-file vitest/jest/pytest filters
    /\b(--run|tail|head|rg|grep)\b/i.test(cmd) ||
    /\|\s*(tail|head|rg|grep)\b/i.test(cmd) ||
    /\b(pytest|jest|vitest)\b[^\n]*\.(?:ts|tsx|js|jsx|py)\b/i.test(cmd);

  if (isTestOrBuild && !hasFilter) {
    return "Verbose test/build output can bloat context. Use `--silent`/`-q`, a targeted path/file, or pipe to `tail -n 80`.";
  }

  // Chained formatter + typecheck/test without quiet flags
  if (
    /&&/.test(cmd) &&
    /\b(prettier|eslint|tsc|typecheck|lint|format)\b/i.test(cmd) &&
    /\b(test|tsc|typecheck|lint|vitest|jest|pytest)\b/i.test(cmd) &&
    !/(--silent|--quiet|-q)\b/i.test(cmd)
  ) {
    return "Chained lint/typecheck/test runs often dump huge logs. Add quiet flags, run one step at a time, or pipe to `tail`.";
  }

  // find without -maxdepth or head
  if (
    /\bfind\b/i.test(cmd) &&
    !/(-maxdepth|head|tail|\|\s*rg)/i.test(lower)
  ) {
    return "Unbounded `find` can return huge listings. Add `-maxdepth` or pipe to `head`/`rg`.";
  }

  return null;
}

export function isShellFailureStatus(status: string | undefined): boolean {
  if (!status) return false;
  const s = status.toLowerCase();
  return (
    s === "error" ||
    s === "failed" ||
    s === "failure" ||
    s === "non-zero" ||
    s === "nonzero"
  );
}
