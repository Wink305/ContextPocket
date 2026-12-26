# Quick start

Goal: in 30 minutes get through "create a pocket → record a turn → compile context → gate the work → wire up MCP", and know how to read each output.

```mermaid
flowchart LR
  A["1 Get the executable<br/>Release zip or clone + npm link"] --> B["2 bootstrap<br/>existing pocket = successful no-op"]
  B --> C["3 log append<br/>T-blocks are append-only"]
  C --> D["4 status / verify / review<br/>state and health"]
  D --> E["5 pack + preflight<br/>compile context, gate the work"]
  E --> F["6 Wire up MCP<br/>same capability over stdio"]
  F --> G["7 Multi-agent (optional)<br/>dispatch → append → merge"]
  G --> H["9 Next steps<br/>concepts / command table / protocol"]
```

## 0. Prerequisites

| Item | Requirement |
|---|---|
| Node | quan / yuan `>=18`; xi `>=14` |
| Permissions | Read and write access to the target project directory |
| Git | Optional; `preflight` reads working-tree state and also works outside a Git repository |
| Dependencies | None. ContextPocket has zero runtime dependencies and needs no `npm install` |

## 1. Get the executable

Pick one:

```bash
# A. GitHub Release archives (recommended for users)
#    One tag, ContextPocket-4.0-v1, carries the Xi / Quan / Yuan / yuan-wb archives
#    Unzip and work from the extracted folder.

# B. Clone and link locally (recommended if you will change code)
git clone https://github.com/Wink305/ContextPocket.git
cd ContextPocket
npm link        # exposes context-pocket-quan and context-pocket-quan-mcp
```

Linking is optional: every command below can replace `context-pocket-quan` with `node /path/to/ContextPocket/bin/context-pocket.js`.

## 2. Create the pocket

```bash
context-pocket-quan bootstrap --dir /path/to/your/project
```

What happens:

- `ContextPocket/` is created with the core Markdown files (`log.md`, `state.md`, `requirements.md`, `decisions.md`, `preferences.md`, `absolute.md`, `code-map.md`, `index.md`, `readme.md`, `config.md`).
- **An existing pocket is a successful no-op (exit code 0); nothing is overwritten.**
- The project is registered in `~/.contextpocket/hub.json` by default; pass `--no-hub` to skip registration for that one call.

## 3. Record a turn

```bash
context-pocket-quan log append \
  --gist "Add refresh token rotation to the token service" \
  --user "Add refresh token rotation" \
  --action "edit src/token.js — rotate and extend expiry" \
  --tags "auth,token" \
  --dir /path/to/your/project
```

The shape written to `log.md` (format details in [Pocket format v2](format-spec.en.md)):

```text
--- SESSION: 2026-12-26 ---

## T1 · Add refresh token rotation to the token service · [auth] [token]
--- WHEN: 2026-12-26 11:30 ---

### User
- Add refresh token rotation

### Action
- edit src/token.js — rotate and extend expiry
```

Three rules to remember: `T<n>` increases forever, blocks are append-only, and corrections go into `T<n>-fix` instead of editing an old block.

## 4. Status and health

```bash
context-pocket-quan status --dir /path/to/your/project     # current status summary
context-pocket-quan verify --dir /path/to/your/project     # structure and safety checks
context-pocket-quan review --check --json --dir /path/to/your/project
```

A non-zero exit from `verify` means an ERROR was found; it also scans for credential-like values (defence in depth, not a guarantee).

## 5. Compile context and gate the work

```mermaid
flowchart TD
  S["One snapshot<br/>workingTree + quality + contract"] --> Q{"Do hard constraints fit<br/>red lines / veto / unresolved failure / blocking conflicts"}
  Q -- "no" --> STOP["STOP<br/>every omitted constraint is listed"]
  Q -- "yes" --> G{"Quality gate and contract complete"}
  G -- "gaps" --> ASK["ASK<br/>fill the gaps named in reasonCodes"]
  G -- "complete" --> GO["GO<br/>work may start"]
```

