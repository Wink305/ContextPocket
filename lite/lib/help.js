'use strict';

/**
 * ContextPocket Lite — 帮助文本单源
 *
 * 与主包 lib/help.js 同一套结构（COMMAND_HELP / HELP_GROUPS / HELP_OPTIONS /
 * TOOL_DESCRIPTIONS / SERVER_INSTRUCTIONS），命令面收窄到 11 条：
 * bootstrap / status / log append / log amend / recall / search / why / diff /
 * verify / graph / handoff。
 *
 * 帮助文本承诺的行为是契约：这里写了什么，CLI 与 MCP 就得兑现什么。
 * lite/tests/core.js 钉着「help --json 的命令数 === 11」「CLI 命令 ↔ MCP 工具
 * 一一对应」，任何一处私自加命令都会红。
 */

// ============================================================
// 主帮助页（context-pocket-xi help）
// ============================================================

const HELP_GROUPS = [
  {
    group: 'Setup commands',
    commands: [
      ['bootstrap', 'Initialize ContextPocket/ in your project (5 core files, zero caches)'],
    ],
  },
  {
    group: 'Inspection commands',
    commands: [
      ['status', 'Show current status summary'],
      ['recall <T-id>', 'Show one T-block in full; without a T-id, --since/--until/--from/--to list a window of turns'],
      ['search <kw>', 'Search turns + ADRs + reqs + prefs (--limit/--offset to page, --expand for related turns)'],
      ['why <file>', 'Reverse lookup: which T-blocks changed or merely mentioned this file (--expand for related turns)'],
      ['diff <T-a> <T-b>', 'Compare two turns: requirements / decisions / files added, completed, removed between them'],
      ['verify', 'Run health check on ContextPocket/ (structure + secret scan)'],
      ['graph', 'Derived link graph (T ↔ file ↔ ADR), runtime-derived — no cache file in Lite'],
    ],
  },
  {
    group: 'Write commands',
    commands: [
      ['log append', 'Append a new T-block to log.md'],
      ['log amend', 'Fill missing sections of an existing T-block (never overwrites history)'],
      ['handoff', 'Derive a one-page handoff.md summary for the next session'],
    ],
  },
];

const HELP_COL = 20;

const HELP_OPTIONS = [
  ['--dir <path>', 'Specify project directory (default: cwd)'],
  ['--json', 'Machine-readable output: one JSON line on stdout, no colors, same exit codes (1 on verify errors)'],
  ['--version', 'Print the installed version and exit (aliases: -v, "context-pocket-xi version"); works without a ContextPocket/ directory'],
];

// ============================================================
// 各命令的 --help（唯一文本源）
// ============================================================

