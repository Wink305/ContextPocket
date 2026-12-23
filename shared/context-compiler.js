'use strict';

/**
 * ContextPocket 4.0 M1 — Context Compiler（P1–P9）。
 *
 * 顺序固定：lower → resolve → link → type → cover → rank → budget → layout → prove。
 * 无时钟、无随机、无 locale；同输入同字节（C4）。CIR 不携带 complete 字段，
 * 覆盖结论由 P9 的证书与帧表达。默认 `pack`/`--capsule`/`--contract` 路径不经过本文件。
 */

const path = require('path');
const crypto = require('crypto');
const { canonicalJson, createSnapshot } = require('./memory-snapshot');
const { TASK_ID_RE } = require('./event-id');
const { estimateTokens } = require('./budget');
const merkle = require('./merkle');
const { loadProfile, profileDigest } = require('./model-profile');
const cover = require('./context-cover');
const frameMod = require('./context-frame');
const layoutMod = require('./context-layout');
const intentMod = require('./context-intent');
const linkMod = require('./context-link');
const cacheMod = require('./context-cache');
const { deriveControlQuestions } = require('./continuity');

const CIR_SCHEMA = 'cir/v1';
const TASK_KINDS = ['fix', 'implement', 'research', 'review', 'test', 'docs', 'other'];
const ROLES = ['researcher', 'implementer', 'reviewer', 'tester', 'planner'];
const PASSES = ['lower', 'resolve', 'link', 'type', 'cover', 'rank', 'budget', 'layout', 'prove'];
const SLOT_ORDER = ['stable_prefix', 'pinned_head', 'evidence_body', 'gaps_omissions', 'pinned_tail', 'dynamic_tail', 'footer'];
const COMPILER_VERSION = '4.0.0-m1';

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256Of(obj) {
  return sha256(canonicalJson(obj));
}

function normalizeText(text) {
  return String(text === undefined || text === null ? '' : text).normalize('NFC').replace(/\r\n?/g, '\n').trim();
}

function compareStr(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  return sa === sb ? 0 : (sa < sb ? -1 : 1);
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && (max === undefined || value <= max);
}

function compilerError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function inferTaskKind(task) {
  const text = String(task || '').toLowerCase();
  if (/fix|bug|修复|错误|崩溃/.test(text)) return 'fix';
  if (/review|审查|评审/.test(text)) return 'review';
  if (/test|测试/.test(text)) return 'test';
  if (/doc|文档|readme/.test(text)) return 'docs';
  if (/research|调研|调查/.test(text)) return 'research';
  if (/implement|实现|新增|开发|add/.test(text)) return 'implement';
  return 'other';
}

function anchorString(anchor) {
  if (!anchor) return '';
  return anchor.pocket + '/' + anchor.file + (anchor.block ? '#' + anchor.block : '');
}

function splitSource(source) {
  const raw = String(source || '');
  const idx = raw.indexOf('#');
  if (idx === -1) return { file: raw || 'log.md', block: null };
  return { file: raw.slice(0, idx) || 'log.md', block: raw.slice(idx + 1) || null };
}

function cirNodeId(kind, text, anchors, originSource) {
  const identity = anchors.map(anchorString).join(',');
  return 'cn_' + crypto.createHash('sha256')
    .update(String(kind) + '\0' + normalizeText(text) + '\0' + identity + '\0' + String(originSource), 'utf8')
    .digest('hex').slice(0, 20);
}

function makeCirNode(input) {
  const text = normalizeText(input.text);
  const anchors = input.anchors || [];
  const originSource = input.originSource || 'memory-ir';
  const bytes = Buffer.byteLength(text, 'utf8');
  return {
    id: cirNodeId(input.kind, text, anchors, originSource),
    kind: input.kind,
    slot: input.slot === undefined ? null : input.slot,
    text,
    polarity: input.polarity || 'pro',
    modality: input.modality || 'must',
    strength: input.strength,
    status: 'active',
    temporal: null,
    trust: 'self',
    anchors,
    origin: { source: originSource },
    lineage: [],
    cost: { bytes, tokens: estimateTokens(text) },
    reason: input.reason || 'compiled',
  };
}

