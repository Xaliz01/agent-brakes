# agent-brakes

Real-time guardrails and token telemetry for Cursor AI coding agents.

**Zero MCP. Zero prompt rules. Hooks + local state only.**

Cut wasted exploration, stop identical failing loops, and measure real token cost — without injecting anything into the model context on every turn.

## Why hooks beat static prompts / MCP

Long agent loops re-send growing tool history. Static “be careful” rules and MCP tool schemas add **fixed context on every request**, so cost grows roughly with (base prompt + MCP overhead) × turns — quadratic pressure as transcripts lengthen.

`agent-brakes` sits **outside** the prompt:

- Cursor hooks evaluate each tool call locally
- Session state lives in `.brakes/state/`
- Telemetry appends to `.brakes/usage.jsonl`
- Warnings/blocks are returned only when needed via the hooks protocol
- Optional compact project map (`.cursor/rules/agent-brakes-map.mdc`) loads once in the prompt cache so agents skip 30–50 exploratory Read/Grep calls — still zero MCP

No MCP server. Fail-open if anything goes wrong.

## Controlled A/B benchmark

Same repo, same commit, same model, same cross-domain backend task, **0 MCP**:

| Metric | Baseline | With agent-brakes | Change |
| --- | ---: | ---: | ---: |
| Total tool calls | 166 | 121 | **−27%** |
| File reads (`Read`) | 72 | 49 | **−32%** |
| Searches (`Grep`) | 58 | 38 | **−34%** |
| Input tokens | 4.95M | 2.59M | **−48%** |
| Output tokens | 46.7k | 29.2k | **−38%** |
| Code quality | — | — | **Identical** (architecture, types, permission checks, unit tests) |

## Quickstart (30 seconds)

```bash
npx agent-brakes init
# optional: stricter repeated-read blocking
# npx agent-brakes init --strict
# local/dev: pin absolute node + CLI (npm link / custom nvm Node)
# npx agent-brakes init --local
# or override the hook command entirely:
# npx agent-brakes init --command "/usr/bin/node /path/to/cli.js hook"
# skip the generated project map:
# npx agent-brakes init --no-map
```

Use Cursor as usual. Then:

```bash
npx agent-brakes report
npx agent-brakes compare <sessionA> <sessionB>
npx agent-brakes status
# refresh the static project map after large refactors
npx agent-brakes map
```

Local install (optional):

```bash
npm install -D agent-brakes
npx agent-brakes init
```

`init` merges `.cursor/hooks.json` (`version: 1`), writes `.brakes/config.json`, generates `.cursor/rules/agent-brakes-map.mdc` (unless `--no-map`), and ensures `.brakes/state/` + `.brakes/usage.jsonl` are gitignored.

## CLI

| Command | Purpose |
| --- | --- |
| `agent-brakes init [--strict] [--force] [--dry-run] [--no-map] [--command <cmd>] [--local]` | Install/merge Cursor hooks + config + project map |
| `agent-brakes on` / `enable` | Set `"enabled": true` — guardrails on; re-enable map `alwaysApply` |
| `agent-brakes off` / `disable` | Set `"enabled": false` — telemetry only; set map `alwaysApply: false` |
| `agent-brakes hook [--root <dir>]` | Stdin Cursor payload → guards + telemetry → stdout response |
| `agent-brakes map [--root <path>] [--out <path>] [--max-chars <n>] [--budget <tokens>] [--stdout \| --dry-run]` | Regenerate compact static project map |
| `agent-brakes report [--last n] [--session id] [--json]` | Aggregate sessions / cost / waste |
| `agent-brakes compare <A> <B> [--json]` | Side-by-side A/B with deltas |
| `agent-brakes status` | Hook install + guards on/off + config + session count |
| `agent-brakes uninstall` | Remove agent-brakes hook entries + generated map rule |