const COMMAND_HELP = {
  "bootstrap": { argv: ["bootstrap"], text: `
  Usage: context-pocket-xi bootstrap [options]

  Initialize ContextPocket/ with 5 core template files
  (index.md / log.md / state.md / code-map.md / readme.md).
  Nothing is overwritten: if ContextPocket/ already exists this is a no-op
  (exit 0) — read index.md + state.md and keep recording.

  Lite creates no config.md, no assets/ directory and no derived caches:
  a freshly bootstrapped pocket is exactly 5 plain Markdown files.

  Options:
    --project-type <type>  Project type: frontend/backend/fullstack/data/mobile
                           (auto-detected if not specified)
    --language <zh|en>     Default language for tags and prompts (default: zh)
    --gitignore <bool>     true = ignore ContextPocket/ in .gitignore (default);
                           false = commit ContextPocket/ (sync across machines via git)
    --dir <path>           Project directory (default: cwd)
` },
  "status": { argv: ["status"], text: `
  Usage: context-pocket-xi status [options]

  Show the pocket at a glance: latest T, T-block count, log size vs the
  archive threshold, and the next steps / pitfalls recorded in state.md.

  Options:
    --dir <path>   Project directory (default: cwd)
    --json         One JSON line on stdout
` },
  "verify": { argv: ["verify"], text: `
  Usage: context-pocket-xi verify [options]

  Run the Lite health check on ContextPocket/: file existence (the 5 core
  files), T-id continuity, implausible ids, T-block section format
  (User/Action required), header T agreement, log size vs archive_at, and
  the credential/PII scan.

  The credential scan decides severity by what a leak costs: vendor-shaped keys
  (sk-ant-…, AKIA…, ghp_…, private-key blocks, JWT) are ERRORS. Personal data
  (ID numbers, card numbers, phone numbers, password: xxxx) is a WARNING and
  never blocks. Findings print a masked prefix only. Set
  "- secret_scan: false" in config.md to switch the check off.

  Not in Lite (full package territory): reference integrity, index-count
  consistency, code-map drift, handoff staleness, --drift tree scans,
  cross-turn conflict detection, format-version lag.

  Options:
    --quiet        Only show errors and warnings
    --dir <path>   Project directory
` },
  "recall": { argv: ["recall"], text: `
  Usage: context-pocket-xi recall <T-id> [options]
         context-pocket-xi recall --since <T> --until <T> --from <date> --to <date>

  Show one T-block in full (gist, tags, every section, raw text). Archived
  turns (log-archive.md) are included and marked.

  Without a T-id, pass a time window instead to list the turns in it
  (T-id window: --since/--until; date window: --from/--to, yyyy-mm-dd,
  closed intervals, listed in T-id order). A T-id and a window cannot be
  combined.

  --with-context (single T-id only) appends the read-only inbound context
  derived from log.md, decisions.md and code-map.md: who referenced this
  turn, later changes to the files it modified, related ADRs. Derived on
  the fly, never cached, never written.

  --brief (single T-id only) is the token-lean tier: it shows the key facts
  (User / Action / Decisions & Constraints / Pitfalls / Conflicts) and folds
  the remaining sections (Author / Commits / Preferences / Attachments /
  Uncertain) into a one-line pointer. Omit --brief for the verbatim full turn.
  --json always carries the complete rawText regardless of this flag.

  Options:
    --with-context        Append inbound links (single T-id form only)
    --brief               Key-facts view, fold the rest (single T-id form only)
    --rank                With --with-context: order each inbound bucket by graph
                          relevance (personalized PageRank) instead of type order
    --since <T> / --until <T>    T-id window bounds (closed)
    --from <date> / --to <date>  Date window bounds (yyyy-mm-dd, closed)
    --limit <N> / --offset <N>   Page the window listing (default limit 50; 0 = all)
    --dir <path>          Project directory
    --json                One JSON line on stdout (always complete)
` },
  "search": { argv: ["search"], text: `
  Usage: context-pocket-xi search <keyword> [options]

  Keyword search over the whole history: T-blocks (gist + every section,
  archived turns included), ADRs, requirements and preferences.

  Lite always scans the markdown sources on the fly — no index cache —
  with the same tokenizer, matching and ranking as the full package's
  "search --no-index", so results are identical in content and order.

  "T7" style queries jump straight to that turn.

  Output is token-lean by default: one line per hit (id / gist / tags /
  evidence). Pass --full to expand the per-hit match-snippet previews.
  --json always carries the complete results (highlights included),
  regardless of the human-output tier.

  --expand <n> (1-3) appends related turns reached by walking n hops of the
  runtime-derived link graph from the keyword hits. Expanded turns are added
  AFTER pagination (total/hasMore still count keyword hits only) and marked
  expanded: true with their distance/via. Default 0 = no expansion.

  Options:
    --since <T> / --until <T>    T-id window bounds (closed)
    --from <date> / --to <date>  Date window bounds (yyyy-mm-dd, closed)
    --limit <N> / --offset <N>   Page the results (default limit 50; 0 = all)
    --expand <n>          Append turns related by n graph hops (1-3; default 0)
    --rank                With --expand: order linked turns by graph relevance
                          (personalized PageRank) instead of hop distance
    --full                Expand match-snippet previews (default: compact)
    --dir <path>          Project directory
    --json                One JSON line on stdout (always complete)
` },
  "why": { argv: ["why"], text: `
  Usage: context-pocket-xi why <file-path> [options]

  Reverse lookup: which T-blocks referenced this file path? Searches every
  section of every turn, archived turns included.

  Each hit carries evidence: "changed" when the path is in that turn's
  Action section, "mentioned" when it only appears elsewhere
  (Uncertain / Attachments / Conflicts / Pitfalls) — which is NOT a record
  of changing the file. "changed" hits come first, newest first inside
  each group.

  --expand <n> (1-3) appends turns related by n hops of the runtime-derived
  link graph. Those turns never touched the file themselves, so their
  evidence is "linked" (with distance/via), kept separate from changed /
  mentioned. Default 0 = no expansion.

  Output is token-lean by default: each hit shows its evidence badge + gist.
  Pass --full to expand the per-hit reference-snippet previews. --json always
  carries the complete results (references included).

  Options:
    --file-path <p> / --file <p> / -f <p>   Same as passing the path positionally
    --limit <N>           Max direct hits (default: 10)
    --expand <n>          Append turns related by n graph hops (1-3; default 0)
    --rank                With --expand: order linked turns by graph relevance
                          (personalized PageRank) instead of hop distance
    --full                Expand reference-snippet previews (default: compact)
    --dir <path>          Project directory
    --json                One JSON line on stdout (always complete)
` },
  "diff": { argv: ["diff"], text: `
  Usage: context-pocket-xi diff <T-a> <T-b> [options]

  Compare two turns and report what changed between them (exclusive of T-a,
  inclusive of T-b): requirements opened / completed / cancelled, ADRs added,
  and files added / removed / modified (from the two Action sections).
  Archived turns are comparable too. Either T-id missing is an error.

  Options:
    --t-a <T> / --t-b <T>   Same as passing the two T-ids positionally
    --dir <path>            Project directory
    --json                  One JSON line on stdout
` },
  "graph": { argv: ["graph"], text: `
  Usage: context-pocket-xi graph [options]

  Show the link graph derived from log.md, log-archive.md, decisions.md,
  requirements.md and code-map.md: turns, files, ADRs, requirements and tags
  as nodes; tagged / modifies / mentions / references / decided-in /
  supersedes / last-changed / opened-in / completed-in / implements as edges,
  each citing its source file and T-id, with weak evidence marked.

  Lite derives the graph at runtime on every call — zero writes, zero cache
  files, so there are no rebuild / verify subcommands here (those manage the
  full package's assets/graph.jsonl cache). Same derivation rules, same
  output shape: "what is connected to what" beyond a single turn.

  Options:
    --type <edge-type>    Filter to one edge type (tagged / modifies / mentions /
                          references / decided-in / supersedes / last-changed /
                          opened-in / completed-in / implements)
    --limit <N>           Max edges shown (default: 100; 0 = all)
    --as-of <T-id>        Slice the graph to turn T-id (non-negative integer).
                          Same T-id semantics as search --as-of. Boundary is
                          inclusive: --as-of 3 shows T3, --as-of 2 does not.
                          Nodes with no turn identity (files, tags) are always
                          kept; an edge is kept only if both ends were present.
    --from <node>         Neighbor read: one node's one-hop adjacency instead of
                          the whole graph. Accepts T12 / T12-fix / ADR-7 /
                          req:R1 / tag:bug / file:path / a bare path. Both
                          directions count; weak edges are listed and marked
                          (this is a structure query, not a relevance walk).
                          Composes with --type and --as-of. One hop only.
    --dir <path>          Project directory
    --json                One JSON line on stdout, carrying schema "xi-graph/v2"

  --json output is byte-stable: nodes are sorted by id ascending, edges by
  (from, to, type) ascending, both by Unicode code point (UTF-8 byte order) —
  never by locale. Two calls on the same pocket emit identical bytes.

  With --from, --json switches to action "neighbor" and carries from (your
  spelling), node (the resolved node), nodes, neighbors (one-hop ids), edges
  (only the incident ones) and stats (outbound / inbound / weak / byType).
  An unknown node is an error — a node that is not on the graph has no
  adjacency to report, and inventing an empty one would be a lie.

  --json also reports the traversal budget: visitedNodes / visitedEdges count
  what the walk looked at, not what survived the slice or the --limit cut.
` },
  "log append": { argv: ["log", "append"], text: `
  Usage: context-pocket-xi log append --gist "one-line summary" [options]

  Append a new T-block to log.md. Auto-assigns the T-id, writes the session
  separator when the date changes, and updates the index.md header.
  Always use this instead of manually editing log.md.

  Sections are written in canonical order (only those with content):
  Author, User, Action, Commits, Decisions & Constraints, Pitfalls,
  Preferences, Conflicts, Attachments, Uncertain.
  User and Action are required by verify. Action format:
  "<operation> <repo-relative file path> — <result>"; name every changed file.
  Other sections are weak evidence. Missing sections still append; repair with
  log amend, then run verify again.

  --when accepts "2026-10-03 09:00 → 11:30", "2026-10-03", a date range,
  or free text (stored verbatim as stated:). Default: the write moment.
  On a v1 pocket the line is skipped and the reason is reported back.

  Lite has no write-time conflict gate (the six-dimension conflict engine
  lives in the full package): the result always reports
  conflictCheckSkipped: true. Pass conflicts manually if you know of one.

  Options:
    --gist <text>     One-line summary (required)
    --tags <a,b>      Tags (comma-separated)
    --author <text>   Who recorded this turn
    --user <text>     The user's original request (required by verify)
    --action <text>   "<operation> <repo-relative file path> — <result>";
                      name every changed file here (required by verify)
    --commits <a,b>   Commit ids
    --decisions <t>   Decisions & constraints
    --pitfalls <t>    Pitfalls (alias: --pitfall)
    --preferences <t> Preferences
    --conflicts <t>   Conflicts
    --attachments <t> Attachments
    --uncertain <t>   Open questions
    --when <text>     When this turn happened
    --verify          Run verify after appending (exit 1 on errors)
    --dir <path>      Project directory
    --json            One JSON line on stdout
` },
  "log amend": { argv: ["log", "amend"], text: `
  Usage: context-pocket-xi log amend <T-id> [options]

  Fill missing sections of an existing T-block — e.g. add the User / Action
  that verify flags as an ERROR, or attach a Pitfall you forgot. Only fills
  sections that are absent; NEVER overwrites existing content (history is
  preserved verbatim). New sections are inserted in canonical order.

  --when only touches the WHEN structure line: fills it if absent, upgrades a
  day-only "(day)" value to a precise one, and refuses to overwrite an
  already-recorded instant/range (start a T<n>-fix block to correct history).

  Sections handled: Author, User, Action, Commits, Decisions & Constraints,
  Pitfalls, Preferences, Conflicts, Attachments, Uncertain.

  Options:
    --author <text>   Who recorded this turn
    --user <text>     What the user asked
    --action <text>   "<operation> <repo-relative file path> — <result>"
                      (fills a missing Action only)
    --commits <a,b>   Commit ids
    --decisions <t>   Decisions & constraints
    --pitfalls <t>    Pitfalls (alias: --pitfall)
    --preferences <t> Preferences
    --conflicts <t>   Conflicts
    --attachments <t> Attachments
    --uncertain <t>   Open questions
    --when <text>     Fill / upgrade the WHEN line (never overwrites a precise value)
    --t-id <T>        Same as passing the T-id positionally
    --dir <path>      Project directory
    --json            One JSON line on stdout
` },
  "handoff": { argv: ["handoff"], text: `
  Usage: context-pocket-xi handoff [options]

  Derive handoff.md: a three-tier handoff view for the next session (or the
  next person). "0 · Start here" carries identity, state, 🔒 red lines, ❓
  questions, next steps and a STOP CONDITION; "1 · On demand" holds sourced
  node chains, recent turns, current-only ADRs and the capped code map;
  "2 · Pointers" lists the sources. Every section is capped and reports what
  was omitted. Also updates the handoff.md line in index.md.

  Pure derivation, safe to regenerate: the truth stays in the markdown
  sources; handoff.md is a disposable view. It is marked STALE the moment a
  newer T-block lands, so regenerate it before relying on it.

  Use --read to print the resume view instead of writing: section 0 is shown,
  a STALE handoff (generated-at vs log latest T) is refused unless --force is
  given, and the ❓ items to confirm first are listed. No new command or MCP
  tool is involved — this is a read-side option.

  Options:
    --read           Print the resume view instead of writing handoff.md
    --full           With --read, print the whole handoff.md, not just section 0
    --force          With --read, allow a STALE view
    --dir <path>     Project directory
    --json           One JSON line on stdout
` },
};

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

