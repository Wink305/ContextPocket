'use strict';

/**
 * ContextPocket yuan — 帮助文本单源
 *
 * CLI 人类帮助、--json 命令表、MCP 工具描述都从这里取，避免三处各写一份。
 */

const HELP_GROUPS = [
  {
    group: 'Workspace commands',
    commands: [
      ['workspace', 'Manage a workspace of multiple pockets (init/add/remove/list/status/search/index/recall)'],
      ['merge', 'Merge one workspace pocket into another (dry run by default)'],
      ['capture', 'Capture a PR / CI summary from a file or local gh (plan by default)'],
    ],
  },
  {
    group: 'Context commands',
    commands: [
      ['map', 'Scan and inspect the repo map (update/view/verify)'],
      ['context', 'Assemble or explain a budgeted context view (build/explain)'],
      ['recap', 'Read-only recap for a T or date range across pockets'],
      ['audit', 'Workspace audit: health, activity and open items'],
      ['review', 'Review sourced memory across pockets; preview or apply approved ChangeSets'],
    ],
  },
  {
    group: 'Compile commands',
    commands: [
      ['frame', 'Inspect compiled context frames: list / show / verify / audit / certify (4.0 Context Compiler)'],
    ],
  },
  {
    group: 'Continuity commands',
    commands: [
      ['session', 'Checkpoint, resume, verify and inspect task-bound continuity sessions'],
      ['agent', 'Multi-agent collaboration: dispatch / append / merge / conflicts / audit and cap management (4.0 M3)'],
    ],
  },
  {
    group: 'Lifecycle commands',
    commands: [
      ['consolidate', 'Find duplicate records per pocket and across pockets (safe apply)'],
      ['decay', 'Report cold turns and retention candidates (--apply archives them)'],
      ['forget', 'Archive the oldest turns (plan by default; --apply moves them)'],
    ],
  },
  {
    group: 'Pocket commands',
    commands: [
      ['pocket', 'Run Quan commands against one registered workspace pocket'],
    ],
  },
];

