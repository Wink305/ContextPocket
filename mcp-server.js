#!/usr/bin/env node
'use strict';

/**
 * ContextPocket MCP Server
 *
 * Exposes ContextPocket tools via the Model Context Protocol (MCP).
 * Zero-dependency implementation using stdio transport.
 *
 * Usage (in MCP config):
 *   {
 *     "command": "node",
 *     "args": ["path/to/mcp-server.js"],
 *     "cwd": "<project-root>"
 *   }
 */

const path = require('path');
const fs = require('fs');
const { findPocketDir, readConfig, stripPlaceholders, toTId, intOption, getProjectRoot } = require('./lib/core');
const { POCKET_DIR_NAME } = require('./lib/constants');
const { parseAll } = require('./lib/parser');
const { buildContextPack, buildContract } = require('./lib/context-pack');
const { buildCapsule } = require('./lib/context-capsule');
const { verifyCtxpack } = require('./lib/context-contract');
const { buildPreflight } = require('./lib/preflight');
const contextCompiler = require('./lib/context-compiler');
const contextFrame = require('./lib/context-frame');
const contextCover = require('./lib/context-cover');
const memorySnapshot = require('./lib/memory-snapshot');
const { reviewMemory } = require('./lib/memory-ir');
const { checkMemoryQuality } = require('./lib/memory-quality');
const { prepareChangeSet, previewChangeSet, applyChangeSet } = require('./lib/memory-changeset');
const { listChangedFiles, listDiffFiles } = require('./lib/working-tree');
const graphQuery = require('./lib/graph-query');
const policy = require('./lib/policy');
const scenarioAnalysis = require('./lib/scenario-analysis');
const memoryDiagnostics = require('./lib/memory-diagnostics');
const intentLedger = require('./lib/intent');
const sessionKernel = require('./lib/session-kernel');
const agentMerge = require('./lib/agent-merge');

// MCP 是常驻进程：同一个口袋的 parseAll 结果按源文件签名缓存，减少大口袋重复解析。
// CLI 不加这行，短命进程不做额外工作。
require('./lib/parser').enableParseCache();
const { verify } = require('./lib/validator');
const {
  appendLogBlock,
  amendLogBlock,
  addRequirement,
  addDecision,
  addAbsoluteEntry,
  generateHandoff,
  archiveLog,
  updateState,
  updatePreferences,
  updateCodeMap,
} = require('./lib/writer');
const { bootstrap } = require('./lib/bootstrap');
const { recall, recallWindow, diff, searchAny, why, checkConflicts, resolveRankMode } = require('./lib/query');
const {
  buildContext,
  formatContextLines,
  graphQueryOptions,
  expandGraph,
  searchNodeIds,
  formatExpansionLines,
  readGraph,
  writeGraphCache,
  verifyGraphCache,
} = require('./lib/links');
const { runMigration, listMigrations } = require('./lib/migrate');
const { repairLogIds } = require('./lib/repair');
const { describeWhen, describeWhenLine } = require('./lib/when');
const { installPreCommitHook, uninstallPreCommitHook } = require('./lib/hooks');
const { sync: syncPocket } = require('./lib/sync');
const { buildIndex } = require('./lib/indexer');
const { distill } = require('./lib/distill');
const distillCandidates = require('./lib/distill-candidate');
const { deriveFileRelations } = require('./lib/file-relations');
const { importSession } = require('./lib/importer');
const { sectionFields, turnFields, hasAnySection, textOption, toList, stateUpdateFields } = require('./lib/fields');
const { afterWrite } = require('./lib/lifecycle');
const { TOOL_DESCRIPTIONS, SERVER_INSTRUCTIONS, firstUseSteps } = require('./lib/help');
const {
  getHubDir,
  getHubFile,
  registerProject,
  removeProject,
  listProjects,
  findProjects,
  setGlobalPref,
  getGlobalPref,
  searchProjects,
} = require('./lib/userhub');

// ============================================================
// 版本
// ============================================================

// package.json 是版本的唯一来源（lib/version.js），CLI 的 --version 读同一处。
const { pkgVersion } = require('./lib/version');
const { startServer } = require('./lib/mcp-runtime');
const SERVER_VERSION = pkgVersion().version;

// ============================================================
// MCP stdio transport
// ============================================================
// 换行分隔 JSON-RPC、initialize / ping / tools/list / tools/call、批量与错误封套
// 统一由 lib/mcp-runtime.js 提供；本文件只保留 quan 的工具 schema 与 dispatch。

// ============================================================
// 工具定义
// ============================================================

