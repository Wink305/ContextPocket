#!/usr/bin/env node
'use strict';

/**
 * ContextPocket Yuan MCP server
 *
 * Minimal newline-delimited JSON-RPC over stdio. Exposes the workspace,
 * repo-map and context tools; pocket commands remain in quan / xi.
 */

const { TOOL_DESCRIPTIONS, SERVER_INSTRUCTIONS } = require('./lib/help');
const { QUAN_TOOLS, runQuanTool } = require('./lib/quan-bridge');
const path = require('path');
const fs = require('fs');
const { bootstrap } = require('./lib/bootstrap');
const {
  findWorkspaceRoot,
  readManifest,
  initWorkspace,
  addPocket,
  removePocket,
  listPockets,
  statusWorkspace,
  recallRef,
} = require('./lib/workspace');
const { updateMap, viewMap, verifyMap } = require('./lib/repomap');
const { indexWorkspace, searchWorkspaceIndexed } = require('./lib/workspace-index');
const { buildContext, buildExplain } = require('./lib/context');
const { describeSchema, storeStatus, overlapReport } = require('./lib/workspace-graph');
const { buildRecap } = require('./lib/recap');
const { auditWorkspace } = require('./lib/audit');
const { reviewWorkspace } = require('./lib/memory-workspace');
const { decayWorkspace } = require('./lib/decay');
const { captureWorkspace } = require('./lib/capture');
const { resolveMode } = require('./lib/modes');
const { forgetWorkspace } = require('./lib/forget');
const { consolidateWorkspace } = require('./lib/consolidate');
const { mergeWorkspace } = require('./lib/merge-workspace');
const { verifyWorkspace, repairWorkspace } = require('./lib/diagnostics');
const {
  listRelations,
  ledgerRelations,
  verifyRelations,
  addRelation,
  confirmRelation,
  retractRelation,
  rebindRelation,
} = require('./lib/workspace-relations');
const { workspaceQuery } = require('./lib/workspace-retrieval');
const {
  buildKnowledge,
  applyKnowledge,
  listKnowledge,
  viewKnowledge,
  verifyKnowledge,
} = require('./lib/workspace-knowledge');
const { pkgVersion } = require('./lib/version');
const { startServer } = require('./lib/mcp-runtime');

// 常驻进程：按口袋源文件签名缓存 parseAll，减少大 workspace 的重复解析
require('./lib/parser').enableParseCache();

const VERSION = pkgVersion();