const COMMAND_HELP = {
  frame: `
  Usage: context-pocket-yuan frame list [--json]
         context-pocket-yuan frame show <frameId|file> [--json]
         context-pocket-yuan frame verify <frameId|file> [--level 1|2|3] [--json]
         context-pocket-yuan frame audit <frameId> <obligationId> [--json]
         context-pocket-yuan frame certify <frameId|task> [--json]

  Inspect Context Compiler frames (4.0 M1), forwarded to the Quan runtime with
  workspace context. Frames and coverage certificates are derived artifacts.

  Options:
    --level <1|2|3>   Verification level: 1 shape+digest, 2 + snapshot, 3 + certificate
    --task <text>     With certify: compile a task and certify it immediately
    --pocket <name>   Target pocket (required unless the workspace has one)
    --json            Machine-readable result
    --dir <path>      Workspace directory
`,
  session: `
  Usage: context-pocket-yuan session <checkpoint|resume|continuity|verify|epistemic|preflight> [options]

  Run a task-bound continuity session against the selected workspace pocket.
  With one pocket, --pocket may be omitted; otherwise it is required.

  Options:
    --pocket <name>   Target pocket (required unless the workspace has one)
    --goal <text>     Goal for checkpoint
    --task-id <id>    Select a task
    --json            Machine-readable result
    --dir <path>      Workspace directory
`,
  agent: `
  Usage: context-pocket-yuan agent <dispatch|context|append|result|merge|status|conflicts|audit|inbox|council|cap> [options]

  Run a 4.0 M3 multi-agent collaboration action against the selected workspace
  pocket. Forwarded to the Quan runtime; shards, caps and merge ledgers live in
  the pocket's .contextpocket/ and inbox/ layers.

  Options:
    --pocket <name>   Target pocket (required unless the workspace has one)
    --agent <id>      Agent id (ag_<12 hex>)
    --cap-id <id>     Capability token id
    --apply --approve Apply a merge plan with explicit human approval
    --json            Machine-readable result
    --dir <path>      Workspace directory
`,
  pocket: `
  Usage: context-pocket-yuan pocket <name> <Quan command> [options]

  Run any Quan command against one registered pocket without changing the
  workspace-wide command behavior. The selected pocket determines --dir.

  Examples:
    pocket api status --json
    pocket api pack "token refresh" --max-chars 6000
    pocket api log append --gist "..." --user "..." --action "..."

  Use --workspace-dir <path> to locate the workspace from another directory.
  Do not pass --dir; the target pocket is selected by name.
`,
  workspace: `
  Usage: context-pocket-yuan workspace <action> [options]

  Actions:
    init [--name <name>]            Create contextpocket.workspace.json at --dir
    add <name> <path> [--bootstrap] Register a project; optionally initialize its Pocket
                                    (supports Quan bootstrap options: --project-type,
                                     --mode, --language, --gitignore)
    remove <name>                   Unregister a pocket (data untouched)
    list                            List registered pockets and latest T
    status                          Per-pocket latest T / open reqs / ADRs + cache health
                                    (index, repo map, workspace graph, knowledge)
    graph [--deep]                  Read-only 3.8 graph store status per pocket
                                    (missing / fresh / stale / corrupt). --deep also
                                    recomputes leaves and compares each cache root
                                    with a fresh derivation. Nothing is rebuilt here;
                                    use "pocket <name> graph rebuild" to create a cache.
    overlap [--min-similarity <n>] [--limit <n>]
                                    Read-only cross-pocket overlap report over Claims
                                    and ADR Events (MinHash 3-grams, then exact Jaccard).
                                    Retrieval aid only: no edges, no caches, never
                                    evidence and never part of context --expand.
    search <keyword> [--limit <n>]  BM25 search across pockets; builds the local index on demand
    index [--rebuild]               Build/refresh .contextpocket/search-index.json
    recall <pocket:Tn>              Read one turn from a named pocket
    verify [--deep]                 Check manifest, pockets, refs, repo map, reviews
    repair [--apply]                Plan safe fixes; --apply rebuilds the repo map
    knowledge build                 Propose K notes from cross-pocket evidence (no writes)
    knowledge apply [--yes]         Write knowledge/index.md + K-*.md (draft by default)
                                    add --activate to promote validated drafts
    knowledge list|view|verify      Inspect / read / validate the knowledge base
    relations list|ledger|verify    Explicit relation source (knowledge/relations.md) and
                                    derived ledger (.contextpocket/relation-ledger.json).
                                    ledger --apply only refreshes the derived cache.
    relations add --from <ep> --to <ep> --type <type>
              [--basis <b>] [--status <s>] [--evidence <refs>] [--approved-by <who>]
              [--valid-from <date>] [--supersedes <REL-id>] [--pin-policy <p>]
                                    Preview a new relation block by default; add
                                    --apply --approve to write the source file.
    relations confirm <REL-id>      Preview moving a proposed block to confirmed
    relations retract <REL-id>      Preview retiring a block (terminal state)
    relations rebind <REL-id> --from <ep> --to <ep>
                                    Replace a stale relation: writes a new block that
                                    supersedes the old one (old block becomes retracted).
                                    Only relations the ledger marks stale can be rebound.
    query <named-query> [arg]       Workspace retrieval over pockets (workspace-retrieval/v1):
                                    deps-of <node>, evidence-for <node>,
                                    claims-by-file <path>, conflicts, active-at <as-of>.
                                    Runs the same named query inside each pocket, then
                                    fans out only confirmed explicit relations.
                                    tests-for-claim / orphans / path stay single-pocket:
                                    use "pocket <name> graph <query>".
    query options:
      --pockets <a,b>               Only these pockets
      --max-nodes <n>               Per-pocket node budget (default 5000)
      --max-edges <n>               Per-pocket edge budget (default 20000)
      --max-depth <n>               Per-pocket traversal depth (default 3)
      --limit <n>                   Per-pocket result limit (default 100)
      --as-of <date|epoch>          active-at point in time

  Relation options:
    --from <pocket:kind:id>   Endpoint, e.g. api:event:T1 or api:file:src/a.js
    --to <pocket:kind:id>     Endpoint (same forms)
    --type <type>             documents / tests / configures / generated-from /
                              depends-on / affects / owns
    --basis <b>               explicit (default) / structural / lexical / semantic
    --status <s>              proposed / confirmed / stale / retracted
    --evidence <refs>         Comma-separated pocket:file#block anchors
    --approved-by <who>       Approver recorded on the block
    --valid-from <date>       Validity start (YYYY-MM-DD)
    --supersedes <REL-id>     Retire an existing block in the same write
    --pin-policy <p>          Optional check: existence / declaration / snapshot / content
                              (derived from --type; a conflicting value is rejected)
    --apply --approve         Both are required to write knowledge/relations.md

  Search options:
    --pocket <a,b>   Only these pocket names
    --type <types>   Comma-separated types: T, FIX, ADR, R, pref, absolute, K
    --no-index       Force a live scan (skip the local index)
    --rebuild-index  Rebuild the index before searching
    --edition-mode   focus / audit / migrate search-limit presets

  Options:
    --dir <path>    Workspace root (default: cwd; searches upward for the manifest)
    --json          One JSON line on stdout
`,
  map: `
  Usage: context-pocket-yuan map <action> [options]

  Actions:
    update          Scan JS/JSX/TS/TSX/Python and write .contextpocket/repo-map.json
                    (unchanged files reuse their cached symbols by size + mtime)
    view            Print the current map (builds it if the cache is missing)
    verify          Compare the cache with the tree (size + mtime only); drift exits 1

  Options:
    --limit <n>     Rows shown by view (default 20; 0 = all)
    --dir <path>    Workspace root
    --json          One JSON line on stdout
`,
  context: `
  Usage: context-pocket-yuan context build|explain [options]

  build assembles:
    0 · Start here   red lines / must-confirm / next steps (never trimmed)
    1 · Facts       state / open requirements / ADRs / recent turns
    2 · Related     workspace search + repo map (+ graph with --expand)

  explain reports per-section token estimates and what would be trimmed at
  the requested budget plus 2k / 6k / 12k, without dumping the full context.

  Options:
    --schema           Print the workspace graph schema and vocabulary, then
                       exit. Read-only: it never builds or writes the cache.
                       Reports collected=false while the v3 collection is off.
    --max-tokens <n>   Approximate budget (default: workspace manifest)
    --query <text>     Include workspace search hits
    --no-repo-map      Skip the repo map section
    --no-knowledge     Skip active K notes in Related (default: include if knowledge/ exists)
    --expand <1|2>     Add cross-pocket graph neighbors (default 0: off).
                       Builds .contextpocket/workspace-graph.json on first use
                       and rebuilds only pockets whose files changed.
    --as-of <date>     Only include nodes known at this date; accepts
                       YYYY-MM-DD or pocket:Tn (resolved via its WHEN line).
                       Requires --expand.
    --graph-edges <l>  Derived cross-pocket edges to traverse, comma-separated:
                       duplicate, shared-file, tag, near, or all.
                       Requires --expand and is opt-in (default: none).
    --graph-near-days <n>
                       Temporal-near window in days (default 7; only with near).
    --edition-mode <m> focus / audit / migrate presets (explicit flags win)
    --dir <path>       Workspace root
    --json             One JSON line on stdout
`,
  recap: `
  Usage: context-pocket-yuan recap [options]

  Read-only period recap across pockets. Current state / open requirements /
  ADRs stay; turns are filtered by T range or date window.

  Options:
    --since <Tn>        First T id (number)
    --until <Tn>        Last T id (number)
    --from <date>       First date (YYYY-MM-DD)
    --to <date>         Last date (YYYY-MM-DD)
    --pockets <a,b>     Only these pocket names
    --max-tokens <n>    Approximate budget (default 4000)
    --edition-mode <m>  focus / audit / migrate budget presets (explicit max-tokens wins)
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  forget: `
  Usage: context-pocket-yuan forget (--before <Tn> | --before-date <date> | --keep-last <n>) [options]

  Move the oldest turns from log.md to log-archive.md. Archived turns stay
  searchable (recall / search / recap read both files). The cut is always a
  prefix: forgetting never removes a turn from the middle of log.md.

  Selectors (exactly one):
    --before <Tn>          Archive turns with id < n
    --before-date <date>   Archive turns dated before YYYY-MM-DD
                           (a turn without a WHEN date stops the cut)
    --keep-last <n>        Keep only the newest n turns

  Options:
    --apply             Write the archive (default: print the plan only)
    --pockets <a,b>     Only these pocket names
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  consolidate: `
  Usage: context-pocket-yuan consolidate [--apply] [options]

  Report duplicate records per pocket, plus workspace-level duplicates that
  span two or more pockets:
    ADR           same title (conflicting decisions are flagged)
    requirements  same text
    preferences   same key, same value = duplicate; different value = conflict

  apply only removes exact duplicate preference lines **inside one pocket** and
  refreshes the index.md count. Cross-pocket findings and ADRs / requirements
  are always reported for manual merging — never removed automatically.

  Options:
    --apply             Remove exact duplicate preference lines
    --pockets <a,b>     Only these pocket names
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  merge: `
  Usage: context-pocket-yuan merge <source> --into <target> [--apply] [options]

  Merge one workspace pocket into another. Source turns are renumbered,
  duplicate turns / ADRs / requirements are skipped, and anything that needs
  a human decision goes to merge-<date>.md. The default is a dry run.

  Options:
    --apply             Write the merge (default: dry run)
    --include-archive   Also merge the source log-archive.md
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  audit: `
  Usage: context-pocket-yuan audit [options]

  Read-only workspace audit:
    Health    verify --deep, repo map drift, index / graph freshness,
              pending reviews
    Activity  turns / new ADRs / closed requirements in the selected range
    Open      open requirements, ❓ items, conflicts, pending merge reviews

  Nothing is written: the index, repo map and graph cache are only inspected.

  Options:
    --since <Tn>        First T id
    --until <Tn>        Last T id
    --from <date>       First date (YYYY-MM-DD)
    --to <date>         Last date (YYYY-MM-DD)
    --pockets <a,b>     Only these pocket names
    --drift             3.10 read-only lifecycle drift per pocket (memory-lifecycle/v1):
                        time-expired / explicitly-superseded / source-changed /
                        source-missing / relation-stale / conflict-unresolved
    --conflicts         3.10 per-pocket belief conflicts (belief/v1): claims whose
                        support is contradicted by refutation; each pocket is
                        derived independently (domain-isolated), cross-pocket
                        edges are only counted, never propagated
    --as-of <time>      With --drift: cutoff time
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  review: `
  Usage: context-pocket-yuan review [options]

  Review source-backed claim corrections, supersession, uncertainty, evidence
  health and Git-diff-linked memory across the selected workspace pockets.
  Pass --check to enable the deterministic quality gate. Advisories never fail
  the gate; broken source integrity does.

  ChangeSets are preview-only by default. MCP review returns a prepared,
  source-hash-bound ChangeSet; send it back with apply=true and approvedIds
  after approval. Applied writes are verified, rolled back on new errors, and
  recorded in each pocket's hash-chained review-ledger.jsonl.

  Options:
    --pocket <name>       Target one pocket (required for a ChangeSet)
    --pockets <a,b>       Select pockets (default: all)
    --check               Apply the deterministic memory-quality gate
    --diff-base <ref>     Scope advisory findings to <ref>...HEAD
    --changeset <file>    Load a prepared ChangeSet JSON file
    --apply               Apply only ids named by --approve
    --approve <id,id>     Explicit per-change approvals
    --dir <path>          Workspace root
    --json                One JSON line on stdout
`,
  decay: `
  Usage: context-pocket-yuan decay [options]

  Retention report. A turn is cold when it has a WHEN date older than
  --max-age-days and is outside the newest --keep-last turns. Only the
  oldest continuous prefix is reported, so the suggested forget command can
  be applied verbatim. Open requirements / ❓ / ADRs are also flagged when
  the turn they point at is cold. Turns without a WHEN date are reported as
  undated and never aged by file mtime.

  Default is report-only; --apply archives exactly the reported prefix
  candidates to log-archive.md (same prefix semantics as forget).

  Options:
    --apply             Archive the reported prefix candidates (default: report only)
    --max-age-days <n>  Cold threshold in days (default 180)
    --keep-last <n>     Always keep the newest n turns (default 50)
    --min-turns <n>     Do not recommend forget below this many turns (default 10)
    --pockets <a,b>     Only these pocket names
    --today <date>      Override today (YYYY-MM-DD; tests / backfill)
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
  capture: `
  Usage: context-pocket-yuan capture (<file> | --pr <number|url> | --run <id>)
         --pocket <name> [--apply] [options]

  Turn a PR / CI summary into a standard T-block. Three sources, all local:
    <file>          a saved summary file
    --pr <ref>      gh pr view --json title,body,url,number,state
    --run <id>      gh run view --json … plus gh run view --log-failed

  Only the title, list bullets (max 5) and the first link are captured — the
  body / log is not copied wholesale. The captured text is scanned for
  credentials; error-level secrets refuse the write. Default is a plan;
  --apply writes.

  Options:
    --pr <ref>          PR number or URL (uses the local gh CLI)
    --run <id>          GitHub Actions run id (uses the local gh CLI)
    --repo <owner/name> Repository for gh (default: current repo)
    --pocket <name>     Target pocket (required unless the workspace has one)
    --kind <pr|ci>      Summary kind (default: pr from file/pr, ci from run)
    --gist <text>       Override the extracted title
    --tags <a,b>        Extra tags (kind is always added)
    --url <url>         Override the extracted link
    --when <text>       Forwarded to the T-block WHEN line
    --apply             Write the T-block (default: plan only)
    --dir <path>        Workspace root
    --json              One JSON line on stdout
`,
};