function nodeForObligation(ob, snapshot, pocketDir, pocket) {
  const kindMap = {
    redline: 'constraint',
    requirement: 'requirement',
    decision: 'decision',
    'open-question': 'question',
    test: 'test',
    change: 'evidence',
    conflict: 'conflict',
  };
  const kind = kindMap[ob.kind] || 'note';
  const slotMap = {
    redline: 'hardConstraints',
    requirement: ob.priority === 'P0' ? 'hardConstraints' : 'decisions',
    decision: 'decisions',
    'open-question': 'gaps',
    test: 'testsAndFiles',
    change: 'testsAndFiles',
    conflict: 'conflicts',
  };
  const strengthMap = {
    redline: 'confirmed',
    requirement: 'confirmed',
    decision: 'confirmed',
    'open-question': 'hypothetical',
    test: 'weak',
    change: 'inferred',
    conflict: 'disputed',
  };
  const split = splitSource(ob.source.derivation || ob.source.file);
  const file = ob.source.file;
  let block = split.block;
  if (ob.kind === 'test') block = ob.match.value;
  if (ob.kind === 'change') block = null;
  const anchors = [cover.makeAnchor(snapshot, pocketDir, pocket, file, block)];
  return makeCirNode({
    kind,
    slot: slotMap[ob.kind] || 'directEvidence',
    text: ob.statement,
    modality: ob.kind === 'open-question' ? 'may' : 'must',
    polarity: ob.kind === 'conflict' ? 'con' : 'pro',
    strength: strengthMap[ob.kind] || 'inferred',
    anchors,
    originSource: 'memory-ir',
    reason: 'derived:' + ob.kind,
  });
}

function nodeForAssertion(assertion, snapshot, pocketDir, pocket) {
  const split = splitSource(assertion.source);
  const file = split.file || 'log.md';
  const kindMap = {
    uncertainty: 'question',
    decision: 'decision',
    requirement: 'requirement',
    knowledge: 'fact',
    fact: 'fact',
    constraint: 'constraint',
    evidence: 'evidence',
    test: 'test',
  };
  const kind = kindMap[assertion.kind] || 'note';
  const slotMap = {
    question: 'gaps',
    decision: 'decisions',
    requirement: 'decisions',
    fact: 'directEvidence',
    constraint: 'hardConstraints',
    evidence: 'directEvidence',
    test: 'testsAndFiles',
    note: 'directEvidence',
  };
  const status = String(assertion.status || '');
  const strength = kind === 'question' ? 'hypothetical'
    : (status === 'current' || status === 'active' || status === 'covered' ? 'confirmed' : 'inferred');
  const anchors = [cover.makeAnchor(snapshot, pocketDir, pocket, file, split.block)];
  return makeCirNode({
    kind,
    slot: slotMap[kind] || 'directEvidence',
    text: assertion.text,
    modality: kind === 'question' ? 'may' : (kind === 'fact' || kind === 'evidence' ? 'should' : 'must'),
    polarity: 'pro',
    strength,
    anchors,
    originSource: 'memory-ir',
    reason: 'assertion:' + String(assertion.section || assertion.kind),
  });
}

function buildCirNodes(pocketDir, snapshot, obligations, options) {
  const pocket = path.basename(pocketDir);
  const nodes = [];
  const byId = new Map();
  const add = (node) => {
    if (!node || byId.has(node.id)) return byId.get(node.id) || null;
    byId.set(node.id, node);
    nodes.push(node);
    return node;
  };
  const obligationNode = new Map();
  for (const ob of obligations) {
    const node = add(nodeForObligation(ob, snapshot, pocketDir, pocket));
    obligationNode.set(ob.id, node);
  }
  const assertionNodes = [];
  for (const assertion of (snapshot.ir && snapshot.ir.assertions) || []) {
    if (!assertion || !assertion.text) continue;
    const node = nodeForAssertion(assertion, snapshot, pocketDir, pocket);
    assertionNodes.push(node);
  }
  assertionNodes.sort((a, b) => compareStr(a.id, b.id));
  for (const node of assertionNodes) add(node);
  nodes.sort((a, b) => compareStr(a.id, b.id));
  return { nodes, obligationNode };
}

function buildCirEdges(obligations, discharges, nodes) {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = [];
  const seen = new Set();
  for (const d of discharges) {
    if (d.proof === 'gap' || d.proof === 'debt') continue;
    for (const nodeId of d.by) {
      if (!nodeIds.has(nodeId)) continue;
      const key = d.obligation + '\u0000' + nodeId;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ type: 'discharges', from: d.obligation, to: nodeId });
    }
  }
  return edges;
}