const TOOLS = [
  // --- Setup ---
  {
    name: 'context_pocket_bootstrap',
    description: TOOL_DESCRIPTIONS.context_pocket_bootstrap,
    inputSchema: {
      type: 'object',
      properties: {
        projectType: {
          type: 'string',
          description: 'Project type: frontend/backend/fullstack/data/mobile (auto-detected if not specified)',
        },
        mode: {
          type: 'string',
          enum: ['full', 'lite'],
          description: 'full = all 10 core files; lite = 5 core files only',
          default: 'full',
        },
        language: {
          type: 'string',
          enum: ['zh', 'en'],
          description: 'Default language for tags and prompts',
          default: 'zh',
        },
        gitignore: {
          type: 'boolean',
          description: 'true = ignore ContextPocket/ in .gitignore (default); false = commit ContextPocket/ to sync across machines via git',
          default: true,
        },
        noHub: {
          type: 'boolean',
          description: 'Do not register this project during this bootstrap call. Default false = register it. Later writes may still register or update the project\'s hub entry.',
          default: false,
        },
      },
    },
  },
  // --- Inspection ---
  {
    name: 'context_pocket_status',
    description: TOOL_DESCRIPTIONS.context_pocket_status,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'context_pocket_verify',
    description: TOOL_DESCRIPTIONS.context_pocket_verify,
    inputSchema: {
      type: 'object',
      properties: {
        quiet: {
          type: 'boolean',
          description: 'Only show errors and warnings',
          default: false,
        },
        drift: {
          type: 'boolean',
          description: 'Enable the two tree-scanning drift checks: log-cognition-drift (paths in recent T-blocks vs working tree) and code-newer-than-log (files modified after the last record). Slower (walks the project tree).',
          default: false,
        },
        driftLastN: {
          type: 'number',
          description: 'When drift=true, how many recent T-blocks to compare (default: 5). Same window as CLI `verify --drift-last-n`; the older name lastN is still accepted.',
          default: 5,
        },
        lastN: {
          type: 'number',
          description: 'Deprecated alias for driftLastN in this tool (in context_pocket_sync lastN means something else).',
          default: 5,
        },
      },
    },
  },
  {
    name: 'context_pocket_recall',
    description: TOOL_DESCRIPTIONS.context_pocket_recall,
    inputSchema: {
      type: 'object',
      properties: {
        tId: {
          type: 'integer',
          description: 'T-block ID number. Omit it and pass a time window instead to list the turns in that window. Cannot be combined with a window.',
        },
        sinceT: {
          type: 'number',
          description: 'Window mode — only turns with T-id >= this number (CLI equivalent: --since)',
        },
        untilT: {
          type: 'number',
          description: 'Window mode — only turns with T-id <= this number (CLI equivalent: --until)',
        },
        fromDate: {
          type: 'string',
          description: 'Window mode — only turns whose WHEN is on or after this day (YYYY-MM-DD; CLI equivalent: --from)',
        },
        toDate: {
          type: 'string',
          description: 'Window mode — only turns whose WHEN is on or before this day (YYYY-MM-DD; CLI equivalent: --to)',
        },
        limit: {
          type: 'number',
          description: 'Window mode — turns per page (default 50; 0 = all). CLI equivalent: --limit',
          default: 50,
        },
        offset: {
          type: 'number',
          description: 'Window mode — turns to skip before the page (CLI equivalent: --offset)',
          default: 0,
        },
        withContext: {
          type: 'boolean',
          description: 'Single-turn mode only — append read-only inbound context derived from links (who referenced this turn, later changes to the same files, related ADRs). CLI equivalent: --with-context. Cannot be combined with a window.',
          default: false,
        },
        rank: {
          type: 'boolean',
          description: 'With withContext: order each inbound bucket by graph relevance (personalized PageRank from this turn) instead of the default type order. Requires withContext. CLI equivalent: --rank.',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_diff',
    description: TOOL_DESCRIPTIONS.context_pocket_diff,
    inputSchema: {
      type: 'object',
      required: ['tA', 'tB'],
      properties: {
        tA: {
          type: 'integer',
          description: 'Earlier T-block ID',
        },
        tB: {
          type: 'integer',
          description: 'Later T-block ID',
        },
      },
    },
  },
  {
    name: 'context_pocket_search',
    description: TOOL_DESCRIPTIONS.context_pocket_search,
    inputSchema: {
      type: 'object',
      required: ['keyword'],
      properties: {
        keyword: {
          type: 'string',
          description: 'Keyword to search for',
        },
        limit: {
          type: 'number',
          description: 'Maximum matches to return (default 50; 0 = every match). CLI equivalent: --limit',
          default: 50,
        },
        offset: {
          type: 'number',
          description: 'Matches to skip before returning, for paging (CLI equivalent: --offset)',
          default: 0,
        },
        noIndex: {
          type: 'boolean',
          description: 'Skip the cached inverted index and scan the markdown (CLI equivalent: --no-index). Use to cross-check index freshness.',
          default: false,
        },
        sinceT: {
          type: 'number',
          description: 'Time window — only turns with T-id >= this number (CLI equivalent: --since)',
        },
        untilT: {
          type: 'number',
          description: 'Time window — only turns with T-id <= this number (CLI equivalent: --until)',
        },
        fromDate: {
          type: 'string',
          description: 'Time window — only turns whose WHEN is on or after this day (YYYY-MM-DD; CLI equivalent: --from)',
        },
        toDate: {
          type: 'string',
          description: 'Time window — only turns whose WHEN is on or before this day (YYYY-MM-DD; CLI equivalent: --to)',
        },
        types: {
          type: 'string',
          description: 'Comma-separated type filter: T, FIX, ADR, R, pref, K (CLI equivalent: --type)',
        },
        expand: {
          type: 'integer',
          minimum: 1,
          maximum: 3,
          description: 'Expand graph context by 1–3 hops (CLI equivalent: --expand)',
        },
        asOf: {
          type: 'integer',
          minimum: 0,
          description: 'Filter graph context to facts valid at this T-id; requires expand (CLI equivalent: --as-of)',
        },
        rank: {
          type: ['boolean', 'string'],
          description: 'Default: field-weight order (unchanged). "bm25" orders the matches by BM25. true / "graph" orders expanded graph context by relevance and requires expand (CLI equivalent: --rank [bm25|graph]).',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_review',
    description: TOOL_DESCRIPTIONS.context_pocket_review,
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum findings to return (default 50)',
          default: 50,
        },
        pocket: { type: 'string', description: 'Target one pocket; required for a ChangeSet' },
        check: {
          type: 'boolean',
          description: 'Apply the deterministic memory-quality gate; heuristic conflicts remain advisory.',
          default: false,
        },
        diffBase: {
          type: 'string',
          description: 'Optional Git branch, tag or commit; scope advisory findings to files changed in diffBase...HEAD.',
        },
        mergeChangesets: {
          type: 'boolean',
          description: 'Also load ChangeSet proposals recorded by agent merge plans (4.0 M3).',
          default: false,
        },
        mergePlan: {
          type: 'boolean',
          description: 'Alias of mergeChangesets: include merge-plan ChangeSet proposals in the review output.',
          default: false,
        },
        changeSet: {
          type: 'object',
          description: 'Propose exact source-text replacements for preview. When base hashes are absent, the server binds the proposal to the current source snapshot and returns a prepared ChangeSet; send that exact object back with apply=true and approvedIds after explicit approval.',
          properties: {
            schema: { type: 'string' },
            id: { type: 'string' },
            createdAt: { type: 'string' },
            base: { type: 'object', additionalProperties: { type: 'string' } },
            changes: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  file: { type: 'string' },
                  before: { type: 'string' },
                  after: { type: 'string' },
                  rationale: { type: 'string' },
                  evidence: { type: 'array', items: { type: 'string' } },
                },
                required: ['file', 'before', 'after', 'rationale', 'evidence'],
              },
            },
          },
          required: ['changes'],
        },
        apply: {
          type: 'boolean',
          description: 'Apply only the ids in approvedIds. Requires a prepared ChangeSet and explicit approvals.',
          default: false,
        },
        approvedIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Per-change ids explicitly approved for application.',
        },
      },
    },
  },
  {
    name: 'context_pocket_pack',
    description: TOOL_DESCRIPTIONS.context_pocket_pack,
    inputSchema: {
      type: 'object',
      required: ['task'],
      properties: {
        task: {
          type: 'string',
          description: 'Task description or search phrase used to retrieve relevant memory evidence',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum matching items to consider (default 12)',
          default: 12,
        },
        maxChars: {
          type: 'integer',
          minimum: 256,
          maximum: 100000,
          description: 'Maximum rendered context pack size in Unicode code points, not model tokens (default 6000)',
          default: 6000,
        },
        maxTokens: {
          type: 'integer',
          minimum: 64,
          maximum: 200000,
          description: 'Optional provider-neutral estimated token ceiling; not an exact model tokenizer count',
        },
        expand: {
          type: 'integer',
          minimum: 1,
          maximum: 3,
          description: 'Optionally add graph neighbors up to 1–3 hops, with sourced evidence paths',
        },
        trust: {
          type: 'boolean',
          description: 'Include source-backed trust signals. Later edits to related files are review suggestions, not proof that a memory is stale.',
          default: false,
        },
        audit: {
          type: 'boolean',
          description: 'Return source coverage, inclusion/exclusion rationales, budget costs and leave-one-out replacement estimates.',
          default: false,
        },
        semantic: {
          type: 'boolean',
          description: 'Opt into hybrid BM25 + local semantic retrieval; requires a trusted local provider configured on the server process.',
          default: false,
        },
        noIndex: {
          type: 'boolean',
          description: 'Search Markdown directly instead of using the derived index',
          default: false,
        },
        noDiff: {
          type: 'boolean',
          description: 'Do not inspect current Git working-tree changes for historical file context',
          default: false,
        },
        contract: {
          type: 'boolean',
          description: 'Emit a 3.6 work contract (hard constraints + open questions + GO/ASK/STOP + embedded receipt) instead of a plain pack. Read-only: no index or graph cache refresh.',
          default: false,
        },
        hardBudgetRatio: {
          type: 'number',
          minimum: 0.05,
          maximum: 1,
          description: 'With contract: share of the character budget reserved for hard constraints (default 0.4)',
        },
        capsule: {
          type: 'boolean',
          description: 'Emit a 3.9 context capsule (context-capsule/v1): sourced blocks with dual byte/token budget, every item anchored, hard constraints never trimmed. Refuses with MISSING_HARD_CONSTRAINT when the pocket has no red lines. Read-only.',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_frame',
    description: TOOL_DESCRIPTIONS.context_pocket_frame,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'show', 'verify', 'audit', 'certify'],
          description: 'Frame action: list / show / verify / audit / certify',
        },
        frameId: { type: 'string', description: 'Saved frame id (frame_<24 hex>)' },
        file: { type: 'string', description: 'Path to a saved frame artifact JSON file' },
        level: { type: 'integer', minimum: 1, maximum: 3, description: 'Verification level 1/2/3 (default 1)' },
        obligationId: { type: 'string', description: 'Obligation id for action=audit' },
        task: { type: 'string', description: 'Task text for action=certify when no saved frame exists' },
        backend: { type: 'string', enum: ['prompt', 'frame', 'capsule'], description: 'Compiler backend for task certify' },
        profile: { type: 'string', description: 'model-profile/v1 JSON path or "default"' },
        maxTokens: { type: 'integer', minimum: 1, description: 'Optional effective token ceiling override' },
        save: { type: 'boolean', description: 'With task certify: save frame artifact under .contextpocket/frames/' },
        noCache: { type: 'boolean', description: 'Skip derived CIR cache during compile' },
      },
    },
  },
  {
    name: 'context_pocket_session',
    description: TOOL_DESCRIPTIONS.context_pocket_session,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['checkpoint', 'resume', 'continuity', 'verify', 'epistemic', 'preflight'],
          description: 'Session action; all actions are read-only unless record=true',
        },
        taskId: { type: 'string', description: 'Task id (task_<12 hex>)' },
        from: { type: 'string', description: 'Task id or .ctxsession.md path' },
        at: { type: 'string', description: 'T-block number for action=epistemic' },
        subject: { type: 'string', description: 'Anchor or subject identifier for action=epistemic' },
        goal: { type: 'string', description: 'Goal for a new task (action=checkpoint)' },
        profile: { type: 'string', description: 'model-profile/v1 JSON path or "default"' },
        record: { type: 'boolean', description: 'Explicitly append a task event or persist the derived capsule/certificate' },
        reason: { type: 'string', description: 'Checkpoint reason (action=checkpoint)' },
        actor: { type: 'string', description: 'Explicit event actor (write actions)' },
        answers: {
          type: 'array',
          items: {
            type: 'object',
            required: ['questionId', 'text', 'citedAnchors'],
            properties: {
              questionId: { type: 'string' },
              text: { type: 'string' },
              citedAnchors: { type: 'array', items: { type: 'string' } },
            },
            additionalProperties: false,
          },
          description: 'Answers with citations (action=continuity)',
        },
        modelName: { type: 'string', description: 'Recorded model name for a continuity certificate' },
        adapter: { type: 'string', enum: ['stub', 'mcp', 'cli'], description: 'Answer adapter for a continuity certificate' },
        callId: { type: 'string', description: 'Recorded model call identifier' },
        issuedAt: { type: 'string', description: 'Optional ISO-8601 certificate timestamp' },
        issuer: { type: 'string', description: 'Certificate issuer label' },
      },
    },
  },
  {
    name: 'context_pocket_agent',
    description: TOOL_DESCRIPTIONS.context_pocket_agent,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['dispatch', 'context', 'append', 'result', 'merge', 'status', 'conflicts', 'audit', 'inbox', 'council', 'cap'],
          description: 'Agent action: dispatch / context / append / result / merge / status / conflicts / audit / inbox / council / cap',
        },
        capAction: { type: 'string', enum: ['issue', 'revoke', 'list'], description: 'Cap action for action=cap' },
        agentId: { type: 'string', description: 'Agent id (ag_<12 hex>)' },
        role: { type: 'string', enum: ['researcher', 'implementer', 'reviewer', 'tester'], description: 'Agent role (dispatch / cap issue)' },
        taskId: { type: 'string', description: 'Task id (task_<12 hex>)' },
        leaseId: { type: 'string', description: 'Lease id (lease_<16 hex>)' },
        parentCapId: { type: 'string', description: 'Parent cap for delegated issuance (attenuation enforced)' },
        capId: { type: 'string', description: 'Capability token id (cap_<16 hex>)' },
        scope: { type: 'object', description: 'Scope override for dispatch/cap issue' },
        budget: { type: 'object', description: 'Budget override for dispatch/cap issue' },
        ttlMinutes: { type: 'integer', minimum: 1, description: 'Validity window in minutes (dispatch/cap issue)' },
        keysDir: { type: 'string', description: 'Key directory override (default ~/.contextpocket/keys)' },
        kind: { type: 'string', description: 'memory-op/v1 kind for action=append' },
        target: { type: 'string', description: 'Target stable identity for action=append' },
        value: { description: 'Op value (object or string) for action=append' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'Evidence refs (append)' },
        anchors: { type: 'array', items: { type: 'string' }, description: 'Anchors (append)' },
        files: { type: 'array', items: { type: 'string' }, description: 'Files touched (append)' },
        seenTags: { type: 'array', items: { type: 'string' }, description: 'Observed add tags (unlink)' },
        reason: { type: 'string', description: 'Reason / audit note' },
        result: { type: 'object', description: 'agent-result/v1 envelope for action=result' },
        resultFile: { type: 'string', description: 'Path to agent-result/v1 JSON file for action=result' },
        resultId: { type: 'string', description: 'Stored result id (res_<16 hex>)' },
        apply: { type: 'boolean', description: 'Apply the merge plan (requires approve=true and a human approver)' },
        approve: { type: 'boolean', description: 'Explicit human approval for merge / conflict resolution' },
        assumeConcurrent: { type: 'boolean', description: 'Tentative merge plan only; never writes truth' },
        checkpoint: { anyOf: [{ type: 'boolean' }, { type: 'string' }], description: 'merge: boolean, append a signed journal-checkpoint/v1 after applying; audit verify: path to a signed journal-checkpoint/v1 JSON file to pin against the bundle' },
        actor: { type: 'string', description: 'Human approver actor id (human_<8 hex>)' },
        all: { type: 'boolean', description: 'List all conflicts including resolved/dismissed' },
        resolve: { type: 'string', description: 'Conflict node id to resolve (conflict:<16 hex>)' },
        resolution: { type: 'string', enum: ['choose-a', 'choose-b', 'merge', 'dismiss'], description: 'Conflict resolution kind' },
        text: { type: 'string', description: 'Merged text for resolution=merge' },
        strict: { type: 'boolean', description: 'Strict revocation-epoch check (audit)' },
        export: { type: 'string', description: 'Export ledger bundle (ledger-bundle/v1) to this file path for action=audit' },
        verify: { type: 'string', description: 'Verify a ledger bundle file offline for action=audit (no pocket required)' },
        offline: { type: 'boolean', description: 'Explicit offline verification flag (action=audit verify)' },
        key: { type: 'string', description: 'Pinned public key (base64url / ed25519:<16hex> / key file) for bundle or checkpoint verification' },
        noSign: { type: 'boolean', description: 'Explicitly record unsigned output (merge checkpoint, audit export, cap revoke)' },
        subagentEdition: { type: 'string', description: 'Sub-agent edition for dispatch (must be "yuan" when supplied in 4.0-yuan-wb; otherwise SUBAGENT_EDITION_MISMATCH)' },
        consistency: { type: 'string', enum: ['committed', 'own-writes', 'causal', 'bounded-stale'], description: 'Inbox consistency mode (action=inbox, default committed)' },
        k: { type: 'integer', minimum: 0, description: 'Merge batches of allowed lag for bounded-stale (action=inbox)' },
        councilMinutes: { type: 'object', description: 'council-minutes/v1 proposal document (action=council; proposalOnly must be true)' },
        councilFile: { type: 'string', description: 'Path to JSON file containing council-minutes/v1 or {councilMinutes} (action=council)' },
        councilId: { type: 'string', description: 'council_<12 hex> id when building minutes inline (action=council)' },
        topic: { type: 'string', description: 'Council topic (action=council)' },
        participants: { type: 'array', items: { type: 'string' }, description: 'Council participant ids (action=council)' },
        statements: { type: 'array', items: { type: 'object' }, description: 'Council statements [{agentId, text}] (action=council)' },
        conclusions: { type: 'array', items: { type: 'string' }, description: 'Council proposed conclusions (action=council)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'context_pocket_proof',
    description: TOOL_DESCRIPTIONS.context_pocket_proof,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['export', 'verify', 'import', 'promote'], description: 'Proof action: export / verify / import / promote (proof-packet/v1 experimental)' },
        root: { description: 'Root node id or array of ids for export' },
        roots: { type: 'array', items: { type: 'string' }, description: 'Root node ids for export' },
        claim: { type: 'string', description: 'Root claim node id for export' },
        maxHops: { type: 'integer', minimum: 0, description: 'Closure hop bound (default 2)' },
        budget: { type: 'object', description: 'Selection budget {maxNodes, maxEdges}' },
        pinnedIds: { type: 'array', items: { type: 'string' }, description: 'Extra node ids treated as pinned during minimization' },
        redactions: { type: 'array', items: {}, description: 'Redaction ids or {nodeId, reason} objects' },
        redact: { type: 'array', items: {}, description: 'Alias for redactions' },
        redactReason: { type: 'string', enum: ['pii', 'secret', 'third-party', 'policy'], description: 'Default redaction reason (default policy)' },
        frames: { type: 'array', items: {}, description: 'Inline frame bodies or {frame, certificate} objects' },
        sessions: { type: 'array', items: {}, description: 'Inline session capsule bodies or wrappers' },
        receipts: { type: 'array', items: { type: 'object' }, description: 'Inline receipt v1/v2 objects' },
        coverage: { type: 'object', description: 'Inline coverage certificate object' },
        frameFiles: { type: 'array', items: { type: 'string' }, description: 'Frame artifact JSON paths or saved frame ids' },
        sessionFiles: { type: 'array', items: { type: 'string' }, description: 'Session capsule paths or task ids' },
        receiptFiles: { type: 'array', items: { type: 'string' }, description: 'Receipt JSON file paths' },
        externalRefs: { type: 'array', items: { type: 'object' }, description: 'Explicit cross-packet external references' },
        sign: { type: 'boolean', description: 'Sign packet with Ed25519 (domain-separated)' },
        signingKey: { type: 'string', description: 'Path to Ed25519 private key file for signing' },
        keysDir: { type: 'string', description: 'Key directory override for local actor signing key' },
        actorId: { type: 'string', description: 'Issuer actor id (or local signing actor)' },
        workspace: { type: 'string', description: 'Issuer workspace label' },
        scopePockets: { type: 'array', items: { type: 'string' }, description: 'Packet scope.pockets list' },
        trustDomains: { type: 'array', items: { type: 'string' }, description: 'Packet scope.trustDomains list' },
        hideSourceRoot: { type: 'boolean', description: 'Set sourceGraphRoot/sourceLeafCount to null for high-sensitivity exports' },
        canaries: { type: 'array', items: { type: 'string' }, description: 'Extra canary strings that must not appear in exported bytes' },
        createdAt: { type: 'string', description: 'Deterministic ISO-8601 createdAt override (tests/reproducible exports)' },
        packet: { type: 'object', description: 'Packet object for verify or import' },
        file: { type: 'string', description: 'Packet file path (.ctxproof JSON or .ctxproof.md) for verify or import' },
        text: { type: 'string', description: 'Raw packet text for verify or import' },
        key: { type: 'string', description: 'Pinned public key (base64url / keyId / hex / PEM or JSON key file path)' },
        packetId: { type: 'string', description: 'Imported packet id (pkt_<24 hex>) for promote' },
        actor: { type: 'string', description: 'Signed human approver actor id for promote' },
        approve: { type: 'boolean', description: 'Explicit human approval flag required for promote' },
        approverRecord: { type: 'object', description: 'Explicit signed human actor record (alternative to actor lookup)' },
        anchor: { description: 'Local anchor string or array of anchors required for promote' },
        anchors: { type: 'array', items: { type: 'string' }, description: 'Alias for anchor list' },
        pocketDir: { type: 'string', description: 'Explicit pocket directory override (otherwise resolved from cwd)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'context_pocket_preflight',
    description: TOOL_DESCRIPTIONS.context_pocket_preflight,
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'Optional task description; omit for a global "may I start work" check without background retrieval',
        },
        maxChars: {
          type: 'integer',
          minimum: 256,
          maximum: 100000,
          description: 'Total contract budget in Unicode code points (default 6000)',
          default: 6000,
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum background items to consider (default 12)',
          default: 12,
        },
        hardBudgetRatio: {
          type: 'number',
          minimum: 0.05,
          maximum: 1,
          description: 'Share of the budget reserved for hard constraints (default 0.4)',
        },
      },
    },
  },
  {
    name: 'context_pocket_contract_verify',
    description: TOOL_DESCRIPTIONS.context_pocket_contract_verify,
    inputSchema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          description: 'Path to the .ctxpack.md file to verify',
        },
      },
    },
  },
  {
    name: 'context_pocket_why',
    description: TOOL_DESCRIPTIONS.context_pocket_why,
    inputSchema: {
      type: 'object',
      required: ['filePath'],
      properties: {
        filePath: {
          type: 'string',
          description: 'File path or partial path (e.g. "lib/parser.js" or "CHANGELOG.md")',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of T-blocks to return (default: 10)',
          default: 10,
        },
        expand: {
          type: 'integer',
          minimum: 1,
          maximum: 3,
          description: 'Expand graph context by 1–3 hops (CLI equivalent: --expand)',
        },
        asOf: {
          type: 'integer',
          minimum: 0,
          description: 'Filter graph context to facts valid at this T-id; requires expand (CLI equivalent: --as-of)',
        },
        rank: {
          type: 'boolean',
          description: 'With expand: order graph context by relevance (personalized PageRank from the file hits) instead of hop distance; requires expand (CLI equivalent: --rank)',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_check_conflicts',
    description: TOOL_DESCRIPTIONS.context_pocket_check_conflicts,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'context_pocket_graph',
    description: TOOL_DESCRIPTIONS.context_pocket_graph,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['view', 'rebuild', 'verify', 'show', 'path', 'impact', 'timeline', 'diff', 'lint', 'stats', 'merkle',
            'relations',
            'deps-of', 'evidence-for', 'claims-by-file', 'tests-for-claim', 'active-at', 'conflicts', 'orphans',
            'belief', 'drift', 'dedupe', 'check', 'why-not', 'what-changed',
            'evidence-ingest', 'test-select', 'projection', 'symbol-drift', 'evidence-list'],
          description: 'Legacy view/rebuild/verify and graph v2 show/path/impact/timeline/diff/lint queries; relations derives 3.9 relation-source/v1 file relations (affects/tests/depends-on, weak basis only proposed); deps-of/evidence-for/claims-by-file/tests-for-claim/active-at/conflicts/orphans run the 3.9 Query IR named queries (full-scan-reference truth path); 3.10 adds belief (propagated evidence strength, belief/v1), drift (read-only lifecycle drift, memory-lifecycle/v1; with shape=true computes symbol shapeDigest drift), dedupe (deterministic merge/downgrade/conflict proposals), check (invariant check with optional minimal core), why-not (minimal removal set for a target verdict), what-changed (attribute differences between frames, capsules, lifecycle views or contract documents). 4.0 M4 adds evidence-ingest (JUnit/TAP/coverage report -> test-evidence/v1 immutable run store), test-select (test-select/v1 conservative selection), projection (Symbol provider projection into derived evidence cache), symbol-drift (shapeDigest comparison), evidence-list (stored runs and symbol set summary).',
          default: 'view',
        },
        file: { type: 'string', description: 'evidence-ingest: path to JUnit/TAP/coverage report file' },
        report: { type: 'string', description: 'evidence-ingest: inline report text (alternative to file/reportPath)' },
        reportPath: { type: 'string', description: 'evidence-ingest: alias of file' },
        format: { type: 'string', enum: ['junit', 'tap', 'coverage'], description: 'evidence-ingest: report format (inferred from extension/content when omitted)' },
        run: { type: 'string', description: 'evidence-ingest: run label or run_<24hex> runId (deterministic when omitted)' },
        actor: { type: 'string', description: 'evidence-ingest: actor label recorded in test-evidence/v1' },
        sourceFile: { type: 'string', description: 'evidence-ingest: test source file path for provenance and staleness' },
        sourceHash: { type: 'string', description: 'evidence-ingest: sha256:... source hash override' },
        recordedAt: { type: 'string', description: 'evidence-ingest: ISO-8601 timestamp override (defaults to git HEAD commit time)' },
        key: { type: 'string', description: 'evidence-ingest: path to PEM Ed25519 private key for optional signing' },
        sign: { type: 'boolean', description: 'evidence-ingest: sign evidence (requires key)' },
        replace: { type: 'boolean', description: 'evidence-ingest: explicitly replace conflicting immutable runId record' },
        base: { type: 'string', description: 'test-select: git base ref (default HEAD)' },
        head: { type: 'string', description: 'test-select: head label recorded in output' },
        maxHops: { type: 'number', description: 'test-select: closure hop bound (default 3)' },
        jobs: { type: 'number', description: 'projection: parallel shard count (1/2/4/8 allowed, clamped)' },
        provider: { type: 'string', description: 'projection/evidence-ingest: provider id (default cp.symbols)' },
        providerDir: { type: 'string', description: 'projection/evidence-ingest: explicit provider directory' },
        shape: { type: 'boolean', description: 'drift: compute symbol shapeDigest drift instead of lifecycle drift' },
        whatChangedBefore: { type: 'object', description: 'what-changed only — first document (capsule / memory-lifecycle / contract)' },
        whatChangedAfter: { type: 'object', description: 'what-changed only — second document' },
        whatChangedBeforePath: { type: 'string', description: 'what-changed only — path to the first JSON document' },
        whatChangedAfterPath: { type: 'string', description: 'what-changed only — path to the second JSON document' },
        relations: { type: 'array', description: 'drift only — explicit relation entries [{status:"stale"|"retracted", from, to, reason}] to flag relation-stale drift' },
        maxIndependent: { type: 'number', description: 'belief only — cap on node-disjoint supporting paths (default 3)' },
        baseline: { type: 'object', description: 'drift only — explicit baseline (sourceHashes / view / capsule) to compare against' },
        baselinePath: { type: 'string', description: 'drift only — path to a baseline JSON file' },
        invariants: { type: 'array', description: 'check only — inline invariants array [{id, formula}] (default: built-in DEFAULT_INVARIANTS)' },
        invariantsPath: { type: 'string', description: 'check only — path to a JSON invariants file' },
        core: { type: 'boolean', description: 'check only — compute a minimal counterexample core for violated invariants (CLI: --core)', default: false },
        claim: { type: 'string', description: 'why-not: claim id or selector; evidence-ingest: comma-separated claim ids for explicit-ingested-binding verifies' },
        targetVerdict: { type: 'string', description: 'why-not only — desired derived verdict (e.g. supported, unsupported, disputed)' },
        relationType: {
          type: 'string',
          enum: ['documents', 'tests', 'configures', 'generated-from', 'depends-on', 'affects', 'owns'],
          description: 'relations only — filter by relation type (CLI equivalent: --type)',
        },
        relationStatus: {
          type: 'string',
          enum: ['proposed', 'confirmed', 'stale', 'retracted'],
          description: 'relations only — filter by lifecycle status (CLI equivalent: --status)',
        },
        relationBasis: {
          type: 'string',
          enum: ['explicit', 'structural', 'lexical', 'semantic'],
          description: 'relations only — filter by basis (CLI equivalent: --basis)',
        },
        nodeId: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        target: { type: 'string' },
        depth: { type: 'number', default: 3 },
        maxNodes: { type: 'number', default: 100 },
        maxVisited: { type: 'number', default: 1000 },
        scope: { type: 'string' },
        asOf: { type: 'string' },
        contractA: { type: 'string' },
        contractB: { type: 'string' },
        proof: { type: 'string', description: 'With action=merkle: inclusion proof for this node id (CLI equivalent: --proof)' },
        absent: { type: 'string', description: 'With action=merkle: exclusion proof for this node id (CLI equivalent: --absent)' },
        deep: { type: 'boolean', description: 'With action=verify: deep-check the 3.8 store projection instead of the JSONL cache (CLI equivalent: --deep)', default: false },
        type: {
          type: 'string',
          enum: ['modifies', 'mentions', 'references', 'decided-in', 'supersedes', 'last-changed',
            'tagged', 'opened-in', 'completed-in', 'implements'],
          description: 'view only — restrict edges to one type',
        },
        limit: {
          type: 'number',
          description: 'view only — max edges to return (default 100; 0 = all). CLI equivalent: --limit',
          default: 100,
        },
        explain: {
          type: 'boolean',
          description: 'impact only — return the grouped, evidence-backed impact report instead of the raw closure (CLI equivalent: --explain)',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_policy',
    description: TOOL_DESCRIPTIONS.context_pocket_policy,
    inputSchema: {
      type: 'object',
      properties: {
        init: {
          type: 'boolean',
          description: 'Write a starter policy.md when the file is absent (an existing policy file is never overwritten)',
          default: false,
        },
        strict: {
          type: 'boolean',
          description: 'Treat warn-severity violations as failures (CLI equivalent: --strict)',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_scenario',
    description: TOOL_DESCRIPTIONS.context_pocket_scenario,
    inputSchema: {
      type: 'object',
      properties: {
        scenario: {
          type: 'object',
          description: 'Scenario object with schema scenario/v1 and a branches array',
        },
        scenarioPath: {
          type: 'string',
          description: 'Path to a scenario JSON file (alternative to scenario)',
        },
        task: {
          type: 'string',
          description: 'Override scenario.task',
        },
        depth: { type: 'number', default: 3 },
        maxNodes: { type: 'number', default: 100 },
        maxVisited: { type: 'number', default: 1000 },
        overlay: {
          type: 'object',
          description: '3.10 Overlay mode (scenario-overlay/v1): mutations over the baseline graph; returns capsule-diff/v1 + belief delta per overlay, read-only and hypothetical',
        },
        overlays: {
          type: 'array',
          description: '3.10 Overlay mode — multiple overlay objects, each evaluated as a branch',
        },
        overlayPath: {
          type: 'string',
          description: '3.10 Overlay mode — path to an overlay JSON file (or array of overlays)',
        },
      },
    },
  },
  {
    name: 'context_pocket_memory_diagnostics',
    description: TOOL_DESCRIPTIONS.context_pocket_memory_diagnostics,
    inputSchema: {
      type: 'object',
      properties: {
        propose: {
          type: 'boolean',
          description: 'Build and preview a ChangeSet instead of only scanning (CLI equivalent: --propose)',
          default: false,
        },
        out: {
          type: 'string',
          description: 'Write the ChangeSet JSON to this path so it can be applied with context_pocket_review',
        },
        now: {
          type: 'string',
          description: 'Fixed createdAt for reproducible proposals',
        },
        outcome: {
          type: 'object',
          description: '3.10 Task Outcome (task-outcome/v1) — produces task feedback + a maintenance proposal; never writes memory',
        },
        outcomePath: {
          type: 'string',
          description: 'Path to a task-outcome JSON file',
        },
        capsule: {
          type: 'object',
          description: 'The context capsule (context-capsule/v1) the task was served with (required with outcome)',
        },
        capsulePath: {
          type: 'string',
          description: 'Path to a capsule JSON file',
        },
      },
    },
  },
  {
    name: 'context_pocket_intent',
    description: TOOL_DESCRIPTIONS.context_pocket_intent,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['open', 'list', 'close', 'caps', 'leases'] },
        intentId: { type: 'string' },
        claimId: { type: 'string' },
        author: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        baseSnapshotId: { type: 'string' },
        ttlMinutes: { type: 'number', default: 30 },
      },
    },
  },
  {
    name: 'context_pocket_sync',
    description: TOOL_DESCRIPTIONS.context_pocket_sync,
    inputSchema: {
      type: 'object',
      properties: {
        auto: {
          type: 'boolean',
          description: 'Auto-record unlogged staged files as a [auto] T-block',
          default: false,
        },
        dryRun: {
          type: 'boolean',
          description: 'Show the plan without writing anything',
          default: false,
        },
        lastN: {
          type: 'integer',
          description: 'Look back over the last N T-blocks when checking coverage',
          default: 5,
        },
      },
    },
  },
  // --- Write ---
  {
    name: 'context_pocket_log_append',
    description: TOOL_DESCRIPTIONS.context_pocket_log_append,
    inputSchema: {
      type: 'object',
      required: ['gist'],
      properties: {
        gist: {
          type: 'string',
          description: 'One-line summary of this turn',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags for this turn (e.g. 需求变更, 代码逻辑, Bug)',
        },
        author: {
          type: 'string',
          description: 'Who is recording this turn (CLI equivalent: --author) — your own agent id, '
            + 'not the user. Several agents share one ContextPocket/, so this is what makes two '
            + 'people\'s turns distinguishable after the fact; it lands in the block\'s ### Author '
            + 'section. Do not invent a value: omit it and the block simply has no author.',
        },
        user: {
          type: 'string',
          description: 'The user\'s original request, verbatim where possible (### User). Required by verify. '
            + 'Omitting it still appends the turn so P0 history is not lost, but returns a missing User '
            + 'warning; repair it immediately with context_pocket_log_amend.',
        },
        action: {
          type: 'string',
          description: 'What actually changed, as "<operation> <repo-relative file path> — <result>"; '
            + 'name every changed file here (### Action). Required by verify. Omitting it still appends '
            + 'with a warning and must be repaired with context_pocket_log_amend. There is no separate '
            + 'files field: a path outside Action is only weak "mentioned" evidence for why/sync.',
        },
        decisions: {
          type: 'string',
          description: 'Decisions or constraints from this turn',
        },
        commits: {
          type: 'string',
          description: 'Commit hashes created this turn (CLI equivalent: --commits)',
        },
        conflicts: {
          type: 'string',
          description: 'Conflicts with earlier decisions/preferences (CLI equivalent: --conflicts)',
        },
        attachments: {
          type: 'string',
          description: 'Attached files, stored under assets/ (CLI equivalent: --attachments)',
        },
        uncertain: {
          type: 'string',
          description: 'Points still needing user confirmation (CLI equivalent: --uncertain)',
        },
        pitfalls: {
          type: 'string',
          description: 'Pitfalls discovered (alias: pitfall)',
        },
        pitfall: {
          type: 'string',
          description: 'Alias of pitfalls',
        },
        preferences: {
          type: 'string',
          description: 'User preferences noted',
        },
        when: {
          type: 'string',
          description: 'When this turn happened (CLI equivalent: --when). Omit it to record the '
            + 'moment you are writing — that is the only time the tool can know for sure. '
            + 'Pass a value only when the user stated a different time: a range '
            + '("2026-10-03 09:00 → 11:30"), a single date ("2026-10-03"), or their verbatim '
            + 'words ("上周三下午"), which are stored as-is and never computed into a timestamp. '
            + 'Written as a --- WHEN: --- line in format v2 pockets. In a v1 pocket the line is '
            + 'not written (the block is still recorded) and the result text says why — run '
            + 'context_pocket_migrate { to: "latest" } first if the time matters.',
        },
        verify: {
          type: 'boolean',
          description: 'Run verify after appending',
          default: true,
        },
        conflictCheck: {
          type: 'boolean',
          description: 'Before writing, run the six-dimension conflict scan as if this block were '
            + 'already in log.md, and record whatever it newly finds in this block\'s Conflicts '
            + 'section with an [auto] prefix (CLI equivalent: --no-conflict-check to disable). '
            + 'Default true — an unrecorded conflict is invisible, since log.md is the only truth. '
            + 'It never blocks the write; findings are reported back so you can react.',
          default: true,
        },
      },
    },
  },
  {
    name: 'context_pocket_log_amend',
    description: TOOL_DESCRIPTIONS.context_pocket_log_amend,
    inputSchema: {
      type: 'object',
      required: ['tId'],
      properties: {
        tId: {
          type: 'integer',
          description: 'T-number of the block to amend (e.g. 7)',
        },
        author: {
          type: 'string',
          description: 'Fill a MISSING ### Author section (who recorded the turn). Like every other '
            + 'amend field, it never overwrites an author already on that block.',
        },
        user: {
          type: 'string',
          description: "The user's original request for that turn. Fills a missing ### User only; never overwrites an existing request.",
        },
        action: {
          type: 'string',
          description: 'What was done in that turn, using "<operation> <repo-relative file path> — <result>". '
            + 'Fills a missing ### Action only; never overwrites an existing Action.',
        },
        commits: {
          type: 'string',
          description: 'Commit hashes from that turn (comma-separated; CLI equivalent: --commits)',
        },
        decisions: {
          type: 'string',
          description: 'Decisions or constraints from that turn',
        },
        pitfalls: {
          type: 'string',
          description: 'Pitfalls from that turn (alias: pitfall)',
        },
        pitfall: {
          type: 'string',
          description: 'Alias of pitfalls',
        },
        preferences: {
          type: 'string',
          description: 'Preferences from that turn',
        },
        conflicts: {
          type: 'string',
          description: 'Conflicts from that turn',
        },
        uncertain: {
          type: 'string',
          description: 'Uncertain items from that turn',
        },
        attachments: {
          type: 'string',
          description: 'Attachment references from that turn',
        },
        when: {
          type: 'string',
          description: 'Time for that turn, same forms as context_pocket_log_append '
            + '(CLI equivalent: --when). Added only if the block has no time line, or replaces a '
            + 'day-only line left by the v1→v2 migration. A timestamp recorded at the time is '
            + 'history — amend refuses to overwrite it; record a correction as a new T<n>-fix turn.',
        },
      },
    },
  },
  {
    name: 'context_pocket_absolute_add',
    description: TOOL_DESCRIPTIONS.context_pocket_absolute_add,
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          description: "The user's requirement, saved verbatim",
        },
        gist: {
          type: 'string',
          description: 'Short summary used for conflict keyword matching (default: first sentence of text)',
        },
        tId: {
          type: 'integer',
          description: 'Associate with a specific T-number (default: next T to record — latest + 1)',
        },
      },
    },
  },
  {
    name: 'context_pocket_req_add',
    description: TOOL_DESCRIPTIONS.context_pocket_req_add,
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          description: 'Requirement description',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags for this requirement',
        },
        uncertain: {
          type: 'boolean',
          description: 'Mark as inferred/unconfirmed (❓)',
          default: false,
        },
        impl: {
          type: 'array',
          items: { type: 'string' },
          description: 'Files implementing this requirement',
        },
        status: {
          type: 'string',
          enum: ['Open', 'Done', 'Cancelled'],
          default: 'Open',
        },
      },
    },
  },
  {
    name: 'context_pocket_decision_add',
    description: TOOL_DESCRIPTIONS.context_pocket_decision_add,
    inputSchema: {
      type: 'object',
      required: ['title', 'context', 'options', 'decision'],
      properties: {
        title: {
          type: 'string',
          description: 'Decision title (e.g. "Use Express over NestJS")',
        },
        context: {
          type: 'string',
          description: 'Problem / what was on the table',
        },
        options: {
          type: 'string',
          description: 'Options considered (A / B / C with brief pros)',
        },
        decision: {
          type: 'string',
          description: 'Chosen option + why',
        },
        consequences: {
          type: 'string',
          description: 'What this locks in, what becomes harder',
        },
        supersedes: {
          type: 'string',
          description: 'Which ADR this supersedes (e.g. "ADR-1 + reason") or "none"',
          default: 'none',
        },
      },
    },
  },
  {
    name: 'context_pocket_handoff',
    description: TOOL_DESCRIPTIONS.context_pocket_handoff,
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['v2'],
          description: 'Opt in to handoff/v2 frontmatter with a session capsule pointer; omit to preserve the legacy output.',
        },
        maxTokens: {
          type: 'number',
          description: 'Approximate token budget for the generated view. Trims optional 1 · On demand subsections and Pointers; section 0 is never trimmed. Omit for the default uncapped view.',
        },
      },
    },
  },
  {
    name: 'context_pocket_state_update',
    description: TOOL_DESCRIPTIONS.context_pocket_state_update,
    inputSchema: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Current-state text that REPLACES the entire state.md Summary section by default. '
            + 'Set appendSummary=true to keep existing Summary lines and append this one instead. '
            + 'This does not rewrite any T-block or historical section.',
        },
        appendSummary: {
          type: 'boolean',
          description: 'Append summary to state.md Summary instead of replacing it (default false)',
          default: false,
        },
        nextStep: {
          type: 'string',
          description: 'Next step to append',
        },
        pitfall: {
          type: 'string',
          description: 'Pitfall to append (alias: pitfalls)',
        },
        pitfalls: {
          type: 'string',
          description: 'Alias of pitfall',
        },
      },
    },
  },
  {
    name: 'context_pocket_preferences_update',
    description: TOOL_DESCRIPTIONS.context_pocket_preferences_update,
    inputSchema: {
      type: 'object',
      required: ['key', 'value'],
      properties: {
        key: {
          type: 'string',
          description: 'Preference key (e.g. "coding style", "tooling")',
        },
        value: {
          type: 'string',
          description: 'Preference value',
        },
      },
    },
  },
  {
    name: 'context_pocket_code_map_update',
    description: TOOL_DESCRIPTIONS.context_pocket_code_map_update,
    inputSchema: {
      type: 'object',
      properties: {
        diff: {
          type: 'boolean',
          description: 'Report the A/M/R/D change list only; do not write code-map.md or refresh the scan cache',
          default: false,
        },
        autoSuggest: {
          type: 'boolean',
          description: 'Attach a description candidate per undescribed file, from the most recent log Action touching it',
          default: false,
        },
        apply: {
          type: 'boolean',
          description: 'Accept every autoSuggest candidate and write it into code-map.md (implies autoSuggest)',
          default: false,
        },
      },
    },
  },
  // --- Maintenance ---
  {
    name: 'context_pocket_archive',
    description: TOOL_DESCRIPTIONS.context_pocket_archive,
    inputSchema: {
      type: 'object',
      properties: {
        keepLast: {
          type: 'integer',
          description: 'Keep latest N T-blocks in log.md (default: config.md recent_keep)',
        },
        dryRun: {
          type: 'boolean',
          description: 'Show what would be archived, don\'t modify files',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_migrate',
    description: TOOL_DESCRIPTIONS.context_pocket_migrate,
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Target version, e.g. "v2" or "2"; "latest" (default) = newest version reachable in the registry',
        },
        dryRun: {
          type: 'boolean',
          description: 'Show migration plan, don\'t modify files',
          default: false,
        },
        list: {
          type: 'boolean',
          description: 'List available migrations without executing',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_repair',
    description: TOOL_DESCRIPTIONS.context_pocket_repair,
    inputSchema: {
      type: 'object',
      properties: {
        dryRun: {
          type: 'boolean',
          description: 'Show the renumber plan and the stale references without touching files',
          default: false,
        },
        applyRefs: {
          type: 'boolean',
          description: 'Rewrite stale standalone `T<n>` references in the pocket too. Default false: they are listed so a reader decides which of the two colliding blocks each one meant. This never renames attachment files or rewrites their names in the text — those arrive separately in `fileNames` with an `mv` command.',
          default: false,
        },
        author: {
          type: 'string',
          description: 'Sign the record block (who ran the repair). Omit it and the record block simply has no author.',
        },
      },
    },
  },
  // --- Git Hooks ---
  {
    name: 'context_pocket_install_hook',
    description: TOOL_DESCRIPTIONS.context_pocket_install_hook,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'context_pocket_uninstall_hook',
    description: TOOL_DESCRIPTIONS.context_pocket_uninstall_hook,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // --- Long-term memory ---
  {
    name: 'context_pocket_index',
    description: TOOL_DESCRIPTIONS.context_pocket_index,
    inputSchema: {
      type: 'object',
      properties: {
        rebuild: {
          type: 'boolean',
          description: 'Ignore the existing index and rebuild from scratch',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_distill',
    description: TOOL_DESCRIPTIONS.context_pocket_distill,
    inputSchema: {
      type: 'object',
      properties: {
        dryRun: {
          type: 'boolean',
          description: 'Report counts only, do not write the digest file',
          default: false,
        },
        recentKeep: {
          type: 'number',
          description: 'How many recent T-blocks in log.md count as "new" and are skipped (default: recent_keep from config.md)',
        },
        knowledge: {
          type: 'boolean',
          description: 'Also extract knowledge (K) candidates for ContextPocket/knowledge.md',
          default: false,
        },
        apply: {
          type: 'boolean',
          description: 'Write knowledge candidates to knowledge.md (default: report only)',
          default: false,
        },
        activate: {
          type: 'boolean',
          description: 'Promote validated drafts to active when applying (never automatic)',
          default: false,
        },
        kinds: {
          type: 'string',
          description: 'Comma-separated K kinds: concept, decision, how-to, pitfall, reference',
        },
        minSources: {
          type: 'number',
          description: 'Only keep K candidates with at least this many sources (default 1)',
          default: 1,
        },
        candidates: {
          type: 'boolean',
          description: '3.9: emit sourced distill-candidate/v1 candidates (read-only; never writes knowledge.md and never creates the knowledge layer)',
          default: false,
        },
        propose: {
          type: 'boolean',
          description: 'With candidates=true: prepare a memory-changeset for knowledge.md (one ChangeSet per candidate; requires the knowledge layer to already exist)',
          default: false,
        },
        candidate: {
          type: 'number',
          description: 'With candidates=true and propose=true: 1-based candidate index to turn into a single ChangeSet',
        },
        out: {
          type: 'string',
          description: 'With candidates=true: write candidates JSON (preview) or the single candidate ChangeSet (propose + candidate) to this path',
        },
        rollback: {
          type: 'string',
          description: 'Path to an applied ChangeSet JSON; returns a reverse ChangeSet to restore knowledge.md through review --changeset (explicit approval required)',
        },
        limit: {
          type: 'number',
          description: 'With candidates=true: maximum candidates to return (default 20)',
        },
      },
    },
  },
  {
    name: 'context_pocket_import',
    description: TOOL_DESCRIPTIONS.context_pocket_import,
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        file: {
          type: 'string',
          description: 'Path to the session .jsonl file (required for session import; optional single YYYY-MM-DD.md file for from=workbuddy)',
        },
        source: {
          type: 'string',
          enum: ['auto', 'claude-code', 'codex', 'workbuddy'],
          description: 'Session source (default: auto-detect); workbuddy imports project .workbuddy-ai/memory/YYYY-MM-DD.md',
          default: 'auto',
        },
        from: {
          type: 'string',
          enum: ['workbuddy'],
          description: 'Set from=workbuddy to one-way import project .workbuddy-ai/memory/YYYY-MM-DD.md (never touches ~/.workbuddy-ai/memory)',
        },
        sourceDir: {
          type: 'string',
          description: 'Project .workbuddy-ai/memory directory override for from=workbuddy (still refuses user ~/.workbuddy-ai/memory)',
        },
        date: {
          type: 'string',
          description: 'YYYY-MM-DD (or comma-separated dates) filter for from=workbuddy',
        },
        limit: {
          type: 'integer',
          description: 'Maximum turns to import (default: 100)',
          default: 100,
        },
        truncate: {
          type: 'integer',
          description: 'Max characters per imported field (default: 400)',
          default: 400,
        },
        dryRun: {
          type: 'boolean',
          description: 'Show what would be imported, do not write',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_merge',
    description: TOOL_DESCRIPTIONS.context_pocket_merge,
    inputSchema: {
      type: 'object',
      required: ['from'],
      properties: {
        from: {
          type: 'string',
          description: 'Path to the other ContextPocket/ (or its project root). Read-only source.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Plan only; write nothing',
        },
        includeArchive: {
          type: 'boolean',
          description: 'Also merge source log-archive.md turns into the target live log',
        },
        planId: { type: 'string', description: 'Plan identity returned by a dry-run preview' },
        baseSnapshotHash: { type: 'string', description: 'Target hash returned by the same preview' },
        approved: { type: 'boolean', description: 'Explicit approval to apply a stable-ID merge plan' },
      },
    },
  },
  {
    name: 'context_pocket_hub',
    description: TOOL_DESCRIPTIONS.context_pocket_hub,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'pref', 'remove', 'merge'],
          description: 'list = registered projects (default); search = read-only search across registered projects; pref = global preferences; remove = unregister this project; merge = merge a registered project into this one by name',
          default: 'list',
        },
        project: {
          type: 'string',
          description: 'Registered project name, directory basename or full path (action=merge)',
        },
        dryRun: {
          type: 'boolean',
          description: 'Plan the merge without writing (action=merge)',
          default: false,
        },
        includeArchive: {
          type: 'boolean',
          description: 'Also merge the source log-archive.md (action=merge)',
          default: false,
        },
        keyword: {
          type: 'string',
          description: 'Search keyword (action=search). Read-only: never writes indexes or hub.json',
        },
        limit: {
          type: 'integer',
          description: 'Max matches across projects (action=search; default 20, 0 = all)',
        },
        key: {
          type: 'string',
          description: 'Preference key (action=pref): with value sets it, alone reads it',
        },
        value: {
          type: 'string',
          description: 'Preference value (action=pref with key sets the global preference)',
        },
      },
    },
  },
];

// ============================================================
// 工具调用
// ============================================================

function handleToolCall(name, args) {
  // 隔离开关：统一在工具分发之前拦下，任何工具都拿不到历史内容。
  const isolate = require('./lib/isolate');
  const isoState = isolate.detectIsolation({ cwd: process.cwd() });
  if (isoState.isolated) {
    if (name === 'context_pocket_status') {
      return {
        content: [{ type: 'text', text: JSON.stringify(isolate.isolatedStatusPayload(isoState)) }],
      };
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(isolate.isolatedPayload(isoState, name)) }],
      isError: true,
    };
  }

  try {
    let result;
    switch (name) {
      // Setup
      case 'context_pocket_bootstrap':
        result = toolBootstrap(args || {});
        break;

      // Inspection
      case 'context_pocket_status':
        result = toolStatus();
        break;
      case 'context_pocket_verify':
        result = toolVerify(args || {});
        break;
      case 'context_pocket_review':
        result = toolReview(args || {});
        break;
      case 'context_pocket_recall':
        result = toolRecall(args || {});
        break;
      case 'context_pocket_diff':
        result = toolDiff(args || {});
        break;
      case 'context_pocket_search':
        result = toolSearch(args || {});
        break;
      case 'context_pocket_pack':
        result = toolPack(args || {});
        break;
      case 'context_pocket_frame':
        result = toolFrame(args || {});
        break;
      case 'context_pocket_session':
        result = toolSession(args || {});
        break;
      case 'context_pocket_agent':
        result = toolAgent(args || {});
        break;
      case 'context_pocket_proof':
        result = toolProof(args || {});
        break;
      case 'context_pocket_preflight':
        result = toolPreflight(args || {});
        break;
      case 'context_pocket_contract_verify':
        result = toolContractVerify(args || {});
        break;
      case 'context_pocket_why':
        result = toolWhy(args || {});
        break;
      case 'context_pocket_check_conflicts':
        result = toolCheckConflicts();
        break;
      case 'context_pocket_graph':
        result = toolGraph(args || {});
        break;
      case 'context_pocket_policy':
        result = toolPolicy(args || {});
        break;
      case 'context_pocket_scenario':
        result = toolScenario(args || {});
        break;
      case 'context_pocket_memory_diagnostics':
        result = toolMemoryDiagnostics(args || {});
        break;
      case 'context_pocket_intent':
        result = toolIntent(args || {});
        break;

      // Git safety net
      case 'context_pocket_sync':
        result = toolSync(args || {});
        break;

      // Write
      case 'context_pocket_log_append':
        result = toolLogAppend(args || {});
        break;
      case 'context_pocket_log_amend':
        result = toolLogAmend(args || {});
        break;
      case 'context_pocket_absolute_add':
        result = toolAbsoluteAdd(args || {});
        break;
      case 'context_pocket_req_add':
        result = toolReqAdd(args || {});
        break;
      case 'context_pocket_decision_add':
        result = toolDecisionAdd(args || {});
        break;
      case 'context_pocket_handoff':
        result = toolHandoff(args || {});
        break;
      case 'context_pocket_state_update':
        result = toolStateUpdate(args || {});
        break;
      case 'context_pocket_preferences_update':
        result = toolPreferencesUpdate(args || {});
        break;
      case 'context_pocket_code_map_update':
        result = toolCodeMapUpdate(args || {});
        break;

      // Maintenance
      case 'context_pocket_archive':
        result = toolArchive(args || {});
        break;
      case 'context_pocket_migrate':
        result = toolMigrate(args || {});
        break;
      case 'context_pocket_repair':
        result = toolRepair(args || {});
        break;

      // Git Hooks
      case 'context_pocket_install_hook':
        result = toolInstallHook();
        break;
      case 'context_pocket_uninstall_hook':
        result = toolUninstallHook();
        break;

      // Long-term memory
      case 'context_pocket_index':
        result = toolIndex(args || {});
        break;
      case 'context_pocket_distill':
        result = toolDistill(args || {});
        break;
      case 'context_pocket_import':
        result = toolImport(args || {});
        break;
      case 'context_pocket_merge':
        result = toolMerge(args || {});
        break;
      case 'context_pocket_hub':
        result = toolHub(args || {});
        break;

      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }

    return result;
  } catch (e) {
    return {
      content: [{ type: 'text', text: `Error: ${e.message}` }],
      isError: true,
    };
  }
}

// ============================================================
// 辅助：获取 pocketDir
// ============================================================

function getPocketDir() {
  const pocketDir = findPocketDir(process.cwd());
  if (!pocketDir) {
    throw new Error('No ContextPocket/ directory found in the current project.\n\nRun context_pocket_bootstrap first to initialize ContextPocket, or check that you\'re in the right project directory.');
  }
  return pocketDir;
}

// ============================================================
// 工具实现
// ============================================================

// --- Setup ---

function toolBootstrap(args) {
  const projectDir = process.cwd();
  // noHub=true 关掉唯一那个写到用户家目录的副作用（~/.contextpocket/hub.json）
  const noHub = !!args.noHub;

  // 与 CLI 同规则：已有 ContextPocket/ 是"早就在记了"，不是失败。激活是全自动的，
  // 把它报成错误会让 agent 以为不能继续记录。lib/bootstrap 的拒绝覆盖保护原样保留。
  const existingPocket = path.join(projectDir, POCKET_DIR_NAME);
  if (fs.existsSync(existingPocket) && fs.statSync(existingPocket).isDirectory()) {
    let hubRegistered = false;
    if (!noHub) {
      try {
        registerProject(projectDir, {});
        hubRegistered = true;
      } catch (e) { /* hub 不可用不影响 */ }
    }
    return {
      content: [{
        type: 'text',
        text: (() => {
          const lines = [
            'ℹ️ **ContextPocket/ already exists** — nothing to create, keep recording.',
            '',
            `- **Path:** ${existingPocket}`,
            '- **Next:** read `index.md` + `state.md` to pick up where the last session left off.',
          ];
          if (noHub) lines.push(`- **Hub:** skipped (noHub) during this bootstrap call — nothing was written to ${getHubFile()}`);
          else if (hubRegistered) lines.push(`- **Hub:** registered in ${getHubFile()}`);
          return lines.join('\n');
        })(),
      }],
    };
  }

  const result = bootstrap(projectDir, {
    projectType: args.projectType,
    mode: args.mode,
    language: args.language,
    // gitignore: false → 让 ContextPocket/ 进 git（跨设备同步）
    gitignore: args.gitignore,
  });

  const lines = [];
  lines.push('✅ **ContextPocket initialized!**');
  lines.push('');
  lines.push(`- **Path:** ${result.pocketDir}`);
  lines.push(`- **Project type:** ${result.projectType}`);
  lines.push(`- **Mode:** ${result.mode}`);
  lines.push(`- **Language:** ${result.language}`);
  lines.push(`- **Files created:** ${result.filesCopied.length}`);
  for (const f of result.filesCopied) {
    lines.push(`  - ${f}`);
  }
  if (result.gitignore) {
    if (result.gitignore.removed) {
      lines.push(`- **Git:** ContextPocket/ removed from .gitignore (will be committed — sync across machines via git)`);
    } else if (result.gitignore.absent) {
      lines.push(`- **Git:** ContextPocket/ not ignored (will be committed)`);
    } else {
      lines.push(`- **Git:** ContextPocket/ added to .gitignore (project-local)`);
    }
  }
  lines.push('');

  // 初始化里"没做成但不致命"的部分必须交给调用方（agent），否则它以为模板内容本来如此
  if (result.warnings && result.warnings.length > 0) {
    lines.push(`⚠ **${result.warnings.length} warning(s) during initialization:**`);
    for (const w of result.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push('');
  }

  // 注册到用户级 hub（best-effort，失败不影响 bootstrap）
  if (noHub) {
    lines.push(`- **Hub:** skipped (noHub) during this bootstrap call — nothing was written to ${getHubFile()}`);
    lines.push('');
  } else {
    try {
      registerProject(projectDir, {
        projectType: result.projectType,
        mode: result.mode,
        latestT: 0,
      });
      lines.push(`- **Hub:** registered in ${getHubFile()}`);
      lines.push('');
    } catch (e) {
      // hub 不可用（只读 home 等）→ 静默跳过
    }
  }

  lines.push('**Next steps:**');
  lines.push(...firstUseSteps('context-pocket-quan', 'mcp'));
  lines.push('Replace the example values with the real request, change and file path.');
  lines.push('If this client is not running in the project directory, pass its absolute path as `dir` on follow-up calls.');
  lines.push('3. Edit ContextPocket/readme.md with project info');
  lines.push('4. Run context_pocket_verify to check health');
  lines.push('5. Run context_pocket_install_hook to enable pre-commit checks');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Inspection ---

function toolStatus() {
  const pocketDir = getPocketDir();
  const data = parseAll(pocketDir);
  const config = readConfig(pocketDir);

  const lines = [];
  lines.push('**ContextPocket Status**');
  lines.push('');
  lines.push(`- **Latest:** T${data.log.latestT}`);
  // 归档不会自己发生，所以阈值要在状态里说出口，否则 log.md 无声长到几千行
  const archiveAt = Number(config.archive_at);
  const due = Number.isFinite(archiveAt) && archiveAt > 0 && data.log.lineCount >= archiveAt;
  lines.push(`- **Log:** ${data.log.blocks.length} T-blocks${data.index.hasArchive ? ' (+ archive)' : ''}`
    + (due ? ` — ⚠ ${data.log.lineCount}/${archiveAt} lines, archive is due (\`context_pocket_archive\`)` : ''));
  lines.push(`- **Requirements:** ${data.requirements.openCount} open / ${data.requirements.doneCount} done / ${data.requirements.cancelledCount} cancelled`);
  if (data.requirements.uncertainCount > 0) {
    lines.push(`  - ❓ ${data.requirements.uncertainCount} uncertain`);
  }
  lines.push(`- **Decisions:** ${data.decisions.count} ADRs`);
  lines.push(`- **Absolute:** ${data.absolute.count} entries`);
  lines.push(`- **Mode:** ${config.mode} · language: ${config.language}`);

  // 过滤 state.md 里的模板占位符（bootstrap 预填、尚未填写），
  // 否则一个刚初始化的项目会显示成"有下一步"，内容却是 <2-3 lines: ...>
  const nextSteps = stripPlaceholders(data.state.nextSteps);
  if (nextSteps.length > 0) {
    lines.push('');
    lines.push('**Next Steps:**');
    for (const step of nextSteps.slice(0, 5)) {
      lines.push(`- ${step}`);
    }
  } else if (data.log.blocks.length === 0) {
    lines.push('');
    lines.push('**Get started:**');
    lines.push(...firstUseSteps('context-pocket-quan', 'mcp').map((step) => `- ${step}`));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolVerify(args) {
  const pocketDir = getPocketDir();
  const drift = !!args.drift;
  // 回看窗口与 CLI 同名：`verify --drift-last-n` ⇄ `driftLastN`。旧名 lastN 继续认，
  // 但它在 context_pocket_sync 里指的是另一件事（同步看几轮），所以以 driftLastN 为准
  const lastN = intOption(args.driftLastN !== undefined ? args.driftLastN : args.lastN, 5);
  const result = verify(pocketDir, { drift, lastN });
  const { results, errorCount, warningCount, infoCount } = result;
  const quiet = args.quiet || false;

  const lines = [];
  lines.push('**ContextPocket · Verify**');
  lines.push('');

  if (errorCount > 0) {
    lines.push(`❌ **${errorCount} error${errorCount > 1 ? 's' : ''} found**`);
  } else if (warningCount > 0) {
    lines.push(`⚠️ **${warningCount} warning${warningCount > 1 ? 's' : ''} found**`);
  } else {
    lines.push('✅ **All checks passed**');
  }
  lines.push(`${infoCount} info items`);
  lines.push('');

  const important = quiet
    ? results.filter(r => r.severity !== 'info')
    : results;

  if (important.length > 0) {
    const byCategory = {};
    for (const r of important) {
      if (!byCategory[r.category]) byCategory[r.category] = [];
      byCategory[r.category].push(r);
    }

    for (const [category, items] of Object.entries(byCategory)) {
      const hasErrors = items.some(i => i.severity === 'error');
      const hasWarnings = items.some(i => i.severity === 'warning');
      const icon = hasErrors ? '❌' : hasWarnings ? '⚠️' : 'ℹ️';

      lines.push(`### ${icon} ${category}`);
      for (const r of items) {
        const prefix = r.severity === 'error' ? '❌' : r.severity === 'warning' ? '⚠️' : 'ℹ️';
        lines.push(`- ${prefix} ${r.message}`);
        if (r.fix && r.severity !== 'info') {
          lines.push(`  - Fix: ${r.fix}`);
        }
      }
      lines.push('');
    }
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    isError: errorCount > 0,
  };
}

function toolRecall(args) {
  const pocketDir = getPocketDir();
  // 与 CLI 同一份归一：裸 parseInt 会把 "abc" 变成 NaN 再当合法编号传给 recall
  const tId = toTId(args.tId);
  const withContext = args.withContext === true;

  // 四个窗口参数与 context_pocket_search 同名同义，判据最终都落到 query.filterByTime。
  const sinceT = typeof args.sinceT === 'number' && args.sinceT > 0 ? args.sinceT : null;
  const untilT = typeof args.untilT === 'number' && args.untilT > 0 ? args.untilT : null;
  const fromDate = typeof args.fromDate === 'string' && args.fromDate ? args.fromDate : null;
  const toDate = typeof args.toDate === 'string' && args.toDate ? args.toDate : null;
  const hasWindow = sinceT !== null || untilT !== null || fromDate !== null || toDate !== null;

  if (!Number.isNaN(tId) && hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId and a time window cannot be combined. Pass either tId, or sinceT/untilT/fromDate/toDate.' }],
      isError: true,
    };
  }

  if (Number.isNaN(tId) && !hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId or a time window is required. Pass tId (positive integer, e.g. 7 or "T7") for one full turn, or sinceT/untilT/fromDate/toDate to list a window.' }],
      isError: true,
    };
  }

  // 与 CLI 同一份互斥：withContext 只对单轮有意义，窗口是列表，静默丢旗标不行
  if (withContext && Number.isNaN(tId) && hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: withContext applies to a single tId, not to a window listing. Pass tId with withContext, or omit withContext for a window.' }],
      isError: true,
    };
  }
  if (args.rank === true && !withContext) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders withContext output; pass withContext too.' }],
      isError: true,
    };
  }

  // 窗口模式：按坐标浏览时间线（关键词检索是 search 的职责，这里不碰索引）
  if (Number.isNaN(tId)) {
    const out = recallWindow(pocketDir, {
      sinceT, untilT, fromDate, toDate,
      limit: args.limit,
      offset: args.offset,
    });
    const windowParts = [];
    if (sinceT !== null) windowParts.push(`T >= ${sinceT}`);
    if (untilT !== null) windowParts.push(`T <= ${untilT}`);
    if (fromDate !== null) windowParts.push(`from ${fromDate}`);
    if (toDate !== null) windowParts.push(`to ${toDate}`);
    const lines = [`## Recall: ${out.total} turn${out.total === 1 ? '' : 's'}${windowParts.length ? ' (' + windowParts.join(', ') + ')' : ''}`, ''];
    if (out.turns.length === 0) {
      lines.push('*(no turns in this window)*');
    } else {
      for (const t of out.turns) {
        const tags = t.tags.length > 0 ? ' ' + t.tags.map((x) => `[${x}]`).join('') : '';
        const when = t.when ? describeWhen(t.when) : (t.session || 'no time recorded');
        lines.push(`- **T${t.id}**${tags}: ${t.gist} — *${when}*${t.archived ? ' *(archived)*' : ''}`);
      }
    }
    if (out.hasMore) {
      lines.push('');
      lines.push(`_${out.total - out.offset - out.turns.length} more — next page: {"offset": ${out.offset + out.turns.length}}; all of them: {"limit": 0}_`);
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  const result = recall(pocketDir, tId);
  if (!result) {
    return {
      content: [{ type: 'text', text: `❌ Error: T${tId} not found` }],
      isError: true,
    };
  }

  const context = withContext ? buildContext(pocketDir, tId, { rank: args.rank === true }) : null;

  const lines = [];
  lines.push(`## T${result.id} · ${result.gist}${result.archived ? ' *(archived)*' : ''}`);
  if (result.tags && result.tags.length > 0) {
    lines.push(result.tags.map(t => `[${t}]`).join(' '));
  }
  if (result.session) {
    lines.push(`*Session: ${result.session}*`);
  }
  if (result.when) {
    lines.push(`*When: ${describeWhen(result.when)}*`);
  }
  lines.push('');

  if (result.rawText) {
    const rawLines = result.rawText.split('\n');
    for (let i = 1; i < rawLines.length; i++) {
      lines.push(rawLines[i]);
    }
  } else {
    for (const [section, items] of Object.entries(result.sections)) {
      lines.push(`### ${section}`);
      for (const item of items) {
        lines.push(`- ${item}`);
      }
      lines.push('');
    }
  }

  if (context) {
    lines.push('', '### Inbound context (derived, read-only)', ...formatContextLines(context));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolDiff(args) {
  const pocketDir = getPocketDir();
  const tA = toTId(args.tA);
  const tB = toTId(args.tB);

  if (Number.isNaN(tA) || Number.isNaN(tB)) {
    return {
      content: [{ type: 'text', text: '❌ Error: both tA and tB are required (positive integers)' }],
      isError: true,
    };
  }

  const result = diff(pocketDir, tA, tB);

  const lines = [];
  lines.push(`## Diff: T${result.tA} → T${result.tB}`);
  lines.push(`*${result.gistA} → ${result.gistB}*`);
  lines.push('');

  // Requirements
  lines.push('### 📋 Requirements');
  if (result.requirements.added.length === 0 &&
      result.requirements.completed.length === 0 &&
      result.requirements.cancelled.length === 0) {
    lines.push('*(no changes)*');
  } else {
    for (const r of result.requirements.added) {
      lines.push(`- ➕ R${r.id}: ${r.text} (opened T${r.openedAt})`);
    }
    for (const r of result.requirements.completed) {
      lines.push(`- ✅ R${r.id}: ${r.text} (completed T${r.completedAt})`);
    }
    for (const r of result.requirements.cancelled) {
      lines.push(`- ❌ R${r.id}: ${r.text} (cancelled T${r.cancelledAt})`);
    }
  }
  lines.push('');

  // Decisions
  lines.push('### 🧠 Decisions');
  if (result.decisions.added.length === 0) {
    lines.push('*(no new ADRs)*');
  } else {
    for (const adr of result.decisions.added) {
      lines.push(`- ➕ ADR-${adr.id}: ${adr.title} (T${adr.createdAt})`);
    }
  }
  lines.push('');

  // Files
  lines.push('### 📁 Files');
  if (result.files.added.length === 0 &&
      result.files.removed.length === 0 &&
      result.files.modified.length === 0) {
    lines.push('*(no file changes detected)*');
  } else {
    for (const f of result.files.added) {
      lines.push(`- ➕ ${f}`);
    }
    for (const f of result.files.removed) {
      lines.push(`- ➖ ${f}`);
    }
    for (const f of result.files.modified) {
      lines.push(`- 🔄 ${f}`);
    }
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolSearch(args) {
  const pocketDir = getPocketDir();
  const keyword = args.keyword;

  if (!keyword) {
    return {
      content: [{ type: 'text', text: '❌ Error: keyword is required' }],
      isError: true,
    };
  }
  const graphOptions = graphQueryOptions(args.expand, args.asOf);
  if (graphOptions.error) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${graphOptions.error}` }],
      isError: true,
    };
  }

  let rankMode;
  try {
    rankMode = resolveRankMode(args.rank);
  } catch (e) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${e.message}` }],
      isError: true,
    };
  }
  if (rankMode === 'graph' && graphOptions.depth === 0) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders expand graph context; pass expand too. For search-result ranking use rank: "bm25".' }],
      isError: true,
    };
  }

  // 优先倒排索引（覆盖 T-block + ADR + R + prefs，历史增长后依然即时）；
  // 缓存缺失 / 坏 JSON / INDEX_VERSION 对不上 / 签名过期都是当场重建然后继续走索引，
  // 只有连重建都做不成才是全量扫描；noIndex:true 是显式要这一次不信缓存。
  // 与 CLI 的 --no-index 同一份逻辑，两条路径的命中与排序相同，所以 limit/offset 翻的是同一份结果。
  // 时间窗口过滤（sinceT/untilT/fromDate/toDate）在分页之前施加，分页口径就是过滤后的总数。
  const { results, total, hasMore, offset, limit } = searchAny(pocketDir, keyword, {
    useIndex: args.noIndex !== true,
    limit: args.limit,
    offset: args.offset,
    sinceT: typeof args.sinceT === 'number' && args.sinceT > 0 ? args.sinceT : null,
    untilT: typeof args.untilT === 'number' && args.untilT > 0 ? args.untilT : null,
    fromDate: typeof args.fromDate === 'string' && args.fromDate ? args.fromDate : null,
    toDate: typeof args.toDate === 'string' && args.toDate ? args.toDate : null,
    types: typeof args.types === 'string' && args.types ? args.types : null,
    rank: rankMode === 'bm25' ? 'bm25' : undefined,
  });
  const resultNodeIds = searchNodeIds(results);
  const graphContext = graphOptions.depth > 0
    ? expandGraph(readGraph(pocketDir).graph, resultNodeIds, graphOptions.depth, {
      asOf: graphOptions.asOf,
      exclude: resultNodeIds,
      rank: rankMode === 'graph',
    })
    : null;

  const lines = [];
  const shown = limit !== null && results.length < total
    ? ` · showing ${offset + 1}–${offset + results.length}`
    : '';
  lines.push(`## Search: "${keyword}"${rankMode === 'bm25' ? ' · rank bm25' : ''}`);
  lines.push(`${total} match${total !== 1 ? 'es' : ''} found${shown}`);
  lines.push('');

  if (results.length === 0) {
    lines.push('*(no matches)*');
  } else {
    for (const r of results) {
      const printHighlights = (r) => {
        if (!r.highlights || r.highlights.length === 0) return;
        for (const h of r.highlights.slice(0, 3)) {
          const snippet = h.text.length > 80 ? h.text.slice(0, 80) + '...' : h.text;
          lines.push(`  - *[${h.field}]* ${snippet}`);
        }
      };

      if (r.type === 'ADR') {
        lines.push(`- **ADR-${r.adrId}**: ${r.title}`);
        printHighlights(r);
      } else if (r.type === 'R') {
        const flag = r.uncertain ? ' ❓' : '';
        lines.push(`- **R${r.rId}** (${r.status})${flag}: ${r.text}`);
        printHighlights(r);
      } else if (r.type === 'pref') {
        lines.push(`- **pref**: ${r.line}`);
        printHighlights(r);
      } else if (r.type === 'FIX') {
        const fixTags = r.tags && r.tags.length > 0
          ? ' ' + r.tags.map(t => `[${t}]`).join('')
          : '';
        lines.push(`- **${r.fixId}**${fixTags}: ${r.gist} → corrects T${r.targetId}${r.archived ? ' *(archived)*' : ''}`);
        printHighlights(r);
      } else {
        const tagsStr = r.tags && r.tags.length > 0
          ? ' ' + r.tags.map(t => `[${t}]`).join('')
          : '';
        lines.push(`- **T${r.id}**${tagsStr}: ${r.gist}${r.archived ? ' *(archived)*' : ''}`);
        printHighlights(r);
      }
    }
  }

  // 截断必须可见：否则调用方以为"就这些"，而真实总数在 total 里
  if (hasMore) {
    lines.push('');
    lines.push(`_${total - offset - results.length} more — next page: {"offset": ${offset + results.length}}; all of them: {"limit": 0}_`);
  }
  if (graphContext) {
    lines.push('', `### Graph context (up to ${graphContext.depth} hops${graphContext.asOf === null ? '' : ` as of T${graphContext.asOf}`})`);
    lines.push(...formatExpansionLines(graphContext));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolPack(args) {
  const pocketDir = getPocketDir();
  // Capsule 模式：与 CLI 共用 buildCapsule（显式 capsule:true 才走，默认 pack 不变）。
  if (args.capsule === true) {
    try {
      const capsule = buildCapsule(pocketDir, args.task, {
        maxBytes: args.maxChars,
        maxTokens: args.maxTokens,
        limit: args.limit,
        backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(capsule, null, 2) }],
        structuredContent: {
          schema: capsule.schema,
          snapshot: capsule.snapshot,
          budget: capsule.budget,
          complete: capsule.complete,
          planCounters: capsule.planCounters,
          hardConstraints: capsule.hardConstraints,
          directEvidence: capsule.directEvidence,
          decisions: capsule.decisions,
          testsAndFiles: capsule.testsAndFiles,
          conflicts: capsule.conflicts,
          gaps: capsule.gaps,
          omissions: capsule.omissions,
        },
      };
    } catch (e) {
      return {
        content: [{ type: 'text', text: `❌ Error: ${e.code ? '[' + e.code + '] ' : ''}${e.message}` }],
        isError: true,
      };
    }
  }
  // 契约模式：与 CLI 共用 buildContract，不复制任何编排逻辑。
  if (args.contract === true) {
    try {
      const contract = buildContract(pocketDir, args.task, {
        maxChars: args.maxChars,
        maxItems: args.limit,
        hardBudgetRatio: args.hardBudgetRatio,
      });
      return {
        content: [{ type: 'text', text: contract.body }],
        structuredContent: {
          snapshotId: contract.snapshotId,
          verdict: contract.verdict,
          reasonCodes: contract.reasonCodes,
          hardConstraints: contract.hardConstraints,
          openQuestions: contract.openQuestions,
          omittedConstraintIds: contract.omittedConstraintIds,
          budget: contract.budget,
          receipt: contract.receipt,
          ctxpack: contract.text,
        },
      };
    } catch (e) {
      return {
        content: [{ type: 'text', text: `❌ Error: ${e.message}` }],
        isError: true,
      };
    }
  }
  try {
    const workingTree = args.noDiff === true
      ? { status: 'disabled', files: [] }
      : listChangedFiles(getProjectRoot(pocketDir));
    const pack = buildContextPack(pocketDir, args.task, {
      maxItems: args.limit,
      maxChars: args.maxChars,
      maxTokens: args.maxTokens,
      expand: args.expand,
      trust: args.trust === true,
      audit: args.audit === true,
      semantic: args.semantic === true,
      useIndex: args.noIndex !== true,
      changedFiles: workingTree.files,
      workingTree,
    });
    return {
      content: [{ type: 'text', text: pack.text }],
      structuredContent: {
        budget: pack.budget,
        workingTree: pack.workingTree,
        included: pack.included,
        changedFileItems: pack.changedFileItems,
        relatedIncluded: pack.relatedIncluded,
        omitted: pack.omitted,
        audit: pack.audit,
        retrieval: pack.retrieval,
      },
    };
  } catch (e) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${e.message}` }],
      isError: true,
    };
  }
}

function mcpFramesDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'frames');
}

function mcpReadFrameArtifact(pocketDir, idOrFile) {
  const direct = path.resolve(process.cwd(), idOrFile);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return JSON.parse(fs.readFileSync(direct, 'utf8'));
  }
  const id = String(idOrFile || '').replace(/\.json$/, '');
  const file = path.join(mcpFramesDir(pocketDir), id + '.json');
  if (!fs.existsSync(file)) {
    const error = new Error('FRAME_NOT_FOUND: ' + idOrFile);
    error.code = 'FRAME_NOT_FOUND';
    throw error;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function toolProof(args) {
  const proofPacket = require('./lib/proof-packet');
  const proofVerify = require('./lib/proof-verify');
  const proofImport = require('./lib/proof-import');
  const wrap = (payload, isError) => ({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload, isError: !!isError });
  const action = args.action || 'verify';
  try {
    if (action === 'verify') {
      const doc = args.packet || (args.text ? proofPacket.parsePacketText(args.text) : proofPacket.readPacketFile(args.file));
      const pin = args.key ? proofPacket.parseKeyPin(args.key) : undefined;
      const result = proofVerify.verifyProofPacket(doc, { pin });
      return wrap(Object.assign({ action: 'proof-verify', status: proofPacket.PACKET_STATUS, exitCode: proofVerify.exitCodeFor(result) }, result), !result.ok);
    }
    const pocketDir = args.pocketDir || getPocketDir();
    if (action === 'export') {
      const graph = require('./lib/graph-store-bridge').loadGraph(pocketDir).graph;
      const built = proofPacket.buildProofPacket(Object.assign({}, args, {
        graph, pocketDir, loadPayload: true,
        privateKey: args.signingKey ? require('./lib/actor').readKeyFile(args.signingKey).privateKey : undefined,
      }));
      if (!built.ok) return wrap(Object.assign({ action: 'proof-export' }, built), true);
      return wrap({ ok: true, action: 'proof-export', status: proofPacket.PACKET_STATUS, packetId: built.packetId, packet: built.packet, text: built.text, markdown: built.markdown, redactionReport: built.redactionReport, selection: built.selection }, false);
    }
    if (action === 'import') {
      const input = args.packet || (args.text ? proofPacket.parsePacketText(args.text) : args.file);
      const keyPin = args.key ? proofPacket.parseKeyPin(args.key) : undefined;
      const res = proofImport.importProof(pocketDir, input, { key: keyPin });
      return wrap(res.ok
        ? { ok: true, action: 'proof-import', packetId: res.packetId, imported: res.imported, duplicate: res.duplicate, status: res.record.status, trust: res.trust, conflicts: (res.conflicts || []).length, quarantine: proofImport.renderQuarantineBlock(res.record) }
        : Object.assign({ action: 'proof-import' }, res), !res.ok);
    }
    if (action === 'promote') {
      const res = proofImport.promoteImport(pocketDir, args.packetId, { approve: args.approve === true, actor: args.actor, approverRecord: args.approverRecord, anchor: args.anchor || args.anchors });
      return wrap(Object.assign({ action: 'proof-promote' }, res), !res.ok);
    }
    return wrap({ ok: false, action: 'proof', error: 'unknown action ' + action + ' (expected export | verify | import | promote)' }, true);
  } catch (e) {
    return wrap({ ok: false, action: 'proof-' + action, code: e.code || 'PROOF_MCP_ERROR', error: e.message }, true);
  }
}

function toolFrame(args) {
  const pocketDir = getPocketDir();
  const action = args.action || 'list';
  try {
    if (action === 'list') {
      const dir = mcpFramesDir(pocketDir);
      const frames = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort().map((name) => {
          const artifact = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
          return {
            frameId: artifact.frame.frameId,
            taskId: artifact.taskId,
            verdict: artifact.verdict,
            code: artifact.code,
            cgl: artifact.frame.cgl,
            pages: artifact.frame.pages.length,
            coverage: artifact.certificate.coverage,
          };
        })
        : [];
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, frames }, null, 2) }],
        structuredContent: { ok: true, frames },
      };
    }
    if (action === 'show') {
      const artifact = mcpReadFrameArtifact(pocketDir, args.frameId || args.file);
      return {
        content: [{ type: 'text', text: JSON.stringify(artifact.frame, null, 2) }],
        structuredContent: { ok: true, artifact },
      };
    }
    if (action === 'verify') {
      const artifact = mcpReadFrameArtifact(pocketDir, args.frameId || args.file);
      const level = args.level === undefined ? 1 : Number(args.level);
      const snapshot = level >= 2
        ? memorySnapshot.createSnapshot(pocketDir, { projectDir: getProjectRoot(pocketDir) })
        : undefined;
      const verified = contextFrame.verifyFrame(artifact.frame, {
        level, snapshot, certificate: artifact.certificate,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(verified, null, 2) }],
        structuredContent: verified,
        isError: !verified.ok,
      };
    }
    if (action === 'audit') {
      const artifact = mcpReadFrameArtifact(pocketDir, args.frameId || args.file);
      const audited = contextFrame.auditFrame(artifact.frame, args.obligationId);
      return {
        content: [{ type: 'text', text: JSON.stringify(audited, null, 2) }],
        structuredContent: audited,
      };
    }
    if (action === 'certify') {
      let artifact;
      if (args.frameId || args.file) {
        artifact = mcpReadFrameArtifact(pocketDir, args.frameId || args.file);
      } else {
        const task = args.task;
        if (!task) {
          return {
            content: [{ type: 'text', text: '❌ Error: frameId, file or task is required' }],
            isError: true,
          };
        }
        const compiled = contextCompiler.compile(pocketDir, task, {
          projectDir: getProjectRoot(pocketDir),
          profile: args.profile,
          backend: args.backend || 'frame',
          maxTokens: args.maxTokens,
          layout: true,
          cache: !args.noCache,
        });
        artifact = { frame: compiled.frame, certificate: compiled.certificate };
        if (args.save) {
          const dir = mcpFramesDir(pocketDir);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, compiled.frame.frameId + '.json'), JSON.stringify({
            schema: 'frame-artifact/v1',
            verdict: compiled.verdict,
            code: compiled.code,
            taskId: compiled.taskId,
            queryDigest: compiled.queryDigest,
            profile: compiled.profile,
            snapshot: compiled.snapshot,
            backend: compiled.backend,
            frame: compiled.frame,
            certificate: compiled.certificate,
            cir: compiled.cir,
            layout: compiled.layout,
            diagnostics: compiled.diagnostics,
            contextDigest: compiled.contextDigest,
          }, null, 2) + '\n', 'utf8');
        }
      }
      const verification = contextCover.verifyCertificate(artifact.certificate, { frame: artifact.frame });
      const payload = { ok: verification.ok, certificate: artifact.certificate, verification };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
        isError: !verification.ok,
      };
    }
    return {
      content: [{ type: 'text', text: '❌ Error: unknown action ' + action }],
      isError: true,
    };
  } catch (e) {
    return {
      content: [{ type: 'text', text: '❌ Error: ' + (e.code ? '[' + e.code + '] ' : '') + e.message }],
      isError: true,
    };
  }
}

function toolSession(args) {
  const pocketDir = getPocketDir();
  const common = {
    projectDir: getProjectRoot(pocketDir),
    taskId: args.taskId,
    from: args.from,
  };
  try {
    let payload;
    if (args.action === 'checkpoint') {
      payload = sessionKernel.checkpoint(pocketDir, Object.assign({}, common, {
        goal: args.goal,
        profile: args.profile,
        record: args.record === true,
        reason: args.reason,
        actor: args.actor,
      }));
    } else if (args.action === 'resume') {
      payload = sessionKernel.resume(pocketDir, Object.assign({}, common, {
        profile: args.profile,
        record: args.record === true,
        actor: args.actor,
      }));
    } else if (args.action === 'continuity') {
      payload = sessionKernel.continuityCheck(pocketDir, Object.assign({}, common, {
        profile: args.profile,
        answers: args.answers,
        modelName: args.modelName,
        adapter: args.adapter,
        callId: args.callId,
        issuedAt: args.issuedAt,
        issuer: args.issuer,
        record: args.record === true,
      }));
    } else if (args.action === 'verify') {
      payload = sessionKernel.verify(pocketDir, common);
    } else if (args.action === 'preflight') {
      payload = sessionKernel.preflight(pocketDir, common);
    } else if (args.action === 'epistemic') {
      payload = sessionKernel.epistemic(pocketDir, Object.assign({}, common, {
        at: args.at,
        subject: args.subject,
      }));
    } else {
      throw new Error('unknown action ' + args.action);
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: payload.ok === false,
    };
  } catch (error) {
    return {
      content: [{ type: 'text', text: '❌ Error: ' + (error.code ? '[' + error.code + '] ' : '') + error.message }],
      structuredContent: { ok: false, code: error.code || 'SESSION_ERROR', error: error.message },
      isError: true,
    };
  }
}

function toolAgent(args) {
  const common = { keysDir: args.keysDir, now: args.now };
  const wrap = (payload, isError) => ({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload, isError: !!isError });
  try {
    if (args.action === 'audit' && args.verify !== undefined) {
      const ledgerBundle = require('./lib/ledger-bundle');
      const target = typeof args.verify === 'string' ? args.verify : '';
      if (!target) throw Object.assign(new Error('bundle file is required'), { code: 'MISSING_FILE' });
      const bundle = ledgerBundle.readBundleFile(path.resolve(process.cwd(), target));
      let keyPin;
      if (args.key) keyPin = ledgerBundle.parseKeyPin(String(args.key));
      let checkpoint;
      if (typeof args.checkpoint === 'string' && args.checkpoint) {
        const doc = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), args.checkpoint), 'utf8'));
        checkpoint = doc && doc.checkpoint ? doc.checkpoint : doc;
      }
      const result = ledgerBundle.verifyLedgerBundle(bundle, { key: keyPin, checkpoint });
      return wrap(Object.assign({ action: 'audit-verify', offline: true }, result), result.ok === false);
    }
    const pocketDir = getPocketDir();
    let payload;
    if (args.action === 'dispatch') {
      payload = agentMerge.dispatch(pocketDir, Object.assign({}, common, {
        agentId: args.agentId,
        role: args.role,
        taskId: args.taskId,
        leaseId: args.leaseId,
        parentCapId: args.parentCapId,
        scope: args.scope,
        budget: args.budget,
        ttlMinutes: args.ttlMinutes,
        subagentEdition: args.subagentEdition,
      }));
    } else if (args.action === 'context') {
      payload = agentMerge.context(pocketDir, Object.assign({}, common, {
        agentId: args.agentId,
        capId: args.capId,
      }));
    } else if (args.action === 'append') {
      payload = agentMerge.append(pocketDir, Object.assign({}, common, {
        agentId: args.agentId,
        capId: args.capId,
        kind: args.kind,
        target: args.target,
        value: args.value,
        evidence: args.evidence,
        anchors: args.anchors,
        files: args.files,
        seenTags: args.seenTags,
        reason: args.reason,
      }));
    } else if (args.action === 'result') {
      payload = agentMerge.result(pocketDir, Object.assign({}, common, {
        agentId: args.agentId,
        result: args.result,
        file: args.resultFile,
        resultId: args.resultId,
      }));
    } else if (args.action === 'merge') {
      payload = agentMerge.merge(pocketDir, Object.assign({}, common, {
        apply: args.apply === true,
        approve: args.approve === true,
        assumeConcurrent: args.assumeConcurrent === true,
        checkpoint: args.checkpoint === true,
        noSign: args.noSign === true,
        actor: args.actor,
      }));
    } else if (args.action === 'inbox') {
      payload = agentMerge.inbox(pocketDir, {
        agentId: args.agentId,
        capId: args.capId,
        consistency: args.consistency,
        k: args.k,
      });
    } else if (args.action === 'council') {
      const councilLib = require('./lib/council-minutes');
      let raw = args.councilMinutes;
      if (!raw && args.councilFile) {
        const doc = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), args.councilFile), 'utf8'));
        raw = (doc && (doc.councilMinutes || doc.minutes)) || doc;
      }
      if (!raw && args.topic) {
        raw = {
          councilId: args.councilId,
          topic: args.topic,
          participants: args.participants || [],
          statements: args.statements || [],
          conclusions: args.conclusions || [],
        };
      }
      let built = null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        payload = { ok: false, code: 'MISSING_COUNCIL_MINUTES', reason: 'action=council requires councilMinutes, councilFile, or topic+participants' };
      } else if (raw.digest !== undefined) {
        const errors = councilLib.validateCouncilMinutes(raw);
        built = errors.length ? { ok: false, code: errors[0].code, reason: errors[0].message, errors } : { ok: true, minutes: raw };
      } else {
        built = councilLib.createCouncilMinutes(raw);
      }
      if (!built.ok) {
        payload = built;
      } else {
        const appended = agentMerge.append(pocketDir, Object.assign({}, common, {
          agentId: args.agentId,
          capId: args.capId,
          kind: 'annotate',
          target: 'council:' + built.minutes.councilId,
          value: { annotationId: built.minutes.councilId, text: built.minutes.topic, councilMinutes: built.minutes },
          reason: args.reason,
        }));
        payload = appended.ok
          ? Object.assign({}, appended, { councilId: built.minutes.councilId, councilDigest: built.minutes.digest || null, proposalOnly: true })
          : appended;
      }
    } else if (args.action === 'status') {
      payload = agentMerge.status(pocketDir);
    } else if (args.action === 'conflicts') {
      payload = agentMerge.conflicts(pocketDir, Object.assign({}, common, {
        all: args.all === true,
        resolve: args.resolve,
        resolution: args.resolution,
        text: args.text,
        actor: args.actor,
        approve: args.approve === true,
      }));
    } else if (args.action === 'audit') {
      if (typeof args.export === 'string' && args.export.trim()) {
        const ledgerBundle = require('./lib/ledger-bundle');
        const exported = ledgerBundle.exportLedgerBundle(pocketDir, Object.assign({}, common, {
          noSign: args.noSign === true,
          actorId: args.actor,
          out: args.export,
        }));
        payload = Object.assign({ action: 'audit-export' }, exported);
      } else {
        payload = agentMerge.audit(pocketDir, Object.assign({}, common, { strict: args.strict === true }));
      }
    } else if (args.action === 'cap') {
      if (args.capAction === 'issue') {
        payload = agentMerge.capIssue(pocketDir, Object.assign({}, common, {
          agentId: args.agentId,
          role: args.role,
          taskId: args.taskId,
          leaseId: args.leaseId,
          parentCapId: args.parentCapId,
          scope: args.scope,
          budget: args.budget,
          ttlMinutes: args.ttlMinutes,
        }));
      } else if (args.capAction === 'revoke') {
        payload = agentMerge.capRevoke(pocketDir, Object.assign({}, common, {
          capId: args.capId,
          reason: args.reason,
          actor: args.actor,
          noSign: args.noSign === true,
        }));
      } else if (args.capAction === 'list') {
        payload = agentMerge.capList(pocketDir, common);
      } else {
        throw new Error('unknown cap action ' + args.capAction);
      }
    } else {
      throw new Error('unknown action ' + args.action);
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: payload.ok === false,
    };
  } catch (error) {
    return {
      content: [{ type: 'text', text: '❌ Error: ' + (error.code ? '[' + error.code + '] ' : '') + error.message }],
      structuredContent: { ok: false, code: error.code || 'AGENT_ERROR', error: error.message },
      isError: true,
    };
  }
}

function toolPreflight(args) {
  const pocketDir = getPocketDir();
  try {
    const report = buildPreflight(pocketDir, args.task, {
      maxChars: args.maxChars,
      maxItems: args.limit,
      hardBudgetRatio: args.hardBudgetRatio,
    });
    const lines = [
      `Preflight: ${report.verdict}` +
        (report.reasonCodes.length > 0 ? ` · ${report.reasonCodes.join(', ')}` : ''),
      `Snapshot: ${report.snapshotId}`,
      `Working tree: ${report.workingTree.status === 'available'
        ? `${report.workingTree.dirty ? 'dirty' : 'clean'} · ${report.workingTree.changedFiles.length} changed · ${report.workingTree.branch || '(detached)'}`
        : report.workingTree.status}`,
      `Quality: ${report.quality.ok ? 'PASS' : 'FAIL'} · ${report.quality.summary.blockers} blocker(s) · ${report.quality.summary.advisories} advisory`,
      `Hard constraints: ${report.contract.hardConstraints.length}` +
        (report.contract.omittedConstraintIds.length > 0
          ? ` (+${report.contract.omittedConstraintIds.length} omitted)`
          : ''),
      `Open questions: ${report.contract.openQuestions.length}`,
    ];
    for (const item of report.contract.hardConstraints.slice(0, 10)) {
      lines.push(`- [${item.kind}] ${item.text} (${item.source})`);
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        snapshotId: report.snapshotId,
        workingTree: report.workingTree,
        quality: report.quality,
        contract: report.contract,
        verdict: report.verdict,
        reasonCodes: report.reasonCodes,
      },
    };
  } catch (e) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${e.message}` }],
      isError: true,
    };
  }
}