const HELP_OPTIONS = [
  ['--dir <path>', 'Workspace root (default: cwd; searches upward for contextpocket.workspace.json)'],
  ['--workspace-dir <path>', 'Workspace root for pocket commands when called outside the workspace'],
  ['--edition-mode <mode>', 'focus (least context) / audit (full evidence) / migrate (full export) presets'],
  ['--json', 'Machine-readable output: one JSON line on stdout'],
];

function commandHelp(key) {
  return COMMAND_HELP[key] || '';
}

const TOOL_DESCRIPTIONS = {
  context_pocket_workspace: 'Manage a ContextPocket workspace of multiple pockets: init/add/remove/list/status/graph/overlap/search/recall/index/verify/repair/knowledge/relations/query. For action=add, bootstrap=true initializes a new pocket first; projectType, mode, language and gitignore pass bootstrap options. status includes cache health (index present/fresh, repo map files/symbols, workspace graph nodes/cross-pocket edges, knowledge notes) without running verify first. action=graph reports the 3.8 store status per pocket (missing/fresh/stale/corrupt) read-only; deep=true also recomputes leaves and compares each cache root with a fresh derivation, and never rebuilds. action=overlap reports cross-pocket assertion overlap (Claims + ADR Events) read-only: MinHash 3-grams propose candidates, exact Jaccard rechecks them; minSimilarity (default 0.85) and limit (default 20) tune it. It is a retrieval aid, never evidence and never part of context expansions; no edges or caches are written. search uses a local BM25 index across pockets (set noIndex=true to force a live scan) and can filter by pockets/types (including K); action=index builds or rebuilds .contextpocket/search-index.json. verify --deep checks cross-pocket refs, repo map drift and pending merge reviews; repair only applies safe fixes. knowledgeAction=build proposes K notes from cross-pocket evidence without writing; apply with apply=true writes knowledge/index.md + K-*.md (draft by default, activate=true promotes validated drafts); list/view/verify inspect the base. Cross-pocket references use qualified ids like api:T12. action=relations manages the explicit relation source knowledge/relations.md (relation-source/v1 fixed blocks) and the derived ledger .contextpocket/relation-ledger.json: relationsAction=list/ledger/verify inspect it; add/confirm/retract/rebind only preview unless apply=true and approve=true are both passed (apply without approve is rejected). Endpoints are pocket:kind:id (event:T1, event:adr:ADR-1, file:src/a.js, or claim/evidence ids); evidence anchors are pocket:file#block; pinPolicy is derived from relationType and a conflicting value is rejected; weak bases (lexical/semantic) cannot be confirmed; stale relations are never auto-rebound or auto-confirmed (rebind writes a superseding block and retracts the old one). action=query runs workspace-retrieval/v1 named queries (query=deps-of/evidence-for/claims-by-file/conflicts/active-at) with node/path/asOf arguments: each pocket runs the same Quan named query with per-pocket budgets (maxNodes/maxEdges/maxDepth/limit) and results keep the Quan payload plus pocket/trustDomain/workspaceNodeKey; only confirmed explicit relations fan out across pockets, weak or inactive ones are only listed; ambiguous unqualified nodes fail with candidates. tests-for-claim, orphans and path remain single-pocket Quan queries.',
  context_pocket_map: 'Scan JS/JSX/TS/TSX/Python for files and top-level symbols; cache at .contextpocket/repo-map.json. update reuses symbols for files whose size + mtime are unchanged, view prints, verify compares metadata only (size + mtime) and reports drift.',
  context_pocket_context: 'Assemble or explain a token-budgeted context view from the workspace: red lines and must-confirm first, then facts, then search/repo-map related material. Every fact and related item names its pocket (pocket:Tn / [pocket]) so the source is traceable. expand=1|2 adds cross-pocket graph neighbors from explicit pocket:Tn references (builds/refreshes .contextpocket/workspace-graph.json incrementally); asOf (YYYY-MM-DD or pocket:Tn) filters nodes to those known at that date and requires expand. graphEdges opts into derived cross-pocket edges (duplicate, shared-file, tag, near, or all; requires expand); graphNearDays sets the temporal-near window (default 7). action=explain returns per-section token estimates and budget trims without the full context. action=schema prints the workspace graph schema and vocabulary without building or writing the cache; it reports collected=false while the node-graph/v4 collection stays off. Trimmed sections are always reported.',
  context_pocket_recap: 'Read-only recap across pockets for a T range or date window. Current state, open requirements and ADRs stay; turns are filtered and the oldest are dropped first when the budget is tight.',
  context_pocket_forget: 'Plan how to archive the oldest turns of each pocket into log-archive.md (--before Tn, --before-date, or --keep-last). Archived turns stay searchable; apply=true writes, the default only reports the plan. The cut is always a prefix of log.md.',
  context_pocket_consolidate: 'Find duplicate records per pocket and across pockets: ADRs by title (conflicting decisions flagged), requirements by text, preferences by key. Cross-pocket groups are reported when the same record appears in two or more pockets. apply=true removes only exact duplicate preference lines inside one pocket and refreshes the index count; ADRs, requirements and cross-pocket findings are always reported for manual merging.',
  context_pocket_merge: 'Merge one workspace pocket into another by name. Source turns are renumbered, duplicates are skipped, and conflicts go to merge-<date>.md. dry-run by default; apply=true writes.',
  context_pocket_audit: 'Read-only workspace audit: verify --deep health, repo map drift, index and workspace graph freshness, pending merge reviews, activity in a T/date range, and current open items (requirements, ❓ items, conflicts, reviews). The graph cache is only inspected, never rebuilt.',
  context_pocket_review: 'Review source-backed memory across selected pockets. check=true applies deterministic blocking checks; diffBase scopes advisory findings to Git paths changed since diffBase...HEAD. Pass changeSet to prepare and preview exact source replacements; send its returned hash-bound object back with apply=true and approvedIds to write. Each change must cite an existing T/ADR/R/K source. Approved writes are verified, rolled back on new errors, and recorded in a hash-chained review-ledger.jsonl. Markdown remains the source of truth.',
  context_pocket_decay: 'Retention report: cold turns outside the newest N (by maxAgeDays), a prefix-safe forget suggestion, and cold open requirements / ❓ items / ADRs. Turns without WHEN dates are reported as undated, never aged by file mtime. apply=true archives exactly the reported prefix candidates (same prefix semantics as forget); the default only reports.',
  context_pocket_capture: 'Capture a PR / CI summary as a standard T-block in one workspace pocket. Sources: a local summary file, a GitHub PR via local gh pr view (pr), or a GitHub Actions run via gh run view plus failed logs (run). Only the title, up to 5 bullets and the first link are captured; credentials in the captured text refuse the write. dry-run by default; apply=true writes.',
  context_pocket_frame: 'Inspect Context Compiler frames (4.0 M1) for one workspace pocket: pass the frame subcommand in positionals (list / show / verify / audit / certify) with its arguments, and CLI flags in options. Target the pocket with pocket (required unless the workspace has one). Frames and coverage certificates are derived artifacts, never truth.',
  context_pocket_session: 'Run a 4.0 M2 task session action: checkpoint, resume, continuity, verify, epistemic or preflight. Task state is a deterministic projection of CP-TASK events; capsules and frames are derived artifacts. Calls are read-only by default; set record=true to explicitly append a lifecycle event or persist continuity artifacts. Resume recompiles with the selected profile and refuses stale snapshots or lost pinned obligations. Preflight blocks stale sessions, unaccepted gaps and unanswered control questions.',
  context_pocket_agent: 'Run a 4.0 M3 multi-agent collaboration action for one workspace pocket: dispatch, context, append, result, merge, status, conflicts, audit, inbox, council, or cap (issue/revoke/list). Sub-agents write only their own shard inbox/agents/<writerId>.md; merge is a pure function of the base snapshot and event set with explicit Conflict nodes and a hash-chained merge ledger. merge requires apply=true and approve=true and a human approver; assumeConcurrent never writes truth. In 4.0-yuan-wb: inbox reads pocket messages (msg:to:<agentId> targets) with consistency committed/own-writes/causal/bounded-stale and k; council records a validated council-minutes/v1 proposal (proposalOnly:true); messages and meetings are not truth, snapshots or graph, and dispatch with subagentEdition != yuan fails with SUBAGENT_EDITION_MISMATCH.',
};

