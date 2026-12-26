# CLI and MCP reference

Two entry points, one capability set: CLI commands and MCP tools map one to one. This page gives the full tables and the shared conventions; semantics live in the topic pages.

## 1. Capability surface

```mermaid
flowchart LR
  U["You / an agent"] --> CLI["CLI commands"]
  U --> MCP["MCP tools (stdio)"]
  U --> WB["WorkBuddy plugin cp.js"]
  CLI --> Q["Quan: 41 commands ↔ 41 tools"]
  MCP --> Q
  WB --> Y["Yuan: 15 commands ↔ 55 tools"]
  Y -- "pocket &lt;name&gt; &lt;Quan command&gt;" --> Q
  X["Xi: 11 commands ↔ 11 tools"] -. "same pocket format v2" .-> Q
```

| Edition | CLI commands | MCP tools | Entry files |
|---|---:|---:|---|
| **xi** | 11 | 11 | `lite/bin/context-pocket-lite.js` / `lite/mcp-server.js` |
| **quan** | 41 | 41 | `bin/context-pocket.js` / `mcp-server.js` |
| **yuan** | 15 | 55 | `lang/bin/context-pocket-yuan.js` / `lang/mcp-server-yuan.js` |
| Plugin `4.0-yuan-wb-v1` | reuses yuan | reuses yuan's 55 | `integrations/workbuddy/scripts/cp.js` (`mcp`, or CLI forwarding) |

Yuan's 55 = 14 workspace tools + 41 `context_pocket_pocket_*` tools (fanned out from `pocket <name> <Quan command>`; the tool name joins command labels with `_` and replaces `-` with `_`). `help` is a meta command with no tool.

## 2. Quan commands (41)

```mermaid
flowchart TB
  R["Quan 41 commands"] --> S["Setup 3<br/>bootstrap / install-hook / uninstall-hook"]
  R --> I["Inspection 17<br/>status / verify / review / sync / recall / diff / search / pack / preflight / contract verify / why / graph / policy / scenario / memory-diagnostics / intent / check-conflicts"]
  R --> C["Compile 4<br/>frame / session / agent / proof"]
  R --> W["Write 9<br/>log append / log amend / absolute add / req add / decision add / state update / preferences update / code-map update / handoff"]
  R --> L["Long-term memory 5<br/>index / distill / import / merge / hub"]
  R --> M["Maintenance 3<br/>archive / repair / migrate"]
```

### Setup (3)

| Command | Purpose |
|---|---|
| `bootstrap` | Initialise `ContextPocket/` in a project (an existing pocket is a success) |
| `install-hook` | Install the git pre-commit hook (sync + verify) |
| `uninstall-hook` | Remove that hook |

### Inspection (17)

| Command | Purpose |
|---|---|
| `verify` | Structure and safety health check (`--drift` adds tree-scanning drift checks) |
| `review` | Read-only review of sourced corrections, conflicts, uncertain claims and possible staleness |
| `sync` | Git safety net: detect and auto-record unlogged changes |
| `status` | Current status summary |
| `recall <T-id>` | Show one T-block in full; without a T-id, `--since/--until/--from/--to` lists a window |
| `diff <Ta> <Tb>` | Compare two T-blocks (requirements / ADRs / files) |
| `search <kw>` | Search turns + ADRs + requirements + preferences + knowledge (`--type`, `--expand` for graph context) |
| `pack <task>` | Compile bounded task context (read-only; `--contract` adds a verifiable work contract) |
| `preflight` | Pre-work gate: working tree + memory quality + context contract (optional task argument) |
| `contract verify <file>` | Verify the embedded receipt of a `.ctxpack.md` against the current snapshot |
| `why <file>` | Reverse lookup; `--expand` follows related graph nodes |
| `graph` | Node graph: show / path / impact / timeline / diff / lint / stats / merkle / relations / rebuild / evidence / test-select / projection / drift / check / what-changed / dedupe, … |
| `policy` | Evaluate declarative rules from `policy.md` (`--init` writes a starter file) |
| `scenario` | Compare work-contract results on isolated scenario branches; never writes memory or Git |
| `memory-diagnostics` | Find stale sources, orphan references, duplicates and conflicts (`--propose` creates a reviewable ChangeSet) |
| `intent` | Local intent ledger: open / list / close |
| `check-conflicts` | Scan for conflicts across six dimensions |

### Compile (4)

| Command | Purpose |
|---|---|
| `frame` | Inspect compiled context frames: list / show / verify / audit / certify |
| `session` | Checkpoint, resume and verify task continuity (writes require `--record`) |
| `agent` | Multi-agent collaboration: dispatch / context / append / result / merge / status / conflicts / audit / inbox / council / cap |
| `proof` | Export, verify, quarantine-import and promote exchange proof packets (`proof-packet/v1` experimental) |

### Write (9)

| Command | Purpose |
|---|---|
| `log append` | Append a new T-block |
| `log amend <Tn>` | Fill missing sections of an existing block (never rewrites history) |
| `absolute add` | Append a 🔒 red-line entry |
| `req add` | Add a requirement |
| `decision add` | Add an ADR entry |
| `state update` | Update `state.md` (summary / next step / pitfall) |
| `preferences update` | Update `preferences.md` (key/value) |
| `code-map update` | Rescan the project, diff A/M/R/D, suggest descriptions and update `code-map.md` |
| `handoff` | Generate `handoff.md` |

### Long-term memory (5)