const TOOLS = [
  {
    name: 'context_pocket_workspace',
    description: TOOL_DESCRIPTIONS.context_pocket_workspace,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['init', 'add', 'remove', 'list', 'status', 'graph', 'overlap', 'search', 'recall', 'index', 'verify', 'repair', 'knowledge', 'relations', 'query'],
          description: 'list = registered pockets (default); init/add/remove manage the manifest; graph = read-only 3.8 store status per pocket (deep=true also recomputes leaves and compares roots); overlap = read-only cross-pocket assertion overlap report (retrieval aid, never evidence); search/recall read across pockets; index builds the local BM25 cache; verify/repair check and safely fix the workspace; relations = explicit workspace relation source + derived ledger (relationsAction=list/ledger/verify/add/confirm/retract/rebind); query = workspace-retrieval/v1 named query (deps-of/evidence-for/claims-by-file/conflicts/active-at) with explicit-relation fan-out and per-pocket budgets',
          default: 'list',
        },
        name: { type: 'string', description: 'Pocket name (action=add/remove)' },
        path: { type: 'string', description: 'Project root or ContextPocket/ path (action=add)' },
        bootstrap: { type: 'boolean', description: 'Initialize the project pocket before registering it (action=add)', default: false },
        projectType: { type: 'string', description: 'Project type passed to Quan bootstrap (action=add, bootstrap=true)' },
        mode: { type: 'string', enum: ['full', 'lite'], description: 'Pocket mode passed to Quan bootstrap (action=add, bootstrap=true)' },
        language: { type: 'string', enum: ['zh', 'en'], description: 'Pocket language passed to Quan bootstrap (action=add, bootstrap=true)' },
        gitignore: { type: 'boolean', description: 'Whether bootstrap adds Pocket data to .gitignore (action=add, bootstrap=true)' },
        keyword: { type: 'string', description: 'Search keyword (action=search)' },
        ref: { type: 'string', description: 'Qualified id like api:T12 (action=recall)' },
        limit: { type: 'integer', description: 'Max results (default 20; 0 = all) for search, or max pairs (default 20; 0 = all) for action=overlap' },
        pockets: { type: 'string', description: 'Comma-separated pocket names (action=search; default: all)' },
        types: { type: 'string', description: 'Comma-separated types for search: T, FIX, ADR, R, pref, absolute' },
        noIndex: { type: 'boolean', description: 'Force a live scan instead of the local index (action=search)', default: false },
        rebuild: { type: 'boolean', description: 'Rebuild the local index from scratch (action=index)', default: false },
        editionMode: { type: 'string', enum: ['focus', 'audit', 'migrate'], description: 'Default presets for search limit (explicit limit wins)' },
        deep: { type: 'boolean', description: 'Deep checks for verify (cross-refs, repo map, pending reviews) or action=graph (leaf recompute + root compare)', default: false },
        minSimilarity: { type: 'number', description: 'Minimum MinHash similarity for action=overlap (default 0.85, 0..1)' },
        apply: { type: 'boolean', description: 'Apply safe repairs only (action=repair); with action=knowledge + knowledgeAction=apply, confirm writing knowledge/', default: false },
        knowledgeAction: { type: 'string', enum: ['build', 'apply', 'list', 'view', 'verify'], description: 'Knowledge lifecycle action (action=knowledge)' },
        id: { type: 'string', description: 'Knowledge id like K-0001 (knowledgeAction=view)' },
        status: { type: 'string', description: 'Filter by K status (knowledgeAction=list)' },
        kind: { type: 'string', description: 'Filter by K kind (knowledgeAction=list)' },
        topic: { type: 'string', description: 'Filter by K topic (knowledgeAction=list)' },
        activate: { type: 'boolean', description: 'Promote validated drafts to active when applying knowledge', default: false },
        relationsAction: { type: 'string', enum: ['list', 'ledger', 'verify', 'add', 'confirm', 'retract', 'rebind'], description: 'Action for action=relations (default list)' },
        relationId: { type: 'string', description: 'Relation block id like REL-1 (relationsAction=confirm/retract/rebind)' },
        from: { type: 'string', description: 'From endpoint pocket:kind:id (relationsAction=add/rebind), e.g. api:event:T1 or api:file:src/a.js' },
        to: { type: 'string', description: 'To endpoint pocket:kind:id (relationsAction=add/rebind)' },
        relationType: { type: 'string', enum: ['documents', 'tests', 'configures', 'generated-from', 'depends-on', 'affects', 'owns'], description: 'Relation type (relationsAction=add/rebind)' },
        relationBasis: { type: 'string', enum: ['explicit', 'structural', 'lexical', 'semantic'], description: 'Relation basis (default explicit); lexical/semantic can only be proposed' },
        relationStatus: { type: 'string', enum: ['proposed', 'confirmed', 'stale', 'retracted'], description: 'Initial relation status (default confirmed for explicit/structural)' },
        evidence: { type: 'string', description: 'Comma-separated evidence refs pocket:file#block for relationsAction=add/rebind' },
        supersedes: { type: 'string', description: 'Relation id to supersede (relationsAction=add)' },
        approvedBy: { type: 'string', description: 'Approval record written to approvedBy (default user:cli for explicit confirmed)' },
        validFrom: { type: 'string', description: 'Validity start YYYY-MM-DD (relationsAction=add/confirm/rebind)' },
        pinPolicy: { type: 'string', enum: ['content', 'existence', 'declaration', 'snapshot'], description: 'Optional assertion of the derived pin policy; a mismatch is refused because pin policy is part of the relation definition' },
        approve: { type: 'boolean', description: 'Explicit approval required together with apply=true for relation writes (default false)', default: false },
        query: { type: 'string', description: 'Workspace named query (action=query): deps-of, evidence-for, claims-by-file, conflicts, active-at' },
        node: { type: 'string', description: 'Node argument for query=deps-of/evidence-for; may be pocket:event:T1 or bare with unique resolution' },
        path: { type: 'string', description: 'File path argument for query=claims-by-file' },
        asOf: { type: 'string', description: 'Epoch day or YYYY-MM-DD for query=active-at' },
        maxNodes: { type: 'integer', description: 'Per-pocket budget maxNodes for action=query' },
        maxEdges: { type: 'integer', description: 'Per-pocket budget maxEdges for action=query' },
        maxDepth: { type: 'integer', description: 'Per-pocket budget maxDepth for action=query' },
      },
    },
  },
  {
    name: 'context_pocket_map',
    description: TOOL_DESCRIPTIONS.context_pocket_map,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['update', 'view', 'verify'],
          description: 'update = rebuild cache; view = print summary; verify = report drift',
          default: 'view',
        },
        limit: { type: 'integer', description: 'Rows shown by view (default 20; 0 = all)' },
      },
    },
  },
  {
    name: 'context_pocket_context',
    description: TOOL_DESCRIPTIONS.context_pocket_context,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['build', 'explain', 'schema'], description: 'build the context view, explain section tokens and budget trims, or print the workspace graph schema (read-only)', default: 'build' },
        maxTokens: { type: 'integer', description: 'Approximate token budget (default: workspace manifest)' },
        query: { type: 'string', description: 'Include workspace search hits for this query' },
        includeRepoMap: { type: 'boolean', description: 'Include the repo map section', default: true },
        knowledge: { type: 'boolean', description: 'Include active K notes in Related (default true when knowledge/ exists)', default: true },
        expand: { type: 'integer', enum: [1, 2], description: 'Add cross-pocket graph neighbors at this depth (builds the derived workspace graph on first use)' },
        asOf: { type: 'string', description: 'Only include nodes known at this date (YYYY-MM-DD or pocket:Tn); requires expand' },
        graphEdges: { type: 'string', description: 'Comma-separated derived cross-pocket edges: duplicate, shared-file, tag, near, or all; requires expand' },
        graphNearDays: { type: 'integer', description: 'Temporal-near window in days (default 7; used with graphEdges=near)' },
        editionMode: { type: 'string', enum: ['focus', 'audit', 'migrate'], description: 'Default budget / repo-map presets (explicit args win)' },
      },
    },
  },
  {
    name: 'context_pocket_recap',
    description: TOOL_DESCRIPTIONS.context_pocket_recap,
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'integer', description: 'First T id' },
        until: { type: 'integer', description: 'Last T id' },
        from: { type: 'string', description: 'First date (YYYY-MM-DD)' },
        to: { type: 'string', description: 'Last date (YYYY-MM-DD)' },
        pockets: { type: 'string', description: 'Comma-separated pocket names' },
        maxTokens: { type: 'integer', description: 'Approximate budget (default 4000)' },
        editionMode: { type: 'string', enum: ['focus', 'audit', 'migrate'], description: 'Default budget preset (explicit maxTokens wins)' },
      },
    },
  },
  {
    name: 'context_pocket_forget',
    description: TOOL_DESCRIPTIONS.context_pocket_forget,
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'string', description: 'Archive turns older than this T id (e.g. T12)' },
        beforeDate: { type: 'string', description: 'Archive turns dated before YYYY-MM-DD' },
        keepLast: { type: 'integer', description: 'Keep only the newest n turns' },
        pockets: { type: 'string', description: 'Comma-separated pocket names (default: all)' },
        apply: { type: 'boolean', description: 'Write log-archive.md (default false: plan only)', default: false },
      },
    },
  },
  {
    name: 'context_pocket_consolidate',
    description: TOOL_DESCRIPTIONS.context_pocket_consolidate,
    inputSchema: {
      type: 'object',
      properties: {
        pockets: { type: 'string', description: 'Comma-separated pocket names (default: all)' },
        apply: { type: 'boolean', description: 'Remove exact duplicate preference lines (default false: plan only)', default: false },
      },
    },
  },
  {
    name: 'context_pocket_merge',
    description: TOOL_DESCRIPTIONS.context_pocket_merge,
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Source pocket name (workspace manifest)' },
        target: { type: 'string', description: 'Target pocket name (workspace manifest)' },
        includeArchive: { type: 'boolean', description: 'Also merge the source log-archive.md', default: false },
        apply: { type: 'boolean', description: 'Write the merge (default false: dry run)', default: false },
      },
      required: ['source', 'target'],
    },
  },
  {
    name: 'context_pocket_audit',
    description: TOOL_DESCRIPTIONS.context_pocket_audit,
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'integer', description: 'First T id' },
        until: { type: 'integer', description: 'Last T id' },
        from: { type: 'string', description: 'First date (YYYY-MM-DD)' },
        to: { type: 'string', description: 'Last date (YYYY-MM-DD)' },
        pockets: { type: 'string', description: 'Comma-separated pocket names' },
      },
    },
  },
  {
    name: 'context_pocket_review',
    description: TOOL_DESCRIPTIONS.context_pocket_review,
    inputSchema: {
      type: 'object',
      properties: {
        pocket: { type: 'string', description: 'Target one pocket; required for a ChangeSet' },
        pockets: { type: 'string', description: 'Comma-separated pocket names (default: all)' },
        check: { type: 'boolean', description: 'Run deterministic memory quality checks', default: false },
        diffBase: { type: 'string', description: 'Scope advisories to diffBase...HEAD' },
        changeSet: {
          type: 'object',
          description: 'Proposal object. Without base hashes, the tool binds it to the current source snapshot and returns preparedChangeSet; send that exact object back for explicit approval.',
          properties: {
            id: { type: 'string' },
            createdAt: { type: 'string' },
            base: { type: 'object', additionalProperties: { type: 'string' } },
            changes: { type: 'array', minItems: 1, items: { type: 'object' } },
          },
          required: ['changes'],
        },
        apply: { type: 'boolean', description: 'Apply only approvedIds from a prepared ChangeSet', default: false },
        approvedIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'context_pocket_decay',
    description: TOOL_DESCRIPTIONS.context_pocket_decay,
    inputSchema: {
      type: 'object',
      properties: {
        maxAgeDays: { type: 'integer', description: 'Cold threshold in days (default 180)' },
        keepLast: { type: 'integer', description: 'Always keep the newest n turns (default 50)' },
        minTurns: { type: 'integer', description: 'Do not recommend forget below this many turns (default 10)' },
        pockets: { type: 'string', description: 'Comma-separated pocket names' },
        today: { type: 'string', description: 'Override today (YYYY-MM-DD; tests / backfill)' },
        apply: { type: 'boolean', description: 'Archive the reported prefix candidates (default false: report only)', default: false },
      },
    },
  },
  {
    name: 'context_pocket_capture',
    description: TOOL_DESCRIPTIONS.context_pocket_capture,
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Local PR / CI summary file' },
        pr: { type: 'string', description: 'GitHub PR number or URL (runs local gh pr view)' },
        run: { type: 'string', description: 'GitHub Actions run id (runs local gh run view)' },
        repo: { type: 'string', description: 'gh --repo owner/name (default: current repository)' },
        pocket: { type: 'string', description: 'Target pocket name (required unless the workspace has one)' },
        kind: { type: 'string', description: 'Summary kind: pr or ci', default: 'pr' },
        gist: { type: 'string', description: 'Override the extracted title' },
        tags: { type: 'string', description: 'Extra tags, comma-separated' },
        url: { type: 'string', description: 'Override the extracted link' },
        when: { type: 'string', description: 'Forwarded to the T-block WHEN line' },
        apply: { type: 'boolean', description: 'Write the T-block (default false: plan only)', default: false },
      },
    },
  },
  {
    name: 'context_pocket_frame',
    description: TOOL_DESCRIPTIONS.context_pocket_frame,
    inputSchema: {
      type: 'object',
      properties: {
        pocket: { type: 'string', description: 'Target pocket name (required unless the workspace has one)' },
        positionals: {
          type: 'array',
          items: { type: 'string' },
          description: 'Frame subcommand and positional arguments, in order (list/show/verify/audit/certify)',
        },
        options: {
          type: 'object',
          description: 'CLI flags as kebab-case or camelCase keys',
          additionalProperties: {
            oneOf: [
              { type: 'string' },
              { type: 'number' },
              { type: 'boolean' },
              { type: 'array', items: { type: 'string' } },
            ],
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'context_pocket_session',
    description: TOOL_DESCRIPTIONS.context_pocket_session,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['checkpoint', 'resume', 'continuity', 'verify', 'epistemic', 'preflight'] },
        pocket: { type: 'string', description: 'Target pocket name (required unless the workspace has one)' },
        taskId: { type: 'string', description: 'Task id (task_<12 hex>)' },
        from: { type: 'string', description: 'Task id or .ctxsession.md path' },
        at: { type: 'string', description: 'T-block number for action=epistemic' },
        subject: { type: 'string', description: 'Anchor or subject identifier for action=epistemic' },
        goal: { type: 'string', description: 'Goal for a new task (checkpoint)' },
        profile: { type: 'string', description: 'model-profile/v1 JSON path or "default"' },
        record: { type: 'boolean', description: 'Explicitly append a task event or persist derived artifacts' },
        reason: { type: 'string', description: 'Checkpoint reason' },
        actor: { type: 'string', description: 'Explicit event actor' },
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
        },
        model: { type: 'string' },
        adapter: { type: 'string', enum: ['stub', 'mcp', 'cli'] },
        callId: { type: 'string' },
        issuedAt: { type: 'string' },
        issuer: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'context_pocket_agent',
    description: TOOL_DESCRIPTIONS.context_pocket_agent,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['dispatch', 'context', 'append', 'result', 'merge', 'status', 'conflicts', 'audit', 'inbox', 'council', 'cap'] },
        capAction: { type: 'string', enum: ['issue', 'revoke', 'list'] },
        pocket: { type: 'string', description: 'Target pocket name (required unless the workspace has one)' },
        agentId: { type: 'string' },
        role: { type: 'string', enum: ['researcher', 'implementer', 'reviewer', 'tester'] },
        taskId: { type: 'string' },
        leaseId: { type: 'string' },
        parentCapId: { type: 'string' },
        capId: { type: 'string' },
        scope: { type: 'object' },
        budget: { type: 'object' },
        ttlMinutes: { type: 'integer', minimum: 1 },
        keysDir: { type: 'string' },
        kind: { type: 'string' },
        target: { type: 'string' },
        value: {},
        evidence: { type: 'array', items: { type: 'string' } },
        anchors: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'string' } },
        seenTags: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' },
        result: { type: 'object' },
        resultFile: { type: 'string' },
        resultId: { type: 'string' },
        apply: { type: 'boolean' },
        approve: { type: 'boolean' },
        assumeConcurrent: { type: 'boolean' },
        checkpoint: { anyOf: [{ type: 'boolean' }, { type: 'string' }] },
        actor: { type: 'string' },
        all: { type: 'boolean' },
        resolve: { type: 'string' },
        resolution: { type: 'string', enum: ['choose-a', 'choose-b', 'merge', 'dismiss'] },
        text: { type: 'string' },
        strict: { type: 'boolean' },
        noSign: { type: 'boolean' },
        export: { type: 'string' },
        verify: { type: 'string' },
        offline: { type: 'boolean' },
        key: { type: 'string' },
        subagentEdition: { type: 'string' },
        consistency: { type: 'string', enum: ['committed', 'own-writes', 'causal', 'bounded-stale'] },
        k: { type: 'integer', minimum: 0 },
        councilMinutes: { type: 'object' },
        councilFile: { type: 'string' },
        councilId: { type: 'string' },
        topic: { type: 'string' },
        participants: { type: 'array', items: { type: 'string' } },
        statements: { type: 'array', items: { type: 'object' } },
        conclusions: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
  },
];

