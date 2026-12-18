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

// ============================================================
// Query IR 六阶段执行器 + 八命名查询（3.9 M2 · 纯逻辑层）
// ============================================================
//
// 规划依据：PLAN-3.9 §5.1/§5.2、ROADMAP §7.2。Gate C（维护者裁决）：先纯逻辑、
// 全量真值，后接 graph-retrieval/v1 加速层——本执行器只收已建好的
// { nodes, edges } 数组，不读口袋、不碰文件、不读 locator，`plan.mode`
// 恒为 full-scan-reference。加速层落地后只在内部换出射表，不改本层语义。
//
// 六阶段：Scan → Filter(from) → Expand → Filter(to) → Project → Limit。
// 每阶段计数进 `plan`；预算在执行前确定（不用墙钟决定返回哪些事实）；
// 截断必须报告（truncated/reason/covered），不提供关闭预算的开关。
// 算子白名单：= != in lt lte gt gte prefix exists between isNull。
// 禁止 eval / 子查询 / 聚合 / 写操作 / 正则（只给 prefix）。
// 平局规则：orderBy 末位隐含追加 id 升序（码点序），结果顺序唯一。

const QUERY_SCHEMA = 'query-ir/v1';
const QUERY_NODE_FIELDS = new Set([
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt',
  'validFrom', 'validTo', 'scope', 'status', 'evidenceStrength',
  'legacyId', 'label',
]);
const QUERY_EDGE_FIELDS = new Set([
  'from', 'to', 'type', 'source', 'evidenceStrength', 'scope',
  'recordedAt', 'occurredAt', 'validFrom', 'validTo',
]);
const QUERY_OPS = new Set(['=', '!=', 'in', 'lt', 'lte', 'gt', 'gte', 'prefix', 'exists', 'between', 'isNull']);
const STRENGTH_ORDER = { inferred: 0, weak: 1, strong: 2, verified: 3 };
const QUERY_DEFAULT_LIMIT = 100;
const QUERY_MAX_LIMIT = 10000;

function queryError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function cmpCodePoint(a, b) {
  const left = String(a === undefined || a === null ? '' : a);
  const right = String(b === undefined || b === null ? '' : b);
  if (left === right) return 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const cl = left.codePointAt(i);
    const cr = right.codePointAt(j);
    if (cl !== cr) return cl < cr ? -1 : 1;
    i += cl > 0xffff ? 2 : 1;
    j += cr > 0xffff ? 2 : 1;
  }
  if (i >= left.length && j >= right.length) return 0;
  return i >= left.length ? -1 : 1;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 归一化一条 where 条件：{field, op, value} 或 [field, op, value]。未知字段/算子一律报错，不猜。 */
function normalizeWhere(raw, allowedFields, label) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) throw queryError('INVALID_QUERY', label + ' must be an array of conditions');
  return raw.map((cond, idx) => {
    let field;
    let op;
    let value;
    if (Array.isArray(cond)) {
      field = cond[0];
      op = cond[1] === undefined ? '=' : cond[1];
      value = cond[2];
    } else if (isPlainObject(cond)) {
      field = cond.field;
      op = cond.op === undefined ? '=' : cond.op;
      value = cond.value;
    } else {
      throw queryError('INVALID_QUERY', label + '[' + idx + '] is not a condition');
    }
    if (typeof field !== 'string' || !allowedFields.has(field)) {
      throw queryError('INVALID_QUERY', label + '[' + idx + '] unknown field: ' + String(field));
    }
    if (!QUERY_OPS.has(op)) {
      throw queryError('INVALID_QUERY', label + '[' + idx + '] operator not whitelisted: ' + String(op));
    }
    if (op === 'in' && !Array.isArray(value)) throw queryError('INVALID_QUERY', label + '[' + idx + '] in needs an array value');
    if (op === 'between' && (!Array.isArray(value) || value.length !== 2)) throw queryError('INVALID_QUERY', label + '[' + idx + '] between needs [lo, hi]');
    if (op === 'prefix' && typeof value !== 'string') throw queryError('INVALID_QUERY', label + '[' + idx + '] prefix needs a string value');
    if (op === 'exists' && typeof value !== 'boolean') throw queryError('INVALID_QUERY', label + '[' + idx + '] exists needs a boolean value');
    return { field, op, value: value === undefined ? null : value };
  });
}

function fieldRank(field, value) {
  if (field === 'evidenceStrength') {
    return Object.prototype.hasOwnProperty.call(STRENGTH_ORDER, value) ? STRENGTH_ORDER[value] : -1;
  }
  return value;
}

function compareFieldValues(field, a, b) {
  if (field === 'evidenceStrength') {
    const ra = fieldRank(field, a);
    const rb = fieldRank(field, b);
    if (ra === rb) return 0;
    return ra < rb ? -1 : 1;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }
  return cmpCodePoint(a === null || a === undefined ? '' : a, b === null || b === undefined ? '' : b);
}