function toolContractVerify(args) {
  const pocketDir = getPocketDir();
  if (!args.file) {
    return {
      content: [{ type: 'text', text: '❌ Error: file is required' }],
      isError: true,
    };
  }
  const result = verifyCtxpack(pocketDir, path.resolve(args.file), {
    projectDir: getProjectRoot(pocketDir),
  });
  const lines = [
    `Contract verify: ${result.valid ? 'VALID' : 'INVALID'}` +
      (result.recordedVerdict ? ` · recorded ${result.recordedVerdict}` : ''),
    ...(result.error ? [`Error: ${result.error}`] : []),
    ...(result.reasonCodes.length > 0 ? [`Reasons: ${result.reasonCodes.join(', ')}`] : []),
  ];
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: result,
    isError: !result.ok,
  };
}

function toolReview(args) {
  const pocketDir = getPocketDir();
  const report = reviewMemory(pocketDir);
  let quality = null;
  if (args.check) {
    const diff = args.diffBase
      ? listDiffFiles(getProjectRoot(pocketDir), args.diffBase)
      : null;
    if (diff && diff.status !== 'available') {
      return { content: [{ type: 'text', text: '❌ Error: diffBase requires a Git repository' }], isError: true };
    }
    quality = checkMemoryQuality(pocketDir, { changedFiles: diff && diff.files });
  }
  const limit = Math.max(1, Math.min(200, intOption(args.limit, 50)));
  const findings = report.findings.slice(0, limit);
  const lines = [
    `Memory review: ${report.summary.findings} finding(s) · ${report.summary.explicit} explicit · ${report.summary.suggestive} suggestive · ${report.summary.declared} declared`,
  ];
  for (const finding of findings) {
    lines.push(`- ${finding.type} (${finding.certainty}) · ${finding.source}: ${finding.message}`);
    if (finding.evidence) lines.push(`  Evidence: ${finding.evidence}`);
  }
  const omitted = report.findings.length - findings.length;
  if (omitted > 0) lines.push(`- ${omitted} more finding(s) omitted; increase limit to return them.`);
  let mergeChangesets = null;
  if (args.mergeChangesets === true || args.mergePlan === true) {
    mergeChangesets = agentMerge.readMergeState(pocketDir).changesets;
    lines.push(`Merge plan ChangeSets: ${mergeChangesets.length} proposal(s)`);
    for (const item of mergeChangesets) {
      lines.push(`- ${item.changeId || '(no id)'} · ${item.target} · ${item.summary || ''} · status=${item.status || 'proposed'} · plan=${item.planId || ''}`);
    }
  }
  if (quality) {
    lines.push(`Quality gate: ${quality.ok ? 'PASS' : 'FAIL'} · ${quality.summary.blockers} blocking issue(s) · ${quality.summary.advisories} advisory signal(s)`);
  }
  let changeSetResult = null;
  let preparedChangeSet = null;
  let applied = null;
  if (args.changeSet) {
    if (args.check) {
      return { content: [{ type: 'text', text: '❌ Error: check cannot be combined with a ChangeSet' }], isError: true };
    }
    let changeSet = args.changeSet;
    if (args.apply && !changeSet.base) {
      return {
        content: [{ type: 'text', text: '❌ Error: prepare and review the ChangeSet first; applying requires its returned base hashes' }],
        isError: true,
      };
    }
    if (!changeSet.base) {
      try {
        changeSet = prepareChangeSet(pocketDir, changeSet.changes, {
          id: changeSet.id,
          createdAt: changeSet.createdAt,
        });
        preparedChangeSet = changeSet;
      } catch (error) {
        return { content: [{ type: 'text', text: `❌ Error: ${error.message}` }], isError: true };
      }
    }
    try {
      changeSetResult = previewChangeSet(pocketDir, changeSet);
      if (args.apply) {
        if (!changeSetResult.ready) throw new Error('ChangeSet base is stale or one or more replacements are ambiguous');
        applied = applyChangeSet(pocketDir, changeSet, args.approvedIds);
      }
      lines.push(`ChangeSet ${changeSet.id || '(unlabeled)'}: ${args.apply ? 'applied' : 'preview'} · ${changeSetResult.statuses.filter((item) => item.status === 'ready').length} ready`);
    } catch (error) {
      return {
        content: [{ type: 'text', text: `❌ Error: ${error.message}` }],
        structuredContent: { changeSet: changeSetResult },
        isError: true,
      };
    }
  } else if (args.apply || args.approvedIds) {
    return { content: [{ type: 'text', text: '❌ Error: apply and approvedIds require changeSet' }], isError: true };
  }
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: Object.assign(
      { findings: report.summary.findings },
      quality ? { quality } : {},
      mergeChangesets ? { mergeChangesets } : {},
      changeSetResult ? { changeSet: changeSetResult } : {},
      preparedChangeSet ? { preparedChangeSet } : {},
      applied ? { applied } : {},
    ),
    isError: !!(quality && !quality.ok),
  };
}

