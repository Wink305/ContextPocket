'use strict';

const fs = require('fs');
const path = require('path');
const { createSnapshot } = require('./memory-snapshot');
const { buildNodeGraph } = require('./node-graph');
const temporal = require('./temporal');

function getGraph(pocketDir, options = {}) {
  // 注入的图优先：调用方（例如 store 缓存）已经付过派生成本，
  // 不能再为了拿 snapshot 重跑一次 createSnapshot（含 git 与全量哈希）。
  if (options.graph) return options.graph;
  const snapshot = options.snapshot || createSnapshot(pocketDir);
  return snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });
}

function show(pocketDir, nodeId, options = {}) {
  const graph = getGraph(pocketDir, options);
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node) return { ok: false, error: 'Node not found: ' + nodeId };
  const outgoing = graph.edges.filter((edge) => edge.from === nodeId);
  const incoming = graph.edges.filter((edge) => edge.to === nodeId);
  return { ok: true, node, outgoing, incoming };
}

function findPath(pocketDir, from, to, options = {}) {
  const graph = getGraph(pocketDir, options);
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const route = queue.shift();
    const current = route[route.length - 1];
    if (current === to) {
      const edges = [];
      for (let i = 0; i < route.length - 1; i++) {
        const edge = graph.edges.find((item) => item.from === route[i] && item.to === route[i + 1]);
        if (edge) edges.push({ type: edge.type, source: edge.source, evidenceStrength: edge.evidenceStrength, provenance: edge.provenance });
      }
      return { ok: true, path: route, edges };
    }
    for (const edge of graph.edges) {
      if (edge.from !== current || seen.has(edge.to)) continue;
      seen.add(edge.to);
      queue.push(route.concat(edge.to));
    }
  }
  return { ok: false, error: 'No directed path from ' + from + ' to ' + to };
}

/**
 * 有界影响闭包。
 *
 * direction：
 *   out   只沿出边（"这个节点影响谁"）
 *   in    只沿入边（"谁影响这个节点"）
 *   both  两个方向都走 —— 文件目标必须用这个：改动 file:x 的后果写在
 *         `event:T1 --affects--> file:x` 这条**入边**上，只走出边会得到空集。
 *
 * explain=true 时每个节点额外带 via（把它带进来的那条边），
 * 这样报告能解释到"凭哪条证据、从哪个节点来的"，而不是只给一个深度。
 */
function impact(pocketDir, target, options = {}) {
  const graph = getGraph(pocketDir, options);
  const maxDepth = Number.isFinite(Number(options.depth)) ? Math.max(0, Number(options.depth)) : 3;
  const maxNodes = Number.isFinite(Number(options.maxNodes)) ? Math.max(1, Number(options.maxNodes)) : 100;
  const maxVisited = Number.isFinite(Number(options.maxVisited)) ? Math.max(1, Number(options.maxVisited)) : 1000;
  const direction = ['out', 'in', 'both'].indexOf(options.direction) === -1 ? 'out' : options.direction;
  const explain = !!options.explain;
  const queue = [{ id: target, depth: 0 }];
  const seen = new Set([target]);
  const nodes = [];
  const edges = [];
  const via = new Map();
  let truncated = false;
  while (queue.length) {
    const item = queue.shift();
    if (nodes.length >= maxNodes && item.depth > 0) { truncated = true; break; }
    if (seen.size > maxVisited) { truncated = true; break; }
    const node = graph.nodes.find((entry) => entry.id === item.id);
    if (node) {
      const record = { id: node.id, type: node.type, label: node.label, depth: item.depth };
      if (explain && via.has(item.id)) record.via = via.get(item.id);
      nodes.push(record);
    }
    if (item.depth >= maxDepth) continue;
    for (const edge of graph.edges) {
      const outgoing = edge.from === item.id;
      const incoming = edge.to === item.id;
      if (direction === 'out' && !outgoing) continue;
      if (direction === 'in' && !incoming) continue;
      if (direction === 'both' && !outgoing && !incoming) continue;
      const next = outgoing ? edge.to : edge.from;
      if (next === item.id || seen.has(next)) continue;
      if (seen.size >= maxVisited) { truncated = true; break; }
      seen.add(next);
      edges.push(edge);
      if (explain) {
        via.set(next, {
          edge: edge.type,
          from: edge.from,
          to: edge.to,
          source: edge.source === undefined ? null : edge.source,
          evidenceStrength: edge.evidenceStrength === undefined ? null : edge.evidenceStrength,
          direction: outgoing ? 'out' : 'in',
        });
      }
      queue.push({ id: next, depth: item.depth + 1 });
      if (nodes.length + queue.length > maxNodes) truncated = true;
    }
  }
  return { ok: true, target, nodes, edges, hasMore: truncated, truncated, limits: { maxDepth, maxNodes, maxVisited, direction } };
}