function matchCondition(record, cond) {
  const actual = record ? record[cond.field] : undefined;
  const value = cond.value;
  switch (cond.op) {
    case '=': return actual === value;
    case '!=': return actual !== value;
    case 'in': return value.indexOf(actual) !== -1;
    case 'lt': return compareFieldValues(cond.field, actual, value) < 0;
    case 'lte': return compareFieldValues(cond.field, actual, value) <= 0;
    case 'gt': return compareFieldValues(cond.field, actual, value) > 0;
    case 'gte': return compareFieldValues(cond.field, actual, value) >= 0;
    case 'prefix': return typeof actual === 'string' && actual.indexOf(value) === 0;
    case 'exists': return (actual !== undefined && actual !== null) === value;
    case 'between':
      return compareFieldValues(cond.field, actual, value[0]) >= 0
        && compareFieldValues(cond.field, actual, value[1]) <= 0;
    case 'isNull': return actual === null || actual === undefined;
    default: return false;
  }
}

function matchesAll(record, conds) {
  if (!conds) return true;
  for (const cond of conds) if (!matchCondition(record, cond)) return false;
  return true;
}

/** 决定期望预算：全部在执行前定死，墙钟不参与。非法值报错，不静默取默认改语义。 */
function resolveBudget(ir) {
  const budget = ir.budget === undefined || ir.budget === null ? {} : ir.budget;
  if (!isPlainObject(budget)) throw queryError('INVALID_QUERY', 'budget must be an object');
  const read = (name, dflt, min) => {
    const raw = budget[name];
    if (raw === undefined || raw === null) return dflt;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || Math.floor(n) !== n) {
      throw queryError('INVALID_QUERY', 'budget.' + name + ' must be an integer >= ' + min);
    }
    return n;
  };
  return {
    maxNodes: read('maxNodes', 5000, 1),
    maxEdges: read('maxEdges', 20000, 0),
    maxDepth: read('maxDepth', 3, 0),
    limit: Math.min(read('limit', QUERY_DEFAULT_LIMIT, 0), QUERY_MAX_LIMIT),
  };
}

function canonicalEdgesFrom(edges, fromId) {
  // graph-store 的 graph.edges 按 (from, type, to) 码点序排列；快档按 from 二分
  // 只切出当前节点的出边区间，不遍历全表边。
  let low = 0;
  let high = edges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cmpCodePoint(edges[mid].from, fromId) < 0) low = mid + 1;
    else high = mid;
  }
  let end = low;
  while (end < edges.length && edges[end].from === fromId) end++;
  return edges.slice(low, end);
}

function adjacencyMismatch(detail) {
  const error = new Error('RETRIEVAL_INDEX_CORRUPT: adjacency range mismatch: ' + detail);
  error.code = 'RETRIEVAL_INDEX_CORRUPT';
  error.detail = { segment: 'adjacency.bin' };
  return error;
}

/**
 * 用 adjacency.bin 的 CSR 区间读出一跳候选边，并回到已加载的规范边表取完整边对象。
 *
 * - 出边：CSR 的 outTargets/outTypes 与规范边表按 (from,type,to) 同源同序，
 *   区间长度与逐条目标都必须与二分切出的出边切片对得上；对不上就报损坏，不猜。
 * - 入边：入邻接只存 source ordinal（没有类型）；按 source 分组取其出边切片里
 *   to===当前节点 的边，保留规范顺序（source 升序、同源 type 升序），再按 IR
 *   的 edgeTypes 过滤。读取量仍只取决于 in-degree 与相邻 source 的局部度数。
 * - 双向：out 与 in 合并后按规范边序重排；自环已在 out 处理，in 侧跳过自环避免重复。
 */
function adjacencyIncidentEntries(graph, adjacencyBuffer, readRange, itemId, ordinal, direction, edgeTypes) {
  const entries = [];
  let ranges = 0;
  let bytesRead = 0;
  if (direction === 'out' || direction === 'both') {
    const range = readRange(adjacencyBuffer, ordinal, 'out');
    ranges++;
    bytesRead += range.bytesRead || 0;
    const slice = canonicalEdgesFrom(graph.edges, itemId);
    if (slice.length !== range.targets.length) {
      throw adjacencyMismatch('out degree for ' + itemId + ': graph has ' + slice.length + ', adjacency has ' + range.targets.length);
    }
    for (let i = 0; i < slice.length; i++) {
      const targetOrdinal = range.targets[i];
      const targetNode = graph.nodes[targetOrdinal];
      if (!targetNode || targetNode.id !== slice[i].to) {
        throw adjacencyMismatch('out target for ' + itemId + ' at ' + i + ' does not match graph edge');
      }
      if (edgeTypes && !edgeTypes.has(slice[i].type)) continue;
      entries.push({ edge: slice[i], nextOrdinal: targetOrdinal });
    }
  }
  if (direction === 'in' || direction === 'both') {
    const range = readRange(adjacencyBuffer, ordinal, 'in');
    ranges++;
    bytesRead += range.bytesRead || 0;
    let i = 0;
    while (i < range.targets.length) {
      const sourceOrdinal = range.targets[i];
      let j = i + 1;
      while (j < range.targets.length && range.targets[j] === sourceOrdinal) j++;
      const occurrences = j - i;
      if (!(direction === 'both' && sourceOrdinal === ordinal)) {
        const sourceNode = graph.nodes[sourceOrdinal];
        if (!sourceNode) throw adjacencyMismatch('in source ordinal out of range for ' + itemId);
        const matches = canonicalEdgesFrom(graph.edges, sourceNode.id).filter((edge) => edge.to === itemId);
        if (matches.length !== occurrences) {
          throw adjacencyMismatch('in degree from ' + sourceNode.id + ' to ' + itemId + ': graph has ' + matches.length
            + ', adjacency has ' + occurrences);
        }
        for (const edge of matches) {
          if (edgeTypes && !edgeTypes.has(edge.type)) continue;
          entries.push({ edge: edge, nextOrdinal: sourceOrdinal });
        }
      }
      i = j;
    }
  }
  if (direction === 'both') {
    entries.sort((a, b) => cmpCodePoint(a.edge.from, b.edge.from)
      || cmpCodePoint(a.edge.type, b.edge.type)
      || cmpCodePoint(a.edge.to, b.edge.to));
  }
  return { entries: entries, ranges: ranges, bytesRead: bytesRead };
}

