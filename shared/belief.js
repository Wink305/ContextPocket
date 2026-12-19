'use strict';

/**
 * ContextPocket — 3.10 M1 · 证据传播（`belief/v1`）
 *
 * 契约（docs/PLAN-3.10.md §3 / docs/ROADMAP.md §8.2）：
 *   - 强度格：inferred < weak < strong < verified，join = max；
 *   - bestPathStrength(claim) = 所有支持路径强度的最大値，路径强度取路径最弱边（瓶颈语义）；
 *   - independentSupportCount(claim) = 除起点 Claim 与终点 Evidence 外不共享中间节点的
 *     支持路径数（强度 ≥ weak），上限默认 3；
 *   - 反驳真值表五行；
 *   - 迭代到不动点，输出收敛证书 rounds / converged / capped / perRound；
 *   - 每条派生值带 derived:true、derivedBy:'belief/v1' 与 trace；
 *
 * 严格边界：
 *   - 只沿明确允许的 `supports`（支持）与 `refutes`（反驳）边传播；共享文件、同标签、
 *     文本相似、注记层关系一律不参与；
 *   - 不写回真实图、不修改证据原值、不参与 GO / ASK / STOP；
 *   - 边顺序打乱不影响结果（排序后再遍历）。
 *
 * 零依赖；不反向 require lib/。
 */

const BELIEF_SCHEMA = 'belief/v1';
const DERIVED_BY = 'belief/v1';

/** 强度格：下标即 rank，inferred=0 … verified=3 */
const STRENGTHS = ['inferred', 'weak', 'strong', 'verified'];
const RANK = { inferred: 0, weak: 1, strong: 2, verified: 3 };

const DEFAULT_MAX_INDEPENDENT = 3;
const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_PATHS = 5000;

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function edgeRank(edge) {
  const raw = edge && edge.evidenceStrength;
  if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(RANK, raw)) return RANK[raw];
  // 既有图约定：缺省按 strong（见 node-graph edgeStrength）
  return RANK.strong;
}

function strengthName(rank) {
  if (rank === null || rank === undefined) return null;
  return STRENGTHS[rank] || null;
}

/**
 * 反驳真值表（契约 §3.2）
 *   verified | 无           → verified
 *   verified | < verified   → verified + disputedNote
 *   任意     | ≥ 最强支持    → disputed
 *   无支持   | 有反驳        → refuted
 *   无支持   | 无反驳        → unsupported
 */
function deriveStatus(supportRank, refuteRank) {
  if (supportRank !== null && supportRank !== undefined) {
    if (refuteRank !== null && refuteRank !== undefined && refuteRank >= supportRank) {
      return { derivedStatus: 'disputed', disputedNote: 'refutation at least as strong as support' };
    }
    if (supportRank === RANK.verified) {
      return {
        derivedStatus: 'verified',
        disputedNote: refuteRank !== null && refuteRank !== undefined ? 'weaker refutation present' : null,
      };
    }
    return {
      derivedStatus: strengthName(supportRank),
      disputedNote: refuteRank !== null && refuteRank !== undefined ? 'weaker refutation present' : null,
    };
  }
  if (refuteRank !== null && refuteRank !== undefined) {
    return { derivedStatus: 'refuted', disputedNote: 'no support, refutation present' };
  }
  return { derivedStatus: 'unsupported', disputedNote: null };
}

/**
 * 计算全图信念（纯函数）。
 *
 * @param {{nodes: object[], edges: object[]}} graph
 * @param {object} [options]
 * @returns {object} belief/v1
 */