| Command | Purpose |
|---|---|
| `index` | Build or refresh the search index (`--rebuild` forces) |
| `distill` | Distil old turns into a digest; `--knowledge/--apply` promotes K notes; `--candidates/--propose/--rollback` reviews file relations |
| `import` | Import past agent sessions as T-blocks (claude-code / codex), or project WorkBuddy memory via `--from workbuddy` |
| `merge` | Merge another pocket: turns + ADRs + requirements + red lines + preferences (`--from`) |
| `hub` | Cross-project registry, read-only search and global preferences (`~/.contextpocket`) |

### Maintenance (3)

| Command | Purpose |
|---|---|
| `archive` | Archive old T-blocks into `log-archive.md` |
| `repair` | Renumber duplicate T-ids (multi-writer merge) and list stale references |
| `migrate` | Migrate the data format to a new version |

Total: 3 + 17 + 4 + 9 + 5 + 3 = 41.

## 3. Quan MCP tools (41)

| Group | Tools |
|---|---|
| Lifecycle | `context_pocket_bootstrap`, `context_pocket_install_hook`, `context_pocket_uninstall_hook`, `context_pocket_migrate`, `context_pocket_repair`, `context_pocket_archive` |
| Read | `context_pocket_status`, `context_pocket_verify`, `context_pocket_recall`, `context_pocket_diff`, `context_pocket_search`, `context_pocket_why`, `context_pocket_review`, `context_pocket_sync`, `context_pocket_hub` |
| Context | `context_pocket_pack`, `context_pocket_preflight`, `context_pocket_contract_verify`, `context_pocket_handoff`, `context_pocket_index` |
| Write | `context_pocket_log_append`, `context_pocket_log_amend`, `context_pocket_absolute_add`, `context_pocket_req_add`, `context_pocket_decision_add`, `context_pocket_state_update`, `context_pocket_preferences_update`, `context_pocket_code_map_update` |
| Graph and analysis | `context_pocket_graph`, `context_pocket_check_conflicts`, `context_pocket_policy`, `context_pocket_scenario`, `context_pocket_memory_diagnostics`, `context_pocket_intent` |
| New in 4.0 | `context_pocket_frame`, `context_pocket_session`, `context_pocket_agent`, `context_pocket_proof` |
| Import and merge | `context_pocket_distill`, `context_pocket_import`, `context_pocket_merge` |

## 4. Yuan commands (15) and tool mapping

| Command | Purpose |
|---|---|
| `workspace` | Initialise a workspace and register pockets |
| `merge` | Cross-pocket merge |
| `capture` | Capture workspace context |
| `map` | Repository map |
| `context` | Cross-pocket budgeted context |
| `recap` | Workspace recap |
| `audit` | Workspace health audit |
| `review` | Workspace review |
| `frame` | Compiled frames (pocket level) |
| `session` | Continuity (pocket level) |
| `agent` | Multi-agent (pocket level) |
| `consolidate` / `decay` / `forget` | Memory lifecycle operations (read-only plans by default) |
| `pocket <name> <Quan command>` | The only fan-out entry, covering all 41 Quan commands |
| `help` | Meta command with no tool |

On MCP: 14 workspace tools map to the same-named commands, plus 41 `context_pocket_pocket_*`.

## 5. Xi commands (11)

| Group | Commands |
|---|---|
| Setup | `bootstrap` |
| Inspection | `status`, `recall <T-id>`, `search <kw>`, `why <file>`, `diff <T-a> <T-b>`, `verify`, `graph` |
| Write | `log append`, `log amend`, `handoff` |

Xi keeps no disk cache and derives `graph` at read time; 11 commands / 11 tools is a hard baseline that must not drift upward.

## 6. Shared conventions

| Convention | Meaning |
|---|---|
| `--dir <path>` | Target project directory (required by most commands) |
| `--json` | Machine-readable output; failures also return structured error codes |
| `--keys-dir <path>` | Keys directory override (default `~/.contextpocket/keys`); must be outside the repository and cwd |
| `--no-sign` | Explicitly unsigned; the signature field is `null` and verifiers treat it as unsigned |
| `--apply` / `--approve` | The two gates for writes: preview first, then approve explicitly |
| Exit codes | `0` success; `1` failure or rejection; `2` valid but unsigned / unpinned (offline verification semantics) |
| Help | `context-pocket-quan help [command]` |
| Environment | `CONTEXTPOCKET_HOME` (hub location), `CONTEXTPOCKET_KEYS_DIR`, `CONTEXTPOCKET_SEMANTIC_PROVIDER`, `CONTEXT_POCKET_SUBAGENT_EDITION` (plugin path) |

## 7. Common rejection codes

| Code | Meaning |
|---|---|
| `APPROVAL_REQUIRED` | A write lacks `--approve` |
| `ROLE_REQUIRED` | The approver is not a signed human `owner` / `reviewer` |
| `APPROVAL_NOT_HUMAN` | The approver is not human |
| `SIGNING_KEY_MISSING` | An actor was named but no matching private key exists in the keys directory |
| `SCOPE_VIOLATION` | Outside the cap's event types / claims / files |
| `CAP_REVOKED` / `CAP_EXPIRED` | The cap is revoked / expired |
| `SUBAGENT_EDITION_MISMATCH` | A sub-agent on the plugin path is not Yuan |
| `EVENT_ID_CONFLICT` | Same eventId, different content |
| `SHARD_CHAIN_BROKEN` | The shard hash chain is damaged |
| `CHECKPOINT_MISMATCH` | The pinned checkpoint does not match the bundle |
| `E_PROVIDER_*` | Provider contract errors (IO / non-determinism / strength / provenance / limit / timeout / crash) |
| `WORKBUDDY_USER_MEMORY_DENIED` | An attempt to import user-level memory or a `*_memory.md` file |

> TODO: the full flag list per command (today `help <command>` is authoritative; this page documents semantics only).
