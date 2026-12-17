import assert from "node:assert/strict";
import test from "node:test";
import { detectNoisyCommand, normalizeCommand } from "../dist/utils/shell.js";

test("detectNoisyCommand flags lockfile cats and unfiltered git log", () => {
  assert.match(
    String(detectNoisyCommand("cat package-lock.json")),
    /lockfile/i,
  );
  assert.match(String(detectNoisyCommand("git log")), /git log/i);
  assert.equal(detectNoisyCommand("git log --oneline -n 20"), null);
  assert.match(String(detectNoisyCommand("npm test")), /Verbose test/i);
  assert.equal(detectNoisyCommand("npm test --silent"), null);
});

test("normalizeCommand collapses whitespace", () => {
  assert.equal(normalizeCommand("  echo   hi  "), "echo hi");
});
