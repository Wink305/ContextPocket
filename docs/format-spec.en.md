# Pocket format v2

This specification is **descriptive**: it documents the pocket format the ContextPocket 3.x/4.0 family actually uses, so a third party can read and write the same pocket independently. It adds no fields and does not declare a standard that others must apply for.

Reference implementations: `lib/parser.js` (main package) and `lite/lib/parser.js` (byte-identical source). Conformance checker: `node scripts/verify-format.js [--dir <pocketDir>]`, which deliberately does not require the project's own parser so that it stays an independent check.

## 1. Three versions that have nothing to do with each other

| Name | Where | Example | Meaning |
|---|---|---|---|
| Package version | `version` in `package.json` | `4.0-v1` | CLI / MCP software version (displayed as `4.0-quan-v1`, …) |
| Data format version | `format:` in the pocket's `readme.md` | `v2` | The format described here |
| SKILL layout version | `format:` in `SKILL.md` frontmatter | `v1` | That document's layout convention |

## 2. Carrier

```mermaid
flowchart TB
  subgraph P["ContextPocket/ — the only source of truth (Markdown)"]
    LOG["log.md<br/>T-block turns"]
    CORE["state.md · requirements.md · decisions.md"]
    PREF["preferences.md · absolute.md · code-map.md"]
    META["index.md · readme.md · config.md · policy.md"]
  end
  subgraph D["Derived layer — deletable, rebuildable"]
    IDX["assets/search-index.json"]
    GRAPH["graph cache node-graph/v5"]
    FRAME["frames / contracts / proof packets"]
  end
  subgraph R[".contextpocket/ — runtime ledgers"]
    LEDGER["merge · frames · review · revocations · leases · checkpoints"]
  end
  P --> D
  D --> R
```

A pocket is **plain UTF-8 Markdown** under the project-local `ContextPocket/`: no database, no binary index.

| File | Role |
|---|---|
| `log.md` | Event log, **append-only** |
| `log-archive.md` | Read-only archive in the same format |
| `state.md` / `requirements.md` / `decisions.md` / `preferences.md` / `absolute.md` / `code-map.md` | Derived views and human constraints |
| `index.md` / `readme.md` / `config.md` | Entry point and configuration |
| `handoff.md` | A regenerable handoff card, **not truth** |
| `knowledge.md` (quan) / `knowledge/K-*.md` (yuan) | Optional knowledge layer; absent by default |
| `policy.md` | Optional declarative rules; only `policy --init` creates it |

Deleting any derived view is recoverable from the Markdown source; tooling **must not** create the knowledge layer automatically.

## 3. T numbering (hard rules)

1. Starts at `T1`, positive integers, **monotonically increasing forever**; no reuse, no gap filling.
2. Blocks are **append-only**: new blocks go to the end of `log.md` and existing block bodies are never edited.
3. Collisions are visible, never silently overwritten: if two writers each compute the same `T<n>` and merge, the file contains two blocks with that name. `verify` reports ERROR; `repair` shifts the colliding block and everything after it by one, **editing only the heading number**, and lists every place that still references the old number for a human to judge. It backs up per file first and only commits if `verify` is no worse afterwards, otherwise it rolls back.
4. Corrections use `## T<n>-fix · <gist> · [correction]`: the number points at the corrected turn and **takes no part in numbering or continuity checks**; the old turn stays as history.

## 4. Lexicon

```text
SESSION line   ^--- SESSION: (\d{4}-\d{2}-\d{2}) ---$
T-block title  ^##\s+T(\d+)\s*·\s*<one-line gist>(?:\s*·\s*<tags>)?\s*$
WHEN line      ^--- WHEN: <payload> ---$        (line right after the title; optional in v2)
fix title      ^##\s+T(\d+)-fix\s*·\s*<gist>(?:\s*·\s*<tags>)?\s*$
Section title  ^### (Author|User|Action|Commits|Decisions & Constraints|Pitfalls|Preferences|Conflicts|Attachments|Uncertain)$
```

Key points:

- The separator is the middle dot `·` (U+00B7), not a colon or pipe.
- Tags use square brackets separated by spaces (`[arch] [storage]`); `<...>` placeholders must never become real nodes.
- `### Author` appears only when `log append --author` was given; tooling must not invent a signature.
- ❓ items under `### Uncertain` mean "waiting for the user", and the next writer must confirm before acting.