function workspaceRoot(args, mustExist = true) {
  const start = process.cwd();
  const found = findWorkspaceRoot(start);
  if (found) return found;
  if (!mustExist) return start;
  throw new Error('No contextpocket.workspace.json found from ' + start);
}

function toolWorkspace(args) {
  const action = args.action || 'list';
  if (action === 'init') {
    const result = initWorkspace(workspaceRoot(args, false), { name: args.name });
    return { ok: true, root: result.root, file: result.file, name: result.manifest.name };
  }
  const root = workspaceRoot(args);
  if (action === 'add') {
    if (!args.name || !args.path) throw new Error('workspace add requires a pocket name and project path');
    const projectPath = path.resolve(root, args.path);
    const isPocketPath = path.basename(projectPath) === 'ContextPocket'
      && fs.existsSync(path.join(projectPath, 'log.md'));
    if (args.bootstrap && !isPocketPath) {
      bootstrap(projectPath, {
        projectType: args.projectType,
        mode: args.mode,
        language: args.language,
        gitignore: args.gitignore,
      });
    }
    return addPocket(root, args.name, projectPath);
  }
  if (action === 'remove') return removePocket(root, args.name);
  if (action === 'status') return statusWorkspace(root, { health: true });
  if (action === 'graph') return storeStatus(root, { deep: !!args.deep });
  if (action === 'overlap') return overlapReport(root, { minSimilarity: args.minSimilarity, limit: args.limit });
  if (action === 'search') return searchWorkspaceIndexed(root, args.keyword, {
    limit: args.limit !== undefined ? args.limit : resolveMode(args).profile.searchLimit,
    pockets: args.pockets,
    types: args.types,
    noIndex: !!args.noIndex,
    rebuildIndex: !!args.rebuild,
  });
  if (action === 'index') return indexWorkspace(root, { rebuild: !!args.rebuild });
  if (action === 'recall') return recallRef(root, args.ref);
  if (action === 'verify') return verifyWorkspace(root, { deep: !!args.deep });
  if (action === 'repair') return repairWorkspace(root, { apply: !!args.apply });
  if (action === 'knowledge') {
    const sub = args.knowledgeAction || 'list';
    if (sub === 'build') return Object.assign({ ok: true, action: 'knowledge', knowledgeAction: sub }, buildKnowledge(root));
    if (sub === 'apply') {
      if (!args.apply) {
        const plan = buildKnowledge(root);
        return {
          ok: true,
          action: 'knowledge',
          knowledgeAction: sub,
          applied: false,
          counts: plan.counts,
          proposals: plan.proposals.slice(0, 50),
        };
      }
      return Object.assign({ ok: true, action: 'knowledge', knowledgeAction: sub },
        applyKnowledge(root, { activate: !!args.activate }));
    }
    if (sub === 'list') {
      return Object.assign({ ok: true, action: 'knowledge', knowledgeAction: sub }, listKnowledge(root, {
        status: args.status,
        kind: args.kind,
        topic: args.topic,
        limit: args.limit,
      }));
    }
    if (sub === 'view') {
      if (!args.id) throw new Error('knowledgeAction=view requires id');
      const note = viewKnowledge(root, args.id);
      if (!note) throw new Error('knowledge note not found: ' + args.id);
      return { ok: true, action: 'knowledge', knowledgeAction: sub, note };
    }
    if (sub === 'verify') {
      return Object.assign({ ok: true, action: 'knowledge', knowledgeAction: sub }, verifyKnowledge(root));
    }
    throw new Error('unknown knowledge action: ' + sub);
  }
  if (action === 'relations') {
    const sub = args.relationsAction || 'list';
    try {
      if (sub === 'list') return listRelations(root);
      if (sub === 'ledger') return ledgerRelations(root, { apply: !!args.apply });
      if (sub === 'verify') return verifyRelations(root);
      if (sub === 'add') {
        return addRelation(root, {
          from: args.from,
          to: args.to,
          type: args.relationType,
          basis: args.relationBasis,
          status: args.relationStatus,
          evidence: args.evidence,
          approvedBy: args.approvedBy,
          validFrom: args.validFrom,
          supersedes: args.supersedes,
          pinPolicy: args.pinPolicy,
        }, { apply: !!args.apply, approve: !!args.approve });
      }
      if (sub === 'confirm') {
        return confirmRelation(root, args.relationId, {
          approvedBy: args.approvedBy,
          validFrom: args.validFrom,
        }, { apply: !!args.apply, approve: !!args.approve });
      }
      if (sub === 'retract') {
        return retractRelation(root, args.relationId, {}, { apply: !!args.apply, approve: !!args.approve });
      }
      if (sub === 'rebind') {
        return rebindRelation(root, args.relationId, {
          from: args.from,
          to: args.to,
          type: args.relationType,
          basis: args.relationBasis,
          evidence: args.evidence,
          approvedBy: args.approvedBy,
          validFrom: args.validFrom,
        }, { apply: !!args.apply, approve: !!args.approve });
      }
      throw new Error('unknown relations action: ' + sub);
    } catch (error) {
      const payload = {
        ok: false,
        action: 'relations',
        sub,
        code: error.code || 'RELATIONS_ERROR',
        error: error.message,
      };
      if (error.candidates) payload.candidates = error.candidates;
      return payload;
    }
  }
  if (action === 'query') {
    const name = args.query;
    const queryArgs = {};
    if (name === 'deps-of' || name === 'evidence-for') queryArgs.node = args.node;
    else if (name === 'claims-by-file') queryArgs.path = args.path;
    else if (name === 'active-at') queryArgs.asOf = args.asOf;
    try {
      return workspaceQuery(root, name, queryArgs, {
        pockets: args.pockets,
        maxNodes: args.maxNodes,
        maxEdges: args.maxEdges,
        maxDepth: args.maxDepth,
        limit: args.limit,
        asOf: args.asOf,
      });
    } catch (error) {
      const payload = {
        ok: false,
        action: 'query',
        query: name || null,
        code: error.code || 'INVALID_QUERY',
        error: error.message,
      };
      if (error.candidates) payload.candidates = error.candidates;
      return payload;
    }
  }
  if (action === 'list') {
    const result = listPockets(root);
    return { ok: true, root, name: result.manifest.name, count: result.pockets.length, pockets: result.pockets };
  }
  throw new Error('unknown workspace action: ' + action);
}