function computeBelief(graph, options = {}) {
  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const edges = ((graph && graph.edges) || []).slice().sort((a, b) =>
    compareStrings(a.from, b.from) || compareStrings(a.type, b.type) || compareStrings(a.to, b.to));
  const maxIndependent = Number.isInteger(options.maxIndependent) && options.maxIndependent > 0
    ? options.maxIndependent : DEFAULT_MAX_INDEPENDENT;
  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth > 0 ? options.maxDepth : DEFAULT_MAX_DEPTH;
  const maxPaths = Number.isInteger(options.maxPaths) && options.maxPaths > 0 ? options.maxPaths : DEFAULT_MAX_PATHS;

  const nodeIds = new Set(nodes.map((node) => node.id));
  const claims = nodes.filter((node) => node.type === 'Claim');

  // 只认 endpoints 都在图里的 supports / refutes 边
  const incomingSupport = new Map();
  const incomingRefute = new Map();
  for (const edge of edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    if (edge.type === 'supports') {
      if (!incomingSupport.has(edge.to)) incomingSupport.set(edge.to, []);
      incomingSupport.get(edge.to).push(edge);
    } else if (edge.type === 'refutes') {
      if (!incomingRefute.has(edge.to)) incomingRefute.set(edge.to, []);
      incomingRefute.get(edge.to).push(edge);
    }
  }

  // ---- 支持路径枚举（从 claim 沿 supports 入边反向走） ----
  let pathsCapped = false;
  const pathsByClaim = new Map();
  let totalPaths = 0;

  for (const claim of claims) {
    const paths = [];
    const stack = [{ node: claim.id, nodes: [claim.id], edges: [], minRank: null, visited: new Set([claim.id]) }];
    while (stack.length > 0) {
      const current = stack.pop();
      const incoming = incomingSupport.get(current.node) || [];
      let expanded = false;
      for (const edge of incoming) {
        if (current.visited.has(edge.from)) continue; // 防环
        if (current.edges.length + 1 > maxDepth) {
          pathsCapped = true;
          continue;
        }
        expanded = true;
        const rank = edgeRank(edge);
        const minRank = current.minRank === null ? rank : Math.min(current.minRank, rank);
        const nextNodes = current.nodes.concat(edge.from);
        const nextEdges = current.edges.concat(edge);
        if (totalPaths + paths.length >= maxPaths) {
          pathsCapped = true;
          // 仍记录这条路径（截断枚举，但保留候选），然后停止扩张
          paths.push({ nodes: nextNodes, edges: nextEdges, rank: minRank });
          break;
        }
        const visited = new Set(current.visited);
        visited.add(edge.from);
        stack.push({ node: edge.from, nodes: nextNodes, edges: nextEdges, minRank, visited });
      }
      if (!expanded) {
        // 叶子节点：若从 claim 出发一条边都没有，则 paths 为空（无支持）
        if (current.edges.length > 0) {
          paths.push({ nodes: current.nodes, edges: current.edges, rank: current.minRank });
        }
      }
    }
    // 去重（同节点序列 + 同边序列）
    const seen = new Set();
    const unique = [];
    for (const path of paths) {
      const key = path.nodes.join('\u0000') + '\u0001' + path.edges.map((edge) => edge.type + ':' + edge.from + '>' + edge.to).join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(path);
    }
    // 排序：强度降序 → 边数升序 → 节点序列字典序（保证独立支持贪心的确定性）
    unique.sort((a, b) =>
      (b.rank - a.rank) ||
      (a.edges.length - b.edges.length) ||
      compareStrings(a.nodes.join('\u0000'), b.nodes.join('\u0000')));
    pathsByClaim.set(claim.id, unique);
    totalPaths += unique.length;
  }

  // ---- 迭代到不动点：第 r 轮只看长度 ≤ r 条边的支持路径 ----
  const maxLength = claims.reduce((max, claim) => {
    for (const path of pathsByClaim.get(claim.id) || []) if (path.edges.length > max) max = path.edges.length;
    return max;
  }, 0);
  const hardMaxRounds = Number.isInteger(options.maxRounds) && options.maxRounds > 0 ? options.maxRounds : maxLength + 1;

  const currentRank = new Map(claims.map((claim) => [claim.id, null]));
  const perRound = [];
  let rounds = 0;
  let converged = maxLength === 0;
  let capped = false;
  if (maxLength > 0) {
    for (let round = 1; round <= hardMaxRounds; round++) {
      let changed = 0;
      for (const claim of claims) {
        const paths = pathsByClaim.get(claim.id) || [];
        let best = currentRank.get(claim.id);
        for (const path of paths) {
          if (path.edges.length > round) continue;
          if (best === null || path.rank > best) best = path.rank;
        }
        if (best !== currentRank.get(claim.id)) {
          currentRank.set(claim.id, best);
          changed += 1;
        }
      }
      perRound.push({ changed });
      rounds = round;
      if (changed === 0) { converged = true; break; }
    }
    if (!converged) {
      if (rounds >= maxLength) converged = true;
      else capped = true;
    }
  }

  // ---- 每条 claim 的输出 ----
  const results = [];
  const counts = { claims: claims.length, verified: 0, strong: 0, weak: 0, inferred: 0, disputed: 0, refuted: 0, unsupported: 0 };

  for (const claim of claims) {
    const paths = pathsByClaim.get(claim.id) || [];
    let bestStrength = currentRank.get(claim.id);
    // 若迭代因 cap 提前结束，fallback 到全路径最大值（保证不低报）
    if (bestStrength === null && paths.length > 0) {
      bestStrength = paths.reduce((max, path) => (max === null || path.rank > max ? path.rank : max), null);
    }

    let bestPath = null;
    for (const path of paths) {
      if (bestPath === null || path.rank > bestPath.rank ||
          (path.rank === bestPath.rank && (path.edges.length < bestPath.edges.length ||
            (path.edges.length === bestPath.edges.length && compareStrings(path.nodes.join('\u0000'), bestPath.nodes.join('\u0000')) < 0)))) {
        bestPath = path;
      }
    }

    // 独立支持：除起点 claim 与终点 evidence 外不共享中间节点；强度 ≥ weak
    const usedIntermediate = new Set();
    let independent = 0;
    for (const path of paths) {
      if (path.rank === null || path.rank < RANK.weak) continue;
      const intermediates = path.nodes.slice(1, -1);
      if (intermediates.some((id) => usedIntermediate.has(id))) continue;
      independent += 1;
      for (const id of intermediates) usedIntermediate.add(id);
      if (independent >= maxIndependent) break;
    }

    // 反驳：直接 refutes 入边的最强边
    let bestRefute = null;
    for (const edge of incomingRefute.get(claim.id) || []) {
      const rank = edgeRank(edge);
      if (bestRefute === null || rank > bestRefute) bestRefute = rank;
    }

    const derived = deriveStatus(bestStrength, bestRefute);
    const trace = bestPath
      ? bestPath.edges.map((edge) => ({ from: edge.from, to: edge.to, edge: edge.type, strength: strengthName(edgeRank(edge)) }))
      : [];

    const entry = {
      id: claim.id,
      label: claim.label || '',
      declaredStatus: claim.status || null,
      declaredStrength: claim.evidenceStrength || null,
      derived: true,
      derivedBy: DERIVED_BY,
      derivedStatus: derived.derivedStatus,
      bestPathStrength: strengthName(bestStrength),
      independentSupportCount: independent,
      bestRefuteStrength: strengthName(bestRefute),
      disputedNote: derived.disputedNote,
      trace,
    };
    results.push(entry);

    if (derived.derivedStatus === 'disputed') counts.disputed += 1;
    else if (derived.derivedStatus === 'refuted') counts.refuted += 1;
    else if (derived.derivedStatus === 'unsupported') counts.unsupported += 1;
    else if (Object.prototype.hasOwnProperty.call(counts, derived.derivedStatus)) counts[derived.derivedStatus] += 1;
  }

  return {
    schema: BELIEF_SCHEMA,
    derived: true,
    derivedBy: DERIVED_BY,
    readOnly: true,
    rounds,
    converged,
    capped: capped || pathsCapped,
    perRound,
    maxIndependent,
    counts,
    claims: results,
  };
}