function validateCir(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isObj(doc)) return [{ code: 'NOT_OBJECT', message: 'CIR must be an object' }];
  if (doc.schema !== CIR_SCHEMA) add('SCHEMA', 'schema must be cir/v1');
  if (!isObj(doc.snapshot)) add('MISSING_FIELD', 'snapshot required');
  if (!isObj(doc.intent)) add('MISSING_FIELD', 'intent required');
  if (!isObj(doc.profile)) add('MISSING_FIELD', 'profile required');
  if (!Array.isArray(doc.obligations) || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges)
    || !Array.isArray(doc.discharges) || !Array.isArray(doc.diagnostics)) {
    add('FIELD_TYPE', 'arrays required');
  }
  return errors;
}

function pageId(prefix, key) {
  return 'pg_' + prefix + '_' + crypto.createHash('sha256').update(String(key), 'utf8').digest('hex').slice(0, 10);
}

function buildPages(pocketDir, snapshot, obligations, coverResult, obligationNode, nodes, profile, effectiveTokens, options) {
  const pocket = path.basename(pocketDir);
  const obligationById = new Map(obligations.map((ob) => [ob.id, ob]));
  const usedNodeIds = new Set();
  for (const node of obligationNode.values()) if (node) usedNodeIds.add(node.id);

  const statusById = new Map();
  for (const ob of coverResult.obligations) statusById.set(ob.id, ob.status);

  const pinned = [];
  const flexible = [];
  const missing = coverResult.missing.map((row) => Object.assign({}, row));
  const omissions = [];
  const missingByOb = new Map(missing.map((row) => [row.obligationId, row]));

  for (const ob of coverResult.obligations) {
    const node = obligationNode.get(ob.id);
    const isP0 = ob.priority === 'P0';
    if (isP0) {
      if (ob.status === 'covered' && node) {
        pinned.push({
          pageId: pageId('pinned', ob.id),
          kind: 'pinned',
          slot: 'pinned_head',
          anchor: node.anchors[0],
          contentHash: sha256(node.text),
          tokens: Math.max(1, node.cost.tokens),
          truncated: false,
          obligationIds: [ob.id],
          source: anchorString(node.anchors[0]),
          _node: node,
          _obligationId: ob.id,
        });
      } else {
        const text = 'MISSING P0: ' + ob.statement;
        pinned.push({
          pageId: pageId('pinned', ob.id),
          kind: 'pinned',
          slot: 'pinned_head',
          contentHash: sha256(text),
          tokens: Math.max(1, estimateTokens(text)),
          truncated: false,
          obligationIds: [ob.id],
          source: ob.source.file + (ob.source.derivation ? '#' + ob.source.derivation.split('#').slice(1).join('#') : ''),
          _node: null,
          _obligationId: ob.id,
        });
      }
      continue;
    }
    if (ob.status === 'covered' && node) {
      flexible.push({
        pageId: pageId('ev', ob.id),
        kind: node.kind === 'conflict' ? 'conflict' : 'evidence',
        slot: 'evidence_body',
        anchor: node.anchors[0],
        contentHash: sha256(node.text),
        tokens: Math.max(1, node.cost.tokens),
        truncated: false,
        obligationIds: [ob.id],
        source: anchorString(node.anchors[0]),
        _node: node,
        _obligationId: ob.id,
        _priority: ob.priority,
      });
    } else {
      const text = 'MISSING ' + ob.priority + ': ' + ob.statement;
      flexible.push({
        pageId: pageId('gap', ob.id),
        kind: 'gap',
        slot: 'gaps_omissions',
        contentHash: sha256(text),
        tokens: Math.max(1, estimateTokens(text)),
        truncated: false,
        obligationIds: [ob.id],
        _node: null,
        _obligationId: ob.id,
        _priority: ob.priority,
      });
    }
  }

  // 额外候选节点（未绑定义务）作为证据页，受预算约束。
  const extra = nodes.filter((node) => !usedNodeIds.has(node.id)).map((node) => ({
    pageId: pageId('ev', node.id),
    kind: node.kind === 'conflict' ? 'conflict' : 'evidence',
    slot: 'evidence_body',
    anchor: node.anchors[0],
    contentHash: sha256(node.text),
    tokens: Math.max(1, node.cost.tokens),
    truncated: false,
    obligationIds: [],
    source: anchorString(node.anchors[0]),
    _node: node,
    _obligationId: null,
    _priority: 'P2',
  }));

  pinned.sort((a, b) => compareStr(a.pageId, b.pageId));
  flexible.sort((a, b) => {
    const pa = a._priority === 'P1' ? 0 : 1;
    const pb = b._priority === 'P1' ? 0 : 1;
    return pa - pb || compareStr(a._obligationId || a.pageId, b._obligationId || b.pageId) || compareStr(a.pageId, b.pageId);
  });
  extra.sort((a, b) => compareStr(a.pageId, b.pageId));

  const pinnedTokens = pinned.reduce((sum, page) => sum + page.tokens, 0);
  let remaining = effectiveTokens - pinnedTokens;
  const pages = pinned.slice();
  let pinnedOverBudget = pinnedTokens > effectiveTokens;

  for (const page of flexible.concat(extra)) {
    if (remaining >= page.tokens) {
      remaining -= page.tokens;
      pages.push(page);
      continue;
    }
    const ref = page._obligationId || page.pageId;
    omissions.push({ ref, reason: 'budget', detail: 'omitted by token budget' });
    if (page._obligationId) {
      const ob = obligationById.get(page._obligationId);
      if (ob && (statusById.get(ob.id) === 'covered' || statusById.get(ob.id) === 'partial')) {
        statusById.set(ob.id, 'gap');
        if (!missingByOb.has(ob.id)) {
          const row = {
            obligationId: ob.id,
            reason: 'omitted-budget',
            detail: 'obligation evidence omitted by token budget',
            resolvableBy: ['increase-budget', 'expand:file:' + ob.source.file],
            minimalSet: [],
          };
          missingByOb.set(ob.id, row);
          missing.push(row);
        }
      }
    }
  }

  const obligationsOut = coverResult.obligations.map((ob) => Object.assign({}, ob, { status: statusById.get(ob.id) || ob.status }));
  const includedObligationIds = new Set();
  for (const page of pages) for (const id of page.obligationIds) includedObligationIds.add(id);
  // 仅真正进入帧的覆盖项算 covered；其余非 debt 一律 gap。
  for (const ob of obligationsOut) {
    if (ob.status === 'covered' && !includedObligationIds.has(ob.id)) {
      ob.status = 'gap';
      if (!missingByOb.has(ob.id)) {
        const row = {
          obligationId: ob.id,
          reason: 'omitted-budget',
          detail: 'obligation evidence omitted by token budget',
          resolvableBy: ['increase-budget', 'expand:file:' + ob.source.file],
          minimalSet: [],
        };
        missingByOb.set(ob.id, row);
        missing.push(row);
      }
    }
  }
  const coveredIds = new Set(obligationsOut.filter((ob) => ob.status === 'covered').map((ob) => ob.id));
  const missingOut = missing.filter((row) => !coveredIds.has(row.obligationId));
  const cleanPages = pages.map((page) => {
    const out = {};
    for (const key of ['pageId', 'kind', 'slot', 'anchor', 'contentHash', 'tokens', 'truncated', 'obligationIds', 'source']) {
      if (page[key] !== undefined) out[key] = page[key];
    }
    return out;
  });
  cleanPages.sort((a, b) => {
    const sa = SLOT_ORDER.indexOf(a.slot || 'evidence_body');
    const sb = SLOT_ORDER.indexOf(b.slot || 'evidence_body');
    return sa - sb || compareStr(a.pageId, b.pageId);
  });
  const exposedAnchors = Array.from(new Set(cleanPages.filter((page) => page.anchor).map((page) => anchorString(page.anchor)))).sort(compareStr);
  return {
    pages: cleanPages,
    obligations: obligationsOut,
    missing: missingOut,
    omissions,
    exposedAnchors,
    pinnedOverBudget,
    pinnedTokens,
    pageMeta: pages,
  };
}

