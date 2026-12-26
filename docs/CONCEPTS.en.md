# Core concepts and glossary

Build the mental model first; commands come later. This page explains what things are, why they are built that way, and where the boundaries are.

## 1. The one-sentence model

> **Markdown is the only source of truth; everything else is a rebuildable derived layer; cross-writer merging has exactly one entry point; anything that looks like a fact must be verifiable.**

```mermaid
flowchart TD
  T[Truth layer<br/>ContextPocket/*.md] --> D[Derived layer<br/>index / graph / frames / snapshots]
  D --> R[Deletable and rebuildable]
  W[Writers<br/>humans or sub-agents] --> S[Shards inbox/agents/*.md]
  S --> M[Single merge point: agent merge]
  M --> T
  M --> A[Ledgers and checkpoints<br/>offline verifiable]
```

## 2. Six distinctions you must keep straight

| Concept | What it is | What it is not |
|---|---|---|
| **Source of truth** | Markdown under `ContextPocket/` (format v2) | Not the index, not the graph, not caches |
| **Derived data** | BM25 index, legacy links cache, `assets/graph/` segment store, `.ctxpack.md` receipts | Not fact; deleting costs one rebuild |
| **Proposal** | Sub-agent events, messages, council minutes, `agent-result/v1` | Not fact; invisible before merge and never auto-promoted after merge |
| **Truth write** | T-blocks appended by a merge, approved ChangeSets, explicit `log append` | Never happens automatically |
| **Snapshot identity** | `snapshotId` = projection version + Git commit identity + change digest + memory digest | Excludes branch name and diffStat (readability, not identity) |
| **Provable** | Integrity and drift are verifiable (receipts, frames, proof packets, ledger chains) | Does not prove objective truth |

## 3. Glossary

### Pocket and format

| Term | Meaning |
|---|---|
| **Pocket** | The project-local `ContextPocket/` directory of plain UTF-8 Markdown |
| **T-block** | One recorded turn in `log.md`, titled `## T<n> · <gist> · [tags]` |
| **SESSION line** | `--- SESSION: YYYY-MM-DD ---`, inserted only when the date changes |
| **WHEN line** | The time line right after the title; five shapes; `stated: <user words>` is kept verbatim |
| **fix block** | `## T<n>-fix · ...`, points at the corrected turn and takes no new number |
| **CP-EVENT** | The stable `evt_<32hex>` event identity; `T<n>` only controls display order |
| **Knowledge layer (K)** | Optional persistent nodes (`knowledge.md` in quan, `knowledge/K-*.md` in yuan); without Sources a note can only be `draft` |
| **policy.md** | Optional declarative project rules with a fixed operator set; results are `satisfied` / `violated` / `unknown` |

### Graph and proof

| Term | Meaning |
|---|---|
| **Legacy links graph** | Relationships derived from Markdown at read time, used for retrieval and `why` |
| **node-graph/v5** | Typed assertion graph: 15 node types / 14 edge types with evidence strength, time axes and provenance |
| **workspace-graph/v6** | Yuan's multi-pocket graph: the canonical layer is provable, the annotation layer is not provable but not deletable either |
| **canonicalization/v3** | Canonical byte rules; `v4 + v2` are frozen as a read-only profile |
| **graph-store/v1** | Segment store under `assets/graph/` (six segments plus `manifest.json`) with a Merkle `graphRoot` |
| **Three verification levels** | `constructed` / `segment-crc+root` / `deep` |
| **Receipt** | Snapshot binding and verification data embedded in a `.ctxpack.md`; proves integrity and drift |
| **CIR** | Context intermediate representation (`cir/v1`), the compile product between requirement and supply |
| **Frame** | `context-frame/v1`, the compiled deliverable context |
| **Coverage certificate** | `coverage-certificate/v1`, field-by-field verifiable coverage |
| **Proof packet** | `proof-packet/v1` (experimental): minimal sufficient subgraph plus inclusion/exclusion proofs, redaction and signature |