function timeline(pocketDir, options = {}) {
  return temporal.timeline(pocketDir, options);
}

/**
 * 契约对比。
 *
 * 输入既可以是图快照（nodes / edges 数组），也可以是 compileContract 的真实契约
 * （hardConstraints / openQuestions / reasonCodes）。3.7 起补齐后者的差异：
 * 只报"判定变了"而不报"哪条原因码、哪条约束变了"，等于让人自己去猜。
 */
function diffContract(contractA, contractB) {
  const read = (value) => {
    if (!value) return null;
    if (typeof value === 'object') return value;
    return JSON.parse(fs.readFileSync(path.resolve(String(value)), 'utf8'));
  };
  const a = read(contractA);
  const b = read(contractB);
  if (!a || !b) return { ok: false, error: 'Two contract objects or paths are required' };
  const aNodes = (a.nodes || []).slice().sort();
  const bNodes = (b.nodes || []).slice().sort();
  const aEdges = (a.edges || []).slice().sort();
  const bEdges = (b.edges || []).slice().sort();
  const aConstraints = (a.hardConstraints || []).slice();
  const bConstraints = (b.hardConstraints || []).slice();
  const idOf = (item) => (typeof item === 'string' ? item : String((item && item.claimId) || ''));
  const diffIds = (before, after) => {
    const beforeIds = before.map(idOf);
    const afterIds = after.map(idOf);
    return {
      added: afterIds.filter((id) => beforeIds.indexOf(id) === -1).sort(),
      removed: beforeIds.filter((id) => afterIds.indexOf(id) === -1).sort(),
    };
  };
  const aReasons = (a.reasonCodes || []).slice();
  const bReasons = (b.reasonCodes || []).slice();
  return {
    ok: true,
    nodes: { added: bNodes.filter((v) => aNodes.indexOf(v) === -1), removed: aNodes.filter((v) => bNodes.indexOf(v) === -1) },
    edges: { added: bEdges.filter((v) => aEdges.indexOf(v) === -1), removed: aEdges.filter((v) => bEdges.indexOf(v) === -1) },
    constraints: Object.assign({ before: aConstraints, after: bConstraints }, diffIds(aConstraints, bConstraints)),
    openQuestions: Object.assign({
      before: (a.openQuestions || []).map(idOf).sort(),
      after: (b.openQuestions || []).map(idOf).sort(),
    }, diffIds(a.openQuestions || [], b.openQuestions || [])),
    reasonCodes: {
      before: aReasons.slice().sort(),
      after: bReasons.slice().sort(),
      added: bReasons.filter((code) => aReasons.indexOf(code) === -1).sort(),
      removed: aReasons.filter((code) => bReasons.indexOf(code) === -1).sort(),
    },
    verdict: { before: a.verdict || null, after: b.verdict || null, changed: (a.verdict || null) !== (b.verdict || null) },
  };
}

