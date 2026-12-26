# ContextPocket — Changelog

> English edition. It covers the 4.0 line; user-visible changes for 3.9.7, 3.9.x, 3.8 and earlier stay in the Chinese [`CHANGELOG.md`](CHANGELOG.md) and are not copied here.
> The project is not published to the npm registry; distribution is through GitHub Release archives or a clone (see the root README).

## [4.0-v1] - 2026-12-26

**Documentation rewrite release.** This version changes documentation and version identifiers only; runtime code, contracts, data format and the command/tool surface are unchanged.

- **Docs rewritten in place**: the root `README.md` / `README.zh-CN.md`, `CHANGELOG.md` (plus the `lang/`, `lite/` and `integrations/workbuddy/` copies) and the living pages under `docs/` were reorganised by reader task while keeping their existing filenames, with mermaid diagrams, flow charts and comparison tables, plus new English versions named `<name>.en.md` (`docs/README`, `QUICKSTART`, `CONCEPTS`, `ARCHITECTURE`, `format-spec`, `CLI-AND-MCP`, `EDITION-BOUNDARIES`, `CONTEXT-FABRIC` and the root `CHANGELOG.en.md`). Historical archives (`PLAN-*`, `ROADMAP-2.0`, `DECISIONS-3.8`, `PROFILE-3.8*`, `BENCH-3.9`, `BENCH.md`), `docs/contracts/` (35 contracts) and `docs/dev-notes/` are untouched — they are frozen contracts and historical records that code comments reference by section number.
- **Version numbers**: `package.json` / `lang/package.json` / `lite/package.json` and the three `edition.json` families move to `4.0-v1`; the four `SKILL.md` frontmatters and `FALLBACK_VERSION` in `shared/version.js` (synced to `lib/` and `lang/lib/`, with an independent copy in `lite/lib/`) follow.
- **Display-version rule revised**: `displayFor` changed from "show the full in-package version for pre-releases" to `major.minor-<edition>[-<prerelease suffix>]`, so the three packages display `4.0-quan-v1` / `4.0-xi-v1` / `4.0-yuan-v1` (previously `4.0-quan` / `4.0-xi` / `4.0-yuan`). The stable rule is unchanged (`4.0.0` → `4.0-quan`).
- **WorkBuddy plugin package**: version `4.0-yuan-wb-v1`, display version `4.0-yuan-wb-v1`, published under the single tag `ContextPocket-4.0-v1` as asset `ContextPocket-4.0-yuan-wb-v1.zip`.
- **Fixes folded in (originally commit `dc1b8bd`)**: `tests/workbuddy-plugin.js` hard-coded `npm.cmd` and failed on Linux / macOS with `npm.cmd: not found` → it now picks `npm.cmd` or `npm` by `process.platform`; `shared/provider-worker.js` (synced to `lib/` and `lang/lib/`) enforced `maxRssMb` with `process.memoryUsage().rss`, so host RSS growth after a long suite made every new worker report `E_PROVIDER_LIMIT` → it now uses the current isolate's `v8.getHeapStatistics().used_heap_size`, keeping the `maxRssMb` field and the `E_PROVIDER_LIMIT` contract code.
- **Packaging baselines** (measured with `npm pack --dry-run`): main package 179 files / 975.8 kB; Xi 35 files / 166.7 kB; plugin package 8 files / 12.8 kB (13,059 B). The baselines in `lite/tests/metrics.js` and `tests/workbuddy-plugin.js` were backfilled from the measurements; tolerances are unchanged.
- **Release form**: one tag, `ContextPocket-4.0-v1`, carrying the Xi / Quan / Yuan / yuan-wb archives and four notes, replacing the previous `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan` / `-yuan-wb` releases and tags.
- **Unchanged**: data format `v2`, graph schemas, the 35 contracts, command and tool counts (Quan 41/41, Xi 11/11, Yuan 15/55), the pocket format and every already published archive; no migration is required.

## [4.0.0] - 2026-12-25 · Core packages (Xi / Quan / Yuan)

4.0 turns ContextPocket from a budgeted context packer into a **proof-carrying context fabric**. The data format stays `v2`, Markdown stays the only source of truth, no runtime dependencies were added, and no long-running service was introduced.

### Added

- **Context compiler**: `pack --compile --backend frame` and `frame list/show/verify/audit/certify`, producing `cir/v1`, `context-frame/v1`, `coverage-certificate/v1` and a layout plan. Hard constraints are never trimmed; gaps surface as `STOP` / `gaps`.
- **Continuity**: `session checkpoint/resume/continuity/verify/preflight/epistemic` and `pack --save`; `session-capsule/v1`, `continuity-certificate/v1`, `frame-artifact/v1`; epistemic answers distinguish included / omitted / not-selected / unknown.
- **Concurrency**: `agent dispatch/context/append/result/merge/status/conflicts/audit/cap` and MCP `context_pocket_agent`; `agent-cap/v1`, `journal-event/v1`, `merge-plan/v1`, `Conflict` nodes; per-agent shards plus a single merge point, caps only narrow, unmerged writes are invisible, conflicts are explicit and never auto-resolved, four read-consistency modes.
- **Code-level evidence**: `graph evidence ingest/list`, `graph test-select`, `graph projection`, `graph drift --shape`; `provider-abi/v1` with worker isolation; `passed` cannot be self-asserted.
- **Exchange**: `proof export/verify/import/promote` plus the single-file offline verifier `tools/verify-proof.js` (Node built-in `crypto` only); `proof-packet/v1` carries a minimal sufficient subgraph, exclusion proofs, taint-closure redaction, Ed25519 signatures and quarantine import.
- **Signatures on by default (M6)**: `agent merge --checkpoint`, `agent audit --export` and `agent cap revoke` sign with Ed25519 unless `--no-sign` writes `signature:null`.
- **Ledger bundle `ledger-bundle/v1` (M6)**: `agent audit --export <file>` writes six hash-chained sections (`merge` / `frames` / `review` / `revocations` / `leases` / `checkpoints`) signed by default; `agent audit --verify <bundle> --offline [--key <pin>] [--checkpoint <file>]` verifies without reading the local pocket.
- **Hai foundation (M6)**: `agent merge --apply` and `conflicts --resolve` require a signed human whose roles include `owner` or `reviewer`, otherwise `ROLE_REQUIRED`; `agent dispatch` creates `inbox/agents/`; `agent audit` reports `hubReady` and per-ledger counts.

