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

## Retrieval regression evaluation

```bash
npm run evaluate-memory
```

The deterministic golden set checks required evidence, forbidden evidence,
correction visibility, citations, budget compliance and audit consistency. It
has no model/network dependency and runs in CI. It is a regression gate, not a
claim that every project's memory is complete; extend the task/evidence cases
when a real retrieval miss is found.