function toolMap(args) {
  const action = args.action || 'view';
  const root = workspaceRoot(args);
  if (action === 'update') return updateMap(root);
  if (action === 'view') return viewMap(root, { limit: args.limit });
  if (action === 'verify') return verifyMap(root);
  throw new Error('unknown map action: ' + action);
}

function toolContext(args) {
  const action = args.action || 'build';
  const root = workspaceRoot(args);
  if (action === 'schema') return describeSchema(root);
  if (action !== 'build' && action !== 'explain') throw new Error('unknown context action: ' + action);
  const mode = resolveMode(args);
  const options = {
    maxTokens: args.maxTokens !== undefined ? args.maxTokens : mode.profile.maxTokens,
    query: args.query,
    includeRepoMap: args.includeRepoMap !== undefined
      ? !!args.includeRepoMap
      : (mode.profile.includeRepoMap !== undefined ? mode.profile.includeRepoMap : true),
    knowledge: args.knowledge !== false,
    expand: args.expand,
    asOf: args.asOf,
    graphEdges: args.graphEdges,
    graphNearDays: args.graphNearDays,
  };
  return action === 'explain' ? buildExplain(root, options) : buildContext(root, options);
}

function toolRecap(args) {
  const mode = resolveMode(args);
  return buildRecap(workspaceRoot(args), {
    sinceT: args.since,
    untilT: args.until,
    fromDate: args.from,
    toDate: args.to,
    pockets: args.pockets,
    maxTokens: args.maxTokens !== undefined ? args.maxTokens : mode.profile.maxTokens,
  });
}

