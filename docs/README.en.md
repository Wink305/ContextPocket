# ContextPocket documentation

> Current state: the living docs were rewritten in place by **reader task** (4.0-v1), Chinese first; every rewritten page also has an English version named `<name>.en.md`.
> Historical and frozen material (`PLAN-*`, `ROADMAP-2.0`, `DECISIONS-3.8`, `PROFILE-3.8*`, `BENCH*`, `docs/contracts/`, `docs/dev-notes/`) is untouched, and code comments reference it by section number.
> For the product and the command surface, start with the root [README.md](../README.md) (Chinese: [README.zh-CN.md](../README.zh-CN.md)).

## 1. Start from what you need

| Your goal | Start here |
|---|---|
| Get it running and read the output in 30 minutes | [Quick start](QUICKSTART.en.md) |
| Understand the vocabulary and mental model | [Core concepts](CONCEPTS.en.md) |
| Understand the structure before changing code | [Architecture](ARCHITECTURE.en.md) |
| Read/write pocket files, or build a third-party implementation | [Pocket format v2](format-spec.en.md) |
| Look up commands and tools | [CLI and MCP](CLI-AND-MCP.en.md) |
| Pick an edition, install the plugin | [Edition boundaries](EDITION-BOUNDARIES.en.md) |
| Understand what 4.0 added | [Context fabric](CONTEXT-FABRIC.en.md) |
| Compile context / continue across sessions | [Context runtime](CONTEXT-RUNTIME.md) |
| Multi-agent collaboration, read consistency, conflicts and conservation | [Agent protocol](AGENT-PROTOCOL.md) |
| Graph, canonicalization, verification, block derivation | [Canonicalization](CANONICALIZATION.md) · [Graph schemas](GRAPH-SCHEMAS.md) · [Graph verification](GRAPH-VERIFICATION.md) · [Derive blocks](DERIVE-BLOCKS.md) · [Invariants](INVARIANTS.md) |
| Contract fields for code-level evidence and proof packets | [Contracts](contracts/) |
| Keys, roles, privacy and the trust ladder | [Context fabric](CONTEXT-FABRIC.en.md) §2 · [Security policy](../SECURITY.md) |
| Upgrade and roll back | [Compatibility](COMPATIBILITY.md) · [Migration guide](MIGRATION.md) |
| Common questions | [FAQ](FAQ.md) |
| Measurements and what comes next | [BENCH-4.0](BENCH-4.0.md) · [BENCH-3.9](BENCH-3.9.md) · [BENCH](BENCH.md) · [Roadmap](ROADMAP.md) |
| The WorkBuddy plugin | [Plugin README](../integrations/workbuddy/README.md) |
| Taking over someone else's project | [Handoff scenario](handoff-scenario.md) |

Pages without an `.en.md` version exist in Chinese only; the links above point at those files directly.

Suggested reading path:

```mermaid
flowchart LR
  A[Quick start] --> B[Core concepts]
  B --> C{What do you need}
  C -->|Daily use| D[CLI and MCP]
  C -->|Change code| E[Architecture]
  C -->|Multi-agent| F[Agent protocol]
  C -->|Upgrade| G[Compatibility and migration]
  E --> H[Pocket format v2]
  E --> I[Canonicalization / schemas / verification]
  F --> J[Context fabric]
  D --> K[FAQ]
```

## 2. Living specifications and guides

| Page | What it answers |
|---|---|
| [QUICKSTART.en.md](QUICKSTART.en.md) | Prerequisites, create a pocket, record a turn, status and health, compile context, wire up MCP, a first multi-agent run, troubleshooting |
| [CONCEPTS.en.md](CONCEPTS.en.md) | Six concepts you must keep apart, the glossary, five global rules, common misconceptions |
| [ARCHITECTURE.en.md](ARCHITECTURE.en.md) | Four layers, data flow, module map and sync rules, on-disk layout, graph model summary, storage and verification, runtime boundaries, pre-change checklist |
| [format-spec.en.md](format-spec.en.md) | Pocket format v2: T-block numbering rules, the five WHEN shapes, SESSION rebuild, CP-EVENT identity, attachments, knowledge layer, `policy.md`, compatibility, conformance checks |
| [CLI-AND-MCP.en.md](CLI-AND-MCP.en.md) | Capability surface, the full Quan table of 41 commands and 41 tools, Yuan 15 ↔ 55, Xi 11, shared conventions and common rejection codes |
| [EDITION-BOUNDARIES.en.md](EDITION-BOUNDARIES.en.md) | Edition positioning, dependency direction, hard rules, Xi's sync list and red lines, Yuan delegation, packaging baselines, gate commands, adding a shared file |
| [CONTEXT-FABRIC.en.md](CONTEXT-FABRIC.en.md) | The five 4.0 planes, trust spine and default signatures, `ledger-bundle/v1` six-section offline verification, the Hai foundation, the separate WorkBuddy version, honest boundaries |
| [CANONICALIZATION.md](CANONICALIZATION.md) | Canonical byte rules, node/edge fields and defaults, CAS keys, leaf hashes, Merkle root and golden vectors |
| [GRAPH-SCHEMAS.md](GRAPH-SCHEMAS.md) | Workspace graph v6 canonical/annotation layers, legacy → v5 mapping, derived edges and test list |
| [GRAPH-VERIFICATION.md](GRAPH-VERIFICATION.md) | Three cache verification levels, read/write guarantees, `graphRoot` coverage, `graph verify --deep` wiring |
| [DERIVE-BLOCKS.md](DERIVE-BLOCKS.md) | Block-level derivation contract and `deps/v2` conventions |
| [INVARIANTS.md](INVARIANTS.md) | First-order invariants and the bounded model-checking contract |
| [CONTEXT-RUNTIME.md](CONTEXT-RUNTIME.md) | Context compilation, evidence snapshots, Context Contract (GO/ASK/STOP), receipts and verification, semantic provider contract |
| [AGENT-PROTOCOL.md](AGENT-PROTOCOL.md) | The six-phase multi-agent protocol, caps / leases / shards / merge, read consistency, message and council boundaries |
| [COMPATIBILITY.md](COMPATIBILITY.md) | Version compatibility matrix, Yuan 15 commands ↔ 55 MCP tools |
| [MIGRATION.md](MIGRATION.md) | Version system, data-format compatibility and migration steps |
| [FAQ.md](FAQ.md) | Deep edge-case questions |
| [handoff-scenario.md](handoff-scenario.md) | A reproducible cross-session / cross-agent handoff walkthrough (a scenario, not a benchmark) |