### Collaboration and permissions

| Term | Meaning |
|---|---|
| **actor/v1** | Identity model: `human` / `agent`; humans default to `owner` + `reviewer`, agents to `contributor` |
| **cap (agent-cap/v1)** | Capability token that only narrows; child caps are delegated from a parent |
| **lease** | Binds `baseSnapshotId` and expiry |
| **shard** | `inbox/agents/<writerId>.md`, append-only, one canonical JSON line per event |
| **journal-event/v1** | An event in a shard; `eventId` is content-addressed, so an identical retry is idempotent |
| **merge-plan/v1** | The merge plan; only four action kinds exist: `append-block` / `changeset` / `conflict` / `coordinate` |
| **ChangeSet** | A proposed change record that needs explicit approval; status is `proposed` or approved |
| **Conflict node** | An explicit conflict; both candidates are kept and nothing is auto-resolved |
| **Conservation** | Every input event lands in exactly one of `applied` / `changeset` / `conflict` / `reject` / `pending` |
| **Read consistency** | Four views: `committed` / `own-writes` / `causal` / `bounded-stale(k)` |
| **Checkpoint** | `journal-checkpoint/v1`: covered frontier, shard digest, open conflicts, tombstones; signed by default |
| **Ledger bundle** | `ledger-bundle/v1`, six hash-chained sections, offline verifiable |
| **Trust ladder** | `unsigned` < `self-signed` < `pinned` (only `--key` pinning counts as `okForTrust`) |
| **Message** | An `assert-note` / `annotate` targeting `msg:to:<agentId>`; part of `4.0-yuan-wb-v1` |
| **Council minutes** | `council-minutes/v1` with `proposalOnly: true` enforced; part of `4.0-yuan-wb-v1` |

### Versions and release

| Term | Meaning |
|---|---|
| **Package version** | `version` in `package.json` (e.g. `4.0-v1`) |
| **Data format version** | `format:` in the pocket's `readme.md` (`v2`) |
| **Display version** | `4.0-xi-v1` / `4.0-quan-v1` / `4.0-yuan-v1`; plugin `4.0-yuan-wb-v1` |
| **family** | `family` in `edition.json`, which must equal the package version |
| **Gate** | The check set run before a release (lint, verify-eol, sync, tests, smoke, …) |

The three "versions" are independent: bumping the package version does not bump the data format.

## 4. Five rules that run through everything

1. **Append only, never rewrite history.** Corrections go into fix blocks or approved ChangeSets; the merge kernel never rewrites an existing T-block.
2. **Derived data is disposable, truth is not.** Deleting the index, graph cache or receipts costs one rebuild.
3. **Unmerged is invisible.** Sub-agent writes stay invisible to ordinary reads until `merge --apply`.
4. **Conflicts are explicit.** Concurrent different values always produce a `Conflict`, and both candidates are kept.
5. **No automatic promotion.** Knowledge, decisions and red lines are written only after human approval; insufficient evidence is `unknown`, not "pass".

## 5. Common misconceptions

| Misconception | Correction |
|---|---|
| "Editing the graph edits the memory" | The graph is derived; the next rebuild overwrites it from Markdown |
| "`pack` gave me context, so those are facts" | `pack` returns a cited evidence set; evidence strength has five levels (unknown / inferred / weak / strong / verified) |
| "Signed means unforgeable" | Signatures prove origin and integrity; local hash chains are tamper-evident, not tamper-proof |
| "The sub-agent says the tests passed" | `passed` cannot be self-asserted; the host re-parses the report and checks digests before creating a `Test` node |
| "Council minutes became memory" | Minutes only enter the proposal audit list; they never reach `log.md`, snapshots or the graph |
| "Switching editions needs migration" | All three editions share the v2 pocket format; no migration is required |

> TODO: real-world examples of the five evidence-strength levels (only contract and test definitions exist today).
