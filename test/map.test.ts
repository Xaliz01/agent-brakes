import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempProject, packageRoot, writeFile } from "./helpers.js";
import {
  formatRepoMap,
  runMap,
  scanRepo,
  budgetToMaxChars,
  DEFAULT_MAX_CHARS,
} from "../dist/map/index.js";
import {
  generateMapRule,
  mapRulePath,
  readMapAlwaysApply,
  removeMapRule,
  setAlwaysApplyInMdc,
  setMapAlwaysApply,
} from "../dist/map/lifecycle.js";
import { initBrakes, uninstallBrakes } from "../dist/init.js";
import { setGuardsEnabled } from "../dist/config.js";
import { loadGitIgnore, shouldSkipPath } from "../dist/map/gitignore.js";
import { extractSymbols } from "../dist/map/symbols.js";

function runCli(
  args: string[],
  cwd: string,
): { stdout: string; stderr: string; status: number | null } {
  const cli = path.join(packageRoot(), "dist", "cli.js");
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

function seedMonorepo(root: string): void {
  writeFile(
    root,
    "package.json",
    JSON.stringify(
      {
        name: "root-app",
        private: true,
        workspaces: ["packages/*", "apps/*"],
        scripts: {
          build: "tsc -b",
          typecheck: "tsc -p tsconfig.json --noEmit",
          test: "node --test",
          lint: "eslint .",
          format: "prettier -w .",
        },
      },
      null,
      2,
    ) + "\n",
  );
  writeFile(
    root,
    "packages/core/package.json",
    JSON.stringify(
      {
        name: "@demo/core",
        scripts: { build: "tsc", test: "node --test" },
      },
      null,
      2,
    ) + "\n",
  );
  writeFile(
    root,
    "packages/core/src/index.ts",
    `export function createClient() { return 1; }\nexport class CoreService {}\nexport interface Options { n: number }\n`,
  );
  writeFile(
    root,
    "apps/web/package.json",
    JSON.stringify(
      {
        name: "@demo/web",
        scripts: { build: "vite build", dev: "vite" },
      },
      null,
      2,
    ) + "\n",
  );
  writeFile(
    root,
    "apps/web/src/main.ts",
    `export function App() { return null; }\n`,
  );
  writeFile(root, "src/cli.ts", `export function main() {}\n`);
  writeFile(root, "node_modules/left-pad/index.js", `module.exports = 1;\n`);
  writeFile(root, "dist/bundle.js", `console.log(1);\n`);
  writeFile(root, "package-lock.json", `{ "lockfileVersion": 3 }\n`);
  writeFile(
    root,
    ".gitignore",
    `node_modules/\ndist/\n*.log\nsecret-local/\n`,
  );
  writeFile(root, "secret-local/token.txt", "nope\n");
  writeFile(root, "services/api/main.go", `package main\nfunc Listen() {}\ntype Server struct{}\n`);
  writeFile(root, "scripts/util.py", `def run_job():\n    pass\n\nclass Worker:\n    pass\n`);
  writeFile(root, "crates/demo/src/lib.rs", `pub fn greet() {}\npub struct Demo;\n`);
}

test("scanRepo respects gitignore and skips noisy dirs/files", () => {
  const root = makeTempProject();
  seedMonorepo(root);
  const scan = scanRepo(root);

  const paths = scan.files.map((f) => f.path);
  assert.ok(paths.some((p) => p.includes("packages/core")));
  assert.ok(!paths.some((p) => p.includes("node_modules")));
  assert.ok(!paths.some((p) => p.includes("dist/")));
  assert.ok(!paths.some((p) => p.includes("secret-local")));
  assert.ok(!scan.packages.some((p) => p.path.includes("node_modules")));

  const layoutPaths = scan.layout.map((l) => l.path);
  assert.ok(layoutPaths.includes("packages") || layoutPaths.includes("apps"));
  const rootPkg = scan.packages.find((p) => p.path === "package.json");
  assert.ok(rootPkg);
  assert.ok(Object.keys(rootPkg!.scripts).includes("typecheck"));
  assert.ok(scan.packages.some((p) => p.path === "packages/core/package.json"));
});

test("symbol extraction covers ts/py/go/rust heuristics", () => {
  assert.deepEqual(
    extractSymbols("a.ts", "export function foo() {}\nexport class Bar {}\n"),
    ["Bar", "foo"],
  );
  assert.ok(extractSymbols("a.py", "def alpha():\n  pass\nclass Beta:\n  pass\n").includes("alpha"));
  assert.ok(extractSymbols("a.go", "func Listen() {}\ntype Server struct{}\n").includes("Listen"));
  assert.ok(extractSymbols("a.rs", "pub fn greet() {}\npub struct Demo;\n").includes("greet"));
});

test("formatRepoMap is deterministic and budget-capped", () => {
  const root = makeTempProject();
  seedMonorepo(root);
  const scan = scanRepo(root);
  const a = formatRepoMap(scan, { maxChars: 2500 });
  const b = formatRepoMap(scan, { maxChars: 2500 });
  assert.equal(a, b);
  assert.ok(a.startsWith("---\n"));
  assert.match(a, /alwaysApply:\s*true/);
  assert.ok(a.length <= 2500);

  const tiny = formatRepoMap(scan, { maxChars: 900 });
  assert.ok(tiny.length <= 900);
  assert.match(tiny, /budget|omitted|truncated|Modules/i);
});

test("budgetToMaxChars prefers max-chars then budget tokens", () => {
  assert.equal(budgetToMaxChars(1000, 500), 1000);
  assert.equal(budgetToMaxChars(undefined, 100), 400);
  assert.equal(budgetToMaxChars(undefined, undefined), DEFAULT_MAX_CHARS);
});

test("gitignore matcher honors negation and dir rules", () => {
  const root = makeTempProject();
  writeFile(root, ".gitignore", `logs/\n!logs/keep.txt\n*.tmp\n`);
  const rules = loadGitIgnore(root);
  assert.equal(
    shouldSkipPath(rules, path.join(root, "logs"), true),
    true,
  );
  assert.equal(
    shouldSkipPath(rules, path.join(root, "foo.tmp"), false),
    true,
  );
});

test("runMap writes default mdc and stdout/dry-run skip write", () => {
  const root = makeTempProject();
  seedMonorepo(root);

  const written = runMap({ root });
  assert.equal(written.written, true);
  assert.ok(written.outPath);
  assert.ok(fs.existsSync(written.outPath!));
  const body = fs.readFileSync(written.outPath!, "utf8");
  assert.match(body, /alwaysApply:\s*true/);
  assert.match(body, /Project map/);

  const dry = runMap({ root, dryRun: true });
  assert.equal(dry.written, false);
  assert.equal(dry.outPath, null);
  assert.match(dry.content, /alwaysApply:\s*true/);
});

test("init generates map by default; --no-map and --dry-run respect flags", () => {
  const root = makeTempProject();
  seedMonorepo(root);

  const dry = initBrakes({ projectRoot: root, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.mapPath);
  assert.equal(dry.mapWritten, false);
  assert.equal(fs.existsSync(mapRulePath(root)), false);

  const withMap = initBrakes({ projectRoot: root });
  assert.equal(withMap.mapWritten, true);
  assert.equal(readMapAlwaysApply(root), true);

  const root2 = makeTempProject();
  seedMonorepo(root2);
  const skipped = initBrakes({ projectRoot: root2, noMap: true });
  assert.equal(skipped.mapPath, null);
  assert.equal(skipped.mapWritten, false);
  assert.equal(fs.existsSync(mapRulePath(root2)), false);
});

test("on/off toggles map alwaysApply for fair A/B", () => {
  const root = makeTempProject();
  seedMonorepo(root);
  initBrakes({ projectRoot: root });
  assert.equal(readMapAlwaysApply(root), true);

  const off = setGuardsEnabled(root, false);
  assert.equal(off.enabled, false);
  assert.equal(off.mapUpdated, true);
  assert.equal(readMapAlwaysApply(root), false);

  const on = setGuardsEnabled(root, true);
  assert.equal(on.enabled, true);
  assert.equal(on.mapUpdated, true);
  assert.equal(readMapAlwaysApply(root), true);
});

test("uninstall removes generated map rule", () => {
  const root = makeTempProject();
  seedMonorepo(root);
  initBrakes({ projectRoot: root });
  assert.ok(fs.existsSync(mapRulePath(root)));

  const result = uninstallBrakes(root);
  assert.equal(result.mapRemoved, true);
  assert.equal(fs.existsSync(mapRulePath(root)), false);
});

test("setAlwaysApplyInMdc rewrites frontmatter", () => {
  const src = `---\ndescription: demo\nalwaysApply: true\n---\n\n# hi\n`;
  const off = setAlwaysApplyInMdc(src, false);
  assert.match(off, /alwaysApply: false/);
  const on = setAlwaysApplyInMdc(off, true);
  assert.match(on, /alwaysApply: true/);
});

test("cli map and init/on/off/uninstall map lifecycle", () => {
  const root = makeTempProject();
  seedMonorepo(root);

  const help = runCli(["help"], root);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /\bmap\b/);
  assert.match(help.stdout, /--no-map/);
  assert.match(help.stdout, /--max-chars/);
  assert.match(help.stdout, /--budget/);

  const init = runCli(["init"], root);
  assert.equal(init.status, 0);
  assert.match(init.stdout, /Project map/);
  assert.ok(fs.existsSync(mapRulePath(root)));

  const mapStdout = runCli(["map", "--stdout", "--max-chars", "2000"], root);
  assert.equal(mapStdout.status, 0);
  assert.match(mapStdout.stdout, /alwaysApply:\s*true/);
  assert.match(mapStdout.stdout, /Scripts/);

  const off = runCli(["off"], root);
  assert.equal(off.status, 0);
  assert.match(off.stdout, /alwaysApply disabled|project map/i);
  assert.equal(readMapAlwaysApply(root), false);

  const on = runCli(["on"], root);
  assert.equal(on.status, 0);
  assert.equal(readMapAlwaysApply(root), true);

  const un = runCli(["uninstall"], root);
  assert.equal(un.status, 0);
  assert.match(un.stdout, /project map/i);
  assert.equal(fs.existsSync(mapRulePath(root)), false);

  const rootNoMap = makeTempProject();
  seedMonorepo(rootNoMap);
  const noMap = runCli(["init", "--no-map"], rootNoMap);
  assert.equal(noMap.status, 0);
  assert.match(noMap.stdout, /skipped|--no-map/i);
  assert.equal(fs.existsSync(mapRulePath(rootNoMap)), false);
});

test("generateMapRule and setMapAlwaysApply no-op when missing", () => {
  const root = makeTempProject();
  assert.equal(setMapAlwaysApply(root, false), false);
  assert.equal(removeMapRule(root), false);
  const gen = generateMapRule(root);
  assert.equal(gen.written, true);
  assert.ok(fs.existsSync(gen.path));
});