## 3. Roadmap, decisions and measurements

| Page | What it answers |
|---|---|
| [ROADMAP.md](ROADMAP.md) | Edition positioning, performance and test gates, later plans; early sections are planning tone, so code and GRAPH-SCHEMAS are authoritative |
| [PLAN-4.0.md](PLAN-4.0.md) | The 4.0 construction plan and milestones |
| [PLAN-3.9.md](PLAN-3.9.md) | The 3.9 construction plan: Xi fast lane, precise graph retrieval, Context Capsule, sourced distillation, file relations and Yuan as the full Quan superset |
| [PLAN-3.10.md](PLAN-3.10.md) | The former 3.10 plan (folded into 3.9.7): memory lifecycle, evidence propagation, counterfactual task comparison, outcome feedback, invariants and explainability |
| [PLAN-3.8-FOLLOWUP.md](PLAN-3.8-FOLLOWUP.md) | 3.8 follow-up tiers A / B / C and their landing status |
| [DECISIONS-3.8.md](DECISIONS-3.8.md) | Open 3.8 questions, measured checks, decisions and trade-offs |
| [BENCH-4.0.md](BENCH-4.0.md) | 4.0 M6 multi-agent dogfood measurements: timings, frame and slice sizes, parallel merge races, conflicts and approvals, out-of-scope rejection codes, offline verification and the Hai 4.1 start-condition assessment |
| [BENCH-3.9.md](BENCH-3.9.md) | 3.9 benchmarks and real validation: Xi fast lane, RetrievalBench, Capsule fixtures, a desensitised real project, rollback table, hard gates vs unmet items |
| [BENCH.md](BENCH.md) | Graph-store benchmarks (1k / 10k fixtures) |

## 4. Historical process records (not current state)

| Page | Notes |
|---|---|
| [PROFILE-3.8.md](PROFILE-3.8.md) | Read-only hot-query profiling and incremental-invalidation diagnosis |
| [PROFILE-3.8-BLOCK-LOCALITY.md](PROFILE-3.8-BLOCK-LOCALITY.md) | Block locality and byte-stability diagnosis on the real derive path |
| [WORKSPACE-GRAPH-DUALRUN.md](WORKSPACE-GRAPH-DUALRUN.md) | Pre-consolidation dual-run diff report (proposal-time state, partly superseded by GRAPH-SCHEMAS and `scripts/dualrun-workspace.js`) |
| [ROADMAP-2.0.md](ROADMAP-2.0.md) | The early 2.0 / 2.0 Lite roadmap, absorbed into ROADMAP.md |
| [dev-notes/](dev-notes/) | Handoff prompts, closeout memos and research notes — task briefs for the next AI, not product docs |
| [contracts/](contracts/) | The 35 frozen contracts; the foundation of implementation and tests, never rewritten |

## 5. Order of truth

1. **Code constants and tests** (`shared/`, `lib/`, `lang/lib/`, `lite/lib/`, `tests/`)
2. **Contract documents** (`docs/contracts/`) and the living specifications (`CANONICALIZATION.md` / `GRAPH-SCHEMAS.md` / `GRAPH-VERIFICATION.md` / `DERIVE-BLOCKS.md`)
3. **The living pages listed in §2 above**
4. **Roadmap, decision and historical process pages** (check the version before quoting)

Where an implementation detail is only authoritative in code, the page says so instead of guessing.

## 6. Versioning and maintenance

- Package versions: `package.json` / `edition.json` are locked at `4.0-v1`; display versions are `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`; the plugin package is independently `4.0-yuan-wb-v1`.
- The data-format version and the package version are unrelated: a pocket's `readme.md` still says `format: v2`, and bumping the package version does not bump the data format.
- Update the relevant page whenever code changes. If code and docs disagree, code wins and the doc is the bug.
- Items that still need a human decision are marked `> TODO:` at the end of a page; nothing is left blank.