function toolForget(args) {
  return forgetWorkspace(workspaceRoot(args), {
    beforeT: args.before,
    beforeDate: args.beforeDate,
    keepLast: args.keepLast,
    pockets: args.pockets,
    apply: !!args.apply,
  });
}

function toolConsolidate(args) {
  return consolidateWorkspace(workspaceRoot(args), {
    pockets: args.pockets,
    apply: !!args.apply,
  });
}

function toolMerge(args) {
  return mergeWorkspace(workspaceRoot(args), args.source, args.target, {
    apply: !!args.apply,
    includeArchive: !!args.includeArchive,
  });
}

function toolAudit(args) {
  return auditWorkspace(workspaceRoot(args), {
    sinceT: args.since,
    untilT: args.until,
    fromDate: args.from,
    toDate: args.to,
    pockets: args.pockets,
  });
}

function toolReview(args) {
  return reviewWorkspace(workspaceRoot(args), {
    pocket: args.pocket,
    pockets: args.pockets,
    check: args.check === true,
    diffBase: args.diffBase,
    changeSet: args.changeSet,
    apply: args.apply === true,
    approvedIds: args.approvedIds,
  });
}

function toolDecay(args) {
  return decayWorkspace(workspaceRoot(args), {
    maxAgeDays: args.maxAgeDays,
    keepLast: args.keepLast,
    minTurns: args.minTurns,
    pockets: args.pockets,
    today: args.today,
    apply: !!args.apply,
  });
}