const SERVER_INSTRUCTIONS = 'ContextPocket Yuan workspace memory. Use context_pocket_workspace with action=status to inspect registered pockets; action=add with bootstrap=true can initialize and register a new pocket. For any Quan operation on one pocket, call the matching context_pocket_pocket_* tool and provide its pocket name; this includes recording, search, pack/preflight, graph analysis, project rules, scenario analysis, memory diagnostics, migration, import, hooks and the other Quan commands. Do not use a workspace-wide tool when the operation should target only one pocket. Use context_pocket_context to assemble cross-pocket context, context_pocket_recap for a read-only period summary, context_pocket_audit for workspace health/activity/open items, context_pocket_review for cross-pocket review and approved ChangeSets, context_pocket_capture for PR / CI summaries, context_pocket_forget or context_pocket_decay for retention, context_pocket_consolidate for duplicates, and context_pocket_merge to merge pockets. Cross-pocket ids are pocket:Tn. Use context_pocket_workspace action=relations (preview first; write only with apply=true and approve=true) for explicit relations and action=query for workspace retrieval with explicit fan-out.';

module.exports = {
  HELP_GROUPS,
  COMMAND_HELP,
  HELP_OPTIONS,
  commandHelp,
  TOOL_DESCRIPTIONS,
  SERVER_INSTRUCTIONS,
};