const SERVER_INSTRUCTIONS = "ContextPocket Lite project memory. Start with context_pocket_status to see what the pocket holds, context_pocket_recall with a tId to fetch a specific T-block (add withContext for read-only inbound links; or use sinceT/untilT/fromDate/toDate to list a window of turns), and context_pocket_log_append to record a turn. Pass user as the user's original request and action as '<operation> <repo-relative file path> — <result>', naming every changed file; User and Action are verify requirements. Missing sections still append to protect P0 history, but must be filled immediately with context_pocket_log_amend and checked with context_pocket_verify. Omit when unless the user stated a different time; the default is the write clock. Use context_pocket_diff to compare two turns, context_pocket_handoff to generate a one-page session summary, and context_pocket_log_amend to fill missing sections of an existing turn (never overwrites history). context_pocket_search / context_pocket_why accept expand (1-3) to append graph-related turns. Lite is token-lean by default: search/why render one line per hit (pass full:true to expand snippet previews), and recall accepts brief:true for a key-facts view that folds the bulky sections into a pointer; omit brief or pass full for verbatim detail. The data behind every tool is always complete — nothing is dropped, only the default rendering is lean. Never hand-edit the markdown files.";

const TOOL_DESCRIPTIONS = {
  context_pocket_bootstrap: `Initialize ContextPocket/ with 5 core template files (index/log/state/code-map/readme). Auto-detects project type. Idempotent: if ContextPocket/ already exists nothing is overwritten — it reports that and recording continues. Lite creates no config.md and no assets/ directory: a fresh pocket is exactly 5 plain Markdown files, zero derived caches.`,
  context_pocket_status: `Get current ContextPocket status summary (latest T, T-block count, log size vs archive threshold, next steps).`,
  context_pocket_verify: `Run the Lite health check on ContextPocket/: file existence (the 5 core files), T-id continuity, implausible ids, T-block section format (User/Action required), header T agreement, log size vs archive_at, and the credential/PII scan. The scan grades by what a leak costs: vendor-shaped keys (sk-ant-, AKIA-, ghp_, private-key blocks, JWT) are errors; personal data (ID numbers, card numbers, phone numbers, \`password: xxxx\`) is warning-only and never blocks. Findings are masked — never quote a value you find here into the next T-block. Set "- secret_scan: false" in config.md to disable. Returns isError=true when any verify error is found.`,
  context_pocket_recall: `Show full details of a specific T-block (gist, tags, all sections). Archived turns (log-archive.md) are included and marked *(archived)*. Omit tId and pass a time window instead (sinceT/untilT by T-id, fromDate/toDate by WHEN date) to list the turns in that window in T-id order; page with limit/offset. Window semantics are identical to context_pocket_search: a date window excludes turns with no WHEN line, a T-id window does not. tId and a window cannot be combined. Set withContext on a single-turn recall to append read-only inbound context derived from log.md, decisions.md and code-map.md (referencing turns, later changes to the same files, related ADRs); withContext cannot be combined with a window. Set brief:true on a single-turn recall for the token-lean tier — key facts (User / Action / Decisions / Pitfalls / Conflicts) with the remaining sections folded into a one-line pointer; omit brief for the verbatim full turn. brief cannot be combined with a window. The library result always carries the complete rawText.`,
  context_pocket_search: `Keyword search over the whole history: T-blocks (gist + every section, archived turns included), ADRs, requirements and preferences. Lite scans the markdown sources on the fly (no index cache) with the same matching and ranking as the full package's no-index path; page with limit/offset. Pass expand (1-3) to append related turns reached by walking that many hops of the runtime-derived link graph; expanded turns come after pagination (total/hasMore still count keyword hits only) and carry expanded:true plus distance/via. Output is token-lean by default (one line per hit: id/gist/tags/evidence); pass full:true to expand the per-hit match-snippet previews. The underlying results are always complete — recall a turn for its full text.`,
  context_pocket_why: `Reverse lookup: which T-blocks mentioned this file path? Searches every section of every turn, archived turns included. Each hit carries evidence: "changed" when the path is in that turn's Action section, "mentioned" when it only appears elsewhere (Uncertain / Attachments / Conflicts / Pitfalls) — which is NOT a record of changing the file. "changed" hits come first, then "mentioned", newest first inside each group. Pass expand (1-3) to append turns related by that many graph hops; those never touched the file, so their evidence is "linked" (with distance/via). Output is token-lean by default (evidence badge + gist per hit); pass full:true to expand the per-hit reference-snippet previews. The underlying results are always complete.`,
  context_pocket_graph: `Inspect the link graph derived from log.md, log-archive.md, decisions.md, requirements.md and code-map.md: turns, files, ADRs, requirements and tags as nodes; tagged / modifies / mentions / references / decided-in / supersedes / last-changed / opened-in / completed-in / implements as edges, each citing its source file and T-id, with weak evidence marked. Use it to answer "what is connected to what" beyond a single turn (recall withContext gives one turn's inbound slice; this shows the whole picture, filterable with type). Pass asOf (a non-negative integer turn id) to slice the graph to that moment: the boundary is inclusive, nodes with no turn identity are always kept, and an edge survives only if both ends were present. Pass from (T12 / T12-fix / ADR-7 / req:R1 / tag:bug / file:path / a bare path) for a neighbor read: only that node's one-hop adjacency, both directions, weak edges included and marked — a structure query, not a relevance walk. It composes with type and asOf, and an unknown node is an error rather than an empty result. Lite derives the graph at runtime on every call — no cache file, nothing is ever written; there is no rebuild/verify action here (those manage the full package's assets/graph.jsonl cache).`,
  context_pocket_log_append: `Append a new T-block to log.md. Auto-assigns T-ID, updates index. Always use this instead of manually editing log.md. Pass user as the user's original request and action as '<operation> <repo-relative file path> — <result>', naming every changed file. User and Action are required by verify; a missed section still appends with a runnable context_pocket_log_amend fix, which must be followed by context_pocket_verify. Omit when unless the user stated a different time; the default is the write clock. Lite has no write-time conflict gate (that engine lives in the full package); pass conflicts manually if you know of one.`,
  context_pocket_log_amend: `Fill missing sections of an existing T-block (e.g. add the User / Action that verify flags as an ERROR). Only fills sections that are absent; NEVER overwrites existing content — history is preserved verbatim. New sections are inserted in canonical order. Action uses '<operation> <repo-relative file path> — <result>'. Run verify again after the repair. when only fills or upgrades the WHEN line (never overwrites a precise recorded instant/range; start a T<n>-fix block to correct history).`,
  context_pocket_diff: `Compare two turns and report what changed between them (exclusive of T-a, inclusive of T-b): requirements opened / completed / cancelled, ADRs added, and files added / removed / modified from the two Action sections. Archived turns are comparable too; either T-id missing is an error.`,
  context_pocket_handoff: `Derive handoff.md — a three-tier handoff view: "0 · Start here" (identity, state, 🔒 red lines, ❓ open questions, next steps and a STOP CONDITION that says when the agent may start), "1 · On demand" (sourced node chains, recent turns, current-only ADRs, capped code map), "2 · Pointers". Superseded ADRs are pruned; every section is capped and reports what was omitted. Also updates the handoff.md line in index.md. Pure derivation, safe to regenerate; the truth stays in the markdown sources. Marked STALE as soon as a newer T-block lands.`,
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
