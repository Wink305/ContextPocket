# Context runtime

ContextPocket compiles task-specific memory; it does not write a prompt log back
to the source documents. `pack` keeps Markdown as the source of truth and returns
cited evidence within a hard Unicode-code-point budget.

## Context packs

```bash
context-pocket-quan pack "token refresh behavior" --audit --trust
context-pocket-quan pack "session refresh behavior" --semantic --audit
```

`--audit` reports included and budget-excluded evidence, source/type coverage,
estimated costs and leave-one-out replacements. `--trust` distinguishes explicit
corrections and superseding decisions from weaker review suggestions. Both options
are read-only with respect to memory sources.

Semantic retrieval is opt-in. The default remains deterministic BM25. When
enabled, semantic and lexical rankings are combined with reciprocal-rank fusion

## 3.8 projection and graph runtime

The projection kernel rebuilds Memory IR, node-graph/v5, contract and optional
search/index views from one memory snapshot. It is read-only; deleting derived
caches cannot change Markdown truth and rebuilding them must produce the same
projection digest.

CP-EVENT supplies stable event identity. `recordedAt` answers when the system
knew an event, while `validFrom` / `validTo` answer when a fact was valid in the
project world. Missing explicit time remains unknown; legacy sequence order is
display metadata, never a fabricated timestamp.

node-graph/v5 keeps legacy IDs through `legacyId` and carries 15 node / 14 edge
types, including Commit, Test, Workflow, Symbol, Rule, Hypothesis, Impact and
Conflict nodes. Test/workflow Attachment bindings are declarations, not pass/fail facts.
`decided-in` maps to `depends-on` in v4/v5 so an ADR is reachable from the turn that
decided it — without that edge impact analysis can never answer "which ADRs need re-review".

Rule nodes come from `policy.md`. A violated rule emits a `violates` edge
to the file or claim it names; a satisfied rule emits nothing, because a rule
passing is not evidence that any claim is true.

Hypothesis and Impact nodes only exist in the overlay returned by
`scenario` and `impact --explain`. They are always `status:
hypothetical` with `provenance.hypothetical: true` and are never merged into the
real graph.

Graph queries are shared by CLI and MCP: `show`, `path`, `impact`, `timeline`,
`diff`, and `lint`. Impact traversal is depth/node/visited bounded and reports
truncation. Its `direction` is `out` by default; `impact --explain` uses `both`,
because the consequences of changing a file are recorded on inbound edges
(`event --affects--> file`). The explain report groups overturned claims, ADRs
to re-review, invalidated test evidence, requirements at risk and contracts in
scope, and lists evidence gaps separately: weak evidence, single-source claims,
nodes without a source, and truncation.

`diffContract` accepts either a graph snapshot or a real contract. For a real
contract it also diffs reason codes and open questions, so a verdict change can
be explained rather than merely announced.

Intent entries live only at `.contextpocket/intents.jsonl` as collaboration
state. Merge previews contain a planId and base snapshot hash; apply is explicit
and refuses stale or mismatched plans. Markdown remains the only content truth.
(`k=60`); lexical-only matches and semantic-only matches retain stable citations.
Semantic candidates are bounded to 5,000 indexed memory documents. Their vectors
are cached only in the running process; no embedding data is written to the
Pocket. `--no-index` reads Markdown directly for both retrieval paths.

## Local provider contract

The CLI and MCP server read a provider only when semantic retrieval is explicitly
requested. Set `CONTEXTPOCKET_SEMANTIC_PROVIDER` in the process environment to an
absolute path to a trusted local JavaScript module:

```js
module.exports = {
  id: 'my-local-embedder-v1',
  localOnly: true,
  embed(texts) {
    // Return one finite numeric vector per input string, synchronously.
    return texts.map((text) => localModel.encode(text));
  },
};
```

The provider must return vectors of one consistent dimension (maximum 8,192),
and `embed` must be synchronous so existing CLI/MCP request ordering and
zero-dependency runtime behavior remain unchanged. The configured module is
executable code with the same permissions as the ContextPocket process. Review
it before configuration; `localOnly: true` is a provider contract, not a sandbox.
Provider errors, invalid vectors and missing configuration are reported as
errors—there is no silent fallback after `--semantic` was requested.

## Claim/evidence IR

