'use strict';

/**
 * ContextPocket — 帮助文本单源
 *
 * 帮助文本承诺的行为是契约：说好了 `state update` 零参能用，入口就不能拒收
 * （1.2.2 的 P3 缺陷就是"帮助说能、守卫说不能"）。此前同一段说明在
 * CLI 各命令的 --help 与 MCP 工具描述里各存一份，改一处漏一处不会报错，
 * 只会让某个入口开始说谎。
 *
 * 现在文本只在这里定义一次：
 *   - COMMAND_HELP          —— CLI `context-pocket-quan <command> --help` 的全部输出
 *   - HELP_GROUPS/OPTIONS   —— `context-pocket-quan help` 主帮助页（人类与 --json 同源渲染）
 *   - TOOL_DESCRIPTIONS     —— MCP tools/list 的工具级描述
 *   - SERVER_INSTRUCTIONS   —— MCP initialize 回包的 instructions
 * 入口只做渲染（颜色、排版），不许再内联文本。tests/help.js 钉着
 * "各入口输出 === 本文件内容"，任何一处私自改写都会红。
 */

// ============================================================
// 主帮助页（context-pocket-quan help）
// ============================================================

const HELP_GROUPS = [
  {
    group: 'Setup commands',
    commands: [
      ['bootstrap', 'Initialize ContextPocket/ in your project'],
      ['install-hook', 'Install git pre-commit hook (sync + verify)'],
      ['uninstall-hook', 'Uninstall git pre-commit hook'],
    ],
  },
  {
    group: 'Inspection commands',
    commands: [
      ['verify', 'Run health check on ContextPocket/ (--drift for tree-scanning drift checks)'],
      ['review', 'Review sourced corrections, conflicts, uncertain claims and possible staleness (read-only)'],
      ['sync', 'Git safety net: detect/auto-record unlogged changes'],
      ['status', 'Show current status summary'],
      ['recall <T-id>', 'Show one T-block in full; without a T-id, --since/--until/--from/--to list a window of turns'],
      ['diff <Ta> <Tb>', 'Compare two T-blocks (reqs/ADRs/files)'],
      ['search <kw>', 'Search turns + ADRs + reqs + prefs + knowledge (--type, --expand for graph context)'],
      ['pack <task>', 'Compile bounded task context with source citations (read-only; --contract adds a verified work contract)'],
      ['preflight', 'Pre-work gate: working tree + memory quality + context contract from one snapshot (optional task argument)'],
      ['contract verify <file>', 'Verify the embedded receipt of a .ctxpack.md against the current snapshot'],
      ['why <file>', 'Reverse lookup; --expand follows related graph nodes'],
      ['graph', 'Node Graph v3: show / path / impact analysis / timeline / diff / lint / stats / merkle / relations; rebuild and verify cover both the legacy JSONL and the 3.8 store cache'],
      ['policy', 'Evaluate declarative project rules from policy.md (satisfied / violated / unknown); --init writes a starter file'],
      ['scenario', 'Compare work-contract results for isolated scenario branches; never writes memory or Git'],
      ['memory-diagnostics', 'Find stale sources, orphan references, duplicates and conflicts; --propose creates a reviewable ChangeSet'],
      ['intent', 'Manage local intent ledger entries: open, list, close (claim/file overlap and TTL)'],
      ['check-conflicts', 'Scan for conflicts across 6 dimensions'],
    ],
  },
  {
    group: 'Compile commands',
    commands: [
      ['frame', 'Inspect compiled context frames: list / show / verify / audit / certify (4.0 Context Compiler)'],
      ['session', 'Checkpoint, resume and verify task continuity (4.0 M2; writes require --record)'],
      ['agent', 'Multi-agent collaboration: dispatch / context / append / result / merge / status / conflicts / audit / inbox / council, plus cap issue / revoke / list (4.0 M3 + WB2/WB3)'],
      ['proof', 'Export, verify, quarantine-import and promote exchange proof packets (4.0 M5; proof-packet/v1 experimental)'],
    ],
  },
  {
    group: 'Write commands',
    commands: [
      ['log append', 'Append a new T-block to log.md'],
      ['log amend <Tn>', 'Fill in MISSING sections of an existing T-block'],
      ['absolute add', 'Append a 🔒 red-line entry to absolute.md'],
      ['req add', 'Add a new requirement'],
      ['decision add', 'Add a new ADR entry'],
      ['state update', 'Update state.md (summary/next-step/pitfall)'],
      ['preferences update', 'Update preferences.md (key/value)'],
      ['code-map update', 'Rescan project, diff A/M/R/D changes, suggest descriptions; update code-map.md'],
      ['handoff', 'Generate handoff.md'],
    ],
  },
  {
    group: 'Long-term memory commands',
    commands: [
      ['index', 'Build/refresh the search index (--rebuild to force)'],
      ['distill', 'Distill old turns into a digest report; --knowledge/--apply promotes K notes; --candidates/--propose/--rollback review file relations (--dry-run, --recent-keep)'],
      ['import', 'Import past agent sessions as T-blocks (claude-code/codex), or project WorkBuddy memory via --from workbuddy'],
      ['merge', 'Merge another pocket: turns + ADRs + requirements + red lines + prefs (--from)'],
      ['hub', 'Cross-project registry + read-only search + global prefs (~/.contextpocket)'],
    ],
  },
  {
    group: 'Maintenance commands',
    commands: [
      ['archive', 'Archive old T-blocks to log-archive.md'],
      ['repair', 'Renumber duplicate T-ids (multi-agent merge) and list stale references'],
      ['migrate', 'Migrate data format to new version'],
    ],
  },
];

/** 名称列宽（含尾随空格），人类帮助与测试用同一个常量对齐 */
const HELP_COL = 20;

const HELP_OPTIONS = [
  ['--dir <path>', 'Specify project directory (default: cwd)'],
  ['--json', 'Machine-readable output: one JSON line on stdout, no colors, same exit codes (1 on verify errors / critical conflicts)'],
  ['--edition-mode <solo|agent>', 'quan mode: solo = human-driven (default); agent = no interactive prompts and no ANSI colors'],
  ['--version', 'Print the installed version and exit (aliases: -v, "context-pocket-quan version"); works without a ContextPocket/ directory'],
];

// ============================================================
// 各命令 --help（键 = 命令名；argv = 触发它要敲的参数，测试按它跑子进程）
// ============================================================