function toolWhy(args) {
  const pocketDir = getPocketDir();
  const filePath = args.filePath;

  if (!filePath) {
    return {
      content: [{ type: 'text', text: '❌ Error: filePath is required' }],
      isError: true,
    };
  }
  const graphOptions = graphQueryOptions(args.expand, args.asOf);
  if (graphOptions.error) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${graphOptions.error}` }],
      isError: true,
    };
  }

  // 与 CLI 的 why 同一条归一：limit=0 不该被当成"没给"而变回默认值
  const limit = Math.max(1, intOption(args.limit, 10));
  if (args.rank === true && graphOptions.depth === 0) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders expand graph context; pass expand too.' }],
      isError: true,
    };
  }
  const results = why(pocketDir, filePath, { limit });
  let graphContext = null;
  if (graphOptions.depth > 0) {
    const graph = readGraph(pocketDir).graph;
    const needle = filePath.toLowerCase().replace(/\\/g, '/');
    const seeds = graph.nodes
      .filter((node) => node.type === 'file' && node.id.slice(5).toLowerCase().includes(needle))
      .map((node) => node.id);
    graphContext = expandGraph(graph, seeds, graphOptions.depth, {
      asOf: graphOptions.asOf,
      exclude: results.map((result) => 'T' + result.id),
      rank: args.rank === true,
    });
  }

  const lines = [];
  const changedN = results.filter(r => r.evidence === 'changed').length;
  lines.push(`## Why: "${filePath}"`);
  lines.push(`${results.length} T-block${results.length !== 1 ? 's' : ''} referenced this file (${changedN} changed it, ${results.length - changedN} only mentioned it)`);
  lines.push('');

  if (results.length === 0) {
    lines.push('*(no references found)*');
  } else {
    for (const r of results) {
      const tagsStr = r.tags.length > 0
        ? ' ' + r.tags.map(t => `[${t}]`).join('')
        : '';
      const badge = r.evidence === 'changed' ? '**[changed]**' : '**[mentioned only]**';
      lines.push(`- **T${r.id}** ${badge}${tagsStr}: ${r.gist}${r.archived ? ' *(archived)*' : ''}`);
      for (const ref of r.references.slice(0, 3)) {
        const snippet = ref.text.length > 80 ? ref.text.slice(0, 80) + '...' : ref.text;
        lines.push(`  - *[${ref.section}]* ${snippet}`);
      }
    }
    if (changedN === 0) {
      lines.push('');
      lines.push('> ⚠️ No T-block records *changing* this file — every hit above only mentions it (Attachments / Uncertain / Conflicts / Pitfalls …). Treat the "why" as unresolved.');
    }
  }
  if (graphContext) {
    lines.push('', `### Graph context (up to ${graphContext.depth} hops${graphContext.asOf === null ? '' : ` as of T${graphContext.asOf}`})`);
    lines.push(...formatExpansionLines(graphContext));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolCheckConflicts() {
  const pocketDir = getPocketDir();
  const result = checkConflicts(pocketDir);

  const lines = [];
  lines.push('## ContextPocket · Conflict Scan');
  lines.push(`🔴 **critical:** ${result.criticalCount}`);
  lines.push(`🟡 **warning:** ${result.warningCount}`);
  lines.push(`🔵 **info:** ${result.infoCount}`);
  lines.push('');

  for (const cat of result.categories) {
    const hasCritical = cat.items.some(i => i.severity === 'critical');
    const hasWarning = cat.items.some(i => i.severity === 'warning');
    const icon = hasCritical ? '🔴' : hasWarning ? '🟡' : '🟢';

    lines.push(`### ${icon} ${cat.name}`);
    for (const item of cat.items) {
      const sevIcon = item.severity === 'critical' ? '🔴'
        : item.severity === 'warning' ? '🟡' : '🔵';
      lines.push(`- ${sevIcon} ${item.message}`);
      if (item.detail) {
        const detailLines = item.detail.split('\n');
        for (const dl of detailLines) {
          lines.push(`  - ${dl}`);
        }
      }
    }
    lines.push('');
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Derived link graph (Phase 1) ---

function toolPolicy(args) {
  const pocketDir = getPocketDir();
  if (args.init) {
    const created = policy.initPolicy(pocketDir);
    return { content: [{ type: 'text', text: JSON.stringify(created, null, 2) }] };
  }
  const report = policy.checkPolicy(pocketDir);
  const failed = args.strict ? report.counts.violated : report.counts.blocking;
  return {
    content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
    isError: failed > 0,
  };
}

function runOverlayScenario(pocketDir, task, overlays) {
  const libDir = path.join(__dirname, 'lib');
  const overlayMod = require(path.join(libDir, 'scenario-overlay'));
  const capsuleDiff = require(path.join(libDir, 'capsule-diff'));
  const capsuleMod = require(path.join(libDir, 'context-capsule'));
  const beliefMod = require(path.join(libDir, 'belief'));
  const snapshot = require(path.join(libDir, 'memory-snapshot')).createSnapshot(pocketDir);
  const provider = (dir, query, opts) => buildContextPack(dir, query, opts);
  const baseCapsule = capsuleMod.buildCapsule(pocketDir, task, { snapshot, backgroundProvider: provider });
  const baseBelief = beliefMod.computeBelief(snapshot.nodeGraph);
  const before = new Map();
  for (const claim of baseBelief.claims || []) before.set(claim.id, claim);
  const branches = [];
  for (let index = 0; index < overlays.length; index++) {
    const overlay = overlayMod.normalizeOverlayDocument(overlays[index]);
    const errors = overlayMod.validateOverlay(overlay);
    if (errors.length > 0) {
      return { ok: false, action: 'scenario-overlay', code: errors[0].code, error: errors.map((entry) => entry.code + ': ' + entry.message).join('; ') };
    }
    const compiled = capsuleDiff.compileCapsuleForOverlay(pocketDir, task, overlay, { snapshot, backgroundProvider: provider });
    const diff = capsuleDiff.diffCapsules(baseCapsule, compiled.capsule, { overlay, graph: snapshot.nodeGraph });
    const candidateBelief = beliefMod.computeBelief(compiled.graph);
    const changes = [];
    for (const claim of candidateBelief.claims || []) {
      const prev = before.get(claim.id);
      if (!prev || prev.derivedStatus !== claim.derivedStatus || prev.bestPathStrength !== claim.bestPathStrength || prev.independentSupportCount !== claim.independentSupportCount) {
        changes.push({
          id: claim.id, label: claim.label,
          before: prev ? prev.derivedStatus : null, after: claim.derivedStatus,
          beforeStrength: prev ? prev.bestPathStrength : null, afterStrength: claim.bestPathStrength,
        });
      }
    }
    branches.push({
      id: overlay.id || ('overlay-' + (index + 1)),
      overlay,
      capsule: compiled.capsule,
      diff,
      beliefDelta: { baseCounts: baseBelief.counts || null, candidateCounts: candidateBelief.counts || null, changes },
    });
  }
  return {
    ok: true,
    action: 'scenario-overlay',
    schema: 'scenario-overlay-result/v1',
    hypothetical: true,
    readOnly: true,
    task,
    base: {
      sourceSnapshotHash: baseCapsule.snapshot && baseCapsule.snapshot.sourceSnapshotHash || null,
      complete: !!baseCapsule.complete,
      counts: {
        hardConstraints: (baseCapsule.hardConstraints || []).length,
        directEvidence: (baseCapsule.directEvidence || []).length,
        decisions: (baseCapsule.decisions || []).length,
        testsAndFiles: (baseCapsule.testsAndFiles || []).length,
        conflicts: (baseCapsule.conflicts || []).length,
        gaps: (baseCapsule.gaps || []).length,
      },
    },
    branches,
  };
}

function toolScenario(args) {
  const pocketDir = getPocketDir();
  const overlays = [];
  if (Array.isArray(args.overlays)) overlays.push(...args.overlays);
  if (args.overlay && typeof args.overlay === 'object') overlays.push(args.overlay);
  if (args.overlayPath) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.resolve(String(args.overlayPath)), 'utf8'));
      if (Array.isArray(raw)) overlays.push(...raw); else overlays.push(raw);
    } catch (error) {
      return { content: [{ type: 'text', text: JSON.stringify({ ok: false, action: 'scenario-overlay', code: 'INVALID_OVERLAY_FILE', error: error.message }, null, 2) }], isError: true };
    }
  }
  if (!args.scenario && !args.scenarioPath && overlays.length > 0) {
    const task = args.task !== undefined && args.task !== null ? String(args.task) : '';
    if (!task.trim()) {
      return { content: [{ type: 'text', text: JSON.stringify({ ok: false, action: 'scenario-overlay', code: 'USAGE', error: 'task is required with overlay' }, null, 2) }], isError: true };
    }
    let payload;
    try {
      payload = runOverlayScenario(pocketDir, task, overlays);
    } catch (error) {
      payload = { ok: false, action: 'scenario-overlay', code: error.code || 'OVERLAY_ERROR', error: error.message };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }
  const source = args.scenario || args.scenarioPath;
  if (!source) {
    return { content: [{ type: 'text', text: '❌ Error: pass scenario (object) or scenarioPath (file).' }], isError: true };
  }
  const result = scenarioAnalysis.runScenario(pocketDir, source, {
    task: args.task,
    depth: args.depth,
    maxNodes: args.maxNodes,
    maxVisited: args.maxVisited,
  });
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

function toolMemoryDiagnostics(args) {
  const pocketDir = getPocketDir();
  if (args.outcome || args.outcomePath) {
    let payload;
    try {
      const libDir = path.join(__dirname, 'lib');
      const outcomeMod = require(path.join(libDir, 'task-outcome'));
      const outcomeDoc = args.outcome || JSON.parse(fs.readFileSync(path.resolve(String(args.outcomePath)), 'utf8'));
      const errors = outcomeMod.validateOutcome(outcomeDoc);
      if (errors.length > 0) {
        payload = { ok: false, action: 'outcome', code: errors[0].code, errors, error: errors.map((entry) => entry.code + ': ' + entry.message).join('; ') };
      } else {
        const capsuleDoc = args.capsule || (args.capsulePath ? JSON.parse(fs.readFileSync(path.resolve(String(args.capsulePath)), 'utf8')) : null);
        if (!capsuleDoc || typeof capsuleDoc !== 'object' || Array.isArray(capsuleDoc)) {
          payload = { ok: false, action: 'outcome', code: 'USAGE', error: 'capsule object or capsulePath is required with outcome' };
        } else {
          const feedback = outcomeMod.analyzeOutcome(outcomeDoc, { capsule: capsuleDoc, projectRoot: path.dirname(path.resolve(pocketDir)) });
          const { snapshotId } = require(path.join(libDir, 'memory-snapshot')).snapshotIdentity(pocketDir);
          const proposal = outcomeMod.generateProposal(outcomeDoc, feedback, { snapshotId });
          payload = { ok: true, action: 'outcome', writePolicy: 'propose-only', feedback, proposal };
          if (args.propose) {
            try {
              const converted = outcomeMod.proposalToChangeSet(pocketDir, proposal);
              payload.converted = converted.ok;
              if (converted.ok) {
                payload.changeSet = converted.changeSet;
                payload.applied = converted.applied;
                payload.skipped = converted.skipped;
                if (args.out) {
                  fs.writeFileSync(path.resolve(String(args.out)), JSON.stringify(converted.changeSet, null, 2) + '\n', 'utf-8');
                  payload.out = path.resolve(String(args.out));
                }
              } else {
                payload.conversionCode = converted.code;
                payload.skipped = converted.skipped || [];
              }
            } catch (error) {
              payload.convertError = { code: error.code || 'CHANGESET_FAILED', message: error.message };
            }
          }
        }
      }
    } catch (error) {
      payload = { ok: false, action: 'outcome', code: error.code || 'OUTCOME_FAILED', error: error.message };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }
  const result = args.propose
    ? memoryDiagnostics.propose(pocketDir, { now: args.now })
    : memoryDiagnostics.scan(pocketDir);
  if (args.out && result.changeSet) {
    fs.writeFileSync(path.resolve(String(args.out)), JSON.stringify(result.changeSet, null, 2) + '\n', 'utf-8');
  }
  const payload = Object.assign({}, result);
  if (args.out && result.changeSet) payload.out = path.resolve(String(args.out));
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: result.ok === false };
}

function toolIntent(args) {
  const pocketDir = getPocketDir();
  let result;
  if (args.action === 'open') {
    result = intentLedger.openIntent(pocketDir, {
      intentId: args.intentId,
      claimId: args.claimId,
      author: args.author,
      files: args.files,
      baseSnapshotId: args.baseSnapshotId,
      ttlMinutes: args.ttlMinutes,
    });
  } else if (args.action === 'close') {
    result = intentLedger.closeIntent(pocketDir, args.intentId);
  } else if (args.action === 'list') {
    result = intentLedger.listIntents(pocketDir);
    try {
      const status = agentMerge.status(pocketDir);
      result = Object.assign({}, result, { caps: status.caps, leases: status.leases });
    } catch (e) { /* coordination layer is optional */ }
  } else if (args.action === 'caps') {
    result = agentMerge.capList(pocketDir, {});
  } else if (args.action === 'leases') {
    try {
      const status = agentMerge.status(pocketDir);
      result = { ok: true, leases: status.leases };
    } catch (e) {
      result = { ok: false, error: e.message };
    }
  } else {
    result = { ok: false, error: 'Unknown intent action: ' + args.action };
  }
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: result.ok === false };
}

function toolGraph(args) {
  const pocketDir = getPocketDir();
  const action = args.action === undefined ? 'view' : String(args.action);
  if (['evidence-ingest', 'test-select', 'projection', 'symbol-drift', 'evidence-list'].includes(action) || (action === 'drift' && args.shape === true)) {
    let payload;
    try {
      const fabric = require(path.join(__dirname, 'lib', 'evidence-fabric'));
      const targetAction = action === 'drift' ? 'symbol-drift' : action;
      payload = fabric.handleGraphEvidenceAction(targetAction, pocketDir, args);
    } catch (error) {
      payload = { ok: false, action, code: error.code || 'EVIDENCE_FABRIC_FAILED', error: error.message };
    }
    const isSelect = action === 'test-select' && payload && payload.schema === 'test-select/v1';
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: isSelect ? false : payload.ok === false };
  }
  if (['show', 'path', 'impact', 'timeline', 'diff', 'lint'].includes(action)) {
    const wantsGraph = ['show', 'path', 'lint'].includes(action) ||
      (action === 'impact' && !args.explain);
    const graph = wantsGraph
      ? require(path.join(__dirname, 'lib', 'graph-store-bridge')).loadGraph(pocketDir).graph
      : null;
    let query;
    if (action === 'show') query = graphQuery.show(pocketDir, args.nodeId, { graph });
    else if (action === 'path') query = graphQuery.path(pocketDir, args.from, args.to, { graph });
    else if (action === 'impact') {
      query = args.explain
        ? graphQuery.impactReport(pocketDir, args.target, {
          depth: args.depth,
          maxNodes: args.maxNodes,
          maxVisited: args.maxVisited,
          graph: graph,
        })
        : graphQuery.impact(pocketDir, args.target, {
          depth: args.depth,
          maxNodes: args.maxNodes,
          maxVisited: args.maxVisited,
          graph: graph,
        });
    }
    else if (action === 'timeline') query = graphQuery.timeline(pocketDir, { scope: args.scope, asOf: args.asOf });
    else if (action === 'diff') query = graphQuery.diffContract(args.contractA, args.contractB);
    else query = graphQuery.lint(pocketDir, { graph });
    return { content: [{ type: 'text', text: JSON.stringify(query, null, 2) }], isError: query.ok === false };
  }
  if (['belief', 'drift', 'dedupe', 'check', 'why-not', 'what-changed'].includes(action)) {
    let payload;
    try {
      const libDir = path.join(__dirname, 'lib');
      const loadGraph = () => require(path.join(libDir, 'graph-store-bridge')).loadGraph(pocketDir).graph;
      if (action === 'what-changed') {
        let before = args.whatChangedBefore || args.before;
        let after = args.whatChangedAfter || args.after;
        if (!before && args.whatChangedBeforePath) before = JSON.parse(fs.readFileSync(path.resolve(String(args.whatChangedBeforePath)), 'utf8'));
        if (!after && args.whatChangedAfterPath) after = JSON.parse(fs.readFileSync(path.resolve(String(args.whatChangedAfterPath)), 'utf8'));
        if (!before || !after) { const e = new Error('what-changed needs before/after documents or beforePath/afterPath'); e.code = 'USAGE'; throw e; }
        payload = Object.assign({ ok: true, action }, require(path.join(libDir, 'capsule-diff')).whatChanged(before, after));
      } else if (action === 'belief') {
        const options = { graph: loadGraph() };
        if (args.maxIndependent !== undefined) options.maxIndependent = args.maxIndependent;
        payload = Object.assign({ ok: true, action }, require(path.join(libDir, 'belief')).beliefForPocket(pocketDir, options));
      } else if (action === 'drift') {
        const options = {};
        if (args.asOf !== undefined) options.asOf = args.asOf;
        let baseline = args.baseline;
        if (!baseline && args.baselinePath) baseline = JSON.parse(fs.readFileSync(path.resolve(String(args.baselinePath)), 'utf8'));
        if (baseline) options.baseline = baseline;
        if (Array.isArray(args.relations)) options.relations = args.relations;
        payload = Object.assign({ ok: true, action }, require(path.join(libDir, 'memory-lifecycle')).buildLifecycleView(pocketDir, options));
      } else if (action === 'dedupe') {
        payload = Object.assign({ ok: true, action }, require(path.join(libDir, 'dedupe')).dedupeForPocket(pocketDir, { graph: loadGraph() }));
      } else if (action === 'check') {
        const invariantCheck = require(path.join(libDir, 'invariant-check'));
        let invariants = invariantCheck.DEFAULT_INVARIANTS;
        if (Array.isArray(args.invariants)) invariants = args.invariants;
        else if (args.invariantsPath) {
          const doc = JSON.parse(fs.readFileSync(path.resolve(String(args.invariantsPath)), 'utf8'));
          invariants = Array.isArray(doc) ? doc : (doc && doc.invariants);
          if (!Array.isArray(invariants)) { const e = new Error('invariants file must be an array or { invariants: [...] }'); e.code = 'INVALID_INVARIANTS_FILE'; throw e; }
        }
        const options = { withCore: args.core === true };
        if (args.maxNodes !== undefined) options.maxNodes = args.maxNodes;
        const outcome = invariantCheck.checkInvariants(loadGraph(), invariants, options);
        payload = Object.assign({ ok: outcome.satisfied, action, source: args.invariantsPath ? path.resolve(String(args.invariantsPath)) : (Array.isArray(args.invariants) ? 'inline' : 'default') }, outcome);
      } else {
        const selector = args.claim || args.nodeId || args.target;
        const targetVerdict = args.targetVerdict || args.verdict;
        if (!selector || !targetVerdict) { const e = new Error('why-not needs claim (selector) and targetVerdict'); e.code = 'USAGE'; throw e; }
        payload = Object.assign({ ok: true, action }, require(path.join(libDir, 'invariant-check')).whyNot(loadGraph(), String(selector), String(targetVerdict)));
      }
    } catch (error) {
      payload = { ok: false, action, code: error.code || 'GRAPH_310_FAILED', error: error.message };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }
  if (action === 'relations') {
    const filters = {};
    if (args.relationType !== undefined) filters.type = args.relationType;
    if (args.relationStatus !== undefined) filters.status = args.relationStatus;
    if (args.relationBasis !== undefined) filters.basis = args.relationBasis;
    let payload;
    try {
      payload = Object.assign({ ok: true, action: 'relations' }, deriveFileRelations(pocketDir, filters));
    } catch (error) {
      payload = { ok: false, action: 'relations', code: error.code || 'INVALID_RELATION_FILTER', error: error.message };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }
  if (['deps-of', 'evidence-for', 'claims-by-file', 'tests-for-claim', 'active-at', 'conflicts', 'orphans'].includes(action)) {
    let payload;
    try {
      const graph = require(path.join(__dirname, 'lib', 'graph-store-bridge')).loadGraph(pocketDir).graph;
      let namedArgs = {};
      if (action === 'deps-of' || action === 'evidence-for' || action === 'tests-for-claim') {
        namedArgs = { node: args.nodeId || args.target || args.from };
      } else if (action === 'claims-by-file') {
        namedArgs = { path: args.path || args.target || args.nodeId };
      } else if (action === 'active-at') {
        const raw = args.asOf;
        let asOf = null;
        if (typeof raw === 'number' && Number.isFinite(raw)) asOf = raw;
        else if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) asOf = Number(raw.trim());
        else if (typeof raw === 'string' && raw.trim()) {
          try { asOf = require(path.join(__dirname, 'lib', 'graph-primitives')).toEpochDay(raw); }
          catch (dateError) {
            // toEpochDay 自己抛的是 E_CANON_TIME（图存储口径）；MCP 契约统一收成
            // INVALID_QUERY，与 CLI active-at 一致，调用方只需认一种错误码。
            const e = new Error('active-at: invalid date "' + raw + '" (expected epoch day or YYYY-MM-DD)');
            e.code = 'INVALID_QUERY';
            throw e;
          }
        }
        if (asOf === null || !Number.isFinite(asOf)) {
          const e = new Error('active-at needs asOf as an epoch day number or a YYYY-MM-DD date');
          e.code = 'INVALID_QUERY';
          throw e;
        }
        namedArgs = { asOf };
      }
      const overrides = {};
      const budget = {};
      if (args.maxNodes !== undefined) budget.maxNodes = args.maxNodes;
      if (args.maxVisited !== undefined) budget.maxEdges = args.maxVisited;
      if (args.limit !== undefined) budget.limit = args.limit;
      if (Object.keys(budget).length) overrides.budget = budget;
      // 快档(graph-retrieval/v1):绑定通过走定位+名单(业务载荷与真值逐字相同),
      // 过期/损坏/缺失如实回退真值并标 plan.fallback,不静默。
      let retrieval = null;
      try {
        const bridge = require(path.join(__dirname, 'lib', 'graph-store-bridge'));
        const read = bridge.readStore(pocketDir);
        if (read.status === 'fresh' && read.manifest) {
          retrieval = bridge.loadRetrieval(pocketDir, {
            baseGraphRoot: read.manifest.graphRoot,
            baseStoreManifestHash: bridge.storeManifestHashOf(read.manifest),
            sourceSnapshotHash: require(path.join(__dirname, 'lib', 'memory-snapshot')).snapshotIdentity(pocketDir).memoryDigest,
            nodeCount: graph.nodes.length,
            edgeCount: graph.edges.length,
          });
        }
      } catch (retrievalError) {
        retrieval = {
          locator: null,
          locatorBuffer: null,
          filterOrdinals: null,
          fallback: true,
          fallbackReason: (retrievalError && retrievalError.code) || 'STALE_RETRIEVAL_INDEX',
          fallbackMessage: retrievalError && retrievalError.message,
        };
      }
      payload = graphQuery.runNamedQuery(graph, action, namedArgs, overrides, retrieval);
      payload.action = action;
    } catch (error) {
      payload = { ok: false, action: action, code: error.code || 'INVALID_QUERY', error: error.message };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }
  if (action === 'stats' || action === 'merkle') {
    const bridge = require(path.join(__dirname, 'lib', 'graph-store-bridge'));
    let payload;
    try {
      if (action === 'stats') {
        payload = bridge.statsOf(pocketDir);
      } else {
        if (args.proof && args.absent) {
          throw new Error('graph merkle: proof and absent are mutually exclusive');
        }
        payload = bridge.merkleOf(pocketDir, { proof: args.proof, absent: args.absent });
      }
    } catch (error) {
      payload = { ok: false, action: action, code: error.code || 'E_GRAPH_STORE', error: error.message };
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      isError: payload.ok === false,
    };
  }

  const typeFilter = args.type === undefined || args.type === null || String(args.type).trim() === ''
    ? null
    : String(args.type).trim();

  if (action === 'rebuild') {
    const r = writeGraphCache(pocketDir);
    const s = require(path.join(__dirname, 'lib', 'graph-store-bridge')).writeStore(pocketDir);
    const lines = [];
    lines.push(`✅ **Graph cache rebuilt** — ${r.nodes} nodes · ${r.edges} edges`);
    lines.push(`- JSONL: ${path.relative(process.cwd(), r.path) || r.path} (${r.bytes} bytes)`);
    lines.push(`- Store: ${path.relative(process.cwd(), s.path) || s.path} (${s.bytes} bytes, root ${s.manifest.graphRoot})`);
    const parts = Object.keys(r.stats.byType).sort().map((t) => `${t} ${r.stats.byType[t]}`);
    if (parts.length) lines.push(`- ${parts.join(' · ')}`);
    lines.push('');
    lines.push('Markdown files remain the single source of truth —');
    lines.push('the graph is a derived cache; delete it and rebuild anytime.');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (action === 'verify') {
    const bridge = require(path.join(__dirname, 'lib', 'graph-store-bridge'));
    const deep = !!args.deep;
    let store;
    try {
      store = deep ? bridge.verifyDeepOf(pocketDir) : bridge.verifyStore(pocketDir);
    } catch (error) {
      store = { ok: false, action: 'verify', deep: deep, status: 'error', code: error.code || 'E_GRAPH_STORE', error: error.message };
    }
    const legacy = verifyGraphCache(pocketDir);
    const legacyCounts = legacy.status !== 'missing';
    const ok = !!store.ok && (!legacyCounts || !!legacy.ok);
    const lines = [];
    if (ok) {
      lines.push(`✅ **Graph cache ${store.status === 'missing' ? 'not present' : 'matches the sources'}**`);
      if (deep) {
        lines.push(`- Nodes: ${store.nodes} · Edges: ${store.edges} · Leaves: ${store.leafCount}`);
      } else if (store.stats) {
        lines.push(`- Nodes: ${store.stats.nodes} · Edges: ${store.stats.edges}`);
      }
      if (store.graphRoot) lines.push(`- Root: ${store.graphRoot}`);
      lines.push(`- Legacy JSONL: ${legacy.status}`);
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }
    lines.push('❌ **Graph cache does not match the sources:**');
    if (!store.ok) {
      if (store.reason) lines.push(`- store: ${store.reason}`);
      for (const issue of store.issues || []) {
        lines.push(`- store: ${issue.problem || issue.message || JSON.stringify(issue)}`);
      }
    }
    if (legacyCounts && !legacy.ok) {
      if (legacy.reason) lines.push(`- legacy: ${legacy.reason}`);
      for (const issue of legacy.issues || []) {
        lines.push(`- legacy: ${issue.problem || issue.message || JSON.stringify(issue)}`);
      }
    }
    lines.push('');
    lines.push('Fix: call this tool with action="rebuild" (or `context-pocket-quan graph rebuild`).');
    return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
  }

  if (action !== 'view') {
    return {
      content: [{ type: 'text', text: `❌ Error: unknown action "${action}". Use "view", "rebuild" or "verify".` }],
      isError: true,
    };
  }

  const KNOWN_TYPES = ['modifies', 'mentions', 'references', 'decided-in', 'supersedes', 'last-changed',
    'tagged', 'opened-in', 'completed-in', 'implements',
    'derived-from', 'covers', 'contradicts', 'duplicate-of'];
  if (typeFilter && !KNOWN_TYPES.includes(typeFilter)) {
    return {
      content: [{ type: 'text', text: `❌ Error: unknown edge type "${typeFilter}". Known types: ${KNOWN_TYPES.join(', ')}.` }],
      isError: true,
    };
  }

  const limit = intOption(args.limit, 100);
  const r = readGraph(pocketDir);
  const graph = r.graph;

  let edges = graph.edges;
  if (typeFilter) edges = edges.filter((e) => e.type === typeFilter);
  const total = edges.length;
  const shown = limit === 0 ? edges : edges.slice(0, limit);

  const nodesByType = {};
  for (const n of graph.nodes) nodesByType[n.type] = (nodesByType[n.type] || 0) + 1;

  const lines = [];
  lines.push('## ContextPocket · Derived link graph');
  lines.push(`- Nodes: ${graph.stats.nodes} (${Object.keys(nodesByType).sort().map((t) => `${nodesByType[t]} ${t}`).join(', ')})`);
  const parts = Object.keys(graph.stats.byType).sort().map((t) => `${t} ${graph.stats.byType[t]}`);
  lines.push(`- Edges: ${graph.stats.edges}${parts.length ? ' — ' + parts.join(' · ') : ''}`);
  lines.push(`- Cache: ${r.cacheStatus}${r.rebuilt ? ` (was ${r.previousStatus}, rewritten on read)` : ''} · ${path.relative(process.cwd(), r.path) || r.path}`);
  lines.push('');

  const title = typeFilter
    ? `### ${typeFilter} edges (${total})`
    : `### Edges (${total}${limit !== 0 && total > shown.length ? `, showing first ${shown.length} — pass limit=0 for all, type to filter` : ''})`;
  lines.push(title);
  if (shown.length === 0) {
    lines.push(`*(no edges${typeFilter ? ` of type "${typeFilter}"` : ''} derived from this pocket)*`);
  }
  for (const e of shown) {
    const weak = e.evidence === 'weak' ? ' · **weak**' : '';
    const via = e.via ? ` · via ${e.via}` : '';
    const src = `source ${e.source}${e.tId !== null && e.tId !== undefined ? ' · T' + e.tId : ''}`;
    const recorded = e.recordedAt === null || e.recordedAt === undefined ? 'unknown' : `T${e.recordedAt}`;
    const validFrom = e.validFrom === null || e.validFrom === undefined ? 'unknown' : `T${e.validFrom}`;
    const validTo = e.validTo === null || e.validTo === undefined ? '∞' : `T${e.validTo}`;
    lines.push(`- \`${e.from}\` —${e.type}→ \`${e.to}\`${weak}${via} (${src}; recorded ${recorded}; valid ${validFrom}–${validTo})`);
  }
  lines.push('');
  lines.push('Derived from log.md / log-archive.md / decisions.md / code-map.md — every edge cites its source; weak evidence is marked. recall with withContext uses the live derivation, so it never depends on this cache.');

  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

// --- Git safety net ---

function toolSync(args) {
  const pocketDir = getPocketDir();
  const auto = !!args.auto;
  const dryRun = !!args.dryRun;
  const lastN = intOption(args.lastN, 5);

  const result = syncPocket(pocketDir, { auto, dryRun, lastN });

  const lines = [];
  lines.push('**ContextPocket · Git Safety Net (sync)**');
  lines.push('');

  if (result.skipped) {
    lines.push(`ℹ️ **Skipped:** ${result.reason}`);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (result.error) {
    lines.push(`❌ **Error:** ${result.error}`);
    return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
  }

  if (result.clean) {
    lines.push(`✅ **No unrecorded changes** — ${result.changedCount} staged file(s), all covered by recent T-blocks.`);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  const files = result.unrecorded.map(c => {
    if (!c.mentionedIn || c.mentionedIn.length === 0) return `- ${c.path}`;
    const where = c.mentionedIn.map(m => `T${m.tId}/${m.section}`).join(', ');
    return `- ${c.path} — *only mentioned in ${where}, never in Action*`;
  }).join('\n');
  const mentionHint = result.mentionedOnly && result.mentionedOnly.length
    ? '\n\n> ℹ️ ' + result.mentionedOnly.length + ' of these already appear in another section of a recent T-block. If you really changed them, prefer `log amend T<n> --action "…"` over an [auto] block — the turn exists, only its Action section is incomplete.'
    : '';

  if (result.dryRun) {
    lines.push(`📋 **Plan (dry-run):** ${result.unrecorded.length} staged file(s) not recorded in recent T-blocks:`);
    lines.push(files + mentionHint);
    lines.push('');
    lines.push(`Would auto-record T${result.nextT} with tag \[auto\]. *(dry-run: no files modified)*`);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (result.auto && result.filled) {
    lines.push(`✅ **Auto-recorded:** added T${result.tId} [auto] covering ${result.unrecorded.length} staged file(s):`);
    lines.push(files + mentionHint);
    lines.push('');
    lines.push('Review the auto T-block and expand with real details if needed.');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  // report-only
  lines.push(`⚠️ **Unrecorded staged changes:** ${result.unrecorded.length} file(s) not covered by recent T-blocks:`);
  lines.push(files + mentionHint);
  lines.push('');
  lines.push('Call again with `auto: true` to auto-record, or record manually.');
  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

// --- Write ---

function toolLogAppend(args) {
  const pocketDir = getPocketDir();

  // gist 会落在块头 `## T7 · <gist> · [标签]` 上：只收文本，`{ gist: true }` 与没传同罪
  const gist = textOption(args, 'gist');
  if (!gist) {
    return {
      content: [{ type: 'text', text: '❌ Error: gist is required' }],
      isError: true,
    };
  }

  // 字段形状与 CLI 入口共用一份定义（lib/fields.js），见该文件头的原因说明
  const fields = turnFields(args);
  // 写时冲突闸默认开，与 CLI 的 --no-conflict-check 同一语义
  if (args.conflictCheck === false) fields.conflictCheck = false;
  const result = appendLogBlock(pocketDir, fields);

  // 副作用：更新 hub 活跃信息 + 刷新搜索索引（都 best-effort，不阻断记录）
  afterWrite(pocketDir, { latestT: result.tId, gist });

  let output = `✅ **T${result.tId} added:** ${gist}`;
  const whenLine = describeWhenLine(result.when);
  if (whenLine) {
    // 把这一轮真正记下的时间回给 Agent：它下一步就该确认这个时间对不对。
    // 与 CLI 同一句话（lib/when.js 的 describeWhenLine），两个入口不该各说一套
    output += `\n⏱ ${whenLine}`;
  }
  if (result.whenSkipped) {
    // Agent 给了 when，却因为 pocket 停在 v1 没落盘；不说就等于把话吞了
    output += `\n⚠️ ${result.whenSkipped}`;
  }
  // 检出的冲突已经写进本块的 Conflicts 节；Agent 必须当场看到，否则下一轮还会撞同一次
  if (result.conflictsWritten > 0) {
    output += `\n⚔️ ${result.conflictsWritten} conflict(s) recorded in T${result.tId}'s Conflicts section:`;
    for (const f of result.autoConflicts.filter((x) => x.severity === 'critical' || x.severity === 'warning')) {
      output += `\n- [${f.severity}] ${f.message}`;
    }
  }
  if (result.conflictCheckError) {
    output += `\n⚠️ This turn was NOT conflict-checked: ${result.conflictCheckError}`;
  }
  // 本轮新建的块缺了 verify 会判 ERROR 的小节：当场给修法，别等 archive/migrate 被拦
  if (result.missingSections && result.missingSections.length > 0) {
    output += `\n🧾 T${result.tId} is missing ${result.missingSections.join(' / ')} — verify counts that as an ERROR, which blocks archive, migrate and pre-commit. Fill it now: context_pocket_log_amend { tId: ${result.tId}, ${result.missingSections.map((s) => (s === 'User' ? 'user: "…"' : 'action: "…"')).join(', ')} }`;
  }

  if (args.verify !== false) {
    const verifyResult = verify(pocketDir);
    if (verifyResult.errorCount > 0) {
      output += `\n\n⚠️ **Verification found ${verifyResult.errorCount} error(s).** Run context_pocket_verify for details.`;
    }
  }

  return {
    content: [{ type: 'text', text: output }],
  };
}

function toolLogAmend(args) {
  const pocketDir = getPocketDir();

  const tId = toTId(args.tId);
  if (Number.isNaN(tId)) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId (integer) is required' }],
      isError: true,
    };
  }

  const payload = sectionFields(args);

  if (!hasAnySection(payload)) {
    return {
      content: [{ type: 'text', text: '❌ Error: pass at least one section to fill' }],
      isError: true,
    };
  }

  const result = amendLogBlock(pocketDir, tId, payload);

  if (!result.success) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${result.error}` }],
      isError: true,
    };
  }

  afterWrite(pocketDir);

  let output;
  if (result.unchanged && !result.when) {
    output = `ℹ️ **T${tId} unchanged** — those sections already exist and are never overwritten.`;
  } else if (result.unchanged) {
    output = `ℹ️ **T${tId} unchanged**`;
  } else {
    output = `✅ **T${tId} amended** — filled: ${result.filled.join(', ')}`;
  }
  if (result.when) {
    output += `\n⏱ ${result.when}`;
  }
  if (result.skipped.length > 0) {
    output += `\n\nAlready present, left untouched: ${result.skipped.join(', ')}`;
  }

  return { content: [{ type: 'text', text: output }] };
}

function toolAbsoluteAdd(args) {
  const pocketDir = getPocketDir();

  const text = textOption(args, 'text');
  if (!text) {
    return {
      content: [{ type: 'text', text: '❌ Error: text is required' }],
      isError: true,
    };
  }

  const result = addAbsoluteEntry(pocketDir, {
    text,
    gist: textOption(args, 'gist'),
    createdAt: intOption(args.tId, undefined),
  });

  return {
    content: [{
      type: 'text',
      text: `✅ **🔒 Added to absolute.md** (${result.count} entries) · T${result.tId}\n\n` +
            'Never compressed, never archived. Treat as binding for future turns.',
    }],
  };
}

function toolReqAdd(args) {
  const pocketDir = getPocketDir();
  const text = textOption(args, 'text');
  if (!text) {
    return {
      content: [{ type: 'text', text: '❌ Error: text is required' }],
      isError: true,
    };
  }

  const result = addRequirement(pocketDir, {
    text,
    // tags/impl 走 toList：MCP 传数组，`true`/空串这类缺值形状一律归成 []，
    // status 走 textOption：它会变成 requirements.md 里的 `## <status>` 分组标题
    tags: toList(args.tags),
    status: textOption(args, 'status') || 'Open',
    uncertain: !!args.uncertain,
    impl: toList(args.impl),
  });

  const prefix = args.uncertain ? '❓ ' : '';
  return {
    content: [{ type: 'text', text: `✅ **${prefix}R${result.rId} added:** ${text}` }],
  };
}

function toolDecisionAdd(args) {
  const pocketDir = getPocketDir();
  const title = textOption(args, 'title');

  if (!title) {
    return {
      content: [{ type: 'text', text: '❌ Error: title is required' }],
      isError: true,
    };
  }

  const result = addDecision(pocketDir, {
    title,
    // 五节都会原样进 decisions.md：`{ context: true }` 落盘就是 `- Context: true`
    context: textOption(args, 'context') || '',
    options: textOption(args, 'options') || '',
    decision: textOption(args, 'decision') || '',
    consequences: textOption(args, 'consequences') || '',
    supersedes: textOption(args, 'supersedes') || 'none',
  });

  return {
    content: [{ type: 'text', text: `✅ **ADR-${result.adrId} added:** ${title}` }],
  };
}

function toolHandoff(args = {}) {
  const pocketDir = getPocketDir();
  const maxTokens = Number(args.maxTokens);
  const result = generateHandoff(pocketDir, {
    format: args.format,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : undefined,
  });

  const budget = result.maxTokens
    ? `\n\nBudget: ~${result.estimatedTokens} / ${result.maxTokens} tokens`
      + (result.trimmed.length > 0 ? ` · trimmed: ${result.trimmed.join(', ')}` : '')
      + (result.overBudget ? ' · over budget (section 0 is never trimmed)' : '')
    : '';

  return {
    content: [
      {
        type: 'text',
        text: `✅ **Handoff generated:** T${result.tId} · ${result.date}\n\nFile: ContextPocket/handoff.md${budget}`,
      },
    ],
  };
}

function toolStateUpdate(args) {
  const pocketDir = getPocketDir();

  // 字段抽取与守卫只有一处定义（lib/fields.js stateUpdateFields），与 CLI 共用 ——
  // 键名拼写差异（nextStep / next-step）也在那里抹平。三条判据：
  // 一个文本字段都没给 = 只刷新头号的 T（工具描述就是这么承诺的）；
  // 给了字段却没给值 = 什么都没打算改，要报错；{ summary: true } 这类
  // 裸值绝不落盘（state.md 里留下一行 `- true` 就是谎话）。
  const { fields, invalid } = stateUpdateFields(args);

  if (invalid) {
    return {
      content: [{ type: 'text', text: '❌ Error: pass at least one of summary / nextStep / pitfall (each needs a value)' }],
      isError: true,
    };
  }

  const result = updateState(pocketDir, fields);

  const lines = [];
  lines.push('✅ **state.md updated**');
  lines.push(`- Updated fields: ${result.updatedFields.join(', ')}`);
  lines.push(`- Latest T: T${result.latestT}`);

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolPreferencesUpdate(args) {
  const pocketDir = getPocketDir();

  const key = textOption(args, 'key');
  const value = textOption(args, 'value');
  if (!key) {
    return {
      content: [{ type: 'text', text: '❌ Error: key is required' }],
      isError: true,
    };
  }
  if (value === undefined) {
    return {
      content: [{ type: 'text', text: '❌ Error: value is required (an empty or boolean value writes a meaningless line)' }],
      isError: true,
    };
  }

  const result = updatePreferences(pocketDir, {
    key,
    value,
  });

  const action = result.isNew ? 'added' : 'updated';
  return {
    content: [{
      type: 'text',
      text: `✅ **Preference ${action}:**\n- ${result.key}: ${result.value}\n- Latest T: T${result.latestT}`,
    }],
  };
}

function toolCodeMapUpdate(args = {}) {
  const pocketDir = getPocketDir();
  const autoSuggest = !!(args.autoSuggest || args.apply);
  let result;
  let appliedCandidates = null;
  if (args.apply) {
    const preview = updateCodeMap(pocketDir, { diffOnly: true, autoSuggest: true });
    const descOverrides = {};
    for (const [p, sug] of Object.entries(preview.suggestions || {})) descOverrides[p] = sug.text;
    result = updateCodeMap(pocketDir, { autoSuggest: true, descOverrides });
    // 第二次扫描时这些文件已带描述、不再算 undescribed，result.suggestions 会是空的；
    // 展示"采纳了什么"要用 preview 那份候选，按实际落盘名单过滤
    appliedCandidates = preview.suggestions || {};
  } else {
    result = updateCodeMap(pocketDir, { diffOnly: !!args.diff, autoSuggest });
  }

  const lines = [];
  const changeCount = (result.added || []).length + (result.addedDirs || []).length
    + (result.modified || []).length + (result.renamed || []).length
    + (result.removed || []).length + (result.removedDirs || []).length;
  if (changeCount > 0) {
    lines.push(args.diff ? '**code-map diff (not written):**' : '**code-map changes:**');
    for (const f of result.addedDirs || []) lines.push(`- A+ ${f}`);
    for (const f of result.added || []) lines.push(`- A ${f}`);
    for (const f of result.modified || []) lines.push(`- M ${f}`);
    for (const rn of result.renamed || []) lines.push(`- R ${rn.from} → ${rn.to}`);
    for (const f of result.removedDirs || []) lines.push(`- D- ${f}`);
    for (const f of result.removed || []) lines.push(`- D ${f}`);
    lines.push('');
  }

  if (args.diff) {
    lines.push('Dry run — code-map.md not written. Call again without diff to apply.');
  } else {
    lines.push('✅ **code-map.md updated**');
    lines.push(`- Added: ${result.addedCount} files`);
    lines.push(`- Modified: ${(result.modified || []).length}`);
    lines.push(`- Renamed: ${(result.renamed || []).length}`);
    lines.push(`- Removed: ${result.removedCount} files`);
    lines.push(`- Existing: ${result.existingCount} files`);
  }

  const sugEntries = Object.entries(result.suggestions || {});
  if (args.apply) {
    const appliedSet = new Set(result.applied || []);
    const entries = Object.entries(appliedCandidates).filter(([p]) => appliedSet.has(p));
    if (entries.length > 0) {
      lines.push('');
      lines.push('**Applied description candidates:**');
      for (const [p, sug] of entries) lines.push(`- ${p} → ${sug.text}`);
    }
  } else if (autoSuggest && sugEntries.length > 0) {
    lines.push('');
    lines.push('**Description candidates (from log):**');
    for (const [p, sug] of sugEntries) {
      lines.push(`- ${p} → ${sug.text}`);
    }
    lines.push('_(shown only — call with apply=true to accept)_');
  }

  if (!args.diff && (result.carriedDescriptions || []).length > 0) {
    lines.push('');
    lines.push('**Descriptions carried with renamed files:**');
    for (const rn of result.renamed || []) {
      if ((result.carriedDescriptions || []).includes(rn.to)) {
        lines.push(`- ${rn.from} → ${rn.to}`);
      }
    }
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Maintenance ---

function toolArchive(args) {
  const pocketDir = getPocketDir();
  const result = archiveLog(pocketDir, {
    keepLast: intOption(args.keepLast),
    dryRun: !!args.dryRun,
  });

  const lines = [];

  if (result.skipped) {
    lines.push('ℹ️ **Archive skipped**');
    lines.push(result.reason);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (args.dryRun) {
    lines.push('📋 **Archive plan (dry-run)**');
  } else {
    lines.push('✅ **Archive completed!**');
  }
  lines.push(`- Archived: ${result.archivedCount} blocks (T${result.firstArchivedId}–T${result.lastArchivedId})`);
  lines.push(`- Kept: ${result.keptCount} blocks (T${result.firstKeptId}–T${result.lastKeptId})`);
  lines.push('');

  if (result.summary.length > 0) {
    lines.push('**Archive summary:**');
    for (const line of result.summary) {
      lines.push(`- ${line}`);
    }
  }

  if (args.dryRun) {
    lines.push('');
    lines.push('*(dry-run: no files were modified)*');
  }

  // 归档改变了 T-block 分布 → 静默刷新索引（best-effort）
  afterWrite(pocketDir, { index: !args.dryRun });

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolRepair(args) {
  const pocketDir = getPocketDir();
  const result = repairLogIds(pocketDir, {
    dryRun: !!args.dryRun,
    applyRefs: !!args.applyRefs,
    author: args.author,
  });

  const lines = [];

  if (!result.success) {
    lines.push(`❌ **Repair failed:** ${result.error}`);
    if (result.renumbered && result.renumbered.length > 0) {
      lines.push('');
      lines.push('*(rolled back — nothing was changed)*');
    }
    return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
  }

  if (!result.changed) {
    lines.push(`✅ **Nothing to repair:** ${result.message}`);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  // 编号变了 → 派生索引必须重建（旧索引里的 T 号已经指错块）
  if (!result.dryRun) afterWrite(pocketDir, { latestT: result.latestTAfter, index: true });

  lines.push(result.dryRun
    ? `📋 **Repair plan (dry-run):** ${result.message}`
    : `✅ **Repair completed:** ${result.message}`);
  lines.push('');
  lines.push('**Renumbered:**');
  for (const c of result.renumbered) {
    lines.push(`- T${c.from} → T${c.to} (log.md:${c.line}) ${c.heading}`);
  }

  if (result.references.length > 0) {
    const shown = result.references.slice(0, 20);
    lines.push('');
    lines.push(result.applyRefs
      ? `**References rewritten (${result.references.length}):**`
      : `**References still naming an old T-id (${result.references.length}; NOT rewritten — pass applyRefs=true after you decide which block each one meant):**`);
    for (const r of shown) {
      lines.push(`- ${r.file}:${r.line} T${r.from} → T${r.to} ${r.text.slice(0, 90)}`);
    }
    if (result.references.length > shown.length) {
      lines.push(`- … +${result.references.length - shown.length} more`);
    }
  }

  const fileNames = result.fileNames || [];
  if (fileNames.length > 0) {
    lines.push('');
    lines.push(`**Attachment file names still carry an old id (${fileNames.length}) — never rewritten:** renaming means \`mv\` on the file, and repair does not move history. `
      + 'Run the mv, then `verify` to confirm the links hold.');
    for (const f of fileNames.slice(0, 20)) {
      lines.push(`- ${f.file}:${f.line} ${f.command}`);
    }
    if (fileNames.length > 20) lines.push(`- … +${fileNames.length - 20} more`);
  }

  if (result.stillShadowed && result.stillShadowed.length > 0) {
    lines.push('');
    lines.push(`⚠️ T${result.stillShadowed.join(', T')} also exist in log-archive.md: recall/search shows the log.md block and hides the archived one. `
      + 'The archive declares itself read-only, so repair does not renumber it.');
  }

  if (result.recordTId) {
    lines.push('');
    lines.push(`📝 Record block: T${result.recordTId} — the pocket itself now states that the tool moved these numbers.`);
  }

  if (result.dryRun) {
    lines.push('');
    lines.push('*(dry-run: no files were modified)*');
  }

  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

function toolMigrate(args) {
  const pocketDir = getPocketDir();

  if (args.list) {
    const info = listMigrations(pocketDir, args.to);
    const lines = [];
    lines.push('## ContextPocket · Migration');
    lines.push(`- **Current version:** ${info.currentVersion || '(unknown)'}`);
    lines.push(`- **Target version:** ${info.targetVersion}`);
    lines.push(`- **Latest registered:** ${info.latestVersion}`);
    lines.push(`- **Status:** ${info.isLatest ? 'up to date' : 'upgrade available'}`);

    if (info.error) {
      lines.push('');
      lines.push(`❌ **${info.error}**`);
      return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
    }

    if (info.path.length > 0 && !info.isLatest) {
      lines.push('');
      lines.push('**Migration path:**');
      for (const step of info.path) {
        lines.push(`- ${step.from} → ${step.to}: ${step.name}`);
      }
    }

    lines.push('');
    lines.push('**Registered steps:**');
    for (const s of info.available) {
      lines.push(`- ${s.from} → ${s.to}: ${s.name}${s.hasRun ? '' : ' (builtin)'}`);
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  const result = runMigration(pocketDir, {
    to: args.to,
    dryRun: !!args.dryRun,
  });

  const lines = [];

  if (result.skipped) {
    lines.push('ℹ️ **Migration skipped**');
    lines.push(result.reason);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (args.dryRun) {
    lines.push('📋 **Migration plan (dry-run)**');
    lines.push(`- From: ${result.fromVersion}`);
    lines.push(`- To: ${result.toVersion}`);
    lines.push(`- Steps: ${result.planned.length}${result.planned.length > 1 ? ' (multi-hop, all-or-nothing)' : ''}`);
    for (const [i, step] of result.planned.entries()) {
      lines.push(`  ${i + 1}. ${step.from} → ${step.to}: ${step.name}`);
    }
    lines.push('');
    lines.push('*(dry-run: no files were modified)*');
  } else {
    lines.push('✅ **Migration complete!**');
    lines.push(`- From: ${result.fromVersion} → To: ${result.toVersion}`);
    lines.push(`- Steps executed: ${result.steps.length}`);
    for (const [i, step] of result.steps.entries()) {
      lines.push(`  ${i + 1}. ${step.from} → ${step.to}: ${step.name}`);
    }
    lines.push(`- Backup: ${result.backupPath}`);
    lines.push('');
    lines.push('*A failed hop rolls the whole pocket back and deletes that backup.*');
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Git Hooks ---

function toolInstallHook() {
  const projectDir = process.cwd();
  const result = installPreCommitHook(projectDir);

  const lines = [];
  if (result.action === 'created') {
    lines.push('✅ **Pre-commit hook installed**');
  } else if (result.action === 'appended') {
    lines.push('✅ **Pre-commit hook appended to existing hook**');
  } else if (result.action === 'upgraded') {
    lines.push('✅ **Pre-commit hook upgraded to v3 (pocket lookup + sync + verify)**');
  } else if (result.action === 'already-installed') {
    lines.push('ℹ️ **Pre-commit hook already installed**');
  }
  lines.push(`- Hook path: ${result.hookPath}`);
  lines.push('');
  lines.push('Before each commit the hook will:');
  lines.push('1. check a `ContextPocket/` exists here — if not it prints a hint and skips (an');
  lines.push('   un-bootstrapped repo never gets its commits blocked)');
  lines.push('2. `context_pocket_sync` (auto) — record staged files missed in recent T-blocks');
  lines.push('3. `context_pocket_verify` — block on errors, allow warnings');
  if (!findPocketDir(projectDir)) {
    lines.push('');
    lines.push(
      `⚠️  No \`${POCKET_DIR_NAME}/\` in this project yet — the hook will skip every commit until you run \`context_pocket_bootstrap\`.`
    );
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolUninstallHook() {
  const projectDir = process.cwd();
  const result = uninstallPreCommitHook(projectDir);

  const lines = [];
  switch (result.action) {
    case 'deleted':
      lines.push('✅ **Pre-commit hook removed**');
      break;
    case 'removed-section':
      lines.push('✅ **ContextPocket section removed from pre-commit hook**');
      break;
    case 'not-found':
      lines.push('ℹ️ **No pre-commit hook found**');
      break;
    case 'not-installed':
      lines.push('ℹ️ **ContextPocket hook not found in pre-commit**');
      break;
  }
  lines.push(`- Hook path: ${result.hookPath}`);

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Long-term memory ---

function toolIndex(args) {
  const pocketDir = getPocketDir();
  const result = buildIndex(pocketDir, { rebuild: !!args.rebuild });

  const lines = [];
  lines.push(`✅ **Search index ${result.unchanged ? 'already up to date' : result.rebuilt ? 'built' : 'refreshed'}**`);
  lines.push(`- Docs indexed: ${result.docsCount} (T-blocks + ADRs + reqs + prefs)`);
  lines.push(`- Terms: ${result.termsCount}`);
  if (!result.rebuilt) {
    lines.push(`- Delta: +${result.added} added · ~${result.updated} updated · -${result.removed} removed · ${result.reused} reused`);
    lines.push(`- Re-tokenized: ${result.retokenized} of ${result.docsCount} docs`);
  }
  lines.push(`- Took: ${result.tookMs}ms`);
  lines.push(`- File: ${path.relative(process.cwd(), result.path) || result.path}`);
  lines.push('');
  lines.push('Markdown files remain the single source of truth —');
  lines.push('the index is a derived cache you can rebuild anytime.');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolDistill(args) {
  const pocketDir = getPocketDir();

  // ---- 3.9 M3：Distill Candidate 预览 / ChangeSet 提案 / 回滚（与 CLI 同口径）----
  if (args.rollback !== undefined && args.rollback !== null && args.rollback !== '') {
    let payload;
    try {
      const file = path.resolve(String(args.rollback));
      const changeSet = JSON.parse(fs.readFileSync(file, 'utf8'));
      payload = Object.assign({ ok: true }, distillCandidates.buildRollbackChangeSet(pocketDir, changeSet));
    } catch (error) {
      payload = { ok: false, action: 'distill-rollback', code: error.code || 'INVALID_CHANGESET', error: error.message };
    }
    if (payload.ok && args.out) {
      const outPath = path.resolve(String(args.out));
      fs.writeFileSync(outPath, JSON.stringify(payload.changeSet, null, 2) + '\n', 'utf8');
      payload.out = outPath;
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }

  if (args.candidates || args.propose) {
    const kinds = typeof args.kinds === 'string' && args.kinds
      ? args.kinds.split(',').map((item) => item.trim()).filter(Boolean)
      : [];
    let payload;
    try {
      const built = distillCandidates.buildDistillCandidates(pocketDir, {
        kinds,
        limit: args.limit === undefined ? undefined : intOption(args.limit, 20),
      });
      if (args.propose) {
        if (args.candidate !== undefined && args.candidate !== null) {
          const index = intOption(args.candidate, 0);
          const candidate = built.candidates[index - 1];
          if (!candidate) {
            payload = {
              ok: false, action: 'distill-propose', code: 'CANDIDATE_NOT_FOUND',
              error: 'candidate ' + index + ' not found (1..' + built.candidates.length + ')',
            };
          } else {
            const prepared = distillCandidates.prepareCandidateChangeSet(pocketDir, candidate, { changeId: 'candidate-' + index });
            if (!prepared.ok) {
              payload = { ok: false, action: 'distill-propose', candidateIndex: index, code: prepared.code, error: prepared.message };
            } else {
              payload = {
                ok: true, action: 'distill-propose', candidateIndex: index,
                baseMemoryDigest: built.baseMemoryDigest,
                knowledgeLayerPresent: built.knowledgeLayerPresent,
                changeSet: prepared.changeSet,
                preview: prepared.preview,
              };
              if (args.out) {
                const outPath = path.resolve(String(args.out));
                fs.writeFileSync(outPath, JSON.stringify(prepared.changeSet, null, 2) + '\n', 'utf8');
                payload.out = outPath;
              }
            }
          }
        } else if (args.out) {
          payload = {
            ok: false, action: 'distill-propose', code: 'CANDIDATE_REQUIRED',
            error: 'out with propose needs candidate (1-based index); each candidate has its own ChangeSet',
          };
        } else {
          const preparedAll = distillCandidates.prepareCandidateChangeSets(pocketDir, built.candidates);
          if (!preparedAll.ok && preparedAll.code) {
            payload = {
              ok: false, action: 'distill-propose', code: preparedAll.code, error: preparedAll.message,
              baseMemoryDigest: built.baseMemoryDigest,
              knowledgeLayerPresent: built.knowledgeLayerPresent,
              candidates: built.candidates,
              proposals: [],
            };
          } else {
            payload = {
              ok: true, action: 'distill-propose',
              baseMemoryDigest: built.baseMemoryDigest,
              knowledgeLayerPresent: built.knowledgeLayerPresent,
              proposals: preparedAll.proposals,
            };
          }
        }
      } else {
        payload = {
          ok: true, action: 'distill-candidates',
          baseMemoryDigest: built.baseMemoryDigest,
          knowledgeLayerPresent: built.knowledgeLayerPresent,
          candidates: built.candidates,
        };
        if (args.out) {
          const outPath = path.resolve(String(args.out));
          fs.writeFileSync(outPath, JSON.stringify({
            schema: distillCandidates.CANDIDATE_SCHEMA,
            baseMemoryDigest: built.baseMemoryDigest,
            candidates: built.candidates,
          }, null, 2) + '\n', 'utf8');
          payload.out = outPath;
        }
      }
    } catch (error) {
      payload = {
        ok: false,
        action: args.propose ? 'distill-propose' : 'distill-candidates',
        code: error.code || 'INVALID_CANDIDATE',
        error: error.message,
      };
    }
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: payload.ok === false };
  }

  const dryRun = !!args.dryRun;
  const recentKeep = intOption(args.recentKeep, undefined);
  const knowledge = !!args.knowledge || !!args.apply;
  const apply = !!args.apply && !dryRun;
  const activate = !!args.activate;
  if (activate && !apply) {
    return {
      content: [{ type: 'text', text: '❌ Error: activate requires apply.' }],
      isError: true,
    };
  }
  const kinds = typeof args.kinds === 'string' && args.kinds
    ? args.kinds.split(',').map((item) => item.trim()).filter(Boolean)
    : [];

  const result = distill(pocketDir, {
    dryRun,
    recentKeep,
    knowledge,
    apply,
    activate,
    kinds,
    minSources: intOption(args.minSources, 1),
  });

  const lines = [];

  if (result.nothing) {
    lines.push('ℹ️ **Nothing to distill yet:**');
    lines.push('- No log-archive.md and no old turns in log.md.');
    lines.push('- Distill becomes useful once archiving has moved old T-blocks out (context_pocket_archive).');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  lines.push(`## 📦 Distill scan: T${result.tRange.min}–T${result.tRange.max} (${result.scannedBlocks} blocks)`);
  lines.push('');
  lines.push(`- Candidate decisions  (→ decisions.md):  ${result.candidates.decisions.length}`);
  lines.push(`- Candidate pitfalls   (→ state.md):      ${result.candidates.pitfalls.length}`);
  lines.push(`- Candidate preferences(→ preferences.md):${result.candidates.preferences.length}`);
  lines.push(`- Open ❓ in archive   (→ confirm):       ${result.candidates.uncertain.length}`);
  if (result.knowledge) {
    lines.push(`- Knowledge candidates (→ knowledge.md):  ${result.knowledge.candidates.length}`);
  }

  if (dryRun) {
    lines.push('');
    lines.push('*(dry-run: no report or knowledge file written — rerun without dryRun to save)*');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  lines.push('');
  lines.push(`✅ **Digest report generated: ${path.basename(result.outFile)}**`);
  if (result.knowledge && result.knowledge.promotion && result.knowledge.promotion.applied) {
    const promotion = result.knowledge.promotion;
    lines.push('');
    lines.push(`✅ **Knowledge written:** +${promotion.added} / ~${promotion.updated} / active ${promotion.activated} → knowledge.md`);
    if (promotion.missingSources.length > 0) {
      lines.push(`- ⚠️ ${promotion.missingSources.length} source(s) not found; those candidates stayed draft.`);
    }
  }
  lines.push('');
  lines.push('Next: review the report, merge still-valid items into the living docs');
  lines.push('(decisions.md / state.md / preferences.md) with their T references,');
  lines.push('then delete the report.');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolImport(args) {
  const pocketDir = getPocketDir();

  if (args.from === 'workbuddy' || args.source === 'workbuddy') {
    const result = require('./lib/importer').importWorkbuddyMemory(pocketDir, {
      file: args.file,
      dir: args.sourceDir,
      date: args.date,
      limit: intOption(args.limit, 100),
      truncate: intOption(args.truncate, 400),
      dryRun: !!args.dryRun,
      projectRoot: process.cwd(),
    });
    if (!result.ok) {
      return {
        content: [{ type: 'text', text: '❌ WorkBuddy memory import refused [' + result.code + ']: ' + result.reason }],
        structuredContent: result,
        isError: true,
      };
    }
    const text = result.dryRun
      ? `## 📋 WorkBuddy memory import plan (dry-run)\n- Planned entries: ${result.plannedTurns}\n- Skipped duplicates: ${result.skippedDuplicates}\n- Source: ${result.source} (${(result.files || []).join(', ')})`
      : `✅ **WorkBuddy memory imported**\n- Source: ${result.source}\n- Imported: ${result.imported} (T${result.tStart}–T${result.tEnd}, tagged [workbuddy-memory])\n- Skipped duplicates: ${result.skippedDuplicates}`;
    return { content: [{ type: 'text', text }], structuredContent: result, isError: false };
  }

  if (!args.file) {
    return {
      content: [{ type: 'text', text: '❌ Error: file is required (path to a session .jsonl file)' }],
      isError: true,
    };
  }

  const result = importSession(pocketDir, {
    file: args.file,
    source: args.source || 'auto',
    limit: intOption(args.limit, 100),
    truncate: intOption(args.truncate, 400),
    dryRun: !!args.dryRun,
  });

  if (result.dryRun) {
    const lines = [];
    lines.push(`## 📋 Import plan (dry-run): ${result.plannedTurns} turn(s) from ${result.source} session`);
    for (const p of result.preview) {
      lines.push(`- ${p.ts ? `[${p.ts}] ` : ''}${p.gist}`);
    }
    lines.push('');
    lines.push('*(dry-run: nothing written — rerun without dryRun to import)*');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (result.imported === 0) {
    return {
      content: [{
        type: 'text',
        text: 'ℹ️ **No importable turns found in this session file.**\nSupported: claude-code / codex session JSONL (source auto-detected).',
      }],
    };
  }

  const lines = [];
  lines.push('✅ **Session imported**');
  lines.push(`- Source: ${result.source}`);
  lines.push(`- Turns: ${result.imported} (T${result.tStart}–T${result.tEnd}, tagged [imported])`);
  lines.push('');
  lines.push('Imported blocks are conversation backfill — skim them with');
  lines.push('context_pocket_recall and enrich gists where needed.');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolMerge(args) {
  const pocketDir = getPocketDir();
  const from = textOption(args, 'from');
  if (!from) {
    return {
      content: [{ type: 'text', text: '❌ Error: from is required (path to the other ContextPocket/ or its project root)' }],
      isError: true,
    };
  }

  let result;
  try {
    const mergePocket = require('./lib/merge').mergePocket;
    result = mergePocket(pocketDir, {
      from,
      dryRun: !!args.dryRun,
      includeArchive: !!args.includeArchive,
      planId: args.planId,
      baseSnapshotHash: args.baseSnapshotHash,
      approved: args.approved === true,
    });
  } catch (e) {
    return { content: [{ type: 'text', text: '❌ Error: ' + e.message }], isError: true };
  }

  if (!result.ok) {
    return {
      content: [{ type: 'text', text: '❌ Error: ' + result.error + (result.rolledBack ? '\n(rolled back — target unchanged)' : '') }],
      isError: true,
    };
  }

  const lines = [];
  if (result.alreadyMerged) {
    lines.push('## ℹ️ Nothing new — this source is already merged');
    if (result.turns.archivedSkipped > 0) {
      lines.push(`- ${result.turns.archivedSkipped} archived turn(s) skipped (add includeArchive to merge them)`);
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  lines.push(result.dryRun ? '## 📋 Merge plan (dry-run)' : '## ✅ Pocket merged');
  lines.push('');
  lines.push(`- Source: ${result.source.pocketDir} (${result.source.version}, latest T${result.source.latestT})`);
  lines.push(`- Turns: ${result.turns.added} added · ${result.turns.duplicates} already present · ${result.turns.fixesAdded} fix block(s)`);
  if (result.newTIds.length > 0) {
    lines.push(`- New T: T${result.newTIds[0]}–T${result.newTIds[result.newTIds.length - 1]}`);
  }
  lines.push(`- Docs: ADR +${result.docs.adrsAdded} · R +${result.docs.reqsAdded} · 🔒 +${result.docs.absoluteAdded} · prefs +${result.docs.prefsAdded}`);
  if (result.docs.reqStatusConflicts.length > 0 || result.docs.prefConflicts.length > 0) {
    lines.push(`- Conflicts: ${result.docs.reqStatusConflicts.length} requirement(s), ${result.docs.prefConflicts.length} preference(s) — target kept`);
  }
  if (result.attachments.copied.length > 0) {
    lines.push(`- Attachments: ${result.attachments.copied.length} copied`);
  }
  if (result.turns.archivedSkipped > 0) {
    lines.push(`- Archive: ${result.turns.archivedSkipped} turn(s) skipped (add includeArchive to merge them)`);
  }
  if (result.dryRun) {
    lines.push('');
    lines.push('*(dry-run: nothing written)*');
  } else {
    lines.push(`- Report: ${result.reportPath}`);
    if (result.reviewId) {
      lines.push(`- Review: ${result.reviewId} (${result.reviewPending} pending) — apply with \`merge report --apply ${result.reviewId}\``);
    }
    lines.push(`- Verify: ${result.verifyAfter.errorCount} error(s), ${result.verifyAfter.warningCount} warning(s)`);
  }

  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

/** 把一条检索结果渲染成 Markdown（MCP 侧，不带 ANSI 颜色） */
function formatHubHitMarkdown(row) {
  const highlights = (r) => {
    if (!r.highlights || r.highlights.length === 0) return '';
    return '\n' + r.highlights.slice(0, 3).map((h) => {
      const snippet = h.text.length > 60 ? h.text.slice(0, 60) + '...' : h.text;
      return `  - ↳ [${h.field}] ${snippet}`;
    }).join('\n');
  };

  if (row.type === 'ADR') {
    return `- **ADR-${row.adrId}** · ${row.title}` + highlights(row);
  }
  if (row.type === 'R') {
    return `- **R${row.rId}** (${row.status})${row.uncertain ? ' ❓' : ''} · ${row.text}` + highlights(row);
  }
  if (row.type === 'pref') {
    return `- **pref** · ${row.line}` + highlights(row);
  }
  if (row.type === 'FIX') {
    return `- **${row.fixId}** · ${row.gist} → corrects T${row.targetId}` + highlights(row);
  }
  const tags = row.tags && row.tags.length > 0
    ? ' ' + row.tags.map((t) => `[${t}]`).join('')
    : '';
  return `- **T${row.id}**${tags} · ${row.gist}${row.archived ? ' (archived)' : ''}` + highlights(row);
}

function toolHub(args) {
  const action = args.action || 'list';
  const lines = [];

  if (action === 'merge') {
    const query = textOption(args, 'project');
    if (!query) {
      return {
        content: [{ type: 'text', text: '❌ Error: project is required for action=merge (registered name, basename or full path)' }],
        isError: true,
      };
    }
    const matches = findProjects(query);
    if (matches.length === 0) {
      const available = listProjects().map(({ key, project }) => project.name || path.basename(key));
      return {
        content: [{
          type: 'text',
          text: `❌ Error: no registered project matches "${query}"\n\nRegistered: ${available.length ? available.join(', ') : '(none)'}`,
        }],
        isError: true,
      };
    }
    if (matches.length > 1) {
      return {
        content: [{
          type: 'text',
          text: `❌ Error: project name "${query}" is ambiguous\n\n`
            + matches.map(({ key, project }) => `- ${project.name || '?'} · ${key}`).join('\n')
            + '\n\nUse the full path as project to disambiguate.',
        }],
        isError: true,
      };
    }
    return toolMerge({
      from: matches[0].key,
      dryRun: !!args.dryRun,
      includeArchive: !!args.includeArchive,
    });
  }

  if (action === 'pref') {
    // key / value 都只收文本（schema 写的就是 type: 'string'）：`{ value: true }` 存进
    // hub.json 后，下一个项目会把它当字符串 "true" 读出来用
    const key = textOption(args, 'key');
    const value = textOption(args, 'value');

    // 无 key → 列出全部全局偏好
    if (!key) {
      const prefs = getGlobalPref() || {};
      const entries = Object.entries(prefs);
      lines.push(`## Global preferences · ${getHubFile()}`);
      lines.push('');
      if (entries.length === 0) {
        lines.push('*(none — set with action=pref, key, value)*');
      } else {
        for (const [k, v] of entries) {
          lines.push(`- ${k}: ${v}`);
        }
      }
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    // 给了 value 却不是文本（true / 空串）：不能悄悄降级成"读取"，那会让人以为写进去了
    if (args.value !== undefined && value === undefined) {
      return {
        content: [{ type: 'text', text: '❌ Error: value was given without a value — nothing was stored' }],
        isError: true,
      };
    }

    // key + value → 设置；仅 key → 读取
    if (value === undefined) {
      const v = getGlobalPref(key);
      lines.push(v === null
        ? `(no global pref "${key}")`
        : `- ${key}: ${v}`);
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    const r = setGlobalPref(key, value);
    lines.push(`✅ **Global preference ${r.isNew ? 'added' : 'updated'}:**`);
    lines.push(`- ${key}: ${value}`);
    lines.push(`- Stored in: ${getHubFile()}`);
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (action === 'search') {
    const keyword = textOption(args, 'keyword');
    if (!keyword) {
      return {
        content: [{ type: 'text', text: '❌ Error: keyword is required for action=search' }],
        isError: true,
      };
    }

    const data = searchProjects(keyword, { limit: args.limit });
    lines.push(`## Hub search: "${data.keyword}"`);
    lines.push('');
    const shown = data.count < data.total ? ` · showing ${data.count}` : '';
    lines.push(`${data.matched} of ${data.projects} project(s) matched · ${data.total} match(es)${shown}`);

    if (data.projects === 0) {
      lines.push('');
      lines.push('*(no projects registered — run context_pocket_bootstrap in a project)*');
    } else if (data.results.length === 0) {
      lines.push('');
      lines.push('*(no matches)*');
    } else {
      for (const g of data.results) {
        const active = (g.lastActiveAt || '').slice(0, 10) || '?';
        lines.push('');
        lines.push(`### ${g.name} · T${g.latestT} · last active ${active} · ${g.count}/${g.total}`);
        lines.push(`- ${g.key}`);
        for (const r of g.rows) lines.push(formatHubHitMarkdown(r));
        if (g.hasMore) {
          lines.push(`- ↳ ${g.total - g.count} more — \`context-pocket-quan search "${data.keyword}" --dir "${g.key}"\``);
        }
      }
    }

    if (data.skipped.length > 0) {
      const parts = data.skipped.map((s) => {
        const why = s.reason === 'missing-pocket' ? 'missing pocket'
          : s.reason === 'isolated' ? 'isolated'
          : 'unreadable';
        return `${s.name} (${why})`;
      });
      lines.push('');
      lines.push(`- Skipped: ${parts.join(', ')}`);
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (action === 'remove') {
    const removed = removeProject(process.cwd());
    lines.push(removed
      ? `✅ **Removed from hub: ${process.cwd()}**`
      : `ℹ️ **Not registered in hub: ${process.cwd()}**`);
    lines.push('(project ContextPocket/ data untouched)');
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  // list（默认）
  const projects = listProjects();
  lines.push(`## ContextPocket Hub · ${projects.length} project(s) · ${getHubDir()}`);
  lines.push('');
  if (projects.length === 0) {
    lines.push('*(no projects registered — run context_pocket_bootstrap in a project)*');
  } else {
    for (const { key, project } of projects) {
      const active = (project.lastActiveAt || '').slice(0, 10);
      lines.push(`- **${project.name || '?'}** · T${project.latestT || 0} · ${project.projectType || '?'} · last active ${active}`);
      lines.push(`  - ${key}`);
    }
  }
  lines.push('');
  lines.push('Multi-machine: point CONTEXTPOCKET_HOME at a synced folder,');
  lines.push('or commit ContextPocket/ per project (bootstrap gitignore: false).');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

startServer({
  name: 'context-pocket-quan',
  version: SERVER_VERSION,
  instructions: SERVER_INSTRUCTIONS,
  tools: TOOLS,
  callTool: handleToolCall,
});

// 错误输出到 stderr，不干扰 stdio 协议
process.stderr.write('ContextPocket MCP server started\n');
