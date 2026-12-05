# ContextPocket 3.7

> **Project-owned memory for AI coding agents.** Keep the decisions, evidence and working context that matter in your repository—portable across sessions, models and tools.

[简体中文](README.zh-CN.md) · [Documentation](docs/) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 3.7 development](https://img.shields.io/badge/version-3.7%20development-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

> **3.7 is being revised and is not currently published.** The latest published archives are 3.6. Packages are not distributed through npm; use the [release page](https://github.com/Wink305/ContextPocket/releases) for available archives, or link this checkout with `npm link`.

## Why ContextPocket

AI sessions forget. Project memory should not belong to one chat provider, account or machine. ContextPocket records useful development context as ordinary Markdown in `ContextPocket/`, with stable references and derived indexes that can be rebuilt.

- Preserve the user request, implementation, touched files, decisions and uncertainties as a numbered `T<n>` timeline.
- Keep current state, requirements, decisions, preferences and non-negotiable rules easy to find.
- Build concise handoffs and task-specific context from cited evidence.
- Trace relationships between turns, files, requirements, decisions and knowledge.
- Review corrections, uncertainty and evidence quality without silently rewriting history.
- The 3.6 release added stable CP-EVENT identities, dual recorded/valid timelines, Node Graph v2, bounded graph queries and a local intent ledger. The 3.7 Quan line adds impact analysis, scenario analysis, project-rule checks and memory diagnostics; neither version changes the v2 pocket format.

**Markdown is the source of truth.** Search indexes, graph data and other caches are derived. ContextPocket has no runtime dependencies, does not call a model by default, and does not upload project memory.

## The 3.7 family

The current source targets 3.7; the latest published family is 3.6. All editions use the same `ContextPocket/` directory and v2 pocket format. Switching editions does not require a data migration.

| Edition | Package / command | Designed for | Scope |
|---|---|---|---|
| **xi** | `context-pocket-xi` | Small projects and simple personal memory | 5 core files; 11 CLI commands and MCP tools; no disk caches |
| **quan** | `context-pocket-quan` | General-purpose, cross-session project memory | 10 core files; 37 CLI commands and MCP tools; indexing, graph, review, task context, work contracts, impact analysis, scenario analysis, project rules and memory diagnostics |
| **yuan** | `context-pocket-yuan` | Multi-pocket repositories and long-running work | 12 command groups and 48 MCP tools; all Quan commands scoped to a pocket, plus workspace, repo map and cross-pocket context |
| **hai** | `context-pocket-hai` | Team collaboration | Planned; no installable commands or tools yet |

**Yuan combines Quan with workspace breadth.** quan provides the full single-pocket command set: budgeted context compilation (`pack`), preflight and Context Contract, semantic retrieval, impact and scenario analysis, project rules and memory diagnostics. Yuan exposes all of those commands through `pocket <name> <Quan command>` and adds multi-pocket workspaces, repo maps and cross-pocket operations. xi stays minimal: 5 core files, 11 commands, zero caches and read-only queries.

Yuan's `pocket` namespace and MCP tools target only the named registered pocket; workspace commands continue to handle cross-pocket operations. See [Yuan README](lang/README.md).

The 3.7 archives are being revised; the latest available stable archives are 3.6. `hai` remains a design track, not a shipping package.

## Quick start

```bash
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link
context-pocket-quan bootstrap --dir /path/to/your/project
context-pocket-quan status --dir /path/to/your/project
context-pocket-quan pack "token refresh behavior" --audit --trust --dir /path/to/your/project
context-pocket-quan preflight "token refresh behavior" --dir /path/to/your/project
```

`preflight` answers one question before work starts — **GO**, **ASK** or **STOP** — from a single
snapshot of the Git working tree, the memory quality gate and the context contract. Hard
constraints (red lines, `[veto]`, unresolved `[failure]`, blocking conflicts) get a reserved
share of the budget and are never silently truncated; if they do not fit, the verdict is STOP and
every omitted constraint is listed. `pack --contract --out task.ctxpack.md` writes the portable
artifact, and `contract verify task.ctxpack.md` proves whether it still describes the current
snapshot. Both are opt-in: default `pack` behaviour and its JSON schema are unchanged.

`npm link` exposes `context-pocket-quan` and `context-pocket-quan-mcp`. The old `context-pocket` and `context-pocket-lite` command aliases were removed in 3.2. The packages have **never been published to the npm registry**; install from a GitHub Release archive or a clone.

To run without linking:

```bash
node bin/context-pocket.js status --dir /path/to/your/project
```

For MCP, point a stdio client at the server:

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

The first bootstrap creates the pocket and starter files. The CLI/MCP treats an existing Pocket as a successful no-op (exit 0); Pocket files and history are not overwritten. `--no-hub` skips registration for that bootstrap call only. Later writes may still register or update the project's hub entry. Use `context-pocket-quan help` or `context-pocket-quan help <command>` for command details.

## What ships in 3.7

### Cited context compilation (quan)

`pack <task>` builds a bounded context from lexical search, changed-file history and optional graph neighbors. Every evidence item has a stable source citation. `--audit` explains coverage and budget tradeoffs; `--trust` distinguishes explicit correction or supersession from weaker review signals. The default remains dependency-free BM25.

Semantic retrieval is optional and explicitly enabled with `--semantic` or MCP `semantic: true`. It fuses local embeddings with BM25. Configure an absolute path to a reviewed local provider using `CONTEXTPOCKET_SEMANTIC_PROVIDER`; the provider module runs with the process's permissions. Vectors are cached in memory only. There is no built-in provider, network fallback or silent fallback after opting in. See [Context Runtime](docs/CONTEXT-RUNTIME.md).

### Evidence-aware memory review

`review` derives a `memory-ir/2` view from Markdown, including source links, correction lineage and dates where the pocket records a `WHEN` date. `review --check --json` provides a deterministic quality gate. Proposed edits use hash-checked ChangeSets: preview, explicitly approve selected change IDs, then apply with validation and an audit record. No automatic rewriting or promotion of uncertain knowledge.

### Impact analysis and project rules (quan, also available through yuan)

`graph impact <target> --explain` walks the causal graph in both directions and groups the consequences: claims that would be overturned, ADRs that need re-review, test evidence that would be invalidated, plus an explicit list of evidence gaps (weak evidence, single-source claims, missing sources, truncation). Every line traces to a graph edge with a source — no scores.

`scenario <scenario.json>` compares work-contract results for alternative memory states on temporary pocket copies. It explains verdict changes before work starts; it does not modify the real pocket or Git history.

`policy` evaluates declarative project rules in `policy.md`. Rules are data, not code; each result is `satisfied`, `violated` or `unknown`, with insufficient evidence reported as unknown.

`memory-diagnostics` finds stale sources, orphan references, duplicates and conflicts. Safe corrections are returned as reviewable ChangeSets; nothing is written without explicit approval.

### Multi-pocket workspaces (yuan)

Yuan combines pockets in a workspace, searches and recalls qualified IDs such as `api:T12`, maps repository structure, builds budgeted context, and audits workspace health. It also exposes Quan's entire per-pocket command set—for example, `context-pocket-yuan pocket api preflight "rotate token"` or `context-pocket-yuan pocket api policy --strict`. Knowledge proposals remain reviewable and sourced; lifecycle operations default to read-only plans.

### Minimal memory (xi)

Xi keeps the smaller interface: Markdown scanning, runtime-derived graph relationships, no derived disk caches, and no workspace maintenance plane. It can read the same v2 pocket as quan and yuan.

## Choose a workflow

| Need | Start here |
|---|---|
| Record a change and resume later | `log append` → `handoff` |
| Find prior evidence | `search <keyword>` or `recall <T-id>` |
| Understand a file's history | `why <path>` |
| Prepare bounded task context | `pack <task> --audit` |
| Check memory references and active claims | `review --check --json` |
| Work across services or repositories | `context-pocket-yuan workspace init` |
| Keep a pocket tiny and cache-free | `context-pocket-xi bootstrap` |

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
| `context-pocket-quan preflight ` | Gate work before it starts: working tree + quality + context contract |
| `context-pocket-quan contract verify ` | Verify the embedded receipt of a `.ctxpack.md` |
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | Query the v3 graph, coordinate local write intent, or inspect conflicts |
| `context-pocket-quan policy ` / `context-pocket-quan scenario ` / `context-pocket-quan memory-diagnostics ` | Check project rules, compare isolated scenarios, or inspect memory integrity |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | Record a turn or fill missing sections |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | Record red lines, requirements or decisions |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | Update current state, preferences or the code map |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | Prepare a handoff or refresh search data |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | Propose knowledge, import a transcript or merge pockets |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | Manage project registration, history and pocket format |

## Data, compatibility and security

- Pocket format remains `v2`; the 3.7 package line does not change the on-disk schema and requires no migration.
- Pocket Markdown is portable and human-readable. Derived caches can be deleted and rebuilt; quan's Node Graph v3 projection is rebuilt byte-identically from the same Markdown. The projection-version change can make 3.6 receipts report `STALE_SNAPSHOT`; see [the runtime notes](docs/CONTEXT-RUNTIME.md).
- Contract mode is read-only: it never refreshes the search index or the graph cache. The only write is an explicit `--out`.
- A `.ctxpack.md` receipt proves completeness and drift, not that the memory is objectively true. There is no signature or identity system in 3.7.
- `verify` scans for credential-like values; it is defense in depth, not a guarantee. Never store secrets or personal data in a pocket.
- A `CONTEXTPOCKET_SEMANTIC_PROVIDER` module is executable local code, not a sandbox. Review it before configuration.
- ContextPocket does not encrypt a pocket. Anyone with repository access can read its contents.

See [format specification](docs/format-spec.md), [migration guide](docs/MIGRATION.md), [compatibility notes](docs/COMPATIBILITY.md) and [security policy](SECURITY.md).

## Development

```bash
npm test
npm run lint
node scripts/sync-core.js
npm run evaluate-memory
npm run smoke
npm run smoke-live
```

The deterministic ContextPack evaluation runs without an LLM or network. Shared edition code is maintained in `shared/` and synchronized with `node scripts/sync-core.js`.

## License

MIT