function toolCapture(args) {
  return captureWorkspace(workspaceRoot(args), {
    file: args.file,
    pr: args.pr,
    run: args.run,
    repo: args.repo,
    pocket: args.pocket,
    kind: args.kind,
    gist: args.gist,
    tags: args.tags,
    url: args.url,
    when: args.when,
    apply: !!args.apply,
  });
}

function toolFrame(args) {
  const root = workspaceRoot(args);
  const manifest = readManifest(root);
  const requested = String(args.pocket || '').trim();
  let pocket = requested;
  if (pocket) {
    if (!manifest.pockets.some((entry) => entry.name === pocket)) {
      throw new Error('Pocket not found in workspace: ' + pocket);
    }
  } else if (manifest.pockets.length === 1) {
    pocket = manifest.pockets[0].name;
  } else {
    throw new Error('frame needs pocket (workspace has '
      + manifest.pockets.length + ' pockets: '
      + manifest.pockets.map((entry) => entry.name).join(', ') + ')');
  }
  const result = runQuanTool(root, 'context_pocket_pocket_frame', {
    pocket,
    positionals: args.positionals || [],
    options: args.options || {},
  });
  const text = (result.stdout || '') + (result.stderr || '');
  return {
    content: [{ type: 'text', text: text.trim() || JSON.stringify({ ok: result.code === 0 }) }],
    isError: result.code !== 0,
  };
}

