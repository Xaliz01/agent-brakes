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
  formatModuleGroups,
  selectFilesFairly,
  workspaceArea,
} from "../dist/map/format.js";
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
import { extractSymbols, MAP_SYMBOL_DISPLAY_CAP } from "../dist/map/symbols.js";
import type { FileSymbols } from "../dist/map/scan.js";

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
  // Low-orientation noise that must not consume map budget
  for (let i = 0; i < 12; i++) {
    writeFile(
      root,
      `migrations/${String(i).padStart(3, "0")}_change.js`,
      `export function up${i}() {}\n`,
    );
  }
  writeFile(root, "fixtures/sample.ts", `export function fixture() {}\n`);
  writeFile(root, "generated/api.ts", `export function gen() {}\n`);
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
  assert.ok(!paths.some((p) => p.includes("migrations/")));
  assert.ok(!paths.some((p) => p.includes("fixtures/")));
  assert.ok(!paths.some((p) => p.includes("generated/")));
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
  // Directory-grouped compact lines (basename under a parent dir header)
  assert.match(a, /^- `[^`]+\/`$/m);
  assert.match(a, /^ {2}- `[^`/]+`/m);
  assert.ok(!a.includes("migrations/"));

  const tiny = formatRepoMap(scan, { maxChars: 900 });
  assert.ok(tiny.length <= 900);
  assert.match(tiny, /budget|omitted|truncated|Modules/i);
});

test("formatModuleGroups uses short filenames and caps symbols", () => {
  const many = Array.from({ length: 8 }, (_, i) => `sym${i}`);
  const files: FileSymbols[] = [
    {
      path: "services/api/src/domain/user.ts",
      symbols: many,
      priority: 100,
    },
    {
      path: "services/api/src/domain/order.ts",
      symbols: ["Order"],
      priority: 90,
    },
  ];
  const lines = formatModuleGroups(files);
  assert.ok(lines.some((l) => l === "- `services/api/src/domain/`"));
  assert.ok(lines.some((l) => l.startsWith("  - `user.ts`")));
  assert.ok(!lines.some((l) => l.includes("`services/api/src/domain/user.ts`")));
  const userLine = lines.find((l) => l.includes("`user.ts`"))!;
  const shown = userLine.split(" — ")[1] ?? "";
  assert.ok(shown.includes("…"));
  assert.ok(shown.split(", ").length <= MAP_SYMBOL_DISPLAY_CAP + 1);
});

test("selectFilesFairly round-robins across workspace areas", () => {
  const files: FileSymbols[] = [];
  for (let i = 0; i < 20; i++) {
    files.push({
      path: `services/api/src/domain/f${i}.ts`,
      symbols: [`A${i}`],
      priority: 100 - i,
    });
  }
  for (let i = 0; i < 3; i++) {
    files.push({
      path: `apps/web/lib/u${i}.ts`,
      symbols: [`W${i}`],
      priority: 80,
    });
  }
  files.push({
    path: "packages/core/src/index.ts",
    symbols: ["createClient"],
    priority: 90,
  });

  assert.equal(workspaceArea("services/api/src/domain/f0.ts"), "services/api");
  assert.equal(workspaceArea("apps/web/lib/u0.ts"), "apps/web");
  assert.equal(workspaceArea("packages/core/src/index.ts"), "packages/core");

  const selected = selectFilesFairly(files, 9);
  const areas = new Set(selected.map((f) => workspaceArea(f.path)));
  assert.ok(areas.has("services/api"));
  assert.ok(areas.has("apps/web"));
  assert.ok(areas.has("packages/core"));
  // Round-robin until areas exhaust: web(3) + core(1) fill first; api takes the rest
  assert.equal(
    selected.filter((f) => workspaceArea(f.path) === "apps/web").length,
    3,
  );
  assert.equal(
    selected.filter((f) => workspaceArea(f.path) === "packages/core").length,
    1,
  );
  assert.equal(
    selected.filter((f) => workspaceArea(f.path) === "services/api").length,
    5,
  );
  // Without fairness, priority sort would take 9 from services/api alone
  assert.ok(
    selected.some((f) => f.path.startsWith("apps/web/")),
    "frontend must appear despite lower volume",
  );
});

test("formatRepoMap fair budget keeps multiple workspaces under tight cap", () => {
  const root = makeTempProject();
  writeFile(root, "package.json", '{"name":"mono","scripts":{"test":"node --test"}}\n');
  for (let i = 0; i < 30; i++) {
    writeFile(
      root,
      `services/api/src/domain/entity${i}.ts`,
      `export class Entity${i} {}\nexport function make${i}() {}\nexport interface I${i} {}\n`,
    );
  }
  writeFile(
    root,
    "apps/web/lib/client.ts",
    `export function createWebClient() {}\n`,
  );
  writeFile(
    root,
    "packages/shared/src/index.ts",
    `export function sharedUtil() {}\n`,
  );

  const scan = scanRepo(root);
  const out = formatRepoMap(scan, { maxChars: 3500 });
  assert.ok(out.length <= 3500);
  assert.match(out, /apps\/web/);
  assert.match(out, /packages\/shared/);
  assert.match(out, /services\/api/);
  assert.ok(!out.includes("migrations/"));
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