function addTaskControlPages(pocketDir, taskState, builtPages, effectiveTokens) {
  const questions = deriveControlQuestions(taskState);
  if (questions.length === 0) return;
  const used = builtPages.pages.reduce((sum, page) => sum + page.tokens, 0);
  let remaining = effectiveTokens - used;
  const added = [];
  const omissions = [];
  let pinnedTokens = 0;
  let pinnedQuestionOverBudget = false;
  for (const question of questions) {
    const pinned = question.kind === 'hard-constraint' || question.kind === 'open-question';
    const slot = pinned ? 'pinned_head' : 'dynamic_tail';
    const content = canonicalJson({
      id: question.id,
      kind: question.kind,
      text: question.text,
      sourceAnchors: question.sourceAnchors,
      expectedAnchors: question.expectedAnchors,
      minCitations: question.minCitations,
    });
    const tokens = estimateTokens(content);
    if (pinned && remaining < tokens) {
      pinnedTokens += tokens;
      pinnedQuestionOverBudget = true;
      omissions.push({ ref: 'task-question:' + question.id, reason: 'budget', tokens });
      continue;
    }
    if (!pinned && remaining < tokens) {
      omissions.push({ ref: 'task-question:' + question.id, reason: 'budget', tokens });
      continue;
    }
    added.push({
      pageId: pageId('session', question.id),
      kind: pinned ? 'pinned' : 'dynamic',
      slot,
      anchor: {
        pocket: path.basename(pocketDir),
        file: 'log.md',
        block: 'task:' + taskState.taskId,
      },
      contentHash: sha256(content),
      tokens,
      truncated: false,
      obligationIds: [],
      source: 'task-state/' + taskState.taskId,
    });
    remaining -= tokens;
    if (pinned) pinnedTokens += tokens;
    builtPages.exposedAnchors.push(...question.sourceAnchors, ...question.expectedAnchors);
  }
  const slotOrder = new Map(SLOT_ORDER.map((slot, index) => [slot, index]));
  builtPages.pages = builtPages.pages.concat(added).sort((a, b) =>
    (slotOrder.get(a.slot || 'evidence_body') - slotOrder.get(b.slot || 'evidence_body'))
    || compareStr(a.pageId, b.pageId));
  builtPages.omissions = builtPages.omissions.concat(omissions);
  builtPages.exposedAnchors = Array.from(new Set(builtPages.exposedAnchors)).sort(compareStr);
  builtPages.pinnedTokens += pinnedTokens;
  if (builtPages.pinnedTokens > effectiveTokens || pinnedQuestionOverBudget) {
    builtPages.pinnedOverBudget = true;
  }
}