function toolSession(args) {
  const root = workspaceRoot(args);
  const manifest = readManifest(root);
  const requested = String(args.pocket || '').trim();
  let pocket = requested;
  if (pocket) {
    if (!manifest.pockets.some((entry) => entry.name === pocket)) {
      throw new Error('Pocket not found in workspace: ' + pocket);
    }
  } else if (manifest.pockets.length === 1) {
    pocket = manifest.pockets[0].name;
  } else {
    throw new Error('session needs pocket (workspace has '
      + manifest.pockets.length + ' pockets: '
      + manifest.pockets.map((entry) => entry.name).join(', ') + ')');
  }
  const optionValues = {
    taskId: args.taskId,
    from: args.from,
    at: args.at,
    subject: args.subject,
    goal: args.goal,
    profile: args.profile,
    record: args.record,
    reason: args.reason,
    actor: args.actor,
    answers: args.answers === undefined ? undefined : JSON.stringify(args.answers),
    model: args.model,
    adapter: args.adapter,
    callId: args.callId,
    issuedAt: args.issuedAt,
    issuer: args.issuer,
  };
  const result = runQuanTool(root, 'context_pocket_pocket_session', {
    pocket,
    positionals: [args.action],
    options: optionValues,
  });
  const text = (result.stdout || '') + (result.stderr || '');
  let payload;
  try { payload = JSON.parse(String(result.stdout || '').trim()); } catch (e) { payload = null; }
  return {
    content: [{ type: 'text', text: text.trim() || JSON.stringify({ ok: result.code === 0 }) }],
    structuredContent: payload,
    isError: result.code !== 0,
  };
}