`init --command <cmd>` writes that exact command into `.cursor/hooks.json`. `init --local` writes `"<process.execPath> <resolved-cli-path> hook"` (quoted when paths contain spaces) so linked or nvm-managed Node installs work from Cursor’s GUI process without `npx`/nvm on PATH. Default remains `npx -y agent-brakes hook` (or the local `node_modules/.bin` shim when present).

`hook --root <dir>` (or `AGENT_BRAKES_ROOT`) forces the project root used for `.brakes/` state and telemetry — useful in multi-root Cursor workspaces.

Use `off` during a baseline A/B run so hooks keep writing `.brakes/usage.jsonl` (for `report` / `compare`) without blocking or warning, **and** so the generated map rule is disabled (`alwaysApply: false`) for a fair baseline. `on` turns guardrails and the map back on.

Bin aliases: `agent-brakes` and `brakes`.

Debug: `AGENT_BRAKES_DEBUG=1` or `"debug": true` in `.brakes/config.json` → `.brakes/state/debug.log`.

Node: repository ships `.nvmrc` with `20` (engines: `node >= 18`).

### Project map (`agent-brakes map`)

Static repo orientation with **zero MCP overhead**. Scans the tree (respects `.gitignore`, skips `node_modules` / `dist` / lockfiles / binaries / `migrations` / `seeds` / `fixtures` / `__mocks__` / `generated` / `snapshots`), then writes a budget-capped Cursor rule:

- Default out: `.cursor/rules/agent-brakes-map.mdc` with `alwaysApply: true`
- Includes layout, key `package.json` scripts, and lightweight symbol/entry extraction (TS/JS/Python/Go/Rust heuristics — no AST deps)
- Modules grouped by parent directory (short filenames); ≤5 symbols per file (+ `…`)
- Fair round-robin budget across workspace areas (`apps/*`, `services/*`, `packages/*`, top-level `src`, …) so one large folder cannot starve the rest
- Default budget ~8 000 chars (~2k tokens); override with `--max-chars` or `--budget <tokens>`
- Deterministic output for clean git diffs
- `init` generates it by default; `--no-map` skips; `--dry-run` prints what would be written
- `map --stdout` / `map --dry-run` prints without writing
- `off`/`disable` sets `alwaysApply: false`; `on`/`enable` restores `true`; `uninstall` deletes the file

### Token accounting (important)

Each `stop` event is one turn. `report` **sums** `inputTokens`, `outputTokens`, and `cacheReadTokens` across every `stop` in a conversation. Follow-up turns never overwrite earlier totals. Token fields on non-`stop` events are ignored.

Estimated **$** cost uses fresh input (`max(0, input − cacheRead)`), cache-read, and output tokens against a built-in pricing table (Claude / GPT / Gemini / Grok) plus `.brakes/config.json` overrides.

## Guardrails (v0.1)

