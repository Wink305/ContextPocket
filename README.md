# ContextPocket 3.6

> **Project-owned memory for AI coding agents.** Keep the decisions, evidence and working context that matter in your repository—portable across sessions, models and tools.

[简体中文](README.zh-CN.md) · [Documentation](docs/) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 3.6 family](https://img.shields.io/badge/version-3.6%20family-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

> The repository and package metadata track the **3.6 family**. All three stable editions (quan / xi / yuan) ship as GitHub Release archives; none of the packages are on npm. Install from a [release archive](https://github.com/Wink305/ContextPocket/releases) or from this checkout with `npm link`.

## Why ContextPocket

AI sessions forget. Project memory should not belong to one chat provider, account or machine. ContextPocket records useful development context as ordinary Markdown in `ContextPocket/`, with stable references and derived indexes that can be rebuilt.

- Preserve the user request, implementation, touched files, decisions and uncertainties as a numbered `T<n>` timeline.
- Keep current state, requirements, decisions, preferences and non-negotiable rules easy to find.
- Build concise handoffs and task-specific context from cited evidence.
- Trace relationships between turns, files, requirements, decisions and knowledge.
- Review corrections, uncertainty and evidence quality without silently rewriting history.
- 3.7 working tree adds stable CP-EVENT identities, dual recorded/valid timelines, Node Graph v2, bounded graph queries, and a local intent ledger. Existing v2 pockets do not require a v3 migration.

**Markdown is the source of truth.** Search indexes, graph data and other caches are derived. ContextPocket has no runtime dependencies, does not call a model by default, and does not upload project memory.

## The 3.6 family

All editions use the same `ContextPocket/` directory and v2 pocket format. Switching editions does not require a data migration.

| Edition | Package / command | Designed for | Scope |
|---|---|---|---|
| **xi** | `context-pocket-xi` | Small projects and simple personal memory | 5 core files; 11 CLI commands and MCP tools; no disk caches |
| **quan** | `context-pocket-quan` | General-purpose, cross-session project memory | 10 core files; 33 CLI commands and MCP tools; indexing, graph, review, task context and work contracts |
| **yuan** | `context-pocket-yuan` | Multi-pocket repositories and long-running work | 11 commands and MCP tools; workspace, repo map, cross-pocket context and audit |
| **hai** | `context-pocket-hai` | Team collaboration | Planned; no installable commands or tools yet |

The release family uses the names **ContextPocket-3.6-Xi**, **ContextPocket-3.6-Quan**, **ContextPocket-3.6-Yuan** and **ContextPocket-3.6-Hai**. The first three are published as release archives; `hai` is a design track, not a shipping package.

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

## What ships in 3.6

### Cited context compilation (quan)

`pack <task>` builds a bounded context from lexical search, changed-file history and optional graph neighbors. Every evidence item has a stable source citation. `--audit` explains coverage and budget tradeoffs; `--trust` distinguishes explicit correction or supersession from weaker review signals. The default remains dependency-free BM25.

Semantic retrieval is optional and explicitly enabled with `--semantic` or MCP `semantic: true`. It fuses local embeddings with BM25. Configure an absolute path to a reviewed local provider using `CONTEXTPOCKET_SEMANTIC_PROVIDER`; the provider module runs with the process's permissions. Vectors are cached in memory only. There is no built-in provider, network fallback or silent fallback after opting in. See [Context Runtime](docs/CONTEXT-RUNTIME.md).

### Evidence-aware memory review

`review` derives a `memory-ir/2` view from Markdown, including source links, correction lineage and dates where the pocket records a `WHEN` date. `review --check --json` provides a deterministic quality gate. Proposed edits use hash-checked ChangeSets: preview, explicitly approve selected change IDs, then apply with validation and an audit record. No automatic rewriting or promotion of uncertain knowledge.

### Multi-pocket workspaces (yuan)

Yuan combines pockets in a workspace, searches and recalls qualified IDs such as `api:T12`, maps repository structure, builds budgeted context, and audits workspace health. Knowledge proposals remain reviewable and sourced; lifecycle operations default to read-only plans.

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
| `context-pocket-quan graph ` / `context-pocket-quan intent ` / `context-pocket-quan check-conflicts ` | Query the v2 graph, coordinate local write intent, or inspect conflicts |
| `context-pocket-quan log append ` / `context-pocket-quan log amend ` | Record a turn or fill missing sections |
| `context-pocket-quan absolute add ` / `context-pocket-quan req add ` / `context-pocket-quan decision add ` | Record red lines, requirements or decisions |
| `context-pocket-quan state update ` / `context-pocket-quan preferences update ` / `context-pocket-quan code-map update ` | Update current state, preferences or the code map |
| `context-pocket-quan handoff ` / `context-pocket-quan index ` | Prepare a handoff or refresh search data |
| `context-pocket-quan distill ` / `context-pocket-quan import ` / `context-pocket-quan merge ` | Propose knowledge, import a transcript or merge pockets |
| `context-pocket-quan hub ` / `context-pocket-quan archive ` / `context-pocket-quan repair ` / `context-pocket-quan migrate ` | Manage project registration, history and pocket format |

## Data, compatibility and security

- Pocket format remains `v2`; the 3.6 package line does not change the on-disk schema and requires no migration.
- Pocket Markdown is portable and human-readable. Derived caches can be deleted and rebuilt; the Node Graph v1 projection is rebuilt byte-identically from the same Markdown.
- Contract mode is read-only: it never refreshes the search index or the graph cache. The only write is an explicit `--out`.
- A `.ctxpack.md` receipt proves completeness and drift, not that the memory is objectively true. There is no signature or identity system in 3.6.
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