function lint(pocketDir, options = {}) {
  const graph = getGraph(pocketDir, options);
  const issues = [];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    if (!node.source) issues.push({ code: 'orphan-source', nodeId: node.id, severity: 'warning' });
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) issues.push({ code: 'dangling-edge', edge, severity: 'error' });
  }
  const state = new Map();
  const stack = [];
  function dfs(id) {
    state.set(id, 1);
    stack.push(id);
    for (const edge of graph.edges) {
      if (edge.from !== id) continue;
      if (state.get(edge.to) === 1) {
        const start = stack.indexOf(edge.to);
        const cycle = stack.slice(start).concat(edge.to);
        issues.push({ code: 'cycle', cycle, severity: 'warning' });
      } else if (!state.has(edge.to)) dfs(edge.to);
    }
    stack.pop();
    state.set(id, 2);
  }
  for (const node of graph.nodes) if (!state.has(node.id)) dfs(node.id);
  const dedupe = [];
  const seen = new Set();
  for (const issue of issues) {
    const key = issue.code === 'cycle' ? JSON.stringify(issue.cycle) : JSON.stringify(issue);
    if (!seen.has(key)) { seen.add(key); dedupe.push(issue); }
  }
  return { ok: true, issues: dedupe, counts: { errors: dedupe.filter((i) => i.severity === 'error').length, warnings: dedupe.filter((i) => i.severity === 'warning').length } };
}

/**
 * 影响分析报告（3.7）。
 *
 * 和 `impact()` 的区别不是"更聪明"，而是**说清楚**：
 *   - 分组：哪些既有结论会被推翻、哪些测试证据失效、哪些 ADR 需要重审；
 *   - 每条结论都带来源（claim 的 source）与到达它的那条边（via）；
 *   - 单独列出证据不足项：弱证据、单点支撑、无来源、以及被截断。
 *
 * 只给一个分数是不可审计的。这里的每个数字都能追到一条边。
 *
 * @param {string} pocketDir
 * @param {string} target 节点 ID（通常是 `file:<path>`）
 * @param {object} [options] 同 impact()，另加 snapshot / graph
 */
function impactReport(pocketDir, target, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir);
  const graph = options.graph || snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });
  // 文件目标的后果写在入边上，所以默认双向；显式传 direction 时以调用方为准。
  const closure = impact(pocketDir, target, Object.assign({}, options, {
    graph,
    direction: options.direction || 'both',
    explain: true,
  }));

  const ir = snapshot.ir || null;
  const assertions = new Map(((ir && ir.assertions) || []).map((item) => [item.id, item]));
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const supportFrom = new Map();
  for (const edge of graph.edges) {
    if (edge.type !== 'supports') continue;
    if (!supportFrom.has(edge.to)) supportFrom.set(edge.to, new Set());
    supportFrom.get(edge.to).add(edge.from);
  }

  const groups = {
    overturnedClaims: [],
    decisionsToReview: [],
    invalidatedTestEvidence: [],
    requirementsAtRisk: [],
    contractsAffected: [],
    eventsTouched: [],
    filesTouched: [],
  };
  const evidenceGaps = [];
  const claimIds = [];

  for (const node of closure.nodes) {
    if (node.depth === 0) continue;
    const entry = {
      id: node.id,
      label: node.label,
      depth: node.depth,
      via: node.via || null,
    };
    if (node.type === 'Claim') {
      const assertion = assertions.get(node.id);
      if (!assertion) {
        // 图里有、IR 里没有：这是投影不一致，必须报出来而不是悄悄跳过。
        evidenceGaps.push({ nodeId: node.id, reason: 'unresolved-claim', detail: 'claim is in the graph but not in the Memory IR' });
        continue;
      }
      const record = Object.assign(entry, {
        kind: assertion.kind,
        source: assertion.source,
        evidenceStrength: nodeById.has(node.id) ? nodeById.get(node.id).evidenceStrength : null,
        status: nodeById.has(node.id) ? nodeById.get(node.id).status : null,
      });
      claimIds.push(node.id);
      if (assertion.kind === 'decision') groups.decisionsToReview.push(record);
      else if (assertion.kind === 'requirement') groups.requirementsAtRisk.push(record);
      else groups.overturnedClaims.push(record);

      const supporters = supportFrom.get(node.id);
      if (supporters && supporters.size > 0 && supporters.size === 1 && supporters.has(target)) {
        evidenceGaps.push({
          nodeId: node.id,
          reason: 'single-source',
          detail: 'this claim is supported only by ' + target + ', so changing it removes the evidence',
        });
      }
      continue;
    }
    if (node.type === 'Test' || node.type === 'Workflow') {
      groups.invalidatedTestEvidence.push(Object.assign(entry, {
        source: nodeById.has(node.id) ? nodeById.get(node.id).source : null,
        evidenceStrength: nodeById.has(node.id) ? nodeById.get(node.id).evidenceStrength : null,
      }));
      continue;
    }
    if (node.type === 'Contract') groups.contractsAffected.push(entry);
    else if (node.type === 'Event') groups.eventsTouched.push(entry);
    else if (node.type === 'File') groups.filesTouched.push(entry);
  }

  // 弱证据与无来源：影响报告的价值一半在这里 —— 它告诉你哪些结论其实撑不住。
  for (const node of closure.nodes) {
    if (node.depth === 0) continue;
    const full = nodeById.get(node.id);
    if (!full) continue;
    if (full.evidenceStrength === 'weak' || full.evidenceStrength === 'inferred') {
      evidenceGaps.push({
        nodeId: node.id,
        reason: 'weak-evidence',
        detail: 'evidenceStrength=' + full.evidenceStrength,
      });
    }
    if (!full.source) {
      evidenceGaps.push({ nodeId: node.id, reason: 'no-source', detail: 'node has no source citation' });
    }
  }
  if (closure.truncated) {
    evidenceGaps.push({
      nodeId: target,
      reason: 'truncated',
      detail: 'traversal stopped at ' + JSON.stringify(closure.limits) + '; more impacts may exist',
    });
  }

  const summary = {
    reached: closure.nodes.length - 1,
    overturnedClaims: groups.overturnedClaims.length,
    decisionsToReview: groups.decisionsToReview.length,
    invalidatedTestEvidence: groups.invalidatedTestEvidence.length,
    requirementsAtRisk: groups.requirementsAtRisk.length,
    contractsAffected: groups.contractsAffected.length,
    evidenceGaps: evidenceGaps.length,
    truncated: !!closure.truncated,
  };

  return {
    schema: 'impact-report/1',
    ok: true,
    // 影响分析是对"如果改了会怎样"的预测，不是已经发生的事实。
    hypothetical: true,
    target,
    nodes: closure.nodes,
    edges: closure.edges,
    truncated: !!closure.truncated,
    limits: closure.limits,
    groups,
    claimIds,
    evidenceGaps,
    summary,
    graph: impactOverlay(target, groups, closure),
  };
}