const COMMAND_HELP = {
  "bootstrap": { argv: ["bootstrap"], text: `
  Usage: context-pocket-quan bootstrap [options]

  Initialize ContextPocket/ directory with template files.
  Nothing is overwritten: if ContextPocket/ already exists this is a no-op
  (exit 0) — read index.md + state.md and keep recording.

  Options:
    --project-type <type>  Project type: frontend/backend/fullstack/data/mobile
                           (auto-detected if not specified)
    --mode <full|lite>     full = all 10 core files; lite = 5 core files (default: full)
    --language <zh|en>     Default language for tags and prompts (default: zh)
    --gitignore <bool>     true = ignore ContextPocket/ in .gitignore (default);
                           false = commit ContextPocket/ (sync across machines via git)
    --no-hub               Do not register this project during this bootstrap call.
                           By default every bootstrap registers the pocket there; use this for
                           throwaway directories, script runs and CI. Later writes may still
                           register or update the project's hub entry. Run the same command
                           without it to register now.
    --dir <path>           Project directory (default: cwd)
` },
  "verify": { argv: ["verify"], text: `
  Usage: context-pocket-quan verify [options]

  Run health check on ContextPocket/. 15 checks by default: file existence, T/R/ADR id
  continuity, T-block section format, reference integrity, index consistency, code-map drift,
  handoff staleness, header T agreement, implausible ids, log size vs archive_at, the
  credential/PII scan, format-version lag, and attachment existence — a "### Attachments"
  line naming a file that is not on disk is an ERROR. Placeholders (<...>), URLs, absolute
  paths, paths that leave the pocket (../) and entries already written as
  "[missing: T<n> <file>]" are skipped, so the check reports only what the record claims and
  the disk does not have.

  The credential scan decides severity by what a leak costs: vendor-shaped keys
  (sk-ant-…, AKIA…, ghp_…, private-key blocks, JWT) are ERRORS — they block pre-commit and
  make archive/migrate refuse. Personal data (ID numbers, card numbers, phone numbers,
  password: xxxx) is a WARNING and never blocks a commit. Findings print a masked prefix
  only. Set "- secret_scan: false" in config.md to switch the check off.

  Options:
    --quiet             Only show errors and warnings
    --drift             Enable the two tree-scanning checks (slower than default):
                        1) cognition drift — paths mentioned in recent T-blocks vs working tree
                        2) code newer than log — files whose mtime is later than the last record,
                           which catches unlogged edits in projects that aren't a git repo
                        (1) is inspired by AOCI-CODE's cognition refresh.
                        Both are WARNING-only, so pre-commit never blocks on them.
    --drift-last-n <N>  How many recent T-blocks to compare (default: 5)
    --dir <path>        Project directory
` },
  "review": { argv: ["review"], text: `
  Usage: context-pocket-quan review [--limit <N>] [--check] [--diff-base <ref>] [--json]

  Review source-backed memory signals: explicit corrections and superseded
  decisions, declared uncertainty or disputes, missing structured knowledge
  sources, and later edits to files mentioned by older turns. Later file edits
  are suggestions to review, never proof that a memory is stale.

  This command is read-only. It does not rewrite Markdown or refresh derived
  caches. Markdown remains the source of truth; the claim/evidence model is
  rebuilt deterministically from the Pocket each run.

  Options:
    --limit <N>   Maximum findings to print (default: 50, maximum: 200)
    --check       Apply the deterministic memory-quality gate; exit 1 on broken
                  evidence references, malformed claims, or invalid knowledge
    --diff-base   With --check, scope advisory findings to files changed since
                  this Git ref; blocking source-integrity checks remain global
    --json        Emit one machine-readable JSON line
    --dir <path>  Project directory
` },
  "sync": { argv: ["sync"], text: `
  Usage: context-pocket-quan sync [options]

  Git safety net: detect staged file changes that were NOT recorded in recent
  T-blocks (the "agent forgot to log" case), and optionally auto-record them.

  By default this is report-only (no writes). The pre-commit hook runs
  "context-pocket-quan sync --auto" before "verify" so missed turns get filled.

  Coverage is judged on evidence strength: a staged file counts as recorded only
  if its path appears in a recent T-block's Action section. A file that shows up
  elsewhere (Uncertain / Attachments / Conflicts / Pitfalls) still counts as
  unrecorded, but the report names the turn and section that mentioned it, since
  the right fix there is "log amend T<n> --action" rather than a new [auto] block.

  Options:
    --auto             Auto-record unlogged staged files as a [auto] T-block
    --dry-run          Show the plan without writing anything
    --last-n <N>       Look back over the last N T-blocks when checking coverage (default: 5)
    --quiet            One-line summary (used by the pre-commit hook)
    --dir <path>       Project directory
` },
  "status": { argv: ["status"], text: `
  Usage: context-pocket-quan status [options]

  Show current status summary: latest T, requirement counts, decisions, next steps.

  Options:
    --dir <path>   Project directory
` },
  "recall": { argv: ["recall"], text: `
  Usage: context-pocket-quan recall <T-id> [options]
         context-pocket-quan recall --since <T> [--until <T>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [options]

  Show full details of one T-block, or list the turns inside a time window.
  The two forms are mutually exclusive — a T-id and a window cannot be combined.
  Window mode needs at least one window flag and lists T-blocks in T-id order
  (oldest first); archived turns are included and marked "(archived)".
  Correction blocks are not listed separately: read them via recall <T-id>.

  With --with-context, a single-turn recall appends a read-only "Inbound
  context" block: turns that referenced this one, later changes to the same
  files, related ADRs, and the files it touched. The graph is derived from
  log.md / decisions.md / code-map.md on every call — nothing is written.
  It cannot be combined with window mode.

  Window semantics are exactly the same as search: --since/--until filter by
  T-id, --from/--to by the turn's WHEN date. A date window excludes turns
  with no WHEN line (v1 pockets); a T-id window still includes them. Both are
  closed intervals; an unusable date counts as "not given".

  Options:
    --t-id <n>     T-id as an option instead of positional (MCP name: tId).
                   --t <n> and --id <n> are accepted aliases.
    --since <T>    Window: only T-ids >= <T>           (MCP: sinceT)
    --until <T>    Window: only T-ids <= <T>           (MCP: untilT)
    --from <date>  Window: only turns on/after YYYY-MM-DD  (MCP: fromDate)
    --to <date>    Window: only turns on/before YYYY-MM-DD (MCP: toDate)
    --limit <N>    Window: turns per page (default 50; 0 = all)
    --offset <N>   Window: turns to skip before the page
    --with-context Append read-only inbound context (single-turn mode only)
                   (MCP: withContext; derived, writes nothing)
    --rank         With --with-context: order each inbound bucket by graph
                   relevance (personalized PageRank from this turn) instead of
                   the default type order; requires --with-context
    --dir <path>   Project directory
` },
  "diff": { argv: ["diff"], text: `
  Usage: context-pocket-quan diff <T-a> <T-b>

  Compare two T-blocks. Shows changes in requirements, decisions (ADRs), and files.

  Options:
    --t-a <n>      First T-block (MCP name: tA) — instead of the positional pair
    --t-b <n>      Second T-block (MCP name: tB)
    --dir <path>   Project directory
` },
  "search": { argv: ["search"], text: `
  Usage: context-pocket-quan search <keyword> [--limit <N>] [--offset <N>] [--since <T>] [--until <T>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--type <list>] [--expand <N>] [--as-of <T>]

  Search T-blocks (gist + tags + every section, live log and archive), ADRs,
  requirements, preference lines and knowledge (K) notes by keyword. It uses
  the search index, and rebuilds it on the spot when the cache is missing,
  corrupt, stale, or written by an older index format; only when even that fails
  (read-only disk, the path is taken by something else) does it fall back to a
  full scan. Every path returns the same matches in the same order, so paging
  works either way.

  Results are capped at 50 per page; the summary always reports the true total.

  Time window (optional, applied before paging so the total is honest):
    --since <T>     Only turns with T-id >= this number
    --until <T>     Only turns with T-id <= this number
    --from <date>   Only turns with WHEN on or after this day (YYYY-MM-DD)
    --to   <date>   Only turns with WHEN on or before this day (YYYY-MM-DD)
  T/FIX 文档带 --since/--until 过滤；日期窗口按块的 WHEN 结构行筛。
  ADR / R / pref 只在 T 号窗口下保留，日期窗口下无时间字段的直接排除。

  Options:
    --limit <N>    Matches per page (default 50, 0 = all)
    --offset <N>   Skip the first N matches (next page)
    --type <list>  Comma-separated types: T, FIX, ADR, R, pref, K
    --expand <N>   Append related graph nodes within 1–3 hops
    --as-of <T>    Filter graph context to facts valid at this T-id; requires --expand
    --rank [bm25]  bm25 = order the matches by BM25 (default stays field-weight
                   order). Bare --rank / --rank graph = with --expand, order graph
                   context by relevance (personalized PageRank) instead of hops.
    --no-index     Skip the cached index and scan the markdown
                   (Here it means "don't trust the cache for this query". On
                    "log append" / "log amend" the same flag means "don't
                    refresh the cache after this write" — markdown stays the
                    source of truth either way, so search results don't change.)
    --dir <path>   Project directory
` },
  "pack": { argv: ["pack", "token refresh"], text: `
  Usage: context-pocket-quan pack <task> [--limit <N>] [--max-chars <N>] [--max-tokens <N>] [--expand <N>] [--trust] [--audit] [--semantic] [--no-index] [--no-diff]
         context-pocket-quan pack <task> --contract [--out <file.ctxpack.md>] [--hard-budget-ratio <0-1>] [--json]
         context-pocket-quan pack <task> --capsule [--out <capsule.json>] [--json]

  Compile a read-only context pack from the most relevant memory evidence.
  Results use deterministic BM25 ranking and include a source citation for every
  item. Opt-in --semantic fuses BM25 with a configured local embedding provider.
  Git working-tree changes can pull in historical evidence about changed
  files. The Unicode code-point budget is exact; --max-tokens is an explicitly
  provider-neutral estimate, not an exact model tokenizer. Memory source files
  are never written; derived search / graph caches may be refreshed.

  --contract switches to the 3.6 work contract instead: one snapshot (Git +
  Markdown hashes + one Memory IR), hard constraints in a reserved budget lane,
  open questions, background in the remainder, and a GO / ASK / STOP verdict
  with stable reason codes. Contract mode never refreshes the index or graph
  cache, and --no-diff does not apply to it (drift detection needs the tree).

  --capsule switches to the 3.9 context capsule (context-capsule/v1): seven
  sourced blocks, every item carrying a source-anchor/v1 anchor, a dual
  byte + estimated-token budget under one cost model, and omissions listed
  item by item. Hard constraints are never trimmed. A pocket with no red line
  is refused with MISSING_HARD_CONSTRAINT instead of returning a capsule
  without constraints. Capsule mode never refreshes caches; --max-chars maps
  to the byte ceiling (pack's own --max-chars stays Unicode code points).

  Options:
    --limit <N>       Maximum matching items to consider (default 12; 1–100)
    --max-chars <N>   Maximum rendered pack size (default 6000; 256–100000)
    --max-tokens <N>  Optional estimated token ceiling (64–200000)
    --expand <N>      Add sourced graph neighbors within 1–3 hops
    --trust           Add explicit correction/supersession and cautious freshness signals
    --audit           Explain evidence coverage, exclusions and leave-one-out budget impact
    --semantic        Add optional local semantic retrieval (requires a configured provider)
    --no-index        Search Markdown directly instead of using the derived index
    --no-diff         Skip reading changed paths from Git
    --contract        Emit a context contract with an embedded contextpocket-receipt/v1
    --out <path>      With --contract: write the .ctxpack.md to this path
    --capsule         Emit a context-capsule/v1 JSON document (anchored, dual budget)
    --compile         Compile a 4.0 context frame + coverage certificate (CIR/frame/certificate)
    --backend <name>  With --compile: prompt | frame | capsule (default: frame)
    --profile <p>     With --compile: model-profile/v1 JSON path or "default"
    --layout          With --compile: emit deterministic layout-plan/v1
    --layout-plan-only  With --compile: print only the layout plan
    --accept-gap <obId>  Accept a non-P0 gap as debt (repeatable)
    --save            With --compile: save frame + certificate under .contextpocket/frames/
    --no-cache        With --compile: skip CIR derived cache
    --out <path>      With --capsule: write the capsule JSON to this path
    --hard-budget-ratio <r>  Share of the budget reserved for hard constraints (default 0.4)
    --task <text>     Pass the task as an option instead of positional text
    --dir <path>      Project directory

  MCP equivalent: context_pocket_pack with task, limit, maxChars, maxTokens, expand, trust, audit, semantic, noDiff, contract and capsule.
` },
  "preflight": { argv: ["preflight"], text: `
  Usage: context-pocket-quan preflight [task] [--max-chars <N>] [--limit <N>] [--hard-budget-ratio <r>] [--json]

  Answer one question before work starts: may I act on this memory right now?

  One snapshot feeds all three answers — the Git working tree, the memory
  quality gate, and the context contract — so they cannot describe three
  different moments. Output is { workingTree, quality, contract } plus the
  contract verdict and reason codes.

  Verdicts:
    GO    snapshot valid, hard constraints complete, nothing blocking
    ASK   unresolved conflict, missing evidence, stale conclusion or an explicit
          open question — ask a human before continuing
    STOP  snapshot drift, broken structure, or hard constraints that do not fit
          the reserved budget (omittedConstraintIds lists every one of them)

  Hard constraints are red lines from absolute.md, [veto] / [failure] T-blocks,
  unresolved conflicts and blocking quality findings. An unresolved failure is
  closed by an explicit correction or supersedes, never by silence.

  Exit code is 0 for GO/ASK and 1 for STOP, so CI can gate on it.

  MCP equivalent: context_pocket_preflight.
` },
  "contract verify": { argv: ["contract", "verify"], text: `
  Usage: context-pocket-quan contract verify <file.ctxpack.md> [--json]

  Verify that a .ctxpack.md still describes the current snapshot.

  Checks: the embedded contextpocket-receipt/v1 block parses, bodySha256 matches
  the Markdown body, the memory digest and Git HEAD are unchanged, and every
  in-scope repo file still has the hash recorded in the receipt.

  Scope is explicit, not guessed: memory = every Markdown file in the pocket;
  files = repo files directly affected by the constraints in the receipt.
  Working-tree changes outside that scope are reported but do not invalidate
  the receipt.

  A receipt proves completeness and drift. It does not prove the memory is
  objectively true, and it is not a signature or an identity system.

  Exit code: 0 valid, 1 invalid.

  MCP equivalent: context_pocket_contract_verify.
` },
  "why": { argv: ["why"], text: `
  Usage: context-pocket-quan why <file-path> [--limit <N>] [--expand <N>] [--as-of <T>]

  Reverse lookup: which T-blocks mentioned this file path?
  Inspired by ThoughtDAG's why_file/why_check tools.

  Searches every T-block section (User, Action, Commits, Decisions & Constraints,
  Pitfalls, Preferences, Conflicts, Attachments, Uncertain) and archived turns.

  Each hit is labelled by evidence strength:
    [changed]          the path appears in that turn's Action section
    [mentioned only]   it appears elsewhere (Uncertain / Attachments / Conflicts …),
                       which does NOT mean that turn modified the file
  Turns that changed the file are listed first; within each group, most recent first.

  Examples:
    context-pocket-quan why lib/parser.js
    context-pocket-quan why CHANGELOG.md --limit 5
    context-pocket-quan why --file-path lib/parser.js    (same path, flag form)

  Options:
    --limit <N>       Max T-blocks to return (default: 10)
    --expand <N>      Append related graph nodes within 1–3 hops
    --as-of <T>       Filter graph context to facts valid at this T-id; requires --expand
    --rank            With --expand: order graph context by relevance (personalized
                      PageRank from the file hits) instead of hop distance; requires --expand
    --dir <path>      Project directory
    The path is normally the positional argument. As a flag it accepts
    --file-path <p> (matching MCP filePath), --file <p> and -f <p>.
` },
  "check-conflicts": { argv: ["check-conflicts"], text: `
  Usage: context-pocket-quan check-conflicts

  Scan for conflicts across 6 dimensions:
    1. Tech stack   2. Requirements   3. ADRs
    4. Style        5. Deployment     6. 🔒 Absolute

  Severity levels: critical / warning / info

  Options:
    --dir <path>   Project directory
` },
  "graph": { argv: ["graph"], text: `
  Usage: context-pocket-quan graph [options]                  view the derived graph
         context-pocket-quan graph rebuild                     force-rewrite the cache
         context-pocket-quan graph verify                      cache-vs-source check
         context-pocket-quan graph show <node-id>
         context-pocket-quan graph path <from> <to>
         context-pocket-quan graph impact <target> [--depth N] [--explain]
         context-pocket-quan graph timeline [--scope <scope>] [--as-of <time>]
         context-pocket-quan graph diff <contract-a> <contract-b>
         context-pocket-quan graph lint
         context-pocket-quan graph stats
         context-pocket-quan graph merkle [--proof <node-id> | --absent <node-id>]
         context-pocket-quan graph verify --deep
         context-pocket-quan graph deps-of <node-id> [--max-nodes N] [--limit N]
         context-pocket-quan graph evidence-for <claim-id> [--limit N]
         context-pocket-quan graph claims-by-file <path> [--limit N]
         context-pocket-quan graph tests-for-claim <claim-id> [--limit N]
         context-pocket-quan graph active-at <epoch-day|YYYY-MM-DD> [--limit N]
         context-pocket-quan graph conflicts [--limit N]
         context-pocket-quan graph orphans [--limit N]
         context-pocket-quan graph relations [--type <name>] [--status <state>] [--basis <name>]
         context-pocket-quan graph belief [--max-independent N]
         context-pocket-quan graph drift [--as-of <time>] [--baseline <file>] [--relations <file>]
         context-pocket-quan graph dedupe
         context-pocket-quan graph check [--file <invariants.json>] [--core] [--max-nodes N]
         context-pocket-quan graph why-not <claim-id|selector> <targetVerdict>
         context-pocket-quan graph what-changed --before <a.json> --after <b.json>
         context-pocket-quan graph evidence ingest --file <report> [--format junit|tap|coverage] [--run <label>] [--source-file <path>] [--claim <id[,id...]>] [--actor <name>] [--sign --key <key.pem>]
         context-pocket-quan graph evidence list
         context-pocket-quan graph test-select [--base <ref> | --diff <ref>] [--max-hops N]
         context-pocket-quan graph projection [--jobs <1|2|4|8>] [--provider cp.symbols]
         context-pocket-quan graph drift --shape [--since <symbols.json>]

  Show the link graph derived from log.md / log-archive.md /
  decisions.md / requirements.md / code-map.md: turns, files, ADRs,
  requirements, tags and the edges between them (modifies / mentions /
  references / decided-in / supersedes / last-changed / tagged /
  opened-in / completed-in / implements). Every edge carries its source
  file, T-id and evidence strength; weak "mentions" edges are marked
  and never count as changes.

  Node Graph v3 adds three node types on top of that: Rule (declarative
  rules from policy.md, with violates edges when one is broken),
  Hypothesis and Impact (scenario branches and impact predictions).
  Hypothesis and Impact nodes are ALWAYS status=hypothetical and only ever
  appear in the overlay returned by scenario / impact --explain —
  they are never merged into the real graph.

  "graph impact" is bounded by depth, node and visited counts and always
  reports truncation. --explain returns the impact analysis report instead
  of the raw closure: affected claims, ADRs to re-review, invalidated test
  evidence, contracts in scope, and an explicit list of evidence gaps
  (weak evidence, single-source claims, missing sources, truncation).
  Every line traces back to a graph edge with a source — no scores.

  Two derived caches coexist during the 3.8 migration. The legacy audit
  view is ContextPocket/assets/graph.jsonl (one record per line, first
  line is meta) and still backs "graph" (view) plus search --expand. The
  3.8 store is ContextPocket/assets/graph/ (manifest.json + strings /
  nodes / edges / adjacency / leaves / deps) and backs "graph show" /
  "path" / "impact" / "lint": a fresh store is read directly, a stale or
  corrupt one is rebuilt in place, and a missing one is derived without
  writing (create it explicitly with "graph rebuild"). Markdown stays the
  single source of truth; "graph rebuild" writes both caches, and each is
  byte-identical after delete + rebuild. "graph verify" only reports,
  never writes: it checks both caches (exit 1 on stale / corrupt /
  tampered; missing passes because caches are optional).

  "graph stats" / "graph merkle" derive from the current Markdown and
  write nothing. stats reports counts, units, dangling edges and the
  Merkle root; merkle prints the root, and --proof / --absent emit an
  inclusion or exclusion artifact for one node id. "graph verify --deep"
  additionally recomputes every leaf, checks adjacency and deps, and
  compares the cache root with a fresh derivation (exit 1 on any
  inconsistency, including a segment and manifest edited together).

  "graph relations" derives relation-source/v1 file relations from the
  current pocket (read-only, never writes): affects (T-block Action file ->
  event), tests (test:<path> attachments in the same turn, or same-name
  test/impl pairs as lexical proposals), and depends-on (relative require/
  import between known source files). Every relation carries a basis:
  explicit / structural may be confirmed; lexical / semantic can only be
  proposed. A declared tests relation does NOT mean the test passed.

  3.10 read-only memory intelligence (all derive from Markdown, write nothing):
    graph belief    Propagated evidence strength (belief/v1): strength lattice
                    inferred < weak < strong < verified along bottleneck paths;
                    supports/refutes edges only; independent support counts
                    node-disjoint paths (default cap 3); refutes may make a
                    claim disputed but never silently rewrite it.
    graph drift     Lifecycle drift view (memory-lifecycle/v1): time-expired /
                    explicitly-superseded / source-changed / source-missing /
                    relation-stale / conflict-unresolved / capsule-evidence-revoked. mtime never
                    triggers drift. --baseline compares against an explicit baseline
                    (a context-capsule/v1 also enables capsule-dependency revocation);
                    --relations reads an explicit relation list or ledger JSON.
    graph dedupe    Deterministic duplicate proposals (graph-dedupe/v1):
                    minhash+LSH candidates, exact or Jaccard >= 0.8 proposes
                    merge, 0.5..0.8 proposes downgrade, numeric or negation
                    mismatch always proposes mark-conflict. Proposals only.
    graph check     Evaluate invariants (invariant-check/v1) over the current
                    graph. Default invariants: no verified conflicted claim,
                    no retracted Claim in supported state, Evidence must carry
                    a source, Claim status not verified/refuted/disputed.
                    --file reads a custom [{id, formula}] JSON; --core adds a
                    minimal violating core; --max-nodes caps the budget and
                    reports partial coverage when exhausted. Exit 1 when an
                    invariant is violated.
    graph why-not   Minimal removal set that flips a claim to <targetVerdict>
                    (why-not/v1). Deletion-based minimal core, edges first;
                    when the verdict cannot flip reports blockedBy/reason.
    graph what-changed  Attribute why two frames / capsules / lifecycle views / contract
                    documents differ (what-changed/v1): changes are classified by
                    §6.2 categories; unattributable differences stay in unexplained.
                    Reads two JSON files (--before / --after); writes nothing.

  4.0 M4 Evidence Fabric (derived evidence cache under ContextPocket/assets/evidence/;
  Markdown stays truth; Test results come only from ingested reports, never declarations):
    graph evidence ingest  Parse a JUnit/TAP/coverage report with the host parser into
                    test-evidence/v1 (contract-validated, immutable per runId). --claim adds
                    explicit-ingested-binding verifies; optional --sign --key signs the
                    payload. Bad reports return E_EVIDENCE_FORMAT without writing or exiting.
                    With --provider cp.symbols and no --file, runs the symbol provider.
    graph test-select     Conservative test-select/v1 from git diff (rename = D+A, deleted
                    files, missing git/base -> fallback run-all with confidence low). Only
                    ingested verifies (basis ingested-result / explicit-ingested-binding +
                    runId) count; output never promises that tests will pass.
    graph projection      Run Symbol provider (cp.symbols, worker ABI by default; --jobs
                    uses deterministic parallel shards with main-thread serial fallback).
                    Symbol evidenceStrength is always weak; records shapeDigest.
    graph drift --shape   Compare symbol shapeDigest (or graph drift shape via MCP) against
                    a --since symbols.json baseline; node/edge set drift is reported
                    separately from provider version/digest changes.

  Options:
    --type <name>  Only edges of one type: modifies / mentions /
                   references / decided-in / supersedes / last-changed /
                   tagged / opened-in / completed-in / implements
                   (with relations: documents / tests / configures /
                   generated-from / depends-on / affects / owns)
    --status <s>   With relations: proposed / confirmed / stale / retracted
    --basis <b>    With relations: explicit / structural / lexical / semantic
    --explain      With impact: grouped, evidence-backed impact report
    --proof <id>   With merkle: inclusion proof for one node id
    --absent <id>  With merkle: exclusion proof for one node id
    --deep         With verify: deep-check the 3.8 store projection
    --limit <N>    Max edges to list (default 100; 0 = all)
    --as-of <t>    With timeline / active-at / drift: cutoff time
    --max-independent <N>  With belief: node-disjoint supporting path cap (default 3)
    --baseline <file>      With drift: explicit baseline JSON (sourceHashes / view / capsule)
    --relations <file>     With drift: relation entries or ledger JSON for relation-stale
    --before <file>        With what-changed: first JSON document
    --after <file>         With what-changed: second JSON document
    --file <path>          With check: custom invariants JSON (default: built-in)
    --core         With check: compute a minimal counterexample core
    --max-nodes <N>        With check / deps-of: node budget
    --dir <path>   Project directory

  Stable-ID merges require preview followed by explicit approval:
    context-pocket-quan merge --from <pocket> --dry-run --json
    context-pocket-quan merge --from <pocket> --plan-id <id> --base-snapshot-hash <hash> --approve <id>
` },
  "intent": { argv: ["intent"], text: `
  Usage: context-pocket-quan intent <open|list|close> [options]

  Manage local collaboration intents in .contextpocket/intents.jsonl. Intents
  are coordination metadata, not project-memory truth. Expired entries remain
  in history and are reported as expired.

  Examples:
    context-pocket-quan intent open --file src/cache.js --claim claim-17 --ttl 30
    context-pocket-quan intent list
    context-pocket-quan intent close intent_<id>

  Options:
    --file <path>       File this intent covers (repeatable)
    --claim <id>        Claim identifier this intent covers
    --author <name>     Writer identity
    --ttl <minutes>     Expiration window (default: 30)
    --dir <path>        Project directory
` },
  "log append": { argv: ["log","append"], text: `
  Usage: context-pocket-quan log append --gist <summary> [options]

  Options:
    --gist <text>        One-line summary (required)
    --tags <csv>         Comma-separated tags
    --author <text>      Who records this turn (your agent id, not the user).
                         Several agents share one ContextPocket/; this is what
                         tells their turns apart later. Goes in ### Author.
    --user <text>        User request text (### User — verify makes a block
                         without it an ERROR, and an ERROR blocks archive,
                         migrate and the pre-commit hook)
    --action <text>      What actually changed: "<operation> <repo-relative file
                         path> — <result>". Name every changed file here;
                         paths outside Action are weak "mentioned" evidence.
                         ### Action is required by verify (same rule as --user).
                         Omit it and the append still succeeds, but returns a
                         missing-section warning and a runnable amend command.
    --commits <csv>      Commit hashes
    --decisions <text>   Decisions & constraints
    --pitfalls <text>    Pitfalls discovered (alias: --pitfall)
    --preferences <text> Preferences noted
    --conflicts <text>   Conflicts detected
    --attachments <text> Attachment references
    --uncertain <text>   Uncertain items
    --when <text>        When this turn happened (v2+ pockets only).
                         "2026-10-03 09:00 → 11:30" · day-only range
                         "2026-05-01 → 2026-05-03" · "2026-10-03" / any
                         verbatim words ("上周三下午" — stored as-is, never
                         computed). Default: the write clock.
    --no-conflict-check  Skip the write-time conflict scan (it runs by default:
                         the 6-dimension scan is replayed as if this block were
                         already in log.md, and anything it newly finds is
                         recorded in this block's Conflicts section as
                         "[auto] …" and printed here).
    --verify             Run the full pocket health check after appending and
                         exit 1 if it finds errors (opt-in here; the MCP tool
                         context_pocket_log_append runs it unless you pass
                         verify=false — the difference is deliberate: a full
                         verify re-reads every file, which on an 800-turn
                         pocket is paid on every single append).
    --no-index           Skip the index refresh that normally happens right
                         after the write. The turn is still in log.md and still
                         searchable — the next search notices the source files
                         changed and rebuilds the cache itself. Safe; the cost
                         is that one slower search. Bulk loops that append many
                         turns in a row (a test harness, re-logging a long
                         session by hand) are what this is for. How much it
                         saves scales with the pocket: ~15 ms/turn at 30 turns,
                         ~0.18 s/turn at 800 — and a one-shot CLI call already
                         pays ~112 ms of Node startup, so the real win is in a
                         resident MCP server or a long loop, not here.
                         Note: on "search" the same flag reads the other way
                         ("ignore the cache for this query"), and on "log amend"
                         it does exactly what it does here.
    --dir <path>         Project directory

  Example:
    context-pocket-quan log append --gist "改登录超时" --when "2026-10-03 09:00 → 11:30"
` },
  "log amend": { argv: ["log","amend"], text: `
  Usage: context-pocket-quan log amend <T-id> --user <text> [options]

  Fill in sections that are MISSING from an already-written T-block.
  Never overwrites existing content — this completes a half-written turn,
  it does not rewrite history.

  Why this exists: "verify" reports a T-block with no "### User" / "### Action"
  section as an ERROR, and the pre-commit hook blocks commits on errors. Before
  this command there was no way to fix it except hand-editing markdown (which
  the skill forbids) or "git commit --no-verify".

  Options:
    --t-id <n>             T-block to fill, instead of the positional <T-id>
                           (--t <n> / --id <n> are accepted aliases; MCP name: tId)
    --author <text>      Who recorded that turn (fills a missing ### Author only)
    --user <text>        User's original request for this turn
    --action <text>      What was done, using "<operation> <repo-relative file
                         path> — <result>" (fills a missing ### Action only)
    --commits <csv>      Commit hashes
    --decisions <text>   Decisions & constraints
    --pitfalls <text>    Pitfalls discovered (alias: --pitfall)
    --preferences <text> Preferences noted
    --conflicts <text>   Conflicts detected
    --attachments <text> Attachment references
    --uncertain <text>   Uncertain items
    --when <text>        Time for this turn, same forms as "log append".
                         Added only when the block has no time line yet, or
                         when its current line is day-only (a v1→v2 migration
                         artifact). A timestamp recorded at the time is
                         history — amend refuses to overwrite it.
    --no-index           Skip the index refresh after the fill-in (same meaning
                         as on "log append": the amended sections stay
                         searchable, the next search rebuilds the cache)
    --dir <path>         Project directory

  Example:
    context-pocket-quan log amend 7 --user "登录接口报 500" --action "修复 src/auth/session.ts 空指针"
` },
  "absolute add": { argv: ["absolute","add"], text: `
  Usage: context-pocket-quan absolute add --text <verbatim> [--gist <short>]

  Append a 🔒 red-line entry to absolute.md — verbatim, never compressed,
  never archived. Use this for architecture / tech / code constraints a future
  agent must not silently violate (NOT for schedule or scope emphasis).

  Options:
    --text <text>        The user's requirement, saved verbatim (required)
    --gist <text>        Short summary used for conflict keyword matching
                         (default: first sentence of --text)
    --t-id <n>           Associate with a specific T (default: next T to record — latest + 1).
                         Same one T id as everywhere else: --t <n> / --id <n> work too
    --dir <path>         Project directory

  Example:
    context-pocket-quan absolute add --text "绝不改动 /api/v1 的响应字段" --gist "API v1 形状冻结"
` },
  "req add": { argv: ["req","add"], text: `
  Usage: context-pocket-quan req add <text> [options]

  Options:
    --tags <csv>         Comma-separated tags
    --status <Open|Done|Cancelled>  Default: Open
    --uncertain          Mark as inferred / unconfirmed (❓)
    --impl <csv>         Comma-separated implementing files
    --dir <path>         Project directory
` },
  "decision add": { argv: ["decision","add"], text: `
  Usage: context-pocket-quan decision add --title <text> [options]

  Options:
    --title <text>       Decision title (required)
    --context <text>     Problem / what was on the table
    --options <text>     Options considered (A / B / C)
    --decision <text>    Chosen option + why
    --consequences <text>  What this locks in
    --supersedes <text>  ADR-x + why, or "none"
    --dir <path>         Project directory
` },
  "handoff": { argv: ["handoff"], text: `
  Usage: context-pocket-quan handoff [options]

  Generate handoff.md — a three-tier handoff view: 0 · Start here (identity, state, 🔒 red lines, ❓ questions, next steps + STOP CONDITION), 1 · On demand (sourced node chains, recent turns, current-only ADRs, capped code map), 2 · Pointers. Per-section caps; truncation always reported.

  Use --read to print the resume view for the next session / Agent instead of
  writing: it prints section 0, refuses a STALE handoff (generated-at vs log
  latest T) unless --force is given, and lists the ❓ items to confirm first.
  No new command or MCP tool is involved — this is a read-side option.

  Options:
    --format v2         Opt in to handoff/v2 frontmatter and a session capsule pointer.
                         Omit to keep the legacy handoff output unchanged.
    --read               Print the resume view instead of writing handoff.md
    --full               With --read, print the whole handoff.md, not just section 0
    --force              With --read, allow a STALE view
    --max-tokens <n>     Trim the generated view to an approximate token budget.
                         Only 1 · On demand subsections and 2 · Pointers are dropped
                         (Code Map first); 0 · Start here is never trimmed, and the
                         file records what was dropped plus any remaining overage.
    --dir <path>         Project directory
` },
  "archive": { argv: ["archive"], text: `
  Usage: context-pocket-quan archive [options]

  Archive old T-blocks to log-archive.md.
  Runs verify before and after. Rolls back on failure.

  Options:
    --keep-last <N>      Keep latest N T-blocks in log.md (default: config.md recent_keep)
    --dry-run            Show what would be archived, don't modify files
    --dir <path>         Project directory
` },
  "repair": { argv: ["repair"], text: `
  Usage: context-pocket-quan repair [options]

  Fix duplicate T-ids in log.md. This is what two agents writing to the same
  ContextPocket/ produce: each one computes its next id as "latest + 1" inside
  its own machine, so both write T9 and the merge leaves two "## T9" blocks.
  verify reports that as an ERROR, and the only fix it can offer is "rename by
  hand" — repair does the renaming instead.

  What it does:
    - shifts the colliding block and every block after it up by one, so ids
      increase with file order (log.md is append-only history)
    - keeps every line of every block verbatim; only the heading numbers move
    - lists the places that still cite an old number (requirements.md,
      decisions.md, state.md, other blocks' text...) — by default it does NOT
      rewrite them, because "T9" meant two different blocks and only a reader
      knows which one each reference was pointing at
    - appends a record block so the pocket itself says the tool moved numbers
    - backs up each file it touches and rolls all of them back if the post-repair
      verify is not at least as clean as before

  What it never does:
    - a "reference" must be a STANDALONE T<n>. GPT4, RTX4090, UTF8 contain the
      shape but are words, so --apply-refs leaves them exactly as written
    - attachment file names (T04-diagram.png, assets/T04-diagram.png) are not
      references either, and are never rewritten even with --apply-refs:
      renaming is two halves — mv the file, then edit the text — and doing only
      the second half leaves a broken link and drops the zero-padding. They are
      listed with the ready-made mv command; run it, then context-pocket-quan verify
    - log-archive.md is reported, never modified (it declares itself read-only)

  Options:
    --dry-run            Show the plan, change nothing
    --apply-refs         Also rewrite standalone old T-numbers in the files above
    --author <text>      Sign the record block (which agent ran the repair)
    --dir <path>         Project directory
` },
  "state update": { argv: ["state","update"], text: `
  Usage: context-pocket-quan state update [options]

  Update state.md. Updates the T-number in the header automatically.
  With no options at all, only refreshes the T-number in the header — body sections stay untouched.

  Options:
    --summary <text>     Replace Summary section with this text
    --append-summary     Append to Summary instead of replacing
    --next-step <text>   Append a next step
    --pitfall <text>     Append a pitfall (alias: --pitfalls)
    --dir <path>         Project directory
` },
  "preferences update": { argv: ["preferences","update"], text: `
  Usage: context-pocket-quan preferences update --key <k> --value <v>

  Update or add a preference entry. Updates the T-number in the header.

  Options:
    --key <text>         Preference key (e.g. "coding style", "tooling")
    --value <text>       Preference value
    --dir <path>         Project directory
` },
  "code-map update": { argv: ["code-map","update"], text: `
  Usage: context-pocket-quan code-map update [options]

  Rescan project directory and update code-map.md.
  Preserves existing descriptions; marks new files as TODO.

  Change detection (git-status style, from a per-pocket scan cache):
    A  added   M modified   R renamed (old → new)   D deleted

  Options:
    --diff               Report the change list only; do not touch code-map.md
                         or the scan cache
    --auto-suggest       For every undescribed file, find the most recent
                         Action record in the log and propose a one-line
                         description ("<what was done>（T<n>)"); shown only,
                         nothing is written
    --apply              Accept every suggestion from --auto-suggest and
                         write it into code-map.md
    --interactive        Fill descriptions one by one: Enter accepts the
                         suggestion, "s" skips, typing a line sets a custom
                         description (cannot combine with --json)
    --dir <path>         Project directory
` },
  "migrate": { argv: ["migrate"], text: `
  Usage: context-pocket-quan migrate [options]

  Migrate ContextPocket data format to a new version.
  Backs up the whole directory first; on failure it restores that backup and
  then removes it (a copy of the state you are already back in). Only a run
  that fully succeeds keeps ContextPocket.backup-<timestamp>/ for comparison.
  A pocket that already fails "verify" is refused — nothing is written.

  The migration registry is a chain of one-hop steps (v1 -> v2 -> v3). A single
  "migrate" walks every hop needed: each hop is verified before it runs, the
  format stamp is bumped after it succeeds, and if any hop (or the final check)
  fails the whole ContextPocket/ directory is restored from the pre-run backup —
  history is either fully upgraded or fully untouched, never half-migrated.

  Options:
    --to <version>       Target version: "v2", "2" or "V2" all mean v2;
                         "latest" (default) = newest reachable in the registry
    --dry-run            Show the full multi-hop plan, don't modify files
    --list               Show the version registry + planned path without executing
                         (--list-only is accepted as an alias)
    --dir <path>         Project directory
` },
  "install-hook": { argv: ["install-hook"], text: `
  Usage: context-pocket-quan install-hook [options]

  Install (or upgrade) a git pre-commit hook that runs, before each commit:
    0. look upward from the working directory for a ContextPocket/ folder — none
       found means "this project is not recorded", so the hook says so and exits
       0 (it must never lock out commits in a project with no pocket)
    1. context-pocket-quan sync --auto    — auto-record staged files missed in recent
                                        T-blocks (git safety net for agent forgets)
    2. context-pocket-quan verify --quiet — block commit on errors; warnings allowed

  Re-running this command refreshes the managed section (upgrades v1/v2 → v3 and
  updates the CLI path). If a pre-commit hook with other content exists, the
  ContextPocket section is appended/replaced, leaving the rest intact.

  Options:
    --dir <path>         Project directory
` },
  "uninstall-hook": { argv: ["uninstall-hook"], text: `
  Usage: context-pocket-quan uninstall-hook [options]

  Uninstall the ContextPocket pre-commit hook (sync + verify).
  If other hook content exists, only removes the managed ContextPocket section.

  Options:
    --dir <path>         Project directory
` },
  "index": { argv: ["index"], text: `
  Usage: context-pocket-quan index [--rebuild]

  Build or refresh the derived search index over your ContextPocket
  (T-blocks from log.md + log-archive.md, ADRs, requirements, preferences).

  The index lives in ContextPocket/assets/search-index.json and is a cache:
  markdown files remain the single source of truth. search auto-refreshes
  it when sources change, so you rarely need to run this manually.

  Options:
    --rebuild       Ignore the existing index and rebuild from scratch
    --dir <path>    Project directory
` },
  "distill": { argv: ["distill"], text: `
  Usage: context-pocket-quan distill [--dry-run] [--recent-keep <N>]
         context-pocket-quan distill --knowledge [--apply [--activate]]
         context-pocket-quan distill --candidates [--kinds <list>] [--limit <N>] [--out <file>]
         context-pocket-quan distill --candidates --propose [--candidate <n>] [--out <file>]
         context-pocket-quan distill --rollback <changeset.json> [--out <file>]

  Scan log-archive.md (plus old turns in log.md) and extract content worth
  promoting back into the living docs: decisions, pitfalls, preferences and
  open ❓ items. Writes a digest report ContextPocket/digest-<date>.md;
  the agent merges still-valid items into decisions.md / state.md /
  preferences.md, then deletes the report.

  With --knowledge, also build K (knowledge) candidates from explicit
  Pitfalls / Uncertain / Decisions sections that have a tag or file anchor.
  --apply writes them to ContextPocket/knowledge.md as draft; --activate
  explicitly promotes validated drafts to active. Without --apply, nothing
  is written to knowledge.md.

  With --candidates, build distill-candidate/v1 previews (repeated decisions
  or pitfalls across turns, ADR Supersedes lineage, ADR -> deciding turn).
  This is read-only: nothing is written unless --out names a file, and a
  candidate without sources can only be draft. --propose turns a candidate
  (1-based --candidate <n>, or all when omitted) into a single ChangeSet on
  knowledge.md; knowledge.md is NEVER created automatically — a missing
  knowledge layer returns KNOWLEDGE_LAYER_MISSING. Approve the ChangeSet with
  "review --changeset <file> --apply --approve <id>". --rollback builds the
  reverse ChangeSet for an applied candidate ChangeSet; apply it the same way.

  Options:
    --dry-run         Report counts only, don't write digest or knowledge
    --recent-keep <N> Override how many recent T-blocks count as "new"
    --knowledge       Build knowledge (K) candidates
    --apply           Write K candidates to knowledge.md (default draft)
    --activate        Promote validated drafts to active (requires --apply)
    --kinds <list>    Filter K kinds: concept, decision, how-to, pitfall, reference
    --min-sources <N> Only keep K candidates with at least N sources (default 1)
    --candidates      Build distill-candidate/v1 previews (read-only)
    --propose         With --candidates: prepare ChangeSet(s) on knowledge.md
    --candidate <n>   1-based candidate index for --propose
    --out <file>      Write candidates JSON or the proposed ChangeSet to a file
    --rollback <file> Build the reverse ChangeSet for an applied ChangeSet
    --limit <N>       Max candidates to return (default 20)
    --dir <path>      Project directory
` },
  "import": { argv: ["import"], text: `
  Usage: context-pocket-quan import --file <session.jsonl> [options]
         context-pocket-quan import --from workbuddy [--date YYYY-MM-DD] [options]

  Import past agent conversation sessions as [imported] T-blocks.
  Turns continue from the current latest T number. Useful when enabling
  ContextPocket on a project that already has agent history.

  Supported sources (auto-detected):
    claude-code   ~/.claude/projects/<project>/<session>.jsonl
    codex         ~/.codex/sessions/**/*.jsonl

  WorkBuddy one-way import (--from workbuddy):
    Reads only project .workbuddy-ai/memory/YYYY-MM-DD.md and appends T-blocks tagged
    [workbuddy-memory] with 'source: workbuddy-memory' lines. Idempotent by marker.
    Never reads ~/.workbuddy-ai/memory/<uid>_memory.md, never writes or syncs back
    to any .workbuddy-ai/memory directory.

  Options:
    --file <path>     Session JSONL file (or a single YYYY-MM-DD.md with --from workbuddy)
    --file-path <p>   Same file, spelled like MCP filePath (--file / -f also work)
    --from <source>   workbuddy = one-way project WorkBuddy daily memory import
    --date <YYYY-MM-DD> Filter daily memory file(s) for --from workbuddy (comma-separated ok)
    --memory-dir <p>  Project .workbuddy-ai/memory directory override (must not be ~/.workbuddy-ai/memory)
    --source <name>   claude-code / codex / auto / workbuddy (default: auto)
    --limit <N>       Max turns to import (default: 100)
    --truncate <N>    Max chars per field (default: 400)
    --dry-run         Show what would be imported, don't write
    --dir <path>      Project directory
` },
  "merge": { argv: ["merge"], text: `
  Usage: context-pocket-quan merge --from <pocketDir> [options]
         context-pocket-quan merge report [--json] [--file <name>]
         context-pocket-quan merge report --apply <id> [--json]

  Merge another pocket (another machine / clone / agent) into this one.
  The source is read-only; the target is written under one lock and rolled
  back if verify gets worse.

  What is merged:
    - log.md turns, renumbered after the target's latest T
    - decisions.md ADRs (new ids; existing content matched by text)
    - requirements.md requirements (new R ids; same text reuses the id)
    - absolute.md 🔒 red lines (deduped by content)
    - preferences.md non-conflicting keys

  What is NOT auto-merged:
    - state.md and code-map.md (listed in the merge report)
    - conflicting preferences / requirements (target kept, reported)
    - log-archive.md unless --include-archive is given

  Idempotent: content fingerprints ignore T/ADR/R numbers, so merging the
  same source again only adds turns/docs that are actually new.

  merge report lists the merge-*.md reports already in this pocket;
  --file <name> prints one for review. Read-only: it never writes.
  --apply <id> replays the matching review sidecar: requirement status
  conflicts, preference conflicts and source state suggestions. Items that
  changed since the merge are skipped, never overwritten; code-map stays
  manual. Re-running the same id is a no-op.

  Options:
    --from <path>        Other ContextPocket/ (or its project root) (required)
    --dry-run            Plan only; write nothing
    --include-archive    Also merge source log-archive.md into the live log
    --file <name>        With report: print one merge report
    --apply <id>         With report: apply one review sidecar (id from merge report)
    --dir <path>         Target project directory
` },
  "hub": { argv: ["hub"], text: `
  Usage: context-pocket-quan hub [list|search|pref|remove|merge] [options]

  User-level memory hub at ~/.contextpocket/hub.json (redirect the folder
  with the CONTEXTPOCKET_HOME env var to share it across machines).

  Subcommands:
    (default) / list    List registered projects with latest T + last activity
    search <keyword> [--limit <n>]   Read-only search across registered projects
                                     (default 20; 0 = all; never writes)
    pref --key <k> --value <v>   Set a global preference (cross-project)
    pref --key <k>               Read one global preference
    pref --list                  List all global preferences
    remove [--dir <path>]        Unregister a project (pocket data untouched)
    merge <project-name> [--dry-run] [--include-archive]
                                 Merge a registered project's pocket into the
                                 current one by hub name instead of typing its path

  search scans the ContextPocket/ of every registered project available on
  this machine, groups hits by project, skips isolated projects and reports
  missing pockets without stopping. It never builds or refreshes indexes and
  never writes hub.json — safe for read-only / CI contexts.

  merge accepts either the registered display name or the project basename;
  if the name is ambiguous, it lists the matching paths and asks for the full
  path instead of guessing. The merge itself is exactly the merge --from <path> command.

  Global prefs are the fallback when a project's preferences.md has no
  matching entry — they follow you across projects.
` },
  "policy": { argv: ["policy"], text: `
  Usage: context-pocket-quan policy [--init] [--strict] [--json]

  Evaluate declarative project rules in ContextPocket/policy.md. Rules are
  data, not executable code; ContextPocket never evaluates scripts or runs
  commands from Markdown.

  Each rule returns one of three states:
    satisfied  the condition holds
    violated   the condition does not hold
    unknown    available evidence is insufficient

  Exit codes: 0 when no blocking rule is violated, 1 otherwise.
  --strict also fails on warn-severity violations.
  --init writes a starter policy.md only if the file is absent.

  Read-only except for the explicit --init operation.

  Options:
    --init         Create ContextPocket/policy.md if it does not exist
    --strict       Treat warn-severity violations as failures
    --json         Machine-readable report
    --dir <path>   Project directory
` },
  "scenario": { argv: ["scenario"], text: `
  Usage: context-pocket-quan scenario <scenario.json> [--task "..."] [--depth N] [--json]
         context-pocket-quan scenario --task "..." --mutate <overlay.json> [--mutate ...] [--json]

  Compare work-contract results for alternative memory scenarios.
  Each branch runs on a temporary copy of the pocket; the real pocket and
  Git history are not changed.

  A scenario file contains a task and one or more branches. Each branch may
  declare changed code paths and data-only text mutations to root Markdown
  files. Scripts and shell commands are not executed.

  The report shows each branch's verdict, reason codes, changes from the base
  verdict, and related impact analysis. Hypothetical graph nodes stay outside
  the real graph.

  Overlay mode (3.10): with --mutate <overlay.json> (scenario-overlay/v1,
  repeatable) the scenario compiles the base Capsule and each candidate
  Capsule on the baseline snapshot + Overlay graph (six operators: addNode /
  removeNode / addEdge / removeEdge / setField / retractClaim), then reports
  capsule-diff/v1 (added/removed/changed items, hard-constraint changes that
  are never silently hidden, coverage/cost/gap deltas, causedBy attribution,
  unexplained leftovers) plus the belief delta per branch. Strictly
  hypothetical and read-only: no Pocket copy, no cache writes, no Git.

  Options:
    --task <text>      Override the task in the scenario (required with --mutate)
    --mutate <file>    Overlay JSON file (repeatable; Overlay mode)
    --depth <N>        Impact traversal depth (default 3)
    --max-nodes <N>    Maximum impact nodes (default 100)
    --max-visited <N>  Maximum visited nodes (default 1000)
    --json             Machine-readable result
    --dir <path>       Project directory
` },
  "memory-diagnostics": { argv: ["memory-diagnostics"], text: `
  Usage: context-pocket-quan memory-diagnostics [--propose [--out <file>]] [--json]
         context-pocket-quan memory-diagnostics --outcome <outcome.json> --capsule-file <capsule.json>
                                                [--propose [--out <file>]] [--json]

  Find stale sources, orphan references, duplicate notes and conflicting
  conclusions in the project memory.

  By default this command is read-only. With --propose, it creates a
  reviewable ChangeSet for findings that have a safe textual correction.
  Findings without a safe correction are reported for manual review.

  Task Outcome mode (3.10): with --outcome <file> (task-outcome/v1) and
  --capsule-file <capsule.json> the command validates the reported outcome
  (user-report / ci-artifact / tool-observed; tool-observed without an
  approved observation is rejected as OBSERVATION_UNVERIFIED), analyzes it
  against the Capsule (task-feedback/v1: used/unused sources, missing
  evidence, corrections, file delta, tests, relations supported/denied) and
  generates a maintenance proposal (maintenance-proposal/v1). With --propose
  it converts the proposal into a reviewable ChangeSet — nothing is written;
  apply it only through review --changeset ... --apply --approve <ids>.

  Apply a proposal only after reviewing and explicitly approving its change
  IDs with the review command. Base hashes are checked before writing.

  Options:
    --propose       Prepare a reviewable ChangeSet
    --out <file>    Write the proposal JSON to this path
    --outcome <file>      Task Outcome JSON (task-outcome/v1; Outcome mode)
    --capsule-file <file> Capsule JSON the task was served with (Outcome mode)
    --json          Machine-readable report
    --dir <path>    Project directory

  Options:
    --propose      Build and preview the ChangeSet instead of only scanning
    --out <file>   Write the ChangeSet JSON to this path
    --now <iso>    Fixed createdAt for reproducible proposals
    --json         Machine-readable result
    --dir <path>   Project directory
` },
  "frame": { argv: ["frame"], text: `
  Usage: context-pocket-quan frame list [--json]
         context-pocket-quan frame show <frameId|file> [--json]
         context-pocket-quan frame verify <frameId|file> [--level 1|2|3] [--json]
         context-pocket-quan frame audit <frameId> <obligationId> [--json]
         context-pocket-quan frame certify <frameId|task> [--json]

  Inspect Context Compiler frames (4.0 M1). Frames and coverage certificates are
  derived artifacts stored under ContextPocket/.contextpocket/frames/ when
  pack --compile --save is used. Frames are never truth and never enter the
  snapshot hash.

  Options:
    --level <1|2|3>   Verification level: 1 shape+digest, 2 + snapshot, 3 + certificate
    --task <text>     With certify: compile a task and certify it immediately
    --json            Machine-readable result
    --dir <path>      Project directory
` },
  "session": { argv: ["session"], text: `
  Usage: context-pocket-quan session checkpoint [--task-id <id>|--goal <text>] [--record]
         context-pocket-quan session resume [--from <taskId|file>] [--profile <file|default>] [--diff] [--record]
         context-pocket-quan session continuity [--from <taskId|file>] [--answers <json-file>] [--record]
         context-pocket-quan session verify [--from <taskId|file>]
         context-pocket-quan session preflight [--from <taskId|file>]
         context-pocket-quan session epistemic --at <T-number> --subject <anchor|id> [--task-id <id>]

  Session state is projected from explicit CP-TASK events in log.md.
  Checkpoint and resume are read-only by default; --record is required to append
  lifecycle events. Capsules and frames are derived artifacts, never task truth.

  Options:
    --goal <text>      Goal for a new task (checkpoint)
    --task-id <id>     Select a task_<12 hex> task
    --from <id|file>   Select a task or portable .ctxsession.md capsule
    --profile <path>   model-profile/v1 JSON path or "default"
    --answers <file>   JSON array of answers with questionId/text/citedAnchors
    --model <name>     Recorded model name for continuity certification
    --adapter <kind>   stub | mcp | cli
    --call-id <id>     Recorded model call identifier
    --at <T-number>    Historical T-block for an epistemic query
    --subject <value>  Anchor, redline:R2, or decision:D7
    --record           Explicitly write a task event or derived capsule
    --json             Machine-readable result
    --dir <path>       Project directory
` },
  "agent": { argv: ["agent"], text: `
  Usage: context-pocket-quan agent dispatch [--agent <ag_id>] [--role researcher|implementer|reviewer|tester]
                                            [--task-id <task_id>] [--parent-cap <cap_id>] [--scope <json>]
                                            [--ttl-minutes <n>] [--keys-dir <path>] [--json]
         context-pocket-quan agent context [--agent <ag_id>|--cap-id <cap_id>] [--json]
         context-pocket-quan agent append --agent <ag_id> --kind <op> --target <ref> --value <json|text>
                                            [--anchors a,b] [--files a,b] [--evidence a,b] [--seen-tags a,b]
                                            [--reason <text>] [--json]
         context-pocket-quan agent result --agent <ag_id> --file <agent-result.json> [--json]
         context-pocket-quan agent merge [--apply] [--approve] [--assume-concurrent] [--checkpoint]
                                            [--actor <human_actor>] [--no-sign] [--json]
         context-pocket-quan agent status [--json]
         context-pocket-quan agent conflicts [--all] [--resolve <conflict:id> --resolution <kind> --approve]
         context-pocket-quan agent audit [--strict] [--export <bundle.json>] [--json]
         context-pocket-quan agent audit --verify <bundle.json> --offline [--key <pin>]
                                            [--checkpoint <checkpoint.json>] [--json]
         context-pocket-quan agent inbox --agent <ag_id> [--consistency <mode>] [--k <n>] [--json]
         context-pocket-quan agent council --agent <ag_id> (--council-minutes <json> | --minutes-file <json>)
                                            [--cap-id <cap_id>] [--json]
         context-pocket-quan agent cap issue [--agent <ag_id>] [--role <role>] [--parent-cap <cap_id>]
         context-pocket-quan agent cap revoke --cap-id <cap_id> [--actor <human_actor>] [--reason <text>] [--no-sign]
         context-pocket-quan agent cap list [--json]

  Sub-agent collaboration layer (4.0 M3 Concurrency Fabric). Each agent writes only
  its own append-only shard inbox/agents/<writerId>.md; events are proposals, not
  truth. A single committer merges them with the pure merge kernel: topological
  order (eventId tie-break), explicit conflicts (Conflict nodes in node-graph/v5),
  conservation of every input event, and a hash-chained merge ledger.

  Unmerged events stay invisible to pack / recall / graph / search. Writes to
  knowledge.md / decisions.md / absolute.md require ChangeSet approval by a human.
  --assume-concurrent produces a tentative plan only and never writes truth.
  Merge committers and conflict resolvers must be human actors with owner or
  reviewer role. Checkpoints, ledger bundles and revocations are signed by default
  (Ed25519); --no-sign explicitly records unsigned output. 'agent audit --export'
  bundles merge/frames/review/revocations/leases/checkpoints chains for offline
  verification with 'agent audit --verify <bundle> --offline [--key <pin>]'.

  Pocket inbox & council (4.0-yuan-wb WB2/WB3 — messages are not facts, meetings are not memory):
  Send a message with 'agent append --kind assert-note --target msg:to:<agentId> --value <text>'
  (or --kind annotate --target msg:to:<agentId> --value '{"annotationId":"m1","text":"..."}').
  'agent inbox' reads with committed (default) / own-writes / causal / bounded-stale (--k N):
  unmerged messages are visible only via own-writes (as 'sent') or after main-agent merge;
  merged messages live in inbox views and merge-state ChangeSets, never in log.md, snapshots or graph.
  'agent council' (or annotate on council:<councilId> carrying value.councilMinutes) validates a
  council-minutes/v1 proposal (proposalOnly:true, no floats) and merges it into a proposed ChangeSet
  audit record only. In 4.0-yuan-wb, 'agent dispatch --subagent-edition <edition>' rejects anything
  other than yuan with SUBAGENT_EDITION_MISMATCH.

  Options:
    --agent <ag_id>      Agent identity (ag_<12 hex>)
    --role <role>        researcher | implementer | reviewer | tester
    --cap-id <cap_id>    Select a capability token explicitly
    --parent-cap <id>    Issue a delegated cap under this parent (attenuation enforced)
    --scope <json>       Scope override JSON (pockets/read/write/merge/readOnly)
    --keys-dir <path>    Key directory (default ~/.contextpocket/keys, or CONTEXTPOCKET_KEYS_DIR)
    --kind <op>          memory-op/v1 kind (assert-note/assert-claim/add-evidence/...)
    --target <ref>       Target stable identity (claim:..., knowledge.md, ...)
    --value <json|text>  Op value (JSON when parseable, otherwise raw text)
    --file <path>        agent-result/v1 JSON file for result
    --apply              Apply a merge plan (requires --approve)
    --approve            Explicit human approval for merge/resolution
    --assume-concurrent  Treat missing predecessors as concurrent (tentative plan only)
    --checkpoint         Append a journal-checkpoint/v1 after applying (Ed25519 signed by default;
                         --no-sign records an explicit unsigned checkpoint)
    --export <file>      Export ledger-bundle/v1 (merge/frames/review/revocations/leases/checkpoints)
                         signed by default; --no-sign records an unsigned bundle
    --verify <file>      Verify a ledger-bundle/v1 file offline (no ContextPocket/ required)
    --bundle <file>      Bundle file for --verify (alternative to positional file)
    --offline            Explicit offline verification flag
    --key <pin>          Pin public key (base64url / ed25519:<16hex> / key file) for --verify
    --checkpoint <file>  Signed journal-checkpoint/v1 JSON to pin against the bundle (--verify)
    --no-sign            Explicitly record unsigned output (checkpoint / bundle / revocation)
    --resolve <id>       Resolve a Conflict node (conflict:<16 hex>)
    --resolution <kind>  choose-a | choose-b | merge | dismiss
    --strict             Strict revocation-epoch check (audit / merge)
    --subagent-edition <e> dispatch: sub-agent edition; non-yuan rejected with SUBAGENT_EDITION_MISMATCH
    --consistency <mode> inbox: committed | own-writes | causal | bounded-stale (default committed)
    --k <n>              inbox: allowed lag in merge batches for bounded-stale
    --council-minutes <j> council: council-minutes/v1 JSON (or path to a JSON file)
    --minutes-file <p>   council: path to council-minutes/v1 JSON file
    --json               Machine-readable result
    --dir <path>         Project directory
` },
  "proof": { argv: ["proof"], text: `
  Usage: context-pocket-quan proof <export|verify|import|promote> [options]

  Exchange Fabric (4.0 M5). proof-packet/v1 is experimental.
  export   Build a minimal sufficient subgraph packet (delivered-subgraph graphRoot,
           per-node inclusion proofs, optional redaction exclusion proofs and payload).
  verify   Offline verification only (no ContextPocket/ or compiler needed).
           Exit codes: 0 = valid + pinned (--key), 1 = invalid, 2 = valid but unsigned/self-signed unpinned.
  import   Quarantine-import into <pocket>/.contextpocket/imports/ only. Never writes Markdown,
           the real graph or assets/graph/, and never supports GO/ASK/STOP. Idempotent by packetId.
  promote  Human-approved promotion proposal (also: proof import promote <packetId>).
           Requires --approve, a signed human --actor record and a local --anchor.

  Export options:
    --root <ids>         Root node id(s), comma-separated (aliases: --roots, --claim)
    --max-hops <n>       Closure hop bound (default 2)
    --max-nodes <n>      Node budget (default 200)
    --max-edges <n>      Edge budget (default 400)
    --redact <ids>       Node ids to remove with exclusion proofs (comma-separated)
    --redact-reason <r>  pii | secret | third-party | policy (default: policy)
    --frames <items>     Optional context-frame ids or JSON paths (comma-separated)
    --sessions <items>   Optional session capsule task ids or paths (comma-separated)
    --receipts <files>   Optional receipt JSON paths (comma-separated)
    --sign               Sign with Ed25519 (domain-separated ctxproof\\0proof-packet/v1\\0)
    --signing-key <path> Ed25519 private key file (default: local actor key)
    --canaries <s>       Extra comma-separated canary strings that must not appear (0-hit gate)
    --hide-source-root   Omit sourceGraphRoot/sourceLeafCount (high-sensitivity export)
    --out <file>         Write serialized .ctxproof JSON here instead of stdout

  Verify / import options:
    --file <path>        Packet path (or pass as first positional argument; .ctxproof or .ctxproof.md)
    --key <pub|file>     Pinned public key (base64url, ed25519:<16hex>, hex, or key/PEM/JSON file)
    --json               Machine-readable JSON output

  Import / promote options:
    --actor <id>         Signed human actor id from .contextpocket/actors/<id>.json
    --anchor <a>         Local anchor to bind (node id, T<n>/event:T<n>, or local relative file)
    --approve            Required explicit human approval for promote

  Offline single-file verifier (no ContextPocket install required):
    node tools/verify-proof.js <packet.ctxproof> [--key <pub|file>] [--json]
` },
};

