'use strict';

/**
 * ContextPocket 4.0 M5 — Proof Selection（proof-selection/v1）
 *
 * 最小充分子图选择：roots → 最强支持/反驳 + 约束/决策 + 出边闭包（≤ maxHops）→
 * 按 id 确定性删除式最小化（verdict 不变才删）→ 超预算只裁非 pinned 非 root 叶。
 *
 * 纯函数：不读盘、不写盘、不用时钟。零新增依赖。
 * 契约：docs/contracts/proof-selection.v1.md
 */

const { computeBelief } = require('./belief');
const {
  canonicalBytes,
  sha256Buffer,
  toDigest,
  compareNodeId,
  compareByCodePoint,
  resolveNodeId,
} = require('./graph-primitives');

const SELECTION_SCHEMA = 'proof-selection/v1';
const SELECTION_POLICY = 'minimal-sufficient-subgraph/v1';
const DEFAULT_MAX_HOPS = 2;
const DEFAULT_MAX_NODES = 200;
const DEFAULT_MAX_EDGES = 400;
const RANK = { unknown: -1, inferred: 0, weak: 1, strong: 2, verified: 3 };
const PINNED_TYPES = new Set(['Constraint', 'Decision', 'Rule', 'Contract']);
const LINK_TYPES = new Set(['implements', 'assumed-in', 'declared', 'depends-on', 'supports', 'refutes']);

function nonNegInt(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function edgeKey(edge) {
  return [edge.from, edge.to, edge.type].join('\u0000');
}

function sortEdgeKeys(a, b) {
  return compareByCodePoint(a.from, b.from) || compareByCodePoint(a.to, b.to) || compareByCodePoint(a.type, b.type);
}

function toLightEdges(edges) {
  const seen = new Set();
  const out = [];
  for (const edge of edges) {
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: edge.from, to: edge.to, type: edge.type });
  }
  return out.sort(sortEdgeKeys);
}

function inducedEdges(allEdges, nodeSet) {
  return allEdges.filter((edge) => nodeSet.has(edge.from) && nodeSet.has(edge.to));
}

function isPinnedNode(node, pinnedIds) {
  if (!node) return false;
  return PINNED_TYPES.has(node.type) || (node.provenance && node.provenance.pinned === true) || pinnedIds.has(node.id);
}

/** 默认 verdict：roots 全部在场 + 每个 root 的 belief 派生状态与最强支持强度。 */
function defaultVerdict(nodes, edges, roots) {
  const keptIds = new Set(nodes.map((node) => node.id));
  if (!roots.every((id) => keptIds.has(id))) return null;
  const belief = computeBelief({ nodes, edges }, { maxDepth: 32, maxPaths: 500 });
  const byId = new Map(belief.claims.map((entry) => [entry.id, entry]));
  return roots.map((id) => {
    const entry = byId.get(id);
    return entry ? [id, entry.derivedStatus, entry.bestPathStrength || 'none', entry.independentSupportCount] : [id, 'non-claim'];
  });
}

function supportNeighborsOf(inByTo, outByFrom, byId, id) {
  const neighbors = new Set();
  for (const edge of inByTo.get(id) || []) {
    if (LINK_TYPES.has(edge.type)) neighbors.add(edge.from);
  }
  for (const edge of outByFrom.get(id) || []) neighbors.add(edge.to);
  return Array.from(neighbors).sort(compareNodeId).filter((nid) => byId.has(nid));
}

/**
 * 选择最小充分子图。
 *
 * @param {{nodes: object[], edges: object[]}} graph 源图
 * @param {object} [options] `{roots, claim, maxHops, budget:{maxNodes,maxEdges}, pinnedIds, queryDigest, minimize, verdict}`
 * @returns {{ok: boolean, code?: string, reason?: string, record?: object, nodeIds?: string[], edgeKeys?: string[]}}
 */