### The five WHEN shapes

| Shape | Example |
|---|---|
| Date and time | `2026-12-26 11:30` |
| Time range | `2026-12-26 11:30 → 2026-12-26 12:05` |
| Date range | `2026-12-26 → 2026-12-28` |
| Date only | `2026-12-26 (day)` |
| User's own words | `stated: last Friday evening` |

- `stated:` is kept verbatim and **never converted to a date**; `log amend <T> --when` only refines coarse to fine and never overwrites a recorded time.
- WHEN **carries no timezone**: times are read as the writer's local time, and cross-timezone merges compare text without UTC conversion. This is deliberate v2 semantics; format v3 is only considered if cross-timezone merging becomes a real pain.

## 5. Session reconstruction

A SESSION line is inserted only when the **date changes**, one per day. A block's session is the date of the **nearest preceding** SESSION line. SESSION lines in `log-archive.md` move with the blocks below them, and surviving blocks in `log.md` keep a same-day divider in front. If no preceding SESSION line exists the session is `null` — **never guessed**.

## 6. CP-EVENT and Attachments (still v2)

New blocks may carry a structural line after the heading:

```text
--- CP-EVENT: evt_<32 hex> | parent: evt_<32 hex> | at: 2026-12-26T11:30:00+08:00 ---
```

- `T<n>` controls display order only; `eventId` is the stable identity.
- `CP-EVENT` does not replace the T-block and does not require backfilling old events.
- amend / archive / repair / merge must preserve the original line; repair only renumbers display T ids.
- Old events without an explicit line use a deterministic legacy-derived id, so two independent identical-looking old events are not mistaken for one event.

`### Attachments` may declare project bindings explicitly:

```text
test:tests/cache.test.js
workflow:.github/workflows/ci.yml
symbol:src/cache.js#refreshCache
commit:<sha>
```

`test:` and `workflow:` only **declare an association**; they do not mean the test passed. Only an explicit verification result can produce a strong `verifies` edge.

## 7. policy.md (optional)

One human-readable paragraph plus one machine-readable block:

```text
<!-- contextpocket-policy/v1
{ "schema": "project-policy/v1", "rules": [ { "id": "rule:no-runtime-deps", ... } ] }
-->
```

- The block is JSON data, not code; tooling does not eval, does not `new Function`, and runs no commands.
- Only a fixed operator set is allowed: `file-exists` / `file-absent` / `json-path-absent` / `json-path-equals` / `claim-present` / `claim-absent` / `edge-absent` / `changed-files-none`; anything else evaluates to `unknown`.
- Results are `satisfied` / `violated` / `unknown`; insufficient evidence is `unknown`, not "pass".
- The file is inside the pocket-root Markdown hash range, so editing it invalidates old `.ctxpack.md` receipts — which is intended.

## 8. Links graph and provenance

The graph is derived from Markdown at read time (`lib/links.js`; Lite has no cache, the full package may keep `assets/graph.jsonl` and rebuilds automatically when it is stale or corrupt).

- Nodes: turn / file / decision / requirement / tag / correction / knowledge (K).
- Edges: `modifies` / `mentions` / `references` / `decided-in` / `supersedes` / `last-changed` / `tagged` / `opened-in` / `completed-in` / `implements`; the knowledge layer adds `derived-from` (strong), `covers` (strong), `supersedes` (strong), `contradicts` (weak), `duplicate-of` (weak).
- **Every edge must carry** `source` (source file name), `tId` (source T number) and `evidence` (strong / weak). A weak `mentions` edge only means "mentioned", is not a modification, and cannot be a handoff basis.
- `supersedes` closes the old record's `validTo` at the T where the replacement happened; the old node stays as history, but `activeAt(record, asOf)` excludes it, so `--as-of <T>` can cut out "what was true then".
- Edges filter ghost nodes (references to non-existent T numbers) and output is stably sorted by `(type, from, to)` for reproducibility.

## 9. Knowledge layer (K)

K records are persistent nodes, not derived views. They can be deleted, but tooling never deletes, merges or promotes them automatically.