/**
 * 执行一条 Query IR（纯函数全量参考路径）。
 *
 * @param {{nodes: object[], edges: object[]}} graph 已建好的图
 * @param {object} ir {from, where, edge, expand, to, orderBy, return, budget, asOf}
 * @returns {{schema, ok, plan, nodes, edges, complete, truncated, reason, covered, omissions, stats}}
 *   校验失败（非法 IR / 节点缺失 / 别名歧义）以带 code 的 Error 抛出，code ∈
 *   INVALID_QUERY | MISSING_NODE | AMBIGUOUS_NODE，与契约 §1 一致。
 */
const RETRIEVAL_MODE = 'exact-locator+filters';
const RETRIEVAL_ADJACENCY_MODE = 'exact-locator+adjacency-range';
const RETRIEVAL_SEGMENT_ORDER = ['locator.bin', 'filters.bin', 'adjacency.bin'];

function runQuery(graph, ir, retrieval) {
  if (!isPlainObject(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw queryError('INVALID_QUERY', 'graph must be { nodes: [], edges: [] }');
  }
  if (!isPlainObject(ir)) throw queryError('INVALID_QUERY', 'query IR must be an object');
  const budget = resolveBudget(ir);

  // ---- IR 形状校验（执行前一次性完成）----
  const edgeSpec = ir.edge === undefined || ir.edge === null ? null : ir.edge;
  if (edgeSpec !== null) {
    if (!isPlainObject(edgeSpec)) throw queryError('INVALID_QUERY', 'edge must be an object');
    const dir = edgeSpec.direction === undefined ? 'out' : edgeSpec.direction;
    if (dir !== 'out' && dir !== 'in' && dir !== 'both') {
      throw queryError('INVALID_QUERY', 'edge.direction must be out|in|both');
    }
    if (edgeSpec.types !== undefined && edgeSpec.types !== null) {
      if (!Array.isArray(edgeSpec.types)) throw queryError('INVALID_QUERY', 'edge.types must be an array');
      for (const t of edgeSpec.types) {
        if (typeof t !== 'string') throw queryError('INVALID_QUERY', 'edge.types entries must be strings');
      }
    }
  }
  const expand = ir.expand === undefined || ir.expand === null ? {} : ir.expand;
  if (!isPlainObject(expand)) throw queryError('INVALID_QUERY', 'expand must be an object');
  const maxDepth = expand.maxHops !== undefined && expand.maxHops !== null
    ? (() => {
        const n = Number(expand.maxHops);
        if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) throw queryError('INVALID_QUERY', 'expand.maxHops must be an integer >= 0');
        return n;
      })()
    : budget.maxDepth;
  const fromWhere = normalizeWhere(ir.where, QUERY_NODE_FIELDS, 'where');
  const toSpec = ir.to === undefined || ir.to === null ? null : ir.to;
  if (toSpec !== null && !isPlainObject(toSpec)) throw queryError('INVALID_QUERY', 'to must be an object');
  const toTypes = toSpec && toSpec.type !== undefined && toSpec.type !== null
    ? (Array.isArray(toSpec.type) ? toSpec.type.slice() : [toSpec.type])
    : null;
  if (toTypes) for (const t of toTypes) if (typeof t !== 'string') throw queryError('INVALID_QUERY', 'to.type entries must be strings');
  const toWhere = normalizeWhere(toSpec ? toSpec.where : null, QUERY_NODE_FIELDS, 'to.where');
  const orderBy = ir.orderBy === undefined || ir.orderBy === null ? null : ir.orderBy;
  let orderField = null;
  let orderDir = 1;
  if (orderBy !== null) {
    if (!isPlainObject(orderBy) || typeof orderBy.field !== 'string' || !QUERY_NODE_FIELDS.has(orderBy.field)) {
      throw queryError('INVALID_QUERY', 'orderBy.field is not whitelisted');
    }
    orderField = orderBy.field;
    if (orderBy.direction !== undefined && orderBy.direction !== 'asc' && orderBy.direction !== 'desc') {
      throw queryError('INVALID_QUERY', 'orderBy.direction must be asc|desc');
    }
    orderDir = orderBy.direction === 'desc' ? -1 : 1;
  }
  const ret = ir.return === undefined || ir.return === null
    ? ['id', 'type', 'label', 'status', 'evidenceStrength', 'source']
    : ir.return;
  if (!Array.isArray(ret)) throw queryError('INVALID_QUERY', 'return must be an array of field names');
  for (const f of ret) {
    if (typeof f !== 'string' || !QUERY_NODE_FIELDS.has(f)) throw queryError('INVALID_QUERY', 'return field not whitelisted: ' + String(f));
  }
  const asOf = ir.asOf === undefined ? null : ir.asOf;
  if (asOf !== null && (!Number.isFinite(Number(asOf)))) {
    throw queryError('INVALID_QUERY', 'asOf must be an epoch day number');
  }
  const wantPath = !!(ir.path && ir.path.to !== undefined && ir.path.to !== null);

  const retrievalValid = !!(retrieval && retrieval.locator && retrieval.filterOrdinals);
  let retrievalBytes = 0;
  const loadedSegments = new Set();
  let usedLocator = false;
  let usedFilters = false;
  let adjacencyUsed = false;
  let adjacencyRanges = 0;
  let adjacencyBytesRead = 0;

  let byIdLookup = null;
  const getByIdEntries = (id) => {
    if (!byIdLookup) {
      byIdLookup = new Map();
      for (let i = 0; i < graph.nodes.length; i++) {
        const node = graph.nodes[i];
        if (!byIdLookup.has(node.id)) byIdLookup.set(node.id, []);
        byIdLookup.get(node.id).push({ node: node, ordinal: i });
      }
    }
    return byIdLookup.get(String(id));
  };

  // ---- 1/2. Scan + Filter（from 侧）----
  // 快档：显式节点种子走 locator 单点定位（不再构造全量 id 数组/全量候选）；
  // from=ALL 且 where 全是等值条件时走 filters 名单，按 ordinal 直接取节点。
  // 未索引条件（如 isNull / 非等值）如实走全表候选，不冒充快档。
  const rawFrom = ir.from;
  const isAll = rawFrom === undefined || rawFrom === null || rawFrom === 'ALL';
  const seedEntries = [];
  let scanned = 0;
  let referenceCandidates = null;

  if (!retrievalValid) {
    const candidates = graph.nodes.slice();
    referenceCandidates = candidates;
    scanned = candidates.length;
    let seedIdsWanted = null;
    if (!isAll) {
      const ids = Array.isArray(rawFrom) ? rawFrom : [rawFrom];
      seedIdsWanted = new Set();
      for (const rawId of ids) {
        const hits = getByIdEntries(String(rawId));
        if (!hits || hits.length === 0) throw queryError('MISSING_NODE', 'node not found: ' + String(rawId));
        if (hits.length > 1) throw queryError('AMBIGUOUS_NODE', 'ambiguous node: ' + String(rawId));
        seedIdsWanted.add(hits[0].node.id);
      }
    }
    for (let ordinal = 0; ordinal < candidates.length; ordinal++) {
      const node = candidates[ordinal];
      if (seedIdsWanted && !seedIdsWanted.has(node.id)) continue;
      if (!matchesAll(node, fromWhere)) continue;
      seedEntries.push({ node: node, ordinal: ordinal });
    }
  } else if (!isAll) {
    const ids = Array.isArray(rawFrom) ? rawFrom : [rawFrom];
    scanned = ids.length;
    const resolved = new Map();
    for (const rawId of ids) {
      const id = String(rawId);
      if (resolved.has(id)) continue;
      let entry = null;
      let hit = null;
      try {
        hit = retrieval.locator.lookupOrdinal(retrieval.locatorBuffer, id, null, {
          idAt: (ordinal) => (graph.nodes[ordinal] ? graph.nodes[ordinal].id : undefined),
        });
      } catch (e) {
        hit = null;
      }
      if (hit) {
        usedLocator = true;
        loadedSegments.add('locator.bin');
        retrievalBytes += hit.bytesRead || 0;
        if (hit.status === 'hit') {
          const node = graph.nodes[hit.ordinal];
          // 定位只给 ordinal；完整 id 必须逐字核对，错位就回退全表查找。
          if (node && node.id === id) entry = { node: node, ordinal: hit.ordinal };
        }
      }
      if (!entry) {
        const hits = getByIdEntries(id);
        if (!hits || hits.length === 0) throw queryError('MISSING_NODE', 'node not found: ' + id);
        if (hits.length > 1) throw queryError('AMBIGUOUS_NODE', 'ambiguous node: ' + id);
        entry = hits[0];
      }
      resolved.set(id, entry);
    }
    // 与真值路径的候选顺序（graph.nodes 的 ordinal 序）保持一致，保证预算截断下同序。
    const ordered = Array.from(resolved.values()).sort((a, b) => a.ordinal - b.ordinal);
    for (const entry of ordered) {
      if (!matchesAll(entry.node, fromWhere)) continue;
      seedEntries.push(entry);
    }
  } else {
    let entries = null;
    if (fromWhere) {
      let filtered = null;
      try {
        filtered = retrieval.filterOrdinals(fromWhere);
      } catch (e) {
        filtered = null;
      }
      if (filtered) {
        usedFilters = true;
        loadedSegments.add('filters.bin');
        retrievalBytes += filtered.bytesRead || 0;
        entries = [];
        for (const ordinal of filtered.ordinals) {
          const node = graph.nodes[ordinal];
          if (node) entries.push({ node: node, ordinal: ordinal });
        }
      }
    }
    if (entries) {
      scanned = entries.length;
      for (const entry of entries) {
        if (!matchesAll(entry.node, fromWhere)) continue;
        seedEntries.push(entry);
      }
    } else {
      scanned = graph.nodes.length;
      for (let ordinal = 0; ordinal < graph.nodes.length; ordinal++) {
        const node = graph.nodes[ordinal];
        if (!matchesAll(node, fromWhere)) continue;
        seedEntries.push({ node: node, ordinal: ordinal });
      }
    }
  }
  const seedIds = seedEntries.map((entry) => entry.node.id);

  // ---- 3. Expand：有界 BFS（与既有 impact() 同口径：visited 去重、深度/节点/边预算）----
  const edgeTypes = edgeSpec && edgeSpec.types ? new Set(edgeSpec.types) : null;
  const direction = edgeSpec && edgeSpec.direction ? edgeSpec.direction : 'out';
  const reached = new Map();
  const reachedEdges = [];
  let truncated = false;
  let reason = null;
  let hopsCompleted = 0;
  const queue = [];
  const visited = new Set();
  const incident = new Set();
  const traversedEdges = new Set();
  for (const entry of seedEntries) {
    const id = entry.node.id;
    visited.add(id);
    reached.set(id, { depth: 0, via: null, node: entry.node });
    queue.push({ id: id, depth: 0, ordinal: entry.ordinal });
  }
  if (visited.size > budget.maxNodes) { truncated = true; reason = 'maxNodes'; }
  let edgeBudgetHit = false;
  const recordEdge = (edge) => {
    if (traversedEdges.has(edge)) return true;
    if (reachedEdges.length >= budget.maxEdges) { truncated = true; reason = 'maxEdges'; edgeBudgetHit = true; return false; }
    traversedEdges.add(edge);
    incident.add(edge.from);
    incident.add(edge.to);
    reachedEdges.push(edge);
    return true;
  };
  // adjacency-range 只在 bridge 确认 graph.edges 为规范序且 adjacency 覆盖全部边时启用；
  // 否则退回全表扫边（仍是正确路径，只是没有快档边寻址）。
  const adjacencyBuffer = retrievalValid && retrieval.canonicalGraph === true
    && Buffer.isBuffer(retrieval.adjacencyBuffer)
    && typeof retrieval.locator.readAdjacencyRange === 'function'
    ? retrieval.adjacencyBuffer
    : null;
  const adjacencyReader = adjacencyBuffer ? retrieval.locator.readAdjacencyRange : null;
  const nodeForReached = (id, ordinalHint) => {
    if (Number.isInteger(ordinalHint)) {
      const hinted = graph.nodes[ordinalHint];
      if (hinted && hinted.id === id) return { node: hinted, ordinal: ordinalHint };
    }
    const hits = getByIdEntries(id);
    if (!hits || hits.length === 0) return { node: null, ordinal: undefined };
    return { node: hits[0].node, ordinal: hits[0].ordinal };
  };
  while (queue.length) {
    const item = queue.shift();
    if (item.depth >= maxDepth) continue;
    if (adjacencyBuffer && Number.isInteger(item.ordinal) && item.ordinal >= 0) {
      const resolved = adjacencyIncidentEntries(
        graph, adjacencyBuffer, adjacencyReader, item.id, item.ordinal, direction, edgeTypes);
      adjacencyUsed = true;
      adjacencyRanges += resolved.ranges;
      adjacencyBytesRead += resolved.bytesRead;
      retrievalBytes += resolved.bytesRead;
      loadedSegments.add('adjacency.bin');
      for (const entry of resolved.entries) {
        const edge = entry.edge;
        const outgoing = edge.from === item.id;
        const next = outgoing ? edge.to : edge.from;
        if (next === item.id) {
          // 自环：边本身计入已遍历边，两端同一节点，不入队。
          if (!recordEdge(edge)) break;
          continue;
        }
        if (!visited.has(next)) {
          if (visited.size >= budget.maxNodes) { truncated = true; reason = 'maxNodes'; break; }
          if (!recordEdge(edge)) break;
          visited.add(next);
          const nextEntry = nodeForReached(next, entry.nextOrdinal);
          reached.set(next, {
            depth: item.depth + 1,
            via: {
              edge: edge.type,
              from: edge.from,
              to: edge.to,
              source: edge.source === undefined ? null : edge.source,
              evidenceStrength: edge.evidenceStrength === undefined ? null : edge.evidenceStrength,
              direction: outgoing ? 'out' : 'in',
            },
            node: nextEntry.node,
          });
          queue.push({ id: next, depth: item.depth + 1, ordinal: nextEntry.ordinal });
          if (item.depth + 1 > hopsCompleted) hopsCompleted = item.depth + 1;
        } else {
          // 对端已达（ALL 种子互连、环、交叉边）：边仍是已达边，计入结果，
          // 否则 conflicts(from=ALL) 会漏掉种子之间的边。节点不重复入队。
          if (!recordEdge(edge)) break;
        }
      }
    } else {
      for (let ei = 0; ei < graph.edges.length; ei++) {
        const edge = graph.edges[ei];
        const outgoing = edge.from === item.id;
        const incoming = edge.to === item.id;
        if (direction === 'out' && !outgoing) continue;
        if (direction === 'in' && !incoming) continue;
        if (direction === 'both' && !outgoing && !incoming) continue;
        if (edgeTypes && !edgeTypes.has(edge.type)) continue;
        const next = outgoing ? edge.to : edge.from;
        if (next === item.id) {
          // 自环：边本身计入已遍历边，两端同一节点，不入队。
          if (!recordEdge(edge)) break;
          continue;
        }
        if (!visited.has(next)) {
          if (visited.size >= budget.maxNodes) { truncated = true; reason = 'maxNodes'; break; }
          if (!recordEdge(edge)) break;
          visited.add(next);
          const found = retrievalValid ? nodeForReached(next, undefined) : { node: null, ordinal: undefined };
          reached.set(next, {
            depth: item.depth + 1,
            via: {
              edge: edge.type,
              from: edge.from,
              to: edge.to,
              source: edge.source === undefined ? null : edge.source,
              evidenceStrength: edge.evidenceStrength === undefined ? null : edge.evidenceStrength,
              direction: outgoing ? 'out' : 'in',
            },
            node: found.node,
          });
          queue.push({ id: next, depth: item.depth + 1, ordinal: found.ordinal });
          if (item.depth + 1 > hopsCompleted) hopsCompleted = item.depth + 1;
        } else {
          // 对端已达（ALL 种子互连、环、交叉边）：边仍是已达边，计入结果，
          // 否则 conflicts(from=ALL) 会漏掉种子之间的边。节点不重复入队。
          if (!recordEdge(edge)) break;
        }
      }
    }
    if (edgeBudgetHit) break;
    if (truncated) break;
  }
  const visitedNodes = visited.size;
  const visitedEdges = reachedEdges.length;

  // ---- 4. Filter（to 侧）----
  const matchedNodes = [];
  if (retrievalValid) {
    // 快档只遍历 reached（种子 + 已展开节点），不再全表扫节点。
    for (const [id, info] of reached) {
      const node = info.node;
      if (!node) continue;
      // 带边过滤且多跳展开时，纯种子不算命中：必须连在一条已遍历的边上。
      // 这样 conflicts（from=ALL 查 refutes 边）只返回矛盾两端，
      // 而不是把全图节点当成种子原样吐出来；无边查询（active-at/orphans）不受影响。
      if (edgeSpec && maxDepth > 0 && !incident.has(id)) continue;
      if (toTypes && toTypes.indexOf(node.type) === -1) continue;
      if (!matchesAll(node, toWhere)) continue;
      if (asOf !== null) {
        const from = node.validFrom === undefined || node.validFrom === null ? null : Number(node.validFrom);
        const to = node.validTo === undefined || node.validTo === null ? null : Number(node.validTo);
        if (from !== null && Number(asOf) < from) continue;
        if (to !== null && Number(asOf) > to) continue;
      }
      matchedNodes.push(node);
    }
  } else {
    for (const node of referenceCandidates) {
      if (!reached.has(node.id)) continue;
      // 带边过滤且多跳展开时，纯种子不算命中：必须连在一条已遍历的边上。
      // 这样 conflicts（from=ALL 查 refutes 边）只返回矛盾两端，
      // 而不是把全图节点当成种子原样吐出来；无边查询（active-at/orphans）不受影响。
      if (edgeSpec && maxDepth > 0 && !incident.has(node.id)) continue;
      if (toTypes && toTypes.indexOf(node.type) === -1) continue;
      if (!matchesAll(node, toWhere)) continue;
      if (asOf !== null) {
        const from = node.validFrom === undefined || node.validFrom === null ? null : Number(node.validFrom);
        const to = node.validTo === undefined || node.validTo === null ? null : Number(node.validTo);
        if (from !== null && Number(asOf) < from) continue;
        if (to !== null && Number(asOf) > to) continue;
      }
      matchedNodes.push(node);
    }
  }
  const matched = matchedNodes.length;

  // ---- 5. Project：确定性排序（orderBy + id 升序兜底）----
  const sorted = matchedNodes.slice().sort((a, b) => {
    if (orderField) {
      const c = compareFieldValues(orderField, a[orderField], b[orderField]) * orderDir;
      if (c !== 0) return c;
    }
    return cmpCodePoint(a.id, b.id);
  });
  const projected = sorted.map((node) => {
    const row = {};
    for (const f of ret) row[f] = node[f] === undefined ? null : node[f];
    const info = reached.get(node.id);
    row._depth = info && info.depth !== undefined ? info.depth : 0;
    row._via = info ? info.via : null;
    return row;
  });

  // ---- 6. Limit（预算内截断必须报告，不静默）----
  const limited = budget.limit === 0 ? projected : projected.slice(0, budget.limit);
  const returned = limited.length;
  const complete = !truncated && returned === matched;
  const omissions = [];
  if (truncated) {
    omissions.push({ reason: reason || 'budget', count: matched - returned > 0 ? matched - returned : null, expandable: true });
  } else if (returned < matched) {
    omissions.push({ reason: 'limit', count: matched - returned, expandable: true });
  }

  const usedFast = usedLocator || usedFilters || adjacencyUsed;
  const mode = adjacencyUsed
    ? RETRIEVAL_ADJACENCY_MODE
    : usedFast ? RETRIEVAL_MODE : 'full-scan-reference';
  const result = {
    schema: QUERY_SCHEMA,
    ok: true,
    plan: {
      mode: mode,
      index: usedFast ? 'graph-retrieval/v1' : null,
      fallback: !!retrieval && !!retrieval.fallback,
      fallbackReason: retrieval && retrieval.fallback ? retrieval.fallbackReason || null : null,
      stages: {
        scan: { scanned: scanned },
        filterFrom: { seeds: seedEntries.length },
        expand: {
          visitedNodes: visitedNodes,
          visitedEdges: visitedEdges,
          hopsCompleted: hopsCompleted,
          truncated: truncated,
          adjacencyRanges: adjacencyRanges,
          adjacencyBytes: adjacencyBytesRead,
        },
        filterTo: { matched: matched },
        project: { projected: projected.length },
        limit: { returned: returned },
      },
    },
    nodes: limited,
    edges: reachedEdges,
    complete: complete,
    truncated: truncated,
    reason: reason,
    covered: { seeds: seedEntries.length, hopsCompleted: hopsCompleted, maxDepth: maxDepth },
    omissions: omissions,
    stats: {
      candidates: scanned,
      seeds: seedEntries.length,
      visitedNodes: visitedNodes,
      visitedEdges: visitedEdges,
      matched: matched,
      returned: returned,
      scannedNodes: scanned,
      freshnessBytes: 0,
      retrievalBytes: retrievalValid && usedFast ? retrievalBytes : 0,
      loadedSegments: retrievalValid && usedFast
        ? RETRIEVAL_SEGMENT_ORDER.filter((name) => loadedSegments.has(name))
        : [],
    },
    budget: { maxNodes: budget.maxNodes, maxEdges: budget.maxEdges, maxDepth: maxDepth, limit: budget.limit },
  };

  if (wantPath) {
    const targetId = String(ir.path.to);
    let targetExists = false;
    for (let i = 0; i < graph.nodes.length; i++) {
      if (graph.nodes[i].id === targetId) { targetExists = true; break; }
    }
    if (!targetExists) throw queryError('MISSING_NODE', 'node not found: ' + targetId);
    const pathAdjacency = adjacencyBuffer ? {
      buffer: adjacencyBuffer,
      reader: retrieval.locator.readAdjacencyRange,
      startOrdinal: seedEntries.length > 0 ? seedEntries[0].ordinal : undefined,
      onRead: (resolved) => {
        adjacencyUsed = true;
        adjacencyRanges += resolved.ranges;
        adjacencyBytesRead += resolved.bytesRead;
        retrievalBytes += resolved.bytesRead;
        loadedSegments.add('adjacency.bin');
      },
    } : null;
    const pathResult = findIrPath(graph, seedIds[0], targetId, edgeTypes, direction, budget, pathAdjacency);
    result.path = pathResult.path;
    result.pathEdges = pathResult.edges;
    if (pathResult.truncated) {
      result.truncated = true;
      if (!result.reason) result.reason = 'maxNodes';
      result.complete = false;
    }
    if (adjacencyUsed) {
      result.plan.mode = RETRIEVAL_ADJACENCY_MODE;
      result.plan.index = 'graph-retrieval/v1';
      result.plan.stages.expand.adjacencyRanges = adjacencyRanges;
      result.plan.stages.expand.adjacencyBytes = adjacencyBytesRead;
      if (retrievalValid) {
        result.stats.retrievalBytes = retrievalBytes;
        result.stats.loadedSegments = RETRIEVAL_SEGMENT_ORDER.filter((name) => loadedSegments.has(name));
      }
    }
  }
  return result;
}