### Changed

- Graph schemas move to `node-graph/v5` / `workspace-graph/v6` / `canonicalization/v3`; `node-graph/v4` + `canonicalization/v2` are frozen as a read-only profile and old receipts keep verifying offline by `(graphSchema, canonicalization)` dispatch — no recomputation, no migration.
- Capability surface: Quan 41 commands / 41 tools; Yuan 15 commands / 55 tools; Xi stays at 11 / 11.
- All three `package.json` files and `edition.json` families were `4.0.0`; display versions were `4.0-xi` / `4.0-quan` / `4.0-yuan`.

### Notes

- `proof-packet/v1` is still `experimental`.
- Local hash chains are tamper-evident, not tamper-proof: without a pinned checkpoint, tail truncation and whole rollback cannot be detected.
- The 4.1 Hai review queue and hub merge loop are out of scope for 4.0.
- Release form at the time: GitHub Releases `ContextPocket-4.0-Xi` / `-Quan` / `-Yuan` at commit `5962fcf`; never published to the npm registry.

## [4.0.0-yuan-wb] - 2026-12-26 · WorkBuddy plugin (separate release track)

A Yuan-only plugin package with its own version, outside the 4.0 core. The plugin package is now versioned `4.0-yuan-wb-v1`; the details below describe what the track shipped.

### Added

- **Six-piece plugin**: `.codebuddy-plugin/plugin.json` (`edition: yuan`), `.mcp.json`, `SKILL.md`, `hooks/hooks.json`, the `scripts/cp.js` thin wrapper and `README.md` under `integrations/workbuddy/`, plus an independent `CHANGELOG.md` and `package.json`.
- **Yuan-only resolution**: `cp.js` forwards only to `lang/bin/context-pocket-yuan.js` and `lang/mcp-server-yuan.js` (or the bundled `runtime/lang/`), exits non-zero when Yuan is missing, and **never falls back to Quan or Xi**.
- **Sub-agents must be Yuan**: `agent dispatch` accepts `--subagent-edition` / `subagentEdition` and `CONTEXT_POCKET_SUBAGENT_EDITION`; anything other than `yuan` returns `SUBAGENT_EDITION_MISMATCH` before any cap or lease is created.
- **One-way import**: `import --from workbuddy` reads only the project's `.workbuddy-ai/memory/YYYY-MM-DD.md` and appends T-blocks tagged `[workbuddy-memory]` with a `source: workbuddy-memory` line; deterministic markers make it idempotent; `~/.workbuddy-ai/memory` and `<uid>_memory.md` are refused and host memory is never written back.
- **Pocket messages (light tier)**: `agent inbox` on CLI and MCP with `committed` / `own-writes` / `causal` / `bounded-stale`, returning `messages` / `sent`; a message is an `assert-note` or `annotate` whose target is `msg:to:<agentId>`.
- **Council proposals (council tier)**: `council-minutes/v1` (`shared/council-minutes.js`, synced only to `lib/` and `lang/lib/`, not Xi); `proposalOnly: true` is enforced, speakers must be participants, floats are rejected, digests are deterministic; it reuses the M0-frozen `annotate` kind.
- **Hooks**: `PreToolUse` follows the real protocol (`permissionDecision: deny` plus exit code 2) to block direct file writes to pocket truth pages, shards and `.contextpocket` internals, failing closed on malformed JSON; `UserPromptExpansion` injects a read-only preflight summary and degrades silently.
- **Release pipeline**: `node scripts/release.js yuan-wb` builds a self-contained plugin zip (bundled `runtime/lang/`) plus notes; dry-run by default.
- **Tests**: `tests/workbuddy-plugin.js` (14 WB1–WB4 gates, part of the main suite) and `tests/profile-workbuddy-4.0.js` (host dogfood benchmark, not part of `npm test`).

### Notes

- Messages and council proposals **never write truth**: invisible before merge, and after merge they land only in the merge-state proposed ChangeSet audit list — never in `log.md`, snapshots or the graph. Principle: messages are not facts, meetings are not memory.
- Host dogfood measurements: main agent plus 3 Yuan sub-agents (research / test / docs) running real parallel tasks through `cp.js`; frame 5,435 B, merge 1,281.82 ms, 1 human approval, 0 conflicts, 2 rejections, 1 message and 1 council proposal; host `.workbuddy-ai/memory` untouched. See [BENCH-4.0](docs/BENCH-4.0.md) §WB4.
- **Unverified**: hooks were not re-installed or hot-reloaded inside the WorkBuddy host UI, so real event triggering is unverified; whether the host passes `cwd` to `UserPromptExpansion` is unverified (the script falls back to `process.cwd()`).
- Release form at the time: GitHub Release `ContextPocket-4.0-yuan-wb` at commit `88fc8aa`.

## Earlier versions

User-visible changes for 3.9.7, 3.9.x, 3.8 and earlier stay in the Chinese [`CHANGELOG.md`](CHANGELOG.md); this file does not copy them.