function compile(pocketDir, task, options = {}) {
  const goal = normalizeText(task);
  if (!goal) throw compilerError('EMPTY_TASK', 'task is required');
  const backend = options.backend || 'frame';
  if (frameMod.FRAME_BACKENDS.indexOf(backend) === -1) {
    throw compilerError('UNKNOWN_BACKEND', 'unknown backend: ' + backend);
  }
  const profile = loadProfile(options.profile === undefined ? 'default' : options.profile);
  const effectiveTokens = isInt(options.maxTokens, 1) ? Math.min(profile.effectiveTokens, options.maxTokens) : profile.effectiveTokens;
  const profileInfo = { id: profile.id, profileDigest: profileDigest(profile), effectiveTokens };
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir: options.projectDir });

  // capsule 兼容后端：直接复用 buildCapsule，保证默认字节等价。
  if (backend === 'capsule') {
    const buildCapsule = options.capsuleBuilder || require('./context-capsule').buildCapsule;
    const capsuleOptions = Object.assign({
      projectDir: options.projectDir || path.dirname(pocketDir),
      snapshot,
    }, options.capsuleOptions || {});
    if (options.backgroundProvider !== undefined) capsuleOptions.backgroundProvider = options.backgroundProvider;
    if (options.maxTokens !== undefined) capsuleOptions.maxTokens = options.maxTokens;
    if (options.maxBytes !== undefined) capsuleOptions.maxBytes = options.maxBytes;
    const capsule = buildCapsule(pocketDir, goal, capsuleOptions);
    return {
      verdict: 'GO',
      code: 'OK',
      backend: 'capsule',
      capsule,
      contextDigest: sha256Of(capsule),
      taskId: 'task_' + sha256(goal).slice(7, 19),
      queryDigest: sha256(goal),
      profile: profileInfo,
    };
  }

  const intentBuilt = intentMod.buildIntent(goal, options);
  const intentBody = Object.assign({}, intentBuilt.intent);
  const intentDigest = intentBuilt.intentDigest;
  delete intentBody.intentDigest;
  const taskId = options.taskId === undefined ? intentBuilt.taskId : options.taskId;
  if (!TASK_ID_RE.test(String(taskId))) throw compilerError('BAD_TASK_ID', 'taskId must be task_<12 lowercase hex>');
  const taskProjection = options.taskState || null;
  if (taskProjection) {
    const taskStateModule = require('./task-state');
    const taskErrors = taskStateModule.validateTaskState(taskProjection);
    if (taskErrors.length > 0) throw compilerError('BAD_TASK_STATE', taskErrors[0].code + ': ' + taskErrors[0].message);
    if (taskProjection.taskId !== taskId) throw compilerError('TASK_ID_MISMATCH', 'task state and compiled frame must use the same taskId');
    if (normalizeText(taskProjection.goal.text) !== goal) throw compilerError('TASK_GOAL_MISMATCH', 'compiled task must match the task-state goal');
    if (taskProjection.snapshot.sourceSnapshotHash !== snapshot.memoryDigest) {
      throw compilerError('STALE_TASK_STATE', 'task state snapshot differs from the compiler snapshot');
    }
  }
  const queryDigest = intentBuilt.queryDigest;
  const graph = snapshot.nodeGraph || { nodes: [], edges: [] };
  const rootInfo = merkle.graphRootOf(graph);
  const snapshotInfo = {
    snapshotId: snapshot.snapshotId,
    sourceSnapshotHash: snapshot.memoryDigest,
    graphRoot: rootInfo.root,
    leafCount: rootInfo.leafCount,
    memoryDigest: snapshot.memoryDigest,
  };
  const cirSnapshot = {
    snapshotId: snapshot.snapshotId,
    graphRoot: rootInfo.root,
    memoryDigest: snapshot.memoryDigest,
  };

  const cacheKey = cacheMod.cirCacheKey({
    snapshotId: snapshot.snapshotId,
    intentDigest,
    profileDigest: profileInfo.profileDigest,
    backend,
  });
  const cached = options.cache === true && !taskProjection ? cacheMod.readCirCache(pocketDir, cacheKey) : null;
  let obligations;
  let coverResult;
  let built;
  let nodes;
  let discharges;
  let edges;
  let cir;
  let diagnostics;
  const acceptGaps = normalizeAcceptGaps(options.acceptGaps);

  if (cached && cached.output && cached.output.cir) {
    obligations = cached.output.obligations;
    coverResult = cached.output.coverResult;
    nodes = cached.output.cir.nodes;
    discharges = cached.output.cir.discharges;
    edges = cached.output.cir.edges;
    cir = cached.output.cir;
    diagnostics = cir.diagnostics;
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const obligationNode = new Map();
    for (const key of Object.keys(cached.output.obligationNodeIds || {})) {
      const node = nodeById.get(cached.output.obligationNodeIds[key]);
      if (node) obligationNode.set(key, node);
    }
    built = { nodes, obligationNode };
  } else {
    diagnostics = [];
    const diag = (code, pass, severity, message, refs) => {
      const row = { code, pass, severity, message };
      if (refs && refs.length) row.refs = refs;
      diagnostics.push(row);
    };
    // P1 lower
    obligations = cover.deriveObligations(pocketDir, snapshot, intentBody, {
      changedFiles: options.changedFiles || (options.intent && options.intent.changedFiles),
    });
    if (taskProjection) {
      const byId = new Map(obligations.map((obligation) => [obligation.id, obligation]));
      for (const pinned of taskProjection.obligations.filter((obligation) => obligation.pinned)) {
        const obligation = byId.get(pinned.id);
        if (!obligation) {
          throw compilerError('TASK_PINNED_MISSING', 'task-state pinned obligation is absent from the compiled snapshot: ' + pinned.id);
        }
        obligation.priority = 'P0';
      }
    }
    // P2 resolve / P3 link / P4 type
    built = buildCirNodes(pocketDir, snapshot, obligations, options);
    nodes = built.nodes;
    // P5 cover
    coverResult = cover.coverObligations(obligations, nodes, { acceptGaps });
    for (const row of coverResult.missing) {
      diag(row.reason === 'unknown' ? 'CIR_STRENGTH' : 'CIR_GAP', 'cover', 'warn',
        'obligation ' + row.obligationId + ' not covered: ' + row.reason, [row.obligationId]);
    }
    discharges = coverResult.discharges;
    edges = buildCirEdges(coverResult.obligations, discharges, nodes);
    for (const edge of linkMod.buildLinks(nodes)) {
      if (!edges.some((item) => item.type === edge.type && item.from === edge.from && item.to === edge.to)) edges.push(edge);
    }
    cir = {
      schema: CIR_SCHEMA,
      snapshot: cirSnapshot,
      intent: Object.assign({ intentDigest }, intentBody),
      profile: profileInfo,
      obligations: coverResult.obligations,
      nodes,
      edges,
      discharges,
      diagnostics,
    };
    if (options.cache === true && !taskProjection) {
      const nodeIds = {};
      for (const [obId, node] of built.obligationNode.entries()) if (node) nodeIds[obId] = node.id;
      cacheMod.writeCirCache(pocketDir, cacheKey, {
        snapshotId: snapshot.snapshotId, intentDigest, profileDigest: profileInfo.profileDigest, backend,
      }, { cir, coverResult, obligations, obligationNodeIds: nodeIds });
    }
  }
  const diag = (code, pass, severity, message, refs) => {
    const row = { code, pass, severity, message };
    if (refs && refs.length) row.refs = refs;
    diagnostics.push(row);
  };
  const cirErrors = validateCir(cir);
  if (cirErrors.length > 0) throw compilerError('CIR_INVALID', cirErrors[0].message);

  // P6 rank / P7 budget
  const builtPages = buildPages(pocketDir, snapshot, obligations, coverResult, built.obligationNode, nodes,
    profile, effectiveTokens, options);
  if (taskProjection) addTaskControlPages(pocketDir, taskProjection, builtPages, effectiveTokens);
  const frameObligations = builtPages.obligations;
  const missing = builtPages.missing;
  const coveredRows = [];
  for (const ob of frameObligations) {
    if (ob.status !== 'covered') continue;
    const node = built.obligationNode.get(ob.id);
    const row = coverResult.covered.find((entry) => entry.obligationId === ob.id);
    if (node && row) coveredRows.push(row);
  }
  const coverage = {
    total: frameObligations.length,
    covered: coveredRows.length,
    missing: missing.length,
    verdict: missing.length === 0 ? 'complete' : (missing.some((row) => row.reason === 'unknown') ? 'unknown' : 'incomplete'),
    ratio: frameObligations.length === 0 ? { num: 0, den: 1 } : { num: coveredRows.length, den: frameObligations.length },
  };
  const faults = [];
  if (missing.length > 0) {
    faults.push({ code: 'FRAME_INCOMPLETE', severity: 'warn', message: missing.length + ' obligation(s) have no evidence in frame' });
  }
  if (builtPages.pinnedOverBudget) {
    faults.push({ code: 'HARD_CONSTRAINT_OVER_BUDGET', severity: 'error', message: 'pinned obligations exceed effective token budget' });
  }
  const frame = frameMod.buildFrame({
    parentFrameId: options.parentFrameId === undefined ? null : options.parentFrameId,
    taskId,
    snapshot: {
      sourceSnapshotHash: snapshot.memoryDigest,
      graphRoot: rootInfo.root,
      leafCount: rootInfo.leafCount,
    },
    queryDigest,
    profile: { id: profileInfo.id, profileDigest: profileInfo.profileDigest },
    backend,
    cgl: 3,
    pages: builtPages.pages,
    obligations: frameObligations,
    coverage,
    exposed: { anchors: builtPages.exposedAnchors },
    omissions: builtPages.omissions,
    faults,
    acceptGaps: acceptGapList(acceptGaps, frameObligations),
  });

  // P9 prove
  const certificate = cover.buildCertificate({
    obligations: frameObligations,
    covered: coveredRows,
    missing,
    frame,
    snapshot,
    taskId,
    queryDigest,
    generator: { name: 'contextpocket/context-compiler', version: COMPILER_VERSION },
  });
  const certCheck = cover.verifyCertificate(certificate, { frame, snapshot });
  if (!certCheck.ok) {
    // 注意：帧已计算 frameDigest，之后不得再修改 frame.faults，否则摘要失效。
    diag('CERT_INVALID', 'prove', 'error', certCheck.code || 'certificate failed verification');
  }

  // P8 layout
  let layoutResult;
  if (options.layout === false) layoutResult = { refused: false, plan: null };
  else {
    const layoutPages = frame.pages.map((page) => ({
      slot: page.slot || 'evidence_body',
      tokens: page.tokens,
      sources: page.source ? [page.source] : [],
      contentRef: sha256Of({ pageId: page.pageId, contentHash: page.contentHash, kind: page.kind }),
      obligationIds: page.obligationIds,
      why: [],
    }));
    layoutResult = layoutMod.buildLayoutPlan({
      pages: layoutPages,
      obligations: frameObligations,
      profile,
      budget: { total: effectiveTokens, reservedOutput: Math.floor(effectiveTokens * 20 / 100) },
      dropped: builtPages.omissions.map((item) => ({
        ref: item.ref,
        reason: item.reason === 'budget' ? 'budget' : 'policy',
        recoverable: true,
      })),
    });
    if (layoutResult.refused) {
      diag(layoutResult.code, 'layout', 'error', 'layout refused: ' + layoutResult.code);
    }
  }

  // verdict
  const missingByPriority = missing.map((row) => {
    const ob = frameObligations.find((item) => item.id === row.obligationId);
    return { row, priority: ob ? ob.priority : 'P2' };
  });
  const p0Missing = missingByPriority.filter((item) => item.priority === 'P0');
  const p1Missing = missingByPriority.filter((item) => item.priority === 'P1');
  let verdict = 'GO';
  let code = 'OK';
  if (builtPages.pinnedOverBudget) {
    verdict = 'STOP';
    code = 'HARD_CONSTRAINT_OVER_BUDGET';
  } else if (p0Missing.length > 0) {
    verdict = 'STOP';
    code = 'MISSING_HARD_CONSTRAINT';
  } else if (p1Missing.length > 0) {
    verdict = 'ASK';
    const reasons = p1Missing.map((item) => item.row.reason);
    if (reasons.every((reason) => reason === 'omitted-budget')) code = 'BUDGET_INSUFFICIENT_FOR_REQUIRED_EVIDENCE';
    else if (reasons.some((reason) => reason === 'unknown')) code = 'EVIDENCE_STRENGTH_INSUFFICIENT';
    else code = 'REQUIRED_EVIDENCE_MISSING';
  }
  if (layoutResult.refused && layoutResult.code === 'PINNED_OVER_BUDGET' && verdict === 'GO') {
    verdict = 'STOP';
    code = 'HARD_CONSTRAINT_OVER_BUDGET';
  }

  const result = {
    schema: 'compile-result/v1',
    verdict,
    code,
    taskId,
    queryDigest,
    intent: Object.assign({ intentDigest }, intentBody),
    profile: profileInfo,
    snapshot: snapshotInfo,
    backend,
    cir,
    frame,
    certificate,
    layout: layoutResult.plan || (layoutResult.refused ? { refused: true, code: layoutResult.code, detail: layoutResult.detail } : null),
    diagnostics,
    contextDigest: sha256Of({ cirDigest: sha256Of(cir), frameDigest: frame.frameDigest, certDigest: certificate.certDigest, backend }),
  };
  if (backend === 'prompt') {
    result.prompt = renderPrompt(frame, frameObligations);
  }
  return result;
}