/** BFS 最短路径（path 查询）。与既有 findPath 同口径：有向、无权、最短。返回不当因果证据。 */
function findIrPath(graph, fromId, toId, edgeTypes, direction, budget, adjacency) {
  let startOrdinal = null;
  if (adjacency && Number.isInteger(adjacency.startOrdinal)) {
    const startNode = graph.nodes[adjacency.startOrdinal];
    if (startNode && startNode.id === fromId) startOrdinal = adjacency.startOrdinal;
  }
  if (startOrdinal === null) {
    let found = false;
    for (let i = 0; i < graph.nodes.length; i++) {
      if (graph.nodes[i].id === fromId) { found = true; break; }
    }
    if (!found) throw queryError('MISSING_NODE', 'node not found: ' + String(fromId));
  }
  if (fromId === toId) return { path: [fromId], edges: [], truncated: false };
  const prev = new Map([[fromId, null]]);
  const queue = [{ id: fromId, ordinal: startOrdinal }];
  let truncated = false;
  let qi = 0;
  while (qi < queue.length) {
    const item = queue[qi++];
    const current = item.id;
    if (adjacency && Number.isInteger(item.ordinal) && item.ordinal >= 0) {
      const resolved = adjacencyIncidentEntries(
        graph, adjacency.buffer, adjacency.reader, current, item.ordinal, direction, edgeTypes);
      if (typeof adjacency.onRead === 'function') adjacency.onRead(resolved);
      for (const entry of resolved.entries) {
        const edge = entry.edge;
        const outgoing = edge.from === current;
        const next = outgoing ? edge.to : edge.from;
        if (prev.has(next)) continue;
        prev.set(next, { from: current, edge: edge });
        if (prev.size > budget.maxNodes) { truncated = true; break; }
        if (next === toId) return reconstructIrPath(prev, fromId, toId, budget, truncated);
        queue.push({ id: next, ordinal: entry.nextOrdinal });
      }
    } else {
      for (const edge of graph.edges) {
        const outgoing = edge.from === current;
        const incoming = edge.to === current;
        if (direction === 'out' && !outgoing) continue;
        if (direction === 'in' && !incoming) continue;
        if (direction === 'both' && !outgoing && !incoming) continue;
        if (edgeTypes && !edgeTypes.has(edge.type)) continue;
        const next = outgoing ? edge.to : edge.from;
        if (prev.has(next)) continue;
        prev.set(next, { from: current, edge });
        if (prev.size > budget.maxNodes) { truncated = true; break; }
        if (next === toId) return reconstructIrPath(prev, fromId, toId, budget, truncated);
        queue.push({ id: next, ordinal: null });
      }
    }
    if (truncated) break;
  }
  return { path: null, edges: [], truncated };
}