`context_pocket_review` derives `memory-ir/2` from Markdown without persisting an
index. Assertions keep their pocket-local T/ADR/R coordinates and now expose
`recordedOn`, `validFromOn`, and `validToOn` when a source `WHEN` date exists,
alongside the original numeric coordinates. Explicit corrections close the old
claim's validity at the correcting turn; explicit ADR supersession remains a
separate lineage relation. `scope` currently identifies pocket-local claims.

These are derived review fields, not a Pocket format migration. Date-only or
stated-text timestamps remain as precise as their source; the runtime does not
infer dates from file mtimes or decide whether a changed file invalidates a claim.

## Evidence snapshots

`shared/memory-snapshot.js` builds the identity that `pack`, `review`, `quality`
and `preflight` share, so one request cannot describe three different moments.

A snapshot records:

- Git HEAD, branch, dirty state, changed files, a `changedFilesHash` over the
  sorted list, and a `--shortstat` summary;
- a normalized SHA-256 (BOM stripped, CRLF→LF) for every Markdown file in the
  pocket root, plus `memoryDigest` over the sorted `(path, hash)` pairs;
- the projection versions in use (`memory-ir/2`, `node-graph/v5`,
  `context-contract/v1`);
- one compiled Memory IR and one derived link graph, passed by reference so
  callers do not re-parse.

`snapshotId` covers projection versions + Git HEAD + `changedFilesHash` +
`memoryDigest` only. Branch names and diff text are readable metadata, not
identity. Normalizing line endings and the BOM keeps a checkout on Windows and
one on Linux at the same digest; any real content change breaks it.

Advancing the graph projection from v1 to v4 (and later v5) changes `snapshotId`, so a receipt
created under 3.6 fails `contract verify` with `STALE_SNAPSHOT` after this
projection update, even if the memory and repository are otherwise unchanged.
This identifies a projection-version change, not memory drift.

Snapshots are read-only. They never refresh the search index or the graph cache,
and they are not a second source of truth — deleting them loses nothing.

## Node Graph v5

`shared/node-graph.js` projects the existing link graph into a typed graph. It
does not replace legacy node ids: every node keeps `legacyId` (for example
`event:T1` → `T1`, `file:src/a.ts` → `file:src/a.ts`), so `recall`, `why` and
`graph` behave exactly as before.

Node types are `Event` (T-block / fix / ADR / R / K), `Claim` (memory-ir claim
ids), `Evidence` (source file, Git snapshot), `File` (repo-relative path),
`Contract` (the current work contract) and `Conflict` (materialized merge
conflicts, `conflict:` ids). Edge types include `supports`, `refutes`,
`supersedes`, `corrects`, `affects`, `verifies`, `violates` and `conflicts-with`;
each carries `source`, `evidenceStrength` and `scope`. `occurredAt` stores the explicit event
day independently of the legacy turn-number fields; edges also carry `span`
(`intra` or `cross`) and `basis`, without overloading `scope`.

v5 adds `Conflict`, `conflicts-with`, the `open` / `resolved` / `dismissed` /
`retracted` statuses and the `unknown` / `verified` evidence strengths
(`unknown < inferred < weak < strong < verified`; `unknown` never supports GO).
Those enum additions are what bump canonicalization to `canonicalization/v3`;
`node-graph/v4 + canonicalization/v2` stays frozen as a read-only profile so old
receipts still verify.

Tags remain Event provenance and preferences remain annotation metadata; neither
is promoted into a Claim or Evidence assertion. Yuan's workspace graph consumes
the same projection: `workspace-graph/v6` is built from per-pocket `node-graph/v5`
graphs.

`verifies` and `violates` are emitted only from explicit evidence. In 3.8 the
only such evidence is a user-written `[veto]` tag, which becomes a `violates`
edge into the Contract node. Structural legacy relations (`opened-in`,
`tagged`, `last-changed`, `duplicate-of`) are counted as unmapped rather than
forced into a semantic meaning they do not have.

The projection is deterministic: nodes sort by id, edges by
`(type, from, to)`, and comparison is by code unit rather than `localeCompare`
so ICU versions cannot change the bytes. Deleting every cache and rebuilding
produces an identical graph.

## Context contracts

`shared/context-contract.js` compiles a work contract from one snapshot:

| Lane | Contents | Behaviour |
|---|---|---|
| Hard constraints | `absolute.md` red lines, `[veto]`, unresolved `[failure]`, unresolved conflicts, blocking quality findings | Reserved budget (default 40%), never crowded out by background |
| Open questions | missing evidence, stale conclusions, declared uncertainties, explicit `[open-question]` | Triggers ASK |
| Background | pack evidence for the task | Uses the remainder; may be shortened |

If the hard constraints do not fit their lane the verdict is STOP with
`HARD_CONSTRAINT_OVER_BUDGET` and `HARD_CONSTRAINT_OMITTED`, and
`omittedConstraintIds` lists every omitted constraint — `included + omitted`
always equals the full set. The invariant is at compile time, not in prose:
**the product's hard-constraint set must cover the snapshot's hard-constraint
set.**

Verdict priority is STOP > ASK > GO. Reason codes are stable:
`STALE_SNAPSHOT`, `INVALID_RECEIPT`, `HARD_CONSTRAINT_OVER_BUDGET`,
`HARD_CONSTRAINT_OMITTED`, `UNRESOLVED_CONFLICT`, `MISSING_EVIDENCE`,
`STALE_EVIDENCE`, `QUALITY_BLOCKER`. An empty memory and weak-only evidence can
never produce GO.

Failure memory is explicit, not inferred: `[failure]`, `[veto]` and
`[open-question]` are ordinary T-block tags. An unresolved item rides the hard
lane; an explicit `Corrects T<n>:` line or a `supersedes` relation closes it,
and closed items move to `closedConstraints` instead of disappearing. There is
no separate FailureDB, and no command in Markdown is ever executed.

## Receipts and verification

`pack --contract --out <file>.ctxpack.md` writes a human/agent-readable body
followed by an HTML comment holding a `contextpocket-receipt/v1` JSON object.
The receipt binds `snapshotId`, Git HEAD, `changedFilesHash`, `memoryDigest`,
the included `constraints`, `omittedConstraintIds`, `verdict`, `reasonCodes`
and `bodySha256`. The same snapshot and policy produce byte-identical receipts:
keys are canonicalized, arrays sorted by code unit, and no timestamp is added.

`contract verify <file>` recomputes the body hash and the current identity:

- body hash mismatch → `INVALID_RECEIPT`;
- memory digest or HEAD change → `STALE_SNAPSHOT`;
- an in-scope repo file whose hash changed → `STALE_EVIDENCE`.

Scope is explicit rather than guessed. `scope.memory` is every Markdown file in
the pocket; `scope.files` is the repo files directly `affects`-linked from the
events that back the included constraints. Working-tree changes outside that
scope are reported under `drift.outOfScope` but do not invalidate the receipt —
the rule is written down, not inferred from filenames.

A receipt proves completeness and drift. It does not prove the memory is
objectively true; receipts carry no signature or identity system. (4.0 M3 adds
`actor/v1` and `agent-cap/v1` signatures for agent collaboration only — they
authorize journal writes and merges without changing the receipt format.)

## Agent merge and read consistency

`shared/agent-merge.js` orchestrates isolated agent writes on top of the merge
kernel: `dispatch` issues a scoped `agent-cap/v1`, each writer appends only to
`inbox/agents/<writerId>.md`, `result` records a proposal envelope
(`agent-result/v1`), and `merge` previews or applies a deterministic
`merge-plan/v1` with approval recorded in `merge-ledger/v1`. Conflicts are
materialized as `Conflict` nodes and never silently resolved.

Reads go through `agentMerge.inbox(pocketDir, options)` with four consistency
modes (`consistency/v1`): `committed` (default — merged events only),
`own-writes` (plus the reader's own shard), `causal` (ctx-closure of own writes)
and `bounded-stale(k)` (replay to `currentBatch - k` from recorded merge
batches). Default reads never expose unmerged content.

## Retrieval regression evaluation

```bash
npm run evaluate-memory
```

The deterministic golden set checks required evidence, forbidden evidence,
correction visibility, citations, budget compliance and audit consistency. It
has no model/network dependency and runs in CI. It is a regression gate, not a
claim that every project's memory is complete; extend the task/evidence cases
when a real retrieval miss is found.