```text
# Knowledge · K2

## K1 · Concurrent refresh misreads replays
- Topic: auth/token-refresh
- Kind: pitfall
- Status: active
- Confidence: confirmed
- Sources: T3, ADR-1, file:src/auth.js
- Tags: auth, concurrency
- Updated: 2026-11-25

### Summary
...
```

| Field | Values |
|---|---|
| `Kind` | `concept` / `decision` / `how-to` / `pitfall` / `reference` |
| `Status` | `draft` / `active` / `stale` / `superseded` / `archived` |
| `Confidence` | `confirmed` / `inferred` / `disputed` (`disputed` is not a status) |
| Optional | `Supersedes` / `SupersededBy` / `Conflicts` (comma-separated K ids) |
| Sections | `Summary` / `Facts` / `Decisions` / `How-to` / `Pitfalls` / `Open questions` / `Related` / `Conflicts` (empty sections are omitted) |

- **Without Sources a note can only be `draft`**; `active` additionally needs a valid `Updated: YYYY-MM-DD`. Time comes only from explicit `Updated` or a source WHEN — never from file mtime.
- `Sources` point back at T / ADR / R / file / tag / pref; in a workspace they must be pocket-qualified as `pocket:Tn` / `pocket:ADR-n` / `pocket:file:...` and so on.
- Yuan's `knowledge/K-0001.md` uses `# K-0001 · <title>` as its heading; `knowledge/index.md` is only an index table and the notes remain the source of truth.

Cache versions are not the data format: the legacy links cache is `graph/4`, the assertion projection is `node-graph/v5` (segment store `graph-store/v1`), the workspace index is v2 and the workspace graph is `workspace-graph/v6`. All of them are deletable and rebuildable without affecting the `format: v2` verdict.

## 10. Constraints on derived views

```mermaid
flowchart LR
  M["Markdown source of truth"] --> PARSE["parse T-blocks / WHEN / CP-EVENT"]
  PARSE --> IDX["BM25 search index"]
  PARSE --> G["node-graph/v5"]
  PARSE --> F["frames cir/v1 · context-frame/v1"]
  IDX --> OUT["pack / preflight / search / why"]
  G --> OUT
  F --> OUT
  OUT --> RULE["Rule: read-only derivation · deletable · never writes back"]
```

`handoff.md` must keep `# Handoff · T<n> · <date>` (the stale check depends on it) and `> generated-at: T<n>`. When `generated-at` is behind the newest T in `log.md`, the read side must refuse to hand out "ready to start work" sections unless the caller passes `--force`. Every section has a hard cap, and truncation must state how much was omitted and where to look — nothing is silently dropped.

## 11. Compatibility

- New implementations read old data (v1 has no WHEN line; old parsers ignore lines between the title and the first `###`).
- Old implementations may not recognise new fields, but the extra lines are dropped as stray lines and **never break an existing block**.
- A breaking field requires bumping `format` and shipping a `migrate` path.

## 12. Conformance check

```bash
node scripts/verify-format.js                    # run the in-repo golden sample
node scripts/verify-format.js --dir <pocketDir>  # check any pocket
```

The checker uses only Node built-ins and validates the rules in sections 3, 4 and 5; any failure prints FAIL and exits non-zero. Third-party implementations can align against the same golden sample (`tests/fixtures/format-conformance/log.md` and `expected.json`).

## 13. A complete block

```text
--- SESSION: 2026-12-26 ---

## T7 · Make refresh tokens single-use · [auth] [token]
--- WHEN: 2026-12-26 11:30 ---
--- CP-EVENT: evt_3127478c2bbf658e11151ebe2b7a0e36 | at: 2026-12-26T11:30:00+08:00 ---

### Author
- wink

### User
- Add refresh token rotation, old tokens die immediately

### Action
- edit src/token.js — rotate and extend expiry

### Decisions & Constraints
- No Redis; rotation state lives in memory plus the shard journal

### Attachments
test:tests/token.test.js
symbol:src/token.js#refreshToken

### Uncertain
- ❓ Do we need cross-process rotation state
```

> TODO: normalisation examples for multilingual content (RTL, combining characters) under `normalizeText`.