function reconstructIrPath(prev, fromId, toId, budget, truncated) {
  const path = [toId];
  const edges = [];
  let cursor = toId;
  let guard = 0;
  while (cursor !== fromId && guard++ <= budget.maxNodes + 1) {
    const step = prev.get(cursor);
    edges.unshift({
      type: step.edge.type,
      source: step.edge.source,
      evidenceStrength: step.edge.evidenceStrength,
      provenance: step.edge.provenance,
    });
    path.unshift(step.from);
    cursor = step.from;
  }
  return { path: path, edges: edges, truncated: truncated };
}

/** 八命名查询 → IR。定义对齐 ROADMAP §7.2 表（既有口径，不现编新定义）。 */
const NAMED_QUERIES = {
  'deps-of': (args) => ({
    from: { node: args.node },
    edge: { types: ['affects', 'depends-on', 'implements'], direction: 'out' },
    expand: { maxHops: 3 },
  }),
  'evidence-for': (args) => ({
    from: { node: args.node },
    edge: { types: ['supports', 'refutes'], direction: 'in' },
    expand: { maxHops: 1 },
    return: ['id', 'type', 'label', 'status', 'evidenceStrength', 'source'],
  }),
  'claims-by-file': (args) => ({
    from: { node: 'file:' + args.path },
    edge: { types: ['affects'], direction: 'out' },
    to: { type: ['Claim'] },
    expand: { maxHops: 1 },
  }),
  'tests-for-claim': (args) => ({
    from: { node: args.node },
    edge: { types: ['verifies'], direction: 'in' },
    to: { type: ['Test'] },
    expand: { maxHops: 1 },
  }),
  'active-at': (args) => ({
    from: 'ALL',
    where: [{ field: 'type', op: '=', value: 'Claim' }, { field: 'status', op: '=', value: 'active' }],
    asOf: args.asOf,
    expand: { maxHops: 0 },
  }),
  'conflicts': () => ({
    from: 'ALL',
    edge: { types: ['refutes'], direction: 'both' },
    expand: { maxHops: 1 },
  }),
  'orphans': () => ({
    from: 'ALL',
    where: [{ field: 'evidenceStrength', op: 'isNull', value: null }],
    expand: { maxHops: 0 },
  }),
  'path': (args) => ({
    from: { node: args.from },
    path: { to: args.to },
    edge: { direction: 'out' },
    expand: { maxHops: 4 },
  }),
};