```bash
context-pocket-quan pack "token refresh behavior" --audit --dir /path/to/your/project
context-pocket-quan preflight "token refresh behavior" --json --dir /path/to/your/project
```

`pack` returns a budgeted context where every evidence item carries a source citation; `--audit` explains coverage and budget trade-offs.

`preflight --json` is three checks on one snapshot. Key fields:

| Field | Meaning |
|---|---|
| `verdict` | `GO` / `ASK` / `STOP` |
| `reasonCodes` | Why that verdict |
| `snapshotId` | Snapshot identity the verdict is bound to |
| `workingTree` | Git state (`not_git_repository` is a valid value) |
| `quality` | Memory quality gate (`memory-quality/1`) |

Hard constraints (red lines, `[veto]`, unresolved `[failure]`, blocking conflicts) get a reserved budget share and are never silently truncated; if they do not fit, the verdict is `STOP` and every omitted constraint is listed.

## 6. Wire up MCP

```json
{
  "mcpServers": {
    "context-pocket-quan": {
      "command": "node",
      "args": ["/absolute/path/to/ContextPocket/mcp-server.js"]
    }
  }
}
```

Yuan uses `lang/mcp-server-yuan.js` (55 tools); the WorkBuddy plugin uses `integrations/workbuddy/scripts/cp.js mcp` (also Yuan's 55 tools).

Self-check:

```bash
npm run smoke        # in-repo MCP protocol smoke test
```

## 7. First multi-agent run (optional)

```bash
# The main agent dispatches a sub-agent
context-pocket-quan agent dispatch --agent ag_a1a1a1a1a1a1 --role researcher \
  --scope '{"write":{"eventTypes":["assert-note","annotate"],"claims":[],"files":[]}}' \
  --keys-dir <dir outside the repo> --json --dir /path/to/your/project

# The sub-agent writes only its own shard
context-pocket-quan agent append --agent ag_a1a1a1a1a1a1 --kind assert-note \
  --target note:token --value "access tokens live 15 minutes" \
  --keys-dir <dir outside the repo> --json --dir /path/to/your/project

# The main agent previews, approves, applies
context-pocket-quan agent merge --json --dir /path/to/your/project
context-pocket-quan agent merge --apply --approve --checkpoint --json --dir /path/to/your/project
```

Key points: **unmerged writes are invisible** (`pack` / `recall` / `graph` never read `inbox/`); `--apply` requires `--approve`; the keys directory must be outside the repository and cwd (default `~/.contextpocket/keys`). The full protocol is in [Agent protocol](AGENT-PROTOCOL.md).

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `bootstrap` says it already exists | Expected and idempotent; to start over use `archive --keep-last N` then bootstrap |
| `verify` reports duplicate T numbers | Two writers collided; `repair` renumbers only the headings and lists stale references |
| `preflight` keeps returning `ASK` | Read `reasonCodes`; usually the quality gate or a contract gap, not a broken command |
| `agent merge --apply` returns `APPROVAL_REQUIRED` | `--approve` is missing |
| `ROLE_REQUIRED` | The approver is not a signed human `owner` / `reviewer` |
| `SIGNING_KEY_MISSING` | Explicit `--actor` without a matching private key in the keys directory; or use `--no-sign` for an explicitly unsigned result |
| `SUBAGENT_EDITION_MISMATCH` | A sub-agent on the plugin path is not Yuan; do not work around it, it is a design constraint |

## 9. Next steps

- Vocabulary: [Core concepts](CONCEPTS.en.md)
- Full command table: [CLI and MCP](CLI-AND-MCP.en.md)
- Multi-agent: [Agent protocol](AGENT-PROTOCOL.md)
- Plugin: [WorkBuddy plugin](../integrations/workbuddy/README.md)

> TODO: terminal output samples for Windows / macOS / Linux (only Windows + Git Bash has been measured so far).
