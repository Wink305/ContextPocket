# ContextPocket 4.0

> **Project-owned memory for AI coding agents.** Keep the decisions, evidence and working context that matter in your repository—portable across sessions, models and tools.

[简体中文](README.zh-CN.md) · [Documentation](docs/) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Version: 4.0.0](https://img.shields.io/badge/version-4.0.0-blueviolet.svg)](CHANGELOG.md)
[![Pocket format: v2](https://img.shields.io/badge/pocket-v2-blue.svg)](docs/format-spec.md)

> **4.0 is the released "Proof-Carrying Context Fabric" line (4.0.0, 2026-12-25), shipped together for xi / quan / yuan as `ContextPocket-4.0-Xi`, `ContextPocket-4.0-Quan` and `ContextPocket-4.0-Yuan`.** Packages are not distributed through npm; use the [release page](https://github.com/Wink305/ContextPocket/releases) for archives, or link this checkout with `npm link`. The WorkBuddy plugin package is delivered separately as `4.0-yuan-wb` based on Yuan and is not part of the 4.0 core release.

## Why ContextPocket

AI sessions forget. Project memory should not belong to one chat provider, account or machine. ContextPocket records useful development context as ordinary Markdown in `ContextPocket/`, with stable references and derived indexes that can be rebuilt.

- Preserve the user request, implementation, touched files, decisions and uncertainties as a numbered `T<n>` timeline.
- Keep current state, requirements, decisions, preferences and non-negotiable rules easy to find.
- Build concise handoffs and task-specific context from cited evidence.
- Trace relationships between turns, files, requirements, decisions and knowledge.
- Review corrections, uncertainty and evidence quality without silently rewriting history.
- The 3.6 release added stable CP-EVENT identities, dual recorded/valid timelines, Node Graph v2, bounded graph queries and a local intent ledger. The 3.7 Quan line added impact analysis, scenario analysis, project-rule checks and memory diagnostics. The 3.8 line upgrades the assertion graph to `node-graph/v4` (14 node / 13 edge types), adds the segment graph store with Merkle roots and incremental rebuild, receipt v2 proofs and the two-layer workspace graph v5; all of these keep the v2 pocket format.
- **The released 3.9 line makes Xi's read paths cheap and honest.** `log append` goes through a bounded tail check instead of re-reading the log, `recall` parses only the block it needs, and the global reads (`search` / `why` / full `graph`) stream the log once instead of loading it whole. Every scan reports whether it finished and which byte ranges it skipped — "found enough results" and "scanned every candidate" are separate facts, and sorting by a global score always scans everything. `graph --from <node>` answers one node's one-hop adjacency as a structure query (both directions, weak edges included and marked), not a relevance walk. The MCP server keeps one in-process parse per pocket, keyed by content hash and parser version rather than mtime. The command surface stays at 11 / 11 for Xi, with 5 core files and zero derived caches.
- **On Quan the same line adds a query base and a bounded capsule.** A JSON query IR runs six stages with whitelisted operators and reports every truncation; eight named queries (`deps-of` / `evidence-for` / `claims-by-file` / `tests-for-claim` / `active-at` / `conflicts` / `orphans` / `path`) share one executor. `graph-retrieval/v1` answers exact lookups and filter lists from a paged locator plus deterministic filter groups instead of scanning the whole graph, returns the same business payload as a full scan, and falls back with an explicit marker when the index is stale or corrupt. `pack --capsule` (opt-in) emits `context-capsule/v1`: seven sourced blocks, every citable item carrying a `source-anchor/v1` anchor, one cost model with a dual byte/token budget, omissions listed one by one, and hard constraints that are never trimmed — a pocket with no red line is refused instead of returning an unconstrained capsule.
- **Sourced distillation and file relations complete the 3.9 line on Quan.** `distill --candidates` previews `distill-candidate/v1` proposals (read-only; a candidate without valid sources can only be draft), `--propose` turns one into a ChangeSet on `knowledge.md` that must be approved explicitly through `review --changeset --apply --approve` — the knowledge layer is never created automatically — and `--rollback` builds the reverse ChangeSet. `graph relations` derives `relation-source/v1` file relations (`affects` / `tests` / `depends-on`) with an explicit basis: lexical and semantic evidence can only be proposed, a declared test is not a passing test, and `documents` / `configures` / `generated-from` / `owns` wait for explicit sources.
- **On Yuan the same line adds workspace retrieval and explicit relations.** Yuan inherits every Quan capability and runs the same named queries across pockets under `workspace-retrieval/v1`: each pocket keeps the exact Quan payload and its own budget, routing refuses ambiguous unqualified nodes with candidates, and only confirmed explicit relations fan out across pockets (weak or inactive ones are listed, never expanded). Explicit relations live in `knowledge/relations.md` (`relation-source/v1` fixed blocks) with a rebuildable derived ledger, stable endpoints (`ws_` / `pkt_` plus trust domain) and pin policies derived from relation type; writes stay preview-only until `--apply --approve`, and a stale relation is never auto-rebound or auto-confirmed — only an explicit `rebind` creates a superseding block. `tests-for-claim`, `orphans` and `path` stay single-pocket.
- **3.9.7 folded the former 3.10 plan into 3.9: memory evolution and explainable task reasoning** (read-only memory lifecycle views, `belief/v1`, `scenario-overlay/v1` with Capsule Diff, `task-outcome/v1`, approval-only maintenance proposals, `what-changed/v1`, `invariant-check/v1` and `why-not`).
- **4.0 adds proof-carrying context across five planes (Quan / Yuan, Xi unchanged at its minimal surface).** Context Compiler & CIR (`pack --compile --backend frame`, coverage certificates), Continuity Kernel (`session checkpoint/resume/...`, epistemic queries), Concurrency Fabric (`agent dispatch/context/append/result/merge/...` with capability narrowing, per-agent shards, explicit conflicts and merge checks), Evidence Fabric (provider ABI, symbol/test evidence, `graph test-select`), and Exchange Fabric (`proof-packet/v1`, experimental, with offline verification via `tools/verify-proof.js`). M6 turns on Ed25519 signatures by default for merge checkpoints, cap revocations and ledger bundles (`--no-sign` opts out as explicit unsigned), adds `agent audit --export` / `--verify --offline` (`ledger-bundle/v1`, six hash-chained ledger sections) and enforces signed human `owner`/`reviewer` roles at merge boundaries as the Hai 4.1 foundation. Markdown remains the source of truth, runtime dependencies stay zero, and `proof-packet/v1` remains experimental. See [Context Fabric](docs/CONTEXT-FABRIC.md) and [BENCH-4.0](docs/BENCH-4.0.md).

**Markdown is the source of truth.** Search indexes, graph data and other caches are derived. ContextPocket has no runtime dependencies, does not call a model by default, and does not upload project memory.

## The 4.0 family

The 4.0 family (4.0.0; display versions `4.0-xi` / `4.0-quan` / `4.0-yuan`) is released together as `ContextPocket-4.0-Xi`, `ContextPocket-4.0-Quan` and `ContextPocket-4.0-Yuan`. All editions use the same `ContextPocket/` directory and v2 pocket format. Switching editions does not require a data migration. The WorkBuddy plugin package (`4.0-yuan-wb`) is a separate, Yuan-only release track.

| Edition | Package / command | Designed for | Scope |
|---|---|---|---|
| **xi** | `context-pocket-xi` | Small projects and simple personal memory | 5 core files; 11 CLI commands and MCP tools; no disk caches |
| **quan** | `context-pocket-quan` | General-purpose, cross-session project memory | 10 core files; 41 CLI commands and MCP tools; indexing, graph, review, task context, work contracts, impact analysis, scenario analysis, project rules and memory diagnostics |
| **yuan** | `context-pocket-yuan` | Multi-pocket repositories and long-running work | 15 CLI commands and 55 MCP tools; all Quan commands scoped to a pocket, plus workspace, repo map and cross-pocket context |
| **hai** | `context-pocket-hai` | Team collaboration | Planned; no installable commands or tools yet |

**Yuan combines Quan with workspace breadth.** quan provides the full single-pocket command set: budgeted context compilation (`pack`), preflight and Context Contract, semantic retrieval, impact and scenario analysis, project rules and memory diagnostics. Yuan exposes all of those commands through `pocket <name> <Quan command>` and adds multi-pocket workspaces, repo maps and cross-pocket operations. xi stays minimal: 5 core files, 11 commands, zero caches and read-only queries.

Yuan's `pocket` namespace and MCP tools target only the named registered pocket; workspace commands continue to handle cross-pocket operations. See [Yuan README](lang/README.md).

The 4.0 archives are published under the three edition releases (`ContextPocket-4.0-Xi`, `ContextPocket-4.0-Quan`, `ContextPocket-4.0-Yuan`). `hai` remains a design track (with 4.0 landing only its merge-boundary role enforcement and hub-ready ledger layout), not a shipping package.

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

## Documentation

The detailed docs live in [`docs/`](docs/); [`docs/README.md`](docs/README.md) is the full index with a recommended reading order. This README is the concise entry point.

**Start here**

- [Architecture](docs/ARCHITECTURE.md) — the big picture: four layers, module map, the `node-graph/v5` model, Merkle proofs, segment storage, three-level verification, workspace graph v6 and the shared kernel.
- [Context runtime](docs/CONTEXT-RUNTIME.md) — context compilation, evidence snapshots, Context Contract (GO/ASK/STOP), receipts and the semantic-provider contract.
- [FAQ](docs/FAQ.md) — deep edge-case questions and where the version number lives.

**Graph kernel and storage**

- [Graph schemas](docs/GRAPH-SCHEMAS.md) — workspace graph v6 canonical/annotation layers, legacy → v5 mapping and derived edges.
- [Canonicalization](docs/CANONICALIZATION.md) — canonical byte rules, node/edge fields, CAS keys, leaf hashes, Merkle root and golden vectors.
- [Graph verification](docs/GRAPH-VERIFICATION.md) — three cache verification levels, read/write guarantees and the `graph verify --deep` wiring.
- [Benchmarks](docs/BENCH.md) — graph-store benchmarks on 1k/10k fixtures (v4 rerun).
- [Derive blocks](docs/DERIVE-BLOCKS.md) — block-level derivation contract and `deps/v2` conventions.

**Pocket format, migration and compatibility**

- [Format specification](docs/format-spec.md) — pocket format v2: T-block rules, WHEN shapes, SESSION rebuild, CP-EVENT identity, attachments and the knowledge layer.
- [Migration guide](docs/MIGRATION.md) — the version system, data-format compatibility and migration steps.
- [Compatibility notes](docs/COMPATIBILITY.md) — version compatibility matrix and the Yuan 15 commands ↔ 55 MCP tools mapping.
- [Handoff scenario](docs/handoff-scenario.md) — a reproducible cross-session / cross-agent handoff walkthrough (a scenario, not a benchmark).

**Roadmap, decisions and measurements**

- [Roadmap](docs/ROADMAP.md) — edition positioning, the 3.8 goals (§6.1), performance/test gates (§13) and 3.9+ plans; early sections are planning tone, so code and GRAPH-SCHEMAS are authoritative.
- [Decisions 3.8](docs/DECISIONS-3.8.md) — open 3.8 questions, measured checks, decisions and trade-offs; §16 receipt v2, §17 workspace graph v5.
- [Plan 3.8 follow-up](docs/PLAN-3.8-FOLLOWUP.md) — A/B/C follow-up plan and landing status.
- [Plan 3.9](docs/PLAN-3.9.md) — Xi fast reads/writes, precise large-graph node/relation retrieval for Quan and Yuan, token-efficient Capsules, sourced distillation and Yuan as the full Quan superset plus drift-resistant workspace relations.
- [Plan 3.10 (folded into 3.9.7)](docs/PLAN-3.10.md) — the former 3.10 construction plan for memory lifecycle, evidence propagation, counterfactual task comparison, outcome feedback and explainability, now implemented in 3.9.7.
- [Profile 3.8](docs/PROFILE-3.8.md) — read-only hot-query profiling and incremental-invalidation diagnosis.
- [Profile 3.8 block locality](docs/PROFILE-3.8-BLOCK-LOCALITY.md) — block locality and byte-stability diagnosis on the real derive path.
- [Workspace graph dual-run](docs/WORKSPACE-GRAPH-DUALRUN.md) — pre-consolidation dual-run diff report (proposal-time state; partly superseded).
- [Roadmap 2.0](docs/ROADMAP-2.0.md) — the early 2.0 / 2.0 Lite roadmap, absorbed into ROADMAP.md.

Historical handoff prompts and closeout memos live under [`docs/dev-notes/handoff/`](docs/dev-notes/handoff/) (task briefs for the next AI, not product docs); the archived changelog construction record is [`docs/dev-notes/changelog-archive.md`](docs/dev-notes/changelog-archive.md).

## What ships in 3.8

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

### Graph kernel, proofs and workspace graph (3.8)

The 3.8 line adds the typed `node-graph/v4` projection (14 node / 13 edge types) with evidence strength, time axes and provenance; a content-addressed segment store under `assets/graph/` with a Merkle `graphRoot`, content-hash incremental rebuild and three verification levels; receipt v2 proofs that bind a snapshot to the graph root and inclusion proofs; and Yuan's two-layer `workspace-graph/v5` (a provable canonical layer plus a non-provable annotation layer). The pocket format stays v2 and no migration is required. See [Architecture](docs/ARCHITECTURE.md) for the full model.

## How it works

ContextPocket is a Markdown-first memory system with a small derived graph layer. This section explains the structure: what is source of truth, what is derived, where the graph lives, how it is proven, and how the three editions share one kernel. Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (included in the package via `package.json.files`).

### Data flow

```mermaid
flowchart TD
  MD["ContextPocket/*.md · format v2 (source of truth)"]
  LINKS["legacy links graph · links-core (retrieval)"]
  V5["node-graph/v5 projection · 15 node / 14 edge types"]
  STORE["assets/graph/ segment store · graphRoot (Merkle)"]
  WS["workspace-graph/v6 (yuan)"]
  CAN["canonical layer: Event/Claim/Evidence/File + affects/supports/corrects"]
  ANN["annotation layer: tag/pref/K + derived edges (not proven)"]
  MD --> LINKS --> V5 --> STORE
  V5 --> WS
  WS --> CAN
  WS --> ANN
```

### Four layers

1. **Source of truth — pocket Markdown (`ContextPocket/`, format v2).** `log.md` is append-only; state, requirements, decisions, preferences and red lines are ordinary Markdown. Nothing below is authored by hand as a source.
2. **Retrieval index — BM25 search index and the legacy links graph (`links-core`).** Derived for search and `why`; deletable and rebuilt from Markdown.
3. **Assertion graph — `node-graph/v5`.** A typed projection of the links graph (15 node types, 14 edge types) carrying evidence strength, scope, time axes and provenance. It is derived, never hand-edited; `recall` / `why` / `graph` keep their legacy ids through `legacyId`.
4. **Storage and proof — `assets/graph/` plus receipts.** Seven files (six segments plus `manifest.json`) hold the CAS node store, adjacency tables and Merkle root; `.ctxpack.md` receipts bind a snapshot to `graphRoot` and a verification level. Caches are rebuildable; the synced copies under `lib/` and `lang/lib/` are generated, not edited.

**Deletable vs. editable.**

- **Safe to delete and rebuild:** the BM25 index, the legacy links cache, `ContextPocket/assets/graph/` and generated `.ctxpack.md` receipts. Deletion only costs a rebuild from Markdown.
- **Do not hand-edit:** the projection output itself, and the synced copies under `lib/` and `lang/lib/` (generated by `scripts/sync-core.js`); change `shared/` and re-run the sync instead.
- **The three editions share one kernel:** quan (root; 41 commands / 41 MCP tools; the graph mainline), yuan (`lang/`; 15 commands / 55 tools; multi-pocket workspace and repo map), xi (`lite/`; 11 commands / 11 tools; zero-disk-cache independent derivation).

### The node graph model

| Aspect | Fact |
|---|---|
| Node types | 15: Event, Claim, Evidence, File, Contract, Constraint, Decision, Commit, Test, Workflow, Symbol, Hypothesis, Impact, Rule, Conflict; ordinary pockets produce the first four |
| Edge types | 14: affects, depends-on, supports, refutes, verifies, violates, supersedes, corrects, implements, assumed-in, declared, hypothetical, predicts, conflicts-with |
| Fields | 14 node fields / 13 edge fields; unknown fields are rejected, never silently dropped |
| Status / strength | 16 statuses; 5 evidence strengths: `unknown` / `inferred` / `weak` / `strong` / `verified` |
| Time axes | `recordedAt` (turn order) and `occurredAt` (epoch day); `validFrom` / `validTo` are validity windows, not record time |
| Identity | A `Claim` id is a content hash, so cross-pocket references point only at Event/File; every v5 node keeps `legacyId` |
| Projection | Legacy edges pass through `EDGE_MAP`; unmapped structural edges are counted as `unmapped`, not forced into a semantic meaning |

### Proof, incremental rebuild and verification

- `graphRoot` is a Merkle root over canonical node/edge bytes; a single claim carries an O(log n) inclusion proof that verifies offline without the whole graph.
- Invalidation is content-hash based (`deps.json`), not mtime + size; a single-block rebuild is about 3 ms on the 1k fixture and yields a `graphRoot` byte-identical to a full rebuild.
- Three verification levels: `constructed` (built in this run), `segment-crc+root` (read path: CRC32, structure, root match) and `deep` (`verifyDeep`: recompute every leaf and compare against a live derivation).
- The write path is a gate: a cache loaded from disk must pass `verifyDeep()` before it is written back; `graph verify --deep` also compares the stored root with a fresh derivation.
- Receipts from `pack --contract` bind a snapshot to `graphRoot`, `leafCount`, inclusion proofs and a verification level; `contract verify` detects body, snapshot and evidence drift. A receipt proves integrity and drift, not objective truth, and 3.8 ships no signature or identity system.

### Workspace graph: two layers (yuan)

`workspace-graph/v6` is the union of per-pocket v5 graphs with pocket-prefixed ids (`api:event:T1`). The **canonical layer** (Event/Claim/Evidence/File and `affects`/`supports`/`corrects`) enters canonical bytes and `graphRoot`; the **annotation layer** (`tag`/`pref`/`K` nodes, `tagged`/`updated-in`/`x-ref`/`derived-from` edges and the derived duplicate/shared-file/same-tag/temporal-near edges) does not. The annotation layer is **not provable** — it is retrieval and aggregation structure, not assertions — but it is not deletable either: `same-tag` and `temporal-near` depend on it and would silently disappear.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full module map, storage layout, invariants and document index.

New to the codebase? Start with ARCHITECTURE §1–§2 (layer map and module table), then §5–§7 (graph model, identity and storage).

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

## Data, compatibility and security

- Pocket format remains `v2`; the 3.8 package line does not change the on-disk schema and requires no migration.
- Pocket Markdown is portable and human-readable. Derived caches can be deleted and rebuilt; quan's `node-graph/v5` projection is rebuilt byte-identically from the same Markdown. The projection-version change can make 3.6 receipts report `STALE_SNAPSHOT`; see [the runtime notes](docs/CONTEXT-RUNTIME.md).
- Contract mode is read-only: it never refreshes the search index or the graph cache. The only write is an explicit `--out`.
- A `.ctxpack.md` receipt proves completeness and drift, not that the memory is objectively true. There is no signature or identity system in 3.8.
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