function normalizeAcceptGaps(input) {
  const out = {};
  if (!input) return out;
  if (Array.isArray(input)) {
    for (const item of input) {
      if (item && typeof item.obligationId === 'string') out[item.obligationId] = { actor: String(item.actor || 'human'), reason: String(item.reason || 'accepted') };
    }
  } else if (typeof input === 'object') {
    for (const key of Object.keys(input)) {
      const item = input[key];
      if (typeof item === 'string') out[key] = { actor: 'human', reason: item };
      else if (item && typeof item === 'object') out[key] = { actor: String(item.actor || 'human'), reason: String(item.reason || 'accepted') };
    }
  }
  return out;
}

function acceptGapList(acceptGaps, obligations) {
  const ids = new Set(obligations.map((ob) => ob.id));
  return Object.keys(acceptGaps).filter((id) => ids.has(id)).sort(compareStr).map((id) => ({
    obligationId: id,
    actor: acceptGaps[id].actor,
    reason: acceptGaps[id].reason,
  }));
}

function renderPrompt(frame, obligations) {
  const lines = [];
  lines.push('# Context Frame ' + frame.frameId);
  lines.push('snapshot: ' + frame.snapshot.sourceSnapshotHash + ' / graph: ' + frame.snapshot.graphRoot);
  for (const page of frame.pages) {
    const anchor = page.anchor ? anchorString(page.anchor) : page.source || page.pageId;
    lines.push('- [' + page.kind + '] ' + anchor + ' (' + page.tokens + ' tok) ' + page.contentHash);
  }
  if (frame.omissions.length > 0) {
    lines.push('omissions: ' + frame.omissions.map((item) => item.ref + ':' + item.reason).join(', '));
  }
  return lines.join('\n') + '\n';
}

function audit(pocketDir, task, options = {}) {
  const result = compile(pocketDir, task, options);
  const rows = result.frame.obligations.map((ob) => Object.assign({ obligationId: ob.id, priority: ob.priority }, frameMod.auditFrame(result.frame, ob.id)));
  return { verdict: result.verdict, code: result.code, frameId: result.frame.frameId, rows };
}

module.exports = {
  CIR_SCHEMA,
  COMPILER_VERSION,
  PASSES,
  compile,
  audit,
  validateCir,
  renderPrompt,
};