/** 口袋入口：读当前图（或 options.graph）并计算 belief。 */
function beliefForPocket(pocketDir, options = {}) {
  const graph = options.graph || require('./graph-store-bridge').loadGraph(pocketDir).graph;
  return computeBelief(graph, options);
}

function validateBelief(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'belief must be an object'); return errors; }
  if (doc.schema !== BELIEF_SCHEMA) add('SCHEMA', 'schema must be ' + BELIEF_SCHEMA);
  if (doc.derived !== true || doc.derivedBy !== DERIVED_BY) add('DERIVED', 'derived must be true and derivedBy must be belief/v1');
  if (typeof doc.rounds !== 'number' || typeof doc.converged !== 'boolean' || typeof doc.capped !== 'boolean') {
    add('CERTIFICATE', 'rounds / converged / capped must be present');
  }
  if (!Array.isArray(doc.perRound)) add('PER_ROUND', 'perRound must be an array');
  if (!Array.isArray(doc.claims)) add('CLAIMS', 'claims must be an array');
  for (const claim of doc.claims || []) {
    if (!claim || claim.derived !== true || claim.derivedBy !== DERIVED_BY) {
      add('CLAIM_DERIVED', 'every claim result must carry derived:true / derivedBy:belief/v1');
      continue;
    }
    if (!Array.isArray(claim.trace)) add('TRACE', claim.id + ': trace must be an array');
    if (typeof claim.independentSupportCount !== 'number') add('INDEPENDENT', claim.id + ': independentSupportCount must be a number');
  }
  return errors;
}

module.exports = {
  BELIEF_SCHEMA,
  DERIVED_BY,
  STRENGTHS,
  RANK,
  DEFAULT_MAX_INDEPENDENT,
  computeBelief,
  beliefForPocket,
  deriveStatus,
  validateBelief,
};