/** 取某个命令的 --help 全文（含首尾换行，入口直接 console.log） */
function commandHelp(key) {
  const entry = COMMAND_HELP[key];
  if (!entry) throw new Error('commandHelp: unknown command "' + key + '"');
  return entry.text;
}

function firstUseSteps(command, surface = 'cli') {
  if (surface === 'mcp') {
    return [
      '1. Call `context_pocket_log_append` with `{ "gist": "What changed", "user": "Who requested it", "action": "Changed path/to/file" }`.',
      '2. Call `context_pocket_recall` with `{ "tId": 1 }`.',
    ];
  }
  return [
    `1. Run ${command} log append --gist "What changed" --user "Who requested it" --action "Changed path/to/file"`,
    `2. Run ${command} recall 1`,
  ];
}

// ============================================================
// MCP 侧
// ============================================================

/** initialize 回包的 instructions */
const SERVER_INSTRUCTIONS = "ContextPocket project memory. Start with context_pocket_status to see what the pocket holds, context_pocket_recall with a tId to fetch a specific T-block (add withContext for read-only inbound links; or use sinceT/untilT/fromDate/toDate to list a window of turns), and context_pocket_log_append to record a turn. Before starting work on a non-trivial task, call context_pocket_preflight (or context_pocket_pack with contract=true) and obey its verdict: GO proceed, ASK ask the user first, STOP fix the snapshot or memory before acting — never work around a STOP. Every append needs the user's original request in user and concrete Action text in the form '<operation> <repo-relative file path> — <result>'; User and Action are verify requirements. Missing sections still append to protect P0 history, but must be filled immediately with context_pocket_log_amend and checked with context_pocket_verify. Omit when unless the user stated a different time; the default is the write clock. context_pocket_state_update summary replaces the current state.md Summary by default; appendSummary=true appends instead. Never hand-edit the markdown files.";