/** 影响报告的假设子图：一个 Impact 节点 + 指向受影响结论的 predicts 边。 */
function impactOverlay(target, groups, closure) {
  const { orderNode, orderEdge, NODE_GRAPH_SCHEMA } = require('./node-graph');
  const slug = (value) => String(value).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'unnamed';
  const id = 'impact:' + slug(target);
  const nodes = [orderNode({
    id,
    type: 'Impact',
    label: 'impact of ' + target,
    source: 'graph-query',
    scope: target.indexOf('file:') === 0 ? target : 'pocket',
    status: 'hypothetical',
    evidenceStrength: 'inferred',
    provenance: {
      hypothetical: true,
      target,
      truncated: !!closure.truncated,
      limits: closure.limits,
      summary: {
        overturnedClaims: groups.overturnedClaims.length,
        decisionsToReview: groups.decisionsToReview.length,
        invalidatedTestEvidence: groups.invalidatedTestEvidence.length,
      },
    },
  })];
  const edges = [];
  const claims = groups.overturnedClaims.concat(groups.decisionsToReview).concat(groups.requirementsAtRisk);
  for (const claim of claims.slice(0, 20)) {
    edges.push(orderEdge({
      from: id,
      to: claim.id,
      type: 'predicts',
      source: 'graph-query',
      evidenceStrength: 'inferred',
      scope: 'task',
      provenance: { hypothetical: true, reason: 'would-be-affected' },
    }));
  }
  return {
    schema: NODE_GRAPH_SCHEMA,
    projection: NODE_GRAPH_SCHEMA,
    hypothetical: true,
    nodes,
    edges,
    stats: { nodes: nodes.length, edges: edges.length },
  };
}

module.exports = { show, path: findPath, impact, impactReport, timeline, diffContract, lint };