function toolAgent(args) {
  const root = workspaceRoot(args);
  let manifest;
  try { manifest = readManifest(root); } catch (e) { manifest = { pockets: [] }; }
  let pocket = args.pocket;
  if (!pocket) {
    if (manifest.pockets.length === 1) pocket = manifest.pockets[0].name;
    else {
      throw new Error('agent needs pocket (workspace has '
        + manifest.pockets.length + ' pockets: '
        + manifest.pockets.map((entry) => entry.name).join(', ') + ')');
    }
  }
  const optionValues = {
    agentId: args.agentId,
    role: args.role,
    taskId: args.taskId,
    leaseId: args.leaseId,
    parentCapId: args.parentCapId,
    capId: args.capId,
    scope: args.scope === undefined ? undefined : JSON.stringify(args.scope),
    budget: args.budget === undefined ? undefined : JSON.stringify(args.budget),
    ttlMinutes: args.ttlMinutes,
    keysDir: args.keysDir,
    kind: args.kind,
    target: args.target,
    value: args.value === undefined ? undefined : (typeof args.value === 'string' ? args.value : JSON.stringify(args.value)),
    evidence: args.evidence,
    anchors: args.anchors,
    files: args.files,
    seenTags: args.seenTags,
    reason: args.reason,
    result: args.result === undefined ? undefined : JSON.stringify(args.result),
    resultFile: args.resultFile,
    resultId: args.resultId,
    apply: args.apply,
    approve: args.approve,
    assumeConcurrent: args.assumeConcurrent,
    checkpoint: args.checkpoint,
    actor: args.actor,
    all: args.all,
    resolve: args.resolve,
    resolution: args.resolution,
    text: args.text,
    strict: args.strict,
    noSign: args.noSign,
    export: args.export,
    verify: args.verify,
    offline: args.offline,
    key: args.key,
    subagentEdition: args.subagentEdition || (args.action === 'dispatch' ? 'yuan' : undefined),
    consistency: args.consistency,
    k: args.k,
    councilMinutes: args.councilMinutes !== undefined ? JSON.stringify(args.councilMinutes) : args.councilFile,
    topic: args.topic,
    participants: args.participants,
    statements: args.statements !== undefined ? JSON.stringify(args.statements) : undefined,
    conclusions: args.conclusions,
  };
  const positionals = args.action === 'cap'
    ? ['cap', args.capAction || 'list']
    : [args.action];
  const result = runQuanTool(root, 'context_pocket_pocket_agent', {
    pocket,
    positionals,
    options: optionValues,
  });
  const text = (result.stdout || '') + (result.stderr || '');
  let payload;
  try { payload = JSON.parse(String(result.stdout || '').trim()); } catch (e) { payload = null; }
  return {
    content: [{ type: 'text', text: text.trim() || JSON.stringify({ ok: result.code === 0 }) }],
    structuredContent: payload,
    isError: result.code !== 0,
  };
}

function callTool(name, args) {
  try {
    let result;
    if (name === 'context_pocket_frame') return toolFrame(args || {});
    if (name === 'context_pocket_session') return toolSession(args || {});
    if (name === 'context_pocket_agent') return toolAgent(args || {});
    if (name.indexOf('context_pocket_pocket_') === 0) {
      result = runQuanTool(workspaceRoot(args || {}), name, args || {});
      const text = (result.stdout || '') + (result.stderr || '');
      return {
        content: [{ type: 'text', text: text.trim() || JSON.stringify({ ok: result.code === 0 }) }],
        isError: result.code !== 0,
      };
    }
    if (name === 'context_pocket_workspace') result = toolWorkspace(args || {});
    else if (name === 'context_pocket_map') result = toolMap(args || {});
    else if (name === 'context_pocket_context') result = toolContext(args || {});
    else if (name === 'context_pocket_recap') result = toolRecap(args || {});
    else if (name === 'context_pocket_forget') result = toolForget(args || {});
    else if (name === 'context_pocket_consolidate') result = toolConsolidate(args || {});
    else if (name === 'context_pocket_merge') result = toolMerge(args || {});
    else if (name === 'context_pocket_audit') result = toolAudit(args || {});
    else if (name === 'context_pocket_review') result = toolReview(args || {});
    else if (name === 'context_pocket_decay') result = toolDecay(args || {});
    else if (name === 'context_pocket_capture') result = toolCapture(args || {});
    else return { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: '❌ Error: ' + e.message }], isError: true };
  }
}

startServer({
  name: 'context-pocket-yuan',
  version: VERSION.version,
  instructions: SERVER_INSTRUCTIONS,
  tools: TOOLS.concat(QUAN_TOOLS),
  callTool,
});

process.stderr.write('ContextPocket Yuan MCP server started\n');