| Guard | Default behavior |
| --- | --- |
| **explorationBudget** | Warn at 30 reads / 10 greps; warn at 3 unchanged re-reads of the **same file+slice** (`offset`/`limit`/line-range). Default: **warn-only** (`blockRepeatedFileReads: null`). `--strict` hard-blocks at 3. |
| **unboundedRead** | **preToolUse** warn when an unbounded `Read` targets a noisy/generated file (lockfiles, `*.min.js`, `*.map`, …) or exceeds `maxLines` (700) / `maxBytes` (30 KB). Same file warns once per session until modified. Bounded `offset`/`limit` reads are allowed. Warn-only by default (`block: false`). |
| **verboseShell** | **preToolUse** warn before unfiltered/unquiet tests, builds, installs, `find`, lockfile `cat`, etc. At most once per command *pattern* per session (no spam on repeated `npm test`). Deduped with post-tool noisy warnings. Warn-only by default (`block: false`). |
| **repeatedFileWrites** | Warn via `additional_context` after 4 writes to the same file (`blockAfter` optional / off by default — iterative Edit/StrReplace/Write are not hard-blocked) |
| **repeatedShellFailures** | Warn after 3 consecutive **shell** failures; **deny** identical failing shell command ×3 or 6 consecutive shell failures. Scoped to Shell only — Read/Edit failures never lock out Shell. Our own `preToolUse` denials are ignored when Cursor emits `postToolUseFailure` for them. |
| **largeToolOutput** | Warn when output ≥ 40 000 chars |
| **noisyCommands** | Post-tool guidance for lockfile dumps, unfiltered `git log`, verbose tests/builds |
| **repeatedToolCalls** | Sliding window 8; warn ×3 / block ×5 (ignores read/search/list/poll/**write**) |
| **sessionBudget** | Warn at 120 tool calls; block at 250 |
| **contextGrowth** | `preCompact` warnings at 75% / after many compacted turns |
| **terminalPolling** | Warn at 10 polls; block at 15 |

All hooks **fail open** (`{}\n`) on malformed stdin or unexpected errors so Cursor never wedges.

**Cascade safety:** denying an unchanged `Read` (or any other tool) must not starve verification. Self-denies are tracked by `tool_use_id` / fingerprint and skipped on `postToolUseFailure`. A successful Shell call resets the shell failure streak. Writing a file clears its unchanged-read tracker so the next read is allowed.

## Configuration

`.brakes/config.json` (written by `init`):

```json
{
  "enabled": true,
  "debug": false,
  "explorationBudget": {
    "warnAtReads": 30,
    "warnAtGreps": 10,
    "warnRepeatedFileReads": 3,
    "blockRepeatedFileReads": null
  },
  "unboundedRead": {
    "enabled": true,
    "maxLines": 700,
    "maxBytes": 30000,
    "block": false
  },
  "verboseShell": {
    "enabled": true,
    "block": false
  },
  "repeatedFileWrites": { "warnAfter": 4, "blockAfter": null },
  "repeatedShellFailures": {
    "warnAfter": 3,
    "blockIdenticalAfter": 3,
    "blockAfter": 6
  },
  "largeToolOutput": { "warnAtChars": 40000 },
  "noisyCommands": { "enabled": true },
  "repeatedToolCalls": { "windowSize": 8, "warnAfter": 3, "blockAfter": 5 },
  "sessionBudget": { "warnAtToolCalls": 120, "blockAtToolCalls": 250 },
  "contextGrowth": { "warnAtPercent": 75, "maxCompactions": 4 },
  "terminalPolling": { "warnAfter": 10, "blockAfter": 15 },
  "pricing": {},
  "fallbackPricing": {
    "inputPerMillion": 3,
    "cacheReadPerMillion": 0.3,
    "outputPerMillion": 15
  }
}
```

Default `blockRepeatedFileReads` is `null` (warn-only). Use `agent-brakes init --strict` (or set the value explicitly) to hard-block repeated unchanged reads of the same slice.

When top-level `"enabled": false`, hooks are observe-only: no agent-visible warnings/blocks, but waste telemetry still records (including unbounded-read / verbose-shell signals) for fair `compare` baselines.

## How it works

1. `init` registers one unified command per hook event: `npx -y agent-brakes hook` by default (or `node_modules/.bin/…`, `--local`, or `--command`), and generates the project map rule unless `--no-map`.
2. On each event, Cursor sends JSON on stdin (`hook_event_name`, `conversation_id`, tool fields, token fields on `stop`, …).
3. `hook` resolves the project root (explicit `--root` / `AGENT_BRAKES_ROOT`, then tool path / session state / configured `.brakes` among multi-root `workspace_roots`), loads `.brakes/config.json`, updates `.brakes/state/<conversation>.json`, appends `.brakes/usage.jsonl`, and prints a hooks response:
   - deny: `{ "permission": "deny", "user_message": "...", "agent_message": "..." }`
   - warn (`postToolUse` / preventive `preToolUse`): `{ "additional_context": "..." }`
   - warn (`preCompact`): `{ "user_message": "..." }`
   - allow: `{}`

## Requirements

- Node.js ≥ 18
- Cursor hooks (`version: 1`)

## License

MIT