function selectSubgraph(graph, options = {}) {
  const sourceNodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
  const sourceEdges = Array.isArray(graph && graph.edges) ? graph.edges : [];
  const byId = new Map();
  for (const node of sourceNodes) if (node && typeof node.id === 'string' && !byId.has(node.id)) byId.set(node.id, node);

  const rawRoots = options.roots || options.root || options.claim;
  const rootRefs = (Array.isArray(rawRoots) ? rawRoots : [rawRoots]).filter((r) => typeof r === 'string' && r.trim() !== '');
  if (rootRefs.length === 0) return { ok: false, code: 'ROOTS_REQUIRED', reason: 'at least one root claim/node id is required' };
  const rootIds = [];
  for (const ref of rootRefs) {
    const resolved = byId.has(ref) ? ref : resolveNodeId(graph, ref);
    if (!resolved || !byId.has(resolved)) return { ok: false, code: 'ROOT_NOT_FOUND', reason: 'root not found in graph: ' + ref };
    if (!rootIds.includes(resolved)) rootIds.push(resolved);
  }
  rootIds.sort(compareNodeId);

  const maxHops = nonNegInt(options.maxHops, DEFAULT_MAX_HOPS);
  const maxNodes = nonNegInt(options.budget && options.budget.maxNodes, DEFAULT_MAX_NODES);
  const maxEdges = nonNegInt(options.budget && options.budget.maxEdges, DEFAULT_MAX_EDGES);
  const pinnedIdSet = new Set(Array.isArray(options.pinnedIds) ? options.pinnedIds : []);

  const inByTo = new Map();
  const outByFrom = new Map();
  for (const edge of sourceEdges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    if (!inByTo.has(edge.to)) inByTo.set(edge.to, []);
    inByTo.get(edge.to).push(edge);
    if (!outByFrom.has(edge.from)) outByFrom.set(edge.from, []);
    outByFrom.get(edge.from).push(edge);
  }

  // 有界 BFS 闭包：supports/refutes 反向支撑 + 出边 + 约束/决策链接；邻接序确定，与输入顺序无关。
  const depth = new Map(rootIds.map((id) => [id, 0]));
  let frontier = rootIds.slice();
  for (let hop = 1; hop <= maxHops && frontier.length > 0; hop++) {
    const next = [];
    for (const current of frontier.slice().sort(compareNodeId)) {
      for (const neighbor of supportNeighborsOf(inByTo, outByFrom, byId, current)) {
        if (depth.has(neighbor)) continue;
        depth.set(neighbor, hop);
        next.push(neighbor);
      }
    }
    frontier = next;
  }

  // 全出边闭包步：闭包内节点的直接出边若指向新节点且仍在 maxHops 内则已在 BFS 覆盖；这里补齐闭包内两端边。
  const closureIds = Array.from(depth.keys()).sort(compareNodeId);
  const closureSet = new Set(closureIds);
  const closureFullEdges = inducedEdges(sourceEdges, closureSet);
  const closureLight = toLightEdges(closureFullEdges);
  const closureNodes = closureIds.map((id) => byId.get(id));

  const verdictFn = typeof options.verdict === 'function'
    ? (nodeArr, edgeArr) => {
      const value = options.verdict(nodeArr, edgeArr);
      return typeof value === 'string' ? value : canonicalBytes(value).toString('utf8');
    }
    : (nodeArr, edgeArr) => {
      const value = defaultVerdict(nodeArr, edgeArr, rootIds);
      return value === null ? null : JSON.stringify(value);
    };

  const baselineVerdict = verdictFn(closureNodes, closureFullEdges);
  if (baselineVerdict === null) return { ok: false, code: 'VERDICT_UNDEFINED', reason: 'baseline verdict is undefined on closure' };

  const keep = new Set(closureIds);
  const pinnedSet = new Set(closureIds.filter((id) => rootIds.includes(id) || isPinnedNode(byId.get(id), pinnedIdSet)));
  const removed = [];
  if (options.minimize !== false) {
    for (const id of closureIds) {
      if (pinnedSet.has(id)) continue;
      keep.delete(id);
      const keptNodes = closureIds.filter((nid) => keep.has(nid)).map((nid) => byId.get(nid));
      const keptEdges = inducedEdges(sourceEdges, keep);
      if (verdictFn(keptNodes, keptEdges) === baselineVerdict) removed.push(id);
      else keep.add(id);
    }
  }

  const trimOrder = Array.from(keep).filter((id) => !pinnedSet.has(id)).sort((a, b) => {
    const ra = RANK[byId.get(a).evidenceStrength] === undefined ? 3 : RANK[byId.get(a).evidenceStrength];
    const rb = RANK[byId.get(b).evidenceStrength] === undefined ? 3 : RANK[byId.get(b).evidenceStrength];
    return ra - rb || compareNodeId(a, b);
  });
  const trimmed = [];
  for (const id of trimOrder) {
    if (keep.size <= maxNodes && inducedEdges(sourceEdges, keep).length <= maxEdges) break;
    keep.delete(id);
    trimmed.push({ nodeId: id, reason: 'budget' });
  }
  const finalEdgesAll = inducedEdges(sourceEdges, keep);
  if (keep.size > maxNodes || toLightEdges(finalEdgesAll).length > maxEdges) {
    return { ok: false, code: 'PINNED_OVER_BUDGET', reason: 'pinned/root nodes exceed selection budget' };
  }

  const resultIds = Array.from(keep).sort(compareNodeId);
  const resultLight = toLightEdges(inducedEdges(sourceEdges, keep));
  const queryDigest = options.queryDigest || toDigest(sha256Buffer(canonicalBytes({ roots: rootIds, maxHops, budget: { maxNodes, maxEdges } })));

  const record = {
    schema: SELECTION_SCHEMA,
    policy: SELECTION_POLICY,
    roots: rootIds.slice(),
    queryDigest,
    maxHops,
    closure: { nodes: closureIds, edges: closureLight },
    minimized: { removed: removed.slice().sort(compareNodeId), verdictUnchanged: true },
    trimmed: trimmed.sort((a, b) => compareNodeId(a.nodeId, b.nodeId)),
    result: { nodes: resultIds.slice(), edges: resultLight },
    budget: { maxNodes, maxEdges, usedNodes: resultIds.length, usedEdges: resultLight.length },
    deterministic: true,
  };
  const seenKeys = new Set();
  const fullEdges = [];
  for (const edge of sourceEdges) {
    if (!keep.has(edge.from) || !keep.has(edge.to)) continue;
    const k = edgeKey(edge);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    fullEdges.push(edge);
  }
  fullEdges.sort((a, b) => compareByCodePoint(a.from, b.from) || compareByCodePoint(a.to, b.to) || compareByCodePoint(a.type, b.type));
  return {
    ok: true,
    record,
    nodeIds: resultIds,
    edges: fullEdges,
    pinnedIds: Array.from(pinnedSet).sort(compareNodeId),
  };
}

module.exports = {
  SELECTION_SCHEMA,
  SELECTION_POLICY,
  selectSubgraph,
};