/** tools/list 的工具级描述（参数级描述留在 mcp-server.js 的 schema 里） */
const TOOL_DESCRIPTIONS = {
  context_pocket_bootstrap: `Initialize ContextPocket/ with template files (10 core in full mode, 5 in lite). Auto-detects project type. Idempotent: if ContextPocket/ already exists nothing is overwritten — it reports that and recording continues. Side effect worth naming: by default the project is also added to the user-level hub (~/.contextpocket/hub.json), so pass noHub=true to skip registration for this bootstrap call. Later writes may still register or update the project's hub entry.`,
  context_pocket_status: `Get current ContextPocket status summary (latest T, requirements, decisions, etc.)`,
  context_pocket_verify: `Run health check on ContextPocket. 15 checks by default: file existence, T/R/ADR id continuity, T-block section format, reference integrity, index consistency, 🔒 integrity, code map drift, handoff staleness, header T agreement, implausible IDs, log size vs archive_at, format-version lag, the credential/PII scan, and attachment existence (a \`### Attachments\` line naming a file that is not on disk is an error — template placeholders, URLs, absolute paths, \`../\` paths and entries already written as \`[missing: T<n> <file>]\` are skipped, and \`log-archive.md\` is scanned too). The scan grades by what a leak costs: vendor-shaped keys (sk-ant-, AKIA-, ghp_, private-key blocks, JWT) come back as errors, which block the pre-commit hook and make archive/migrate refuse; personal data (ID numbers, card numbers, phone numbers, \`password: xxxx\`) is warning-only and never blocks. Findings are masked (first 6 chars + length) — never quote a value you find here into the next T-block. Set "- secret_scan: false" in config.md to disable. Pass drift=true to enable the two tree-scanning drift checks: log-cognition-drift (paths referenced in recent T-blocks vs working tree) and code-newer-than-log (files whose mtime is later than the last record — the missed-log net for projects without git). Both report warnings/info only, never errors. Returns isError=true when any verify error is found, so MCP callers can distinguish a failed health check from a successful one.`,
  context_pocket_review: `Read-only review of source-backed memory signals: explicit corrections and superseded decisions, declared uncertainty/disputes, missing structured knowledge sources, and later edits to related files. Later edits are suggestive, not proof of stale facts. Set check=true to apply the deterministic memory-quality gate; broken evidence references, malformed T/knowledge assertions, and invalid knowledge sources return isError=true. diffBase scopes advisory signals to paths changed in diffBase...HEAD; integrity blockers remain global. Pass changeSet to prepare and preview exact source replacements; the returned base-hashed object must be sent back with apply=true and approvedIds to write. Each item must cite existing T/ADR/R/K evidence. Approved writes are verified, rolled back on new errors, and recorded in a hash-chained review-ledger.jsonl. Markdown remains the source of truth; the claim/evidence IR is rebuilt on every call and no source file or cache is written unless an explicitly approved ChangeSet is applied.`,
  context_pocket_recall: `Show full details of a specific T-block (gist, tags, all sections). Archived turns (log-archive.md) are included and marked *(archived)*. Omit tId and pass a time window instead (sinceT/untilT by T-id, fromDate/toDate by WHEN date) to list the turns in that window in T-id order; page with limit/offset. Window semantics are identical to context_pocket_search: a date window excludes turns with no WHEN line, a T-id window does not. tId and a window cannot be combined. Set withContext on a single-turn recall to append read-only inbound context derived from log.md, decisions.md and code-map.md (referencing turns, later changes to the same files, related ADRs); withContext cannot be combined with a window.`,
  context_pocket_diff: `Compare two T-blocks. Shows changes in requirements (added/completed/cancelled), decisions (new ADRs), and files.`,
  context_pocket_search: `Keyword search over the whole history: T-blocks (gist + every section, archived turns included), ADRs, requirements and preferences. Indexed and scanned searches return the same matches in the same order; page with limit/offset. rank="bm25" orders the matches by BM25 (default field-weight order is unchanged). Set expand=1..3 to append graph neighbors without changing text-match order; rank=true / rank="graph" orders that expanded graph context by relevance (requires expand).`,
  context_pocket_pack: `Compile a bounded, read-only context pack for a task using deterministic BM25 ranking. Each direct excerpt carries a stable ContextPocket source citation. Current Git working-tree paths can seed related historical evidence; optional graph neighbors retain evidence paths. semantic=true explicitly opts into reciprocal-rank fusion with a trusted local embedding provider configured on the server process; it is never called by default. The hard budget is Unicode code points; optional maxTokens uses a provider-neutral estimate, not an exact model tokenizer. Trust signals distinguish explicit corrections/supersession from suggested review only. Memory source files are never written; derived search and graph caches may be refreshed. Set contract=true to emit a 3.6 work contract instead: one snapshot (Git + Markdown hashes + one Memory IR), hard constraints in a reserved lane (hardBudgetRatio, default 0.4), open questions, background in the remainder, and a GO / ASK / STOP verdict with stable reason codes plus an embedded contextpocket-receipt/v1. Contract mode never refreshes the index or graph cache; noDiff does not apply to it because drift detection needs the working tree. Set capsule=true to emit a 3.9 context capsule (context-capsule/v1) instead: seven blocks (hardConstraints, directEvidence, decisions, testsAndFiles, conflicts, gaps, omissions), every citable item carrying a source-anchor/v1 anchor, one codepoint-v1 cost model with a dual byte + estimated-token budget, and omissions listed one by one. Hard constraints are never trimmed; a pocket with no red line returns MISSING_HARD_CONSTRAINT rather than a capsule without constraints. A capsule is derived data: when the snapshot, graph root or a source hash drifts it is rebuilt, never patched (STALE_CAPSULE).`,
  context_pocket_frame: `Inspect Context Compiler frames (4.0 M1): action=list/show/verify/audit/certify. Frames and coverage certificates are derived artifacts (never truth, never part of the snapshot hash) saved under ContextPocket/.contextpocket/frames/ when a compile is saved. verify supports level 1 (shape + frameDigest), level 2 (+ snapshot match) and level 3 (+ coverage certificate verification). audit explains whether a given obligationId is included, omitted-budget, omitted-policy or not-selected. certify verifies a saved frame's certificate offline, or compiles and certifies task when no frame exists. Read-only; optional task compile may write a derived cache/frame artifact unless noCache=true.`,
  context_pocket_session: `Run a 4.0 M2 task session action: checkpoint, resume, continuity, verify, epistemic or preflight. Task state is a deterministic projection of CP-TASK events; capsules and frames are derived artifacts. Calls are read-only by default; set record=true to explicitly append a lifecycle event or persist continuity artifacts. Resume recompiles with the selected profile and refuses stale snapshots or lost pinned obligations. Preflight blocks stale sessions, unaccepted gaps and unanswered control questions.`,
  context_pocket_agent: `Run a 4.0 multi-agent collaboration action: dispatch, context, append, result, merge, status, conflicts, audit, inbox, council, or cap (issue/revoke/list). Sub-agents write only their own append-only shard inbox/agents/<writerId>.md; events are proposals, never truth. Merge is a pure function of the base snapshot and event set: topological order with eventId tie-break, explicit conflicts materialized as node-graph/v5 Conflict nodes, conservation of every input event, and a hash-chained merge ledger. merge requires apply=true and approve=true for writes; the approver must be a signed human actor with owner or reviewer role. Checkpoints, ledger bundles and revocations are Ed25519-signed by default; pass noSign=true to record explicit unsigned output. audit with export=<file> writes a ledger-bundle/v1 (merge/frames/review/revocations/leases/checkpoints chains) for offline verification; audit with verify=<file> (and optional offline=true, key pin, checkpoint file) verifies a bundle without needing a pocket. assumeConcurrent produces a tentative plan and never writes truth. context only returns pages inside the cap read scope. action=inbox (agentId, consistency committed|own-writes|causal|bounded-stale, k) reads pocket messages addressed via assert-note/annotate target msg:to:<agentId> (messages/sent fields); messages are not facts and never enter log.md, snapshots or graph even after merge (they appear as proposed ChangeSets). action=council validates a council-minutes/v1 document (councilMinutes, councilFile, or councilId/topic/participants/statements/conclusions; proposalOnly=true, no floats) and appends it as an annotate proposal on council:<councilId> — meetings are not memory and merge only into proposed ChangeSet audit records. With 4.0-yuan-wb, subagentEdition other than "yuan" is refused with SUBAGENT_EDITION_MISMATCH.`,
  context_pocket_proof: `Exchange Fabric (4.0 M5; proof-packet/v1 experimental). action=export builds a minimal sufficient subgraph packet with per-node inclusion proofs, optional redaction exclusion proofs (reason pii/secret/third-party/policy) and optional Frame/Session/Coverage/Receipt payload, with a 0-hit canary gate; sign=true adds a domain-separated Ed25519 signature. action=verify runs offline verification on packet (object) or file/text without needing a ContextPocket directory and returns {ok, signed, trust, okForTrust, signer, checks, errors} (trust is unsigned/self-signed unless pinned via key; only pinned sets okForTrust=true). action=import quarantine-imports into .contextpocket/imports/ only (never Markdown, never the real graph, idempotent by packetId, explicit import-conflict records on divergence, projection evidenceStrength=unknown and derived=true) and never enters instructions/constraints/decisions or supports GO/ASK/STOP. action=promote prepares a proposed promotion inside .contextpocket/imports/ only and requires approve=true, a signed human actor record and an existing local anchor.`,
  context_pocket_preflight: `Pre-work gate for the 3.6 context contract. One snapshot feeds three answers — the Git working tree, the memory quality gate, and the context contract — so they cannot describe three different moments. Returns { workingTree, quality, contract } plus verdict and reasonCodes. GO means the snapshot is valid, hard constraints are complete and nothing blocks. ASK means an unresolved conflict, missing evidence, a stale conclusion or an explicit open question must be decided by a human first. STOP means snapshot drift, broken structure, or hard constraints that do not fit the reserved budget — omittedConstraintIds then lists every omitted constraint, never a silent truncation. Hard constraints are absolute.md red lines, [veto] / [failure] T-blocks, unresolved conflicts and blocking quality findings; an unresolved failure is closed only by an explicit correction or supersedes. Pass task to also compile background context; omit it for a global "may I start work" check.`,
  context_pocket_contract_verify: `Verify that a .ctxpack.md still describes the current snapshot. Checks the embedded contextpocket-receipt/v1 block, bodySha256 against the Markdown body, the memory digest, Git HEAD, and the hash of every in-scope repo file. Scope is explicit rather than guessed: memory = every Markdown file in the pocket, files = repo files directly affected by the constraints in the receipt; working-tree changes outside that scope are reported but do not invalidate the receipt. Returns valid=false, verdict=STOP and reasonCodes INVALID_RECEIPT / STALE_SNAPSHOT / STALE_EVIDENCE when the receipt no longer holds. A receipt proves completeness and drift, not that the memory is objectively true; it is not a signature or identity system.`,
  context_pocket_why: `Reverse lookup: which T-blocks mentioned this file path? Inspired by ThoughtDAG why_file/why_check. Searches every section of every turn, archived turns included. Each hit carries evidence: "changed" when the path is in that turn's Action section, "mentioned" when it only appears elsewhere (Uncertain / Attachments / Conflicts / Pitfalls) — which is NOT a record of changing the file. "changed" hits come first, then "mentioned", newest first inside each group. Set expand=1..3 to append related graph nodes; asOf filters those graph facts to the requested T-id and requires expand.`,
  context_pocket_check_conflicts: `Scan for conflicts across 6 dimensions: tech stack, requirements, ADRs, style, deployment, and 🔒 absolute. Three severity levels: critical / warning / info.`,
  context_pocket_graph: `Inspect the derived graph or run Node Graph v3 queries with action=show/path/impact/timeline/diff/lint. Query actions are read-only; impact traversal is bounded and reports truncation. Set explain=true with impact to return an evidence-linked impact analysis: affected claims, decisions to re-review, test evidence at risk, and evidence gaps. Actions deps-of/evidence-for/claims-by-file/tests-for-claim/active-at/conflicts/orphans run the 3.9 Query IR named queries over the full-scan-reference path (nodeId/target for the node, path/target for a file, asOf epoch-day or YYYY-MM-DD for active-at; maxNodes/maxVisited/limit bound the run and truncation is reported). action=relations derives relation-source/v1 file relations (affects / tests / depends-on; relationType/relationStatus/relationBasis filter) — read-only, never writes; weak lexical/semantic basis can only be proposed, and a declared tests relation does not mean the test passed. Hypothesis and Impact nodes appear only in scenario-analysis overlays, never in the real graph. The graph is derived from Markdown and can be rebuilt. Two caches coexist during 3.8: legacy assets/graph.jsonl backs action=view and search expansion; the 3.8 store assets/graph/ backs action=show/path/impact/lint (fresh read, stale heal, missing derive without writing). action=rebuild writes both. action=verify checks both caches; with deep=true it also recomputes leaves and compares the cache root with a fresh derivation. action=stats and action=merkle derive from Markdown and write nothing; merkle accepts proof or absent for one nodeId. what-changed compares context-frame/v1 frames by page and obligation identity, as well as capsules, lifecycle views and general contract documents. 4.0 M4 Evidence Fabric actions (no new tool names): evidence-ingest parses a JUnit/TAP/coverage report (file/reportPath or inline report, format junit|tap|coverage, run, actor, claim) into immutable test-evidence/v1 in derived storage; test-select returns test-select/v1 conservative selection (base, maxHops; only ingested verifies count, no pass promises); projection runs the cp.symbols provider (jobs 1/2/4/8) and records shapeDigest; symbol-drift (or drift with shape=true) compares symbol shapeDigest baselines; evidence-list summarizes stored runs.`,
  context_pocket_policy: `Evaluate declarative project rules in ContextPocket/policy.md. Rules are data, not executable code. Each rule returns satisfied, violated or unknown; insufficient evidence is reported as unknown. Read-only unless init=true, which creates policy.md only when absent. Returns isError=true when a blocking rule is violated; strict=true also fails on warning-level violations.`,
  context_pocket_scenario: `Compare work-contract results for alternative memory scenarios. Pass a scenario object or scenarioPath to a JSON file. Each branch runs against a temporary copy of the pocket; it cannot modify the real pocket or Git history. Mutations are data-only text edits to root Markdown files; no scripts are executed. The report includes verdict changes, reason codes and linked impact analysis. Hypothetical graph nodes are kept out of the real graph.`,
  context_pocket_memory_diagnostics: `Find stale sources, orphan references, duplicate notes and conflicting conclusions. The scan is read-only. Set propose=true to create a reviewable ChangeSet for safe textual corrections; out=<path> writes the proposal JSON. Applying it requires explicit approvedIds, rechecks base hashes, verifies the pocket, and rolls back if new errors appear. Findings without a safe correction are returned for manual review.`,
  context_pocket_intent: `Open, list or close local coordination entries in .contextpocket/intents.jsonl. Open checks overlapping active files/claims; expired entries are reported but never deleted. The ledger is coordination metadata, not Markdown memory truth.`,
  context_pocket_sync: `Git safety net: detect staged file changes that were NOT recorded in recent T-blocks ("agent forgot to log"), and optionally auto-record them as a [auto] T-block. Coverage counts strong evidence only: the path must appear in a recent turn's Action section. Files mentioned solely in other sections come back as unrecorded with mentionedIn[] naming the turn/section, so you can log amend that turn instead of writing an [auto] block. Use auto=true to fill the gap.`,
  context_pocket_log_append: `Append a new T-block to log.md. Auto-assigns T-ID, updates index. Always use this instead of manually editing log.md. Pass user as the user's original request and action as '<operation> <repo-relative file path> — <result>', naming every changed file. User and Action are required by verify; if either is missed, the turn still appends with a warning and a runnable context_pocket_log_amend fix, which must be followed by context_pocket_verify. Omit when unless the user stated a different time; the default is the write clock.`,
  context_pocket_log_amend: `Fill in sections that are MISSING from an already-written T-block (e.g. a turn appended without \`user\` or \`action\`). Never overwrites existing content. Use this to resolve "missing User/Action section" errors from context_pocket_verify, then run verify again. Action uses the same '<operation> <repo-relative file path> — <result>' format as append.`,
  context_pocket_absolute_add: `Append a 🔒 red-line entry to absolute.md — verbatim, never compressed, never archived. Use ONLY for architecture / tech / code constraints a future agent must not violate (e.g. "never use ORM", "do NOT change the /api/v1 response shape"). NOT for schedule or scope emphasis.`,
  context_pocket_req_add: `Add a new requirement. Auto-assigns R-ID and updates index.`,
  context_pocket_decision_add: `Add a new ADR (Architecture Decision Record). Auto-assigns ADR number.`,
  context_pocket_handoff: `Generate handoff.md — a three-tier handoff view: 0 · Start here (identity, state, 🔒 red lines, ❓ questions, next steps + STOP CONDITION), 1 · On demand (sourced node chains, recent turns, current-only ADRs, capped code map), 2 · Pointers. Per-section caps; truncation always reported. Set maxTokens to trim the optional 1 · On demand subsections and Pointers to an approximate token budget; section 0 is never trimmed and the file records what was dropped. format=v2 is opt-in and adds handoff/v2 frontmatter with a link to the current session capsule; omit it to preserve the legacy output unchanged.`,
  context_pocket_state_update: `Update state.md. Updates T-number automatically. Can update summary, next steps, and pitfalls. summary REPLACES the entire current-state Summary section by default; set appendSummary=true to retain existing lines and append instead. nextStep and pitfall append. This never rewrites T-block history.`,
  context_pocket_preferences_update: `Update or add a preference entry in preferences.md. Updates T-number automatically.`,
  context_pocket_code_map_update: `Rescan project directory and update code-map.md. Preserves existing descriptions; marks new files as TODO. Change detection is git-status style (added / modified / renamed / deleted) from a per-pocket scan cache. Use diff=true for a dry run that writes nothing. autoSuggest=true attaches a one-line description candidate per undescribed file, taken from the most recent log Action that touched it ("<what was done>（T<n>)"); add apply=true to accept every candidate into code-map.md.`,
  context_pocket_archive: `Archive old T-blocks to log-archive.md. Runs verify before and after. Rolls back on failure.`,
  context_pocket_migrate: `Migrate ContextPocket data format along the registered one-hop steps (v1 → v2 → v3 in a single call). Backs up first, verifies before each hop, bumps the format stamp after each, and restores the backup if any hop or the final check fails — never half-migrated. Use list=true to see the registry and the computed path, dryRun=true for the full plan without writing.`,
  context_pocket_repair: `Renumber T-blocks whose T-ids collide after two agents wrote to the same turn number. The write lock lives in os.tmpdir() (lib/io.js) so it only protects one machine: two clones can both compute latestT+1 and both write T9, and log.md ends up with two \`## T9\` blocks. verify detects that as an ERROR (its fix line names this tool), and hand-editing the markdown is what the skill forbids, so repair is the way out: the colliding block and every block after it shift up one, so ids stay increasing with file order (log.md is append-only). References are the honest part: a body line saying \`T9\` may have meant either block, so by default they are LISTED, not rewritten — add applyRefs=true to substitute every stale ref by the same mapping (applied simultaneously, so a T9→T10 / T10→T11 cascade does not move one ref twice). A reference has to be a STANDALONE \`T<n>\`: \`GPT4\`, \`RTX4090\`, \`UTF8\` are words that merely contain the shape and are never matched. Attachment file names (\`T04-diagram.png\`, \`assets/T04-x.png\`) are a third category and are NEVER rewritten, applyRefs included — renaming is two halves (\`mv\` the file, then edit the text), and doing only the second half manufactures a broken link plus lost zero-padding, so the tool just lists them in \`fileNames\` with the exact \`mv\` command for you to run. Derived counters (the \`· T<n>\` header line of state/requirements/decisions/preferences/code-map/handoff, and index.md) are realigned automatically. log-archive.md is reported only, never modified — it declares itself read-only. The renumbering itself is recorded as a new [auto] T-block so the pocket states that the tool moved numbers. Rolls back everything if verify ends up worse or duplicates remain. dryRun=true returns the plan without writing.`,
  context_pocket_install_hook: `Install a git pre-commit hook (v3: three-step). Step 0 skips the checks when the repo has no ContextPocket/ directory, so installing the hook before bootstrap never blocks every commit. Step 1 runs context-pocket-quan sync --auto to auto-fill missed T-blocks from staged changes. Step 2 runs context-pocket-quan verify --quiet; blocks commit only if verify finds errors (warnings allow). Upgrades an older hook automatically.`,
  context_pocket_uninstall_hook: `Uninstall the ContextPocket pre-commit hook. If other hook content exists, only removes the ContextPocket section.`,
  context_pocket_index: `Build or refresh the derived search index (T-blocks + ADRs + requirements + preferences) at ContextPocket/assets/search-index.json. Markdown files remain the source of truth; the index is a cache that auto-refreshes on search, so this tool is mostly for forcing a rebuild after bulk edits or imports.`,
  context_pocket_distill: `Distill old content: scan log-archive.md plus old turns in log.md and extract candidate decisions / pitfalls / preferences / open ❓ items worth promoting back into the living docs (decisions.md / state.md / preferences.md). Writes a digest report ContextPocket/digest-<date>.md. With knowledge=true it also builds K candidates; apply=true writes them to ContextPocket/knowledge.md as draft, and activate=true explicitly promotes validated drafts to active (never automatic). Without apply nothing is written to knowledge.md. With candidates=true it builds distill-candidate/v1 previews (read-only; out=<path> writes the JSON, sources-less candidates are draft-only); propose=true prepares single ChangeSet(s) on knowledge.md for review --changeset --apply --approve, and returns KNOWLEDGE_LAYER_MISSING when knowledge.md does not exist (never auto-created). candidate=<n> selects one 1-based candidate for propose; rollback=<path> builds the reverse ChangeSet for an applied ChangeSet.`,
  context_pocket_import: `Import past agent conversation sessions (claude-code / codex JSONL, auto-detected) as [imported] T-blocks. T numbers continue from the current latest. Useful when enabling ContextPocket on a project that already has agent history. Also supports from="workbuddy" (or source="workbuddy") for one-way, idempotent import of project .workbuddy-ai/memory/YYYY-MM-DD.md into T-blocks tagged [workbuddy-memory] with source: workbuddy-memory; optional date and sourceDir (must be a project .workbuddy-ai/memory dir). Never reads ~/.workbuddy-ai/memory/<uid>_memory.md, never writes or syncs back to .workbuddy-ai/memory.`,
  context_pocket_merge: `Merge another pocket (another machine / clone / agent) into this one. The source is read-only. Merges log.md turns (renumbered), ADRs, requirements, absolute 🔒 red lines, and non-conflicting preferences; state.md / code-map.md / conflicts go to ContextPocket/merge-<date>.md for review. Content fingerprints ignore T/ADR/R numbers, so re-running the same source only adds what is new. log-archive.md is skipped unless includeArchive=true. Rolls back if verify gets worse.`,
  context_pocket_hub: `User-level memory hub at ~/.contextpocket/hub.json (redirect the folder with the CONTEXTPOCKET_HOME env var to share it across machines). Actions: list registered projects (default), search <keyword> (read-only, grouped by project; never writes indexes or hub.json), set/get global preferences, merge a registered project into the current one by name (project + optional dryRun/includeArchive; same semantics as context_pocket_merge), or unregister a project. The hub is a registry plus a read-only cross-project search entry — project data never leaves its own ContextPocket/ unless merge is explicitly invoked.`,
};

module.exports = {
  HELP_GROUPS,
  HELP_COL,
  HELP_OPTIONS,
  COMMAND_HELP,
  commandHelp,
  firstUseSteps,
  SERVER_INSTRUCTIONS,
  TOOL_DESCRIPTIONS,
};
