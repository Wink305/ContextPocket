# ContextPocket 4.0

> **Project-owned memory for AI coding agents.** Decisions, evidence and working context stay in your repository as plain Markdown — portable across sessions, models and tools.

[简体中文](README.zh-CN.md) · [Documentation](docs/README.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 4.0-v1](https://img.shields.io/badge/version-4.0--v1-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

## The 30-second version

AI sessions forget. Project memory should not belong to one chat provider, one account or one machine. ContextPocket records useful development context as ordinary Markdown under `ContextPocket/`:

- Every turn becomes a numbered `T<n>` block: what the user asked, what was done, decisions, pitfalls, open questions.
- Current state, requirements, decisions, preferences and red lines live in their own files.
- Search indexes, the graph and context packs are **derived** from Markdown — delete them and they rebuild.
- No model calls by default, no upload of project memory, zero runtime dependencies.

4.0 adds **proof** on top: every delivery carries compile, coverage, continuity, concurrency-merge and exchange evidence. What is missing is stated, who saw what is verifiable, and verification works offline.

```mermaid
flowchart LR
  U[You and the AI] --> L[log append writes a T block]
  L --> P[ContextPocket/*.md<br/>single source of truth]
  P --> I[BM25 search index]
  P --> G[node-graph/v5]
  P --> F[Frames / contracts / proof packets]
  I --> X[pack / search / why]
  G --> X
  F --> X
  X --> A[Next session / another agent]
```

## Three editions, one kernel

| Edition | Package / command | For | Commands / MCP tools | Notes |
|---|---|---|---|---|
| **xi** | `context-pocket-xi` | Small projects, personal memory | 11 / 11 | 5 core files, zero disk caches, fast reads and writes |
| **quan** | `context-pocket-quan` | General-purpose single-pocket memory | 41 / 41 | Index, graph, review, task context, impact and scenario analysis, project rules, memory diagnostics, multi-agent, proof packets |
| **yuan** | `context-pocket-yuan` | Multi-pocket repositories, long-running work | 15 / 55 | Everything quan has (fanned out through `pocket <name> <command>`) plus workspaces, repo map, cross-pocket retrieval and the relation ledger |
| **hai** | — | Team collaboration | not installable yet | 4.0 only lands merge-boundary role enforcement and the hub-ready layout |

All editions share the `ContextPocket/` directory and the v2 pocket format, so **switching editions needs no data migration**. Yuan's 55 tools are 14 workspace tools plus 41 `context_pocket_pocket_*` pocket-level tools.

Package version `4.0-v1`; display versions are `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`. The Yuan-based WorkBuddy plugin is a **separate release track**, `4.0-yuan-wb-v1`, outside the 4.0 core — see the [plugin README](integrations/workbuddy/README.md).

```mermaid
flowchart TD
  A["Where to start"] --> B{"Several repositories or pockets?"}
  B -- "yes" --> Y["Yuan<br/>15 commands / 55 tools"]
  B -- "no" --> C{"Need graph, review, task context, multi-agent, proof packets?"}
  C -- "yes" --> Q["Quan<br/>41 commands / 41 tools"]
  C -- "no" --> X["Xi<br/>11 commands / 11 tools"]
  Y -. "same pocket format v2, switch any time" .-> Q
  Q -.-> X
```

## Install

```mermaid
flowchart LR
  Z["One tag, ContextPocket-4.0-v1"] --> ZIPS["Xi / Quan / Yuan / yuan-wb archives"]
  ZIPS --> RUN["Unzip and run<br/>node &lt;tag&gt;/bin/…"]
  CLONE["git clone"] --> LINK["npm link<br/>context-pocket-quan + context-pocket-quan-mcp"]
  LINK --> RUN
  RUN --> MCP["Wire up MCP (stdio)<br/>agents call the 41 / 55 tools directly"]
```

The project has **never been published to the npm registry**. Two options:

```bash
# Option 1: GitHub Release archives
#   One tag, ContextPocket-4.0-v1, carries the Xi / Quan / Yuan / yuan-wb archives.
# Unzip and run the CLI from the extracted folder.

# Option 2: clone and link locally
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link          # exposes context-pocket-quan and context-pocket-quan-mcp
```

Node: quan / yuan need `>=18`; xi keeps `>=14` (lightness is the product identity, and CI verifies it on Node 14 / 16).

## Quick start

```bash
# 1. Create a pocket in your project (an existing pocket is a successful no-op)
context-pocket-quan bootstrap --dir /path/to/your/project

# 2. Record one turn
context-pocket-quan log append \
  --gist "Add refresh token rotation to the token service" \
  --user "Add refresh token rotation" \
  --action "edit src/token.js — rotate and extend expiry" \
  --dir /path/to/your/project

# 3. Inspect, compile context, gate the work
context-pocket-quan status --dir /path/to/your/project
context-pocket-quan pack "token refresh behavior" --audit --dir /path/to/your/project
context-pocket-quan preflight "token refresh behavior" --dir /path/to/your/project
```

`preflight` answers one question — **GO / ASK / STOP** — from a single snapshot of the Git working tree, the memory quality gate and the context contract. Hard constraints (red lines, `[veto]`, unresolved `[failure]`, blocking conflicts) get a reserved budget share and are never silently truncated; if they do not fit the verdict is STOP and every omitted constraint is listed.

The CLI/MCP treats an existing Pocket as a successful no-op (exit 0); Pocket files and history are not overwritten. `--no-hub` skips registration for that bootstrap call only. Later writes may still register or update the project's hub entry. Use `context-pocket-quan help` or `context-pocket-quan help <command>` for command details.

Without linking:

```bash
node bin/context-pocket.js status --dir /path/to/your/project
```

MCP (stdio):

```json
{
  "mcpServers": {
    "context-pocket-quan": {
      "command": "node",
      "args": ["/absolute/path/to/ContextPocket/mcp-server.js"]
    }
  }
}
```

Yuan uses `lang/mcp-server-yuan.js` (55 tools); the WorkBuddy plugin uses `integrations/workbuddy/scripts/cp.js mcp`.

## What 4.0 adds

| Plane | Entry points | What you get |
|---|---|---|
| Context compiler | `pack --compile --backend frame`, `frame verify/audit/certify` | `cir/v1`, `context-frame/v1`, `coverage-certificate/v1`; hard constraints are never trimmed, gaps surface as `STOP` |
| Continuity | `session checkpoint/resume/continuity/verify/preflight/epistemic` | Hard constraints, open questions and control questions survive compaction; epistemic answers distinguish included / omitted / not-selected / unknown |
| Concurrency | `agent dispatch/context/append/result/merge/status/conflicts/audit/cap/inbox/council` | Per-agent shards plus a single merge point; caps only narrow; unmerged writes are invisible; conflicts are explicit and never auto-resolved; four read-consistency modes |
| Code-level evidence | `graph evidence ingest/list`, `graph test-select`, `graph projection`, `graph drift --shape` | Symbol and test evidence enter the graph; `passed` cannot be self-asserted; test-select says which tests to run, not that they pass |
| Exchange | `proof export/verify/import/promote`, `tools/verify-proof.js` | Minimal sufficient subgraph with inclusion/exclusion proofs, redaction, Ed25519 signature; import writes only to quarantine; single-file offline verifier |

Since M6 signatures are on by default: `agent merge --checkpoint`, `agent audit --export` and `agent cap revoke` sign with Ed25519 unless you pass `--no-sign`. `agent audit --export` writes a six-section hash-chained bundle (`ledger-bundle/v1`) that verifies offline in a clean directory.

Details in [Context fabric](docs/CONTEXT-FABRIC.md); the full documentation index is [docs/README.md](docs/README.md).

## Common workflows

| Goal | Command |
|---|---|
| Record a turn and resume later | `log append` → `handoff` |
| Find earlier evidence | `search <keyword>` or `recall <T-id>` |
| Understand why a file looks the way it does | `why <path>` |
| Prepare bounded task context | `pack <task> --audit` |
| Gate work before starting | `preflight <task>` |
| Check reference integrity and active claims | `review --check --json` |
| Dispatch sub-agents and approve the merge | `agent dispatch` → sub-agent `append/result` → `agent merge --apply --approve` |
| Export an offline-verifiable ledger | `agent audit --export bundle.json` |
| Work across services or repositories | `context-pocket-yuan workspace init` |
| Keep the pocket tiny | `context-pocket-xi bootstrap` |

## Quan command reference

| Command | Purpose |
|---|---|
| `context-pocket-quan bootstrap ` | Create a pocket without overwriting existing memory |
| `context-pocket-quan install-hook ` / `context-pocket-quan uninstall-hook ` | Manage the local Git safety hook |
| `context-pocket-quan verify ` | Check pocket structure and safety |
| `context-pocket-quan review ` | Review memory evidence and approved changes |
| `context-pocket-quan sync ` | Synchronize pocket state |
| `context-pocket-quan status ` | Summarize current pocket state |
| `context-pocket-quan recall ` / `context-pocket-quan diff ` | Read a turn or compare two turns |
| `context-pocket-quan search ` / `context-pocket-quan pack ` / `context-pocket-quan why ` | Find evidence, compile task context or trace a file |
| `context-pocket-quan preflight ` | Gate work before it starts: working tree + quality + context contract + current session |
| `context-pocket-quan contract verify ` | Verify the embedded receipt of a `.ctxpack.md` |
| `context-pocket-quan frame ` | Inspect Context Compiler frames: list / show / verify / audit / certify |
| `context-pocket-quan session ` | Checkpoint, resume, verify and inspect task-bound continuity sessions |
| `context-pocket-quan agent ` | Dispatch isolated agents, append to shard journals, collect results, merge with approvals, inspect conflicts and audit the merge ledger |
| `context-pocket-quan proof ` | Exchange Fabric (`proof-packet/v1` experimental): export minimal sufficient subgraph proof packets with redaction exclusion proofs and optional Ed25519 signature, verify offline (also via standalone `tools/verify-proof.js`), quarantine-import without touching Markdown or the real graph, and human-approved promote |
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | Query the node-graph/v5 graph, coordinate local write intent, or inspect conflicts |
| `context-pocket-quan policy ` / `context-pocket-quan scenario ` / `context-pocket-quan memory-diagnostics ` | Check project rules, compare isolated scenarios, or inspect memory integrity |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | Record a turn or fill missing sections |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | Record red lines, requirements or decisions |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | Update current state, preferences or the code map |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | Prepare a handoff (opt-in `--format v2` includes a session pointer) or refresh search data |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | Propose knowledge, import a transcript or merge pockets |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | Manage project registration, history and pocket format |

The full surface, including Yuan's 15 commands and Xi's 11, is in [CLI and MCP](docs/CLI-AND-MCP.md).

## Boundaries: what it does not promise

| Claim | Reality |
|---|---|
| "The memory is true" | Markdown is the only source of truth, but correctness depends on whoever wrote it. Receipts and proof packets prove **integrity and drift**, not objective truth |
| "It cannot be tampered with" | Caps, signatures and hash chains are tamper-evident, not tamper-proof: anyone with repository write access can recompute the local chain. Tail truncation and whole-rollback are only caught against a pinned, owner-signed checkpoint |
| "It is secure" | A pocket is not encrypted; repository read access means pocket read access. `verify` scans for credential-like values as defence in depth, not as a guarantee. Never store secrets or personal data in a pocket |
| "Semantic search" | The default is dependency-free BM25. `--semantic` must be enabled explicitly with a local provider module that runs with process permissions — not a sandbox |
| "Proof packets are stable" | `proof-packet/v1` is still `experimental` |
| "Multi-agent makes it smarter" | 4.0 verifies protocol, permission boundaries, ledgers and merging. It does not claim task-success or collaboration-quality gains (measurements in [BENCH-4.0](docs/BENCH-4.0.md)) |

## Numbers

| Item | Value |
|---|---|
| Quan commands / MCP tools | 41 / 41 |
| Yuan commands / MCP tools | 15 / 55 |
| Xi commands / MCP tools | 11 / 11 |
| Main package (Quan) | 179 files / 975.8 kB |
| Xi package | 35 files / 166.7 kB |
| Plugin `4.0-yuan-wb-v1` | 8 files / 12.8 kB (release zip: 158 files / 930,884 B, bundled Yuan runtime included) |
| Runtime dependencies | 0 |
| CI matrix | Node 18 / 20 / 22 gates, Node 14 / 16 for Xi |

## Development and verification

```bash
npm test                      # all suites
npm run lint                  # node --check over every .js file
npm run verify-eol            # text files must be LF
node scripts/sync-core.js     # read-only check: shared/ → lib/, lang/lib/, lite/lib/
node scripts/sync-yuan-quan.js
npm run verify-shared         # copy consistency and dependency boundaries
npm run test-memory-quality
npm run evaluate-memory
npm run smoke                 # MCP protocol smoke test
npm run smoke-live            # real CLI subprocess end-to-end
```

Shared code lives only in `shared/`; `lib/` and `lang/lib/` are byte-identical copies generated by `sync-core.js`. **Do not edit the copies by hand.**

## Documentation

[docs/README.md](docs/README.md) is the full index with a recommended reading order. Start with [Quick start](docs/QUICKSTART.en.md), [Core concepts](docs/CONCEPTS.en.md) and [Architecture](docs/ARCHITECTURE.en.md); the pocket format is [format-spec](docs/format-spec.en.md), the command surface is [CLI and MCP](docs/CLI-AND-MCP.en.md), edition boundaries are in [EDITION-BOUNDARIES](docs/EDITION-BOUNDARIES.en.md), and 4.0's proof layer is [Context fabric](docs/CONTEXT-FABRIC.en.md).

## License

MIT
