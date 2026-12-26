# Context Fabric

4.0 positions ContextPocket as a **proof-carrying context fabric**. Every delivery carries compile, coverage, continuity, concurrency-merge and exchange evidence; what is missing is stated, who saw what is verifiable, and verification works offline.

Boundaries that did not change: Markdown is still the only source of truth; no new runtime dependencies; no long-running service or cloud dependency; existing pockets and existing commands keep their default behaviour; `proof-packet/v1` is still marked `experimental`.

## 1. Five planes

```mermaid
flowchart LR
  R[Requirement side<br/>task + hard constraints] --> C[Context Compiler<br/>CIR / frame / coverage certificate]
  C --> K[Continuity Kernel<br/>survives compaction]
  K --> A[Concurrency Fabric<br/>shards + single merge point]
  A --> E[Evidence Fabric<br/>code-level evidence]
  E --> X[Exchange Fabric<br/>proof packets + offline verification]
  X --> V[Verifier<br/>a human / another agent]
```

| Plane | Entry points (Quan) | Artefacts / contracts | In one line |
|---|---|---|---|
| Context Compiler & CIR | `pack --compile --backend frame`, `frame verify/audit/certify` | `cir/v1`, `context-frame/v1`, `coverage-certificate/v1`, layout plan | Compiles the requirement side into the supply side; pinned hard constraints are never trimmed; gaps surface as explicit `STOP` / `gaps` |
| Continuity Kernel | `session checkpoint/resume/continuity/verify/preflight/epistemic` | `session-capsule/v1`, `continuity-certificate/v1`, `frame-artifact/v1` | Keeps hard constraints, open questions and control questions across compaction points; epistemic answers never infer backwards |
| Concurrency Fabric | `agent dispatch/context/append/result/merge/status/conflicts/audit/cap/inbox/council` | `agent-cap/v1`, `agent-lease/v1`, `journal-event/v1`, `agent-result/v1`, `merge-plan/v1`, `Conflict` | Shards plus a single merge point; caps only narrow; unmerged writes are invisible; conflicts are explicit and never auto-resolved |
| Evidence Fabric | `graph evidence ingest/list`, `graph test-select`, `graph projection`, `graph drift --shape` | `provider-abi/v1`, `test-evidence/v1`, `test-select/v1`, Symbol / Test nodes | Code-level evidence and test ingestion; `passed` cannot be self-asserted |
| Exchange Fabric | `proof export/verify/import/promote`, `tools/verify-proof.js` | `proof-packet/v1` (experimental), `proof-selection/v1`, `exclusionProof`, `import-conflict` | Minimal sufficient subgraph plus inclusion/exclusion proofs, redaction and signature; import writes only to quarantine |

Graph and formats: the data format stays `v2`; `node-graph/v5`, `workspace-graph/v6`, `canonicalization/v3` (`v4 + v2` frozen as a read-only profile, old v2 receipts keep verifying); `graph-store/v1` segment storage with a Merkle root; receipt v1/v2 dispatch on `v`.

Details live in [Compiler and continuity](CONTEXT-RUNTIME.md), [Agent protocol](AGENT-PROTOCOL.md) and the [contracts](contracts/).

## 2. Trust spine and default signatures

- `actor/v1` separates `human` from `agent`; humans default to the `owner` + `reviewer` roles, agents default to `contributor`; keys live only in `~/.contextpocket/keys` (0600) and never enter the repository, a pocket, a snapshot, Markdown or a log.
- Ed25519 domain-separated signatures cover caps, approvals, actors, revocation entries, merge-ledger checkpoints, ledger bundles and proof packets. **On by default since M6**: `agent merge --checkpoint`, `agent audit --export` and `agent cap revoke` sign by default.
- `--no-sign` is an explicit downgrade to unsigned: the signature field is written as `null` (a missing field is treated the same way), verification reports `trust:"unsigned"` / `UNSIGNED`, it is **never reported as verified**, and it never reports `BAD_SIGNATURE` to impersonate tampering.
- Trust ladder: `unsigned` < `self-signed` < `pinned` (only a `--key` pin counts as `okForTrust`).

Offline verification exit codes:

| Exit code | Meaning |
|---|---|
| 0 | Valid and signature pinned (`pinned`), including a pinned checkpoint |
| 1 | Invalid (broken chain, tampering, `BAD_SIGNATURE`, `CHECKPOINT_MISMATCH`, …) |
| 2 | Valid but unsigned (`unsigned`) or not pinned (`self-signed`) |

## 3. Six-section ledger and offline verification (`ledger-bundle/v1`)

`agent audit --export <bundle.json>` writes a self-contained JSON and signs it by default:

| Section | On-disk path | Chain rule |
|---|---|---|
| `merge` | `.contextpocket/merge-ledger.jsonl` | `hash = sha256(prevHash + "\n" + canonicalJson(entry - hash - signature))`, genesis `"0"×64` |
| `frames` | `.contextpocket/frames.jsonl` | Same rule; appended when a frame is saved (`pack --save` / session resume) |
| `review` | `review-ledger.jsonl` | `hash = sha256(JSON.stringify(entry - hash))`, first `previousHash` is `""` |
| `revocations` | `.contextpocket/revocations.jsonl` | Same rule as the merge chain; entries are signed by default (domain `CP-REVOCATION-V1`) |
| `leases` | `.contextpocket/leases.jsonl` | Same rule as the merge chain; appended on `agent dispatch` |
| `checkpoints` | `.contextpocket/checkpoints.jsonl` | First `prevCheckpointHash` is `null`; entries are signed by default (domain `CP-CHECKPOINT-V1`) |

Offline verification (does not read the pocket directory):

```bash
context-pocket-quan agent audit --verify bundle.json --offline \
  --key <pub|keyId|file> [--checkpoint cp.json] --json
```

What is checked: bundle digest, bundle signature, every section chain (schema / seq / prev / hash / count / head), checkpoint and revocation entry signatures, the `--key` pin, and the signed checkpoint pinned with `--checkpoint` (missing or different content is `CHECKPOINT_MISMATCH`).

**Honest boundary**: without a pinned checkpoint only internal inconsistency can be detected; **tail truncation and whole rollback cannot be detected** (after truncation the recomputed count / head / digest still agree). An owner has to issue checkpoints regularly and distribute them through git or a shared directory. The local hash chain is tamper-evident, not tamper-proof.

## 4. Hai foundation (4.0 only lands the foundation)

- **Roles are enforced at the merge boundary**: the approver of `agent merge --apply` and `agent conflicts --resolve` must be a signed human whose roles include `owner` or `reviewer`; `contributor` / `reader` get `ROLE_REQUIRED` and can only propose through the review queue. An agent is never a Hai role and cannot approve sensitive targets.
- **hub-ready directory layout**: `inbox/agents/` (created by `agent dispatch`), `.contextpocket/{frames,leases,merge-ledger,revocations,checkpoints}.jsonl` and `review-ledger.jsonl`, all transportable through git or a shared directory; `agent audit` reports `hubReady` checks and counts.
- **4.1 is not in 4.0**: the review queue, controlled hub merge and read-only pull overlay remain separate later plans. The start conditions (real multi-writer dogfood, at least 2 real users, `actor/v1` and signed approval stable for one version, stable cap-revocation ledger and checkpoints) are assessed in writing in [BENCH-4.0](BENCH-4.0.md); 4.0 does not claim they are met.

## 5. Capability surface (4.0)

| Edition | Commands | MCP tools | Notes |
|---|---:|---:|---|
| Xi | 11 | 11 | Unchanged; zero caches, zero external code; baseline locked |
| Quan | 41 | 41 | The 37 from 3.9 plus the `frame` / `session` / `agent` / `proof` groups; M4/M5/M6 land on actions and flags of existing commands, no new top-level command names |
| Yuan | 15 | 55 | Inherits every Quan capability (delegated through `quan-bridge` / `quan-pocket`); 14 workspace tools plus 41 `context_pocket_pocket_*` |

## 6. WorkBuddy integration: separate version `4.0-yuan-wb-v1`

- The 4.0 core **does not include** `integrations/workbuddy/`, `import --from workbuddy`, skill routing or hooks.
- The plugin package is published separately as `4.0-yuan-wb-v1` (`package.json` says `4.0-yuan-wb-v1`, asset `ContextPocket-4.0-yuan-wb-v1.zip`) and is Yuan-only; **sub-agents must be Yuan**, anything else is refused with `SUBAGENT_EDITION_MISMATCH`.
- Four slices: WB1 the six-piece plugin and Yuan wiring; WB2 Yuan-only enforcement, one-way import and pocket messages; WB3 hooks, council proposals and safety boundaries; WB4 host dogfood, docs and release gates.
- Principles unchanged: **messages are not facts, meetings are not memory**; unmerged writes are invisible; no long-running service.

See [WorkBuddy plugin](../integrations/workbuddy/README.md).

## 7. Honest boundaries

| Claim | Reality |
|---|---|
| "4.0 proved a task-success-rate gain" | No. No real model was wired up for a success-rate experiment; the benchmarks only record deterministic gates and fixed-seed structural experiments |
| "The plugin is fully verified inside the host" | Real hook event triggering inside the host UI is unverified; the dogfood sub-agents were bound to Yuan caps and the `cp.js` tool surface, without a separate Yuan model backend |
| "Proof packets are production-ready" | `proof-packet/v1` is still `experimental` |
| "The ledger is tamper-proof" | Tamper-evident; protection against truncation and rollback depends on an owner issuing and distributing checkpoints |
| "4.1 can start" | The start conditions are not all met, and the assessment is not to start |

> TODO: full contract field tables for each of the five planes (currently `docs/contracts/` and the code are authoritative).