/** 命名查询在工作区可用的集合（PLAN §8.6）：其余先单口袋。 */
const WORKSPACE_NAMED_QUERIES = new Set(['deps-of', 'evidence-for', 'claims-by-file', 'conflicts', 'active-at']);

/** 编译命名查询为 IR，并可选合并调用方预算/orderBy/return 覆盖。 */
function compileNamedQuery(name, args, overrides) {
  const builder = NAMED_QUERIES[name];
  if (!builder) throw queryError('INVALID_QUERY', 'unknown named query: ' + String(name));
  const safeArgs = args || {};
  // conflicts/orphans 的 ROADMAP 定义是全图扫描，不接受 node 参数；传了直接报错，不静默忽略。
  if ((name === 'conflicts' || name === 'orphans') && (safeArgs.node !== undefined || safeArgs.from !== undefined)) {
    throw queryError('INVALID_QUERY', name + ' takes no node argument');
  }
  if (name === 'deps-of' || name === 'evidence-for' || name === 'tests-for-claim') {
    if (!safeArgs.node) throw queryError('INVALID_QUERY', name + ' requires args.node');
  }
  if (name === 'claims-by-file' && !safeArgs.path) throw queryError('INVALID_QUERY', 'claims-by-file requires args.path');
  if (name === 'active-at' && (safeArgs.asOf === undefined || safeArgs.asOf === null)) throw queryError('INVALID_QUERY', 'active-at requires args.asOf');
  if (name === 'path') {
    if (!safeArgs.from || !safeArgs.to) throw queryError('INVALID_QUERY', 'path requires args.from and args.to');
  }
  const ir = builder(safeArgs);
  const ov = overrides || {};
  if (ov.budget !== undefined) ir.budget = ov.budget;
  if (ov.orderBy !== undefined) ir.orderBy = ov.orderBy;
  if (ov.return !== undefined) ir.return = ov.return;
  if (ov.asOf !== undefined) ir.asOf = ov.asOf;
  // IR 的 from 在执行器里只认 id / ids / 'ALL'；命名查询模板写的 {node} 在这里展开。
  if (isPlainObject(ir.from) && ir.from.node !== undefined) ir.from = ir.from.node;
  return ir;
}

/** 命名查询直达：compile + run 一步到位。retrieval 为可选快档句柄(见 graph-retrieval)。 */
function runNamedQuery(graph, name, args, overrides, retrieval) {
  return runQuery(graph, compileNamedQuery(name, args, overrides), retrieval);
}

module.exports = { show, path: findPath, impact, impactReport, timeline, diffContract, lint, QUERY_SCHEMA, runQuery, compileNamedQuery, runNamedQuery, NAMED_QUERIES, WORKSPACE_NAMED_QUERIES };
