'use strict';

/**
 * ContextPocket — 3.10.x · 有界不变量检验与最小核（`invariant-check/v1`） / `graph why-not`
 *
 * 语言（docs/PLAN-3.10.md §6.3、docs/ROADMAP.md §8.5）：
 *   - 仅 forall / exists / not / and / or / implies + 原子谓词；
 *   - 不支持递归、聚合、跨不变量引用；
 *   - 有界模型检验：maxDepth = 3（量词嵌套深度），maxNodes = 5000（节点域上限）；
 *   - 预算耗尽如实输出 partial 与 covered（检查了几条 / 总条数）；
 *   - 最小核：删除式最小化，得到确定性的「一个」核心子图，不保证唯一。
 *
 * 原子谓词：
 *   { kind:'atom', var:'x', test:'property', name:'status', oneOf:['retracted'] }
 *   { kind:'atom', var:'x', test:'truthy', name:'source' }
 *   { kind:'atom', var:'x', test:'derivedStatus', oneOf:['verified'] }
 *   { kind:'atom', var:'x', test:'hasEdge', direction:'in'|'out', edgeType:'refutes', endpoint:{ status:['active'] } }
 * 量词：{ kind:'forall'|'exists', var:'x', where:{ type:'Claim', status:[...] }, formula:{...} }
 * 逻辑：{ kind:'not', formula } / { kind:'and', formulas:[] } / { kind:'or', formulas:[] } / { kind:'implies', if, then }
 *
 * 零依赖；不反向 require lib/。
 */

const INVARIANT_CHECK_SCHEMA = 'invariant-check/v1';
const WHY_NOT_SCHEMA = 'why-not/v1';
const MAX_DEPTH = 3;
const MAX_NODES = 5000;
const LOGIC_KINDS = ['not', 'and', 'or', 'implies'];
const QUANTIFIER_KINDS = ['forall', 'exists'];

function invariantError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function edgeKey(edge) {
  return String(edge.from) + '|' + String(edge.type) + '|' + String(edge.to);
}

function asList(value) {
  if (value === undefined || value === null) return null;
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function matchWhere(node, where) {
  if (!where) return true;
  if (where.type) {
    const types = asList(where.type);
    if (types.indexOf(String(node.type)) === -1) return false;
  }
  if (where.status) {
    const statuses = asList(where.status);
    if (statuses.indexOf(String(node.status)) === -1) return false;
  }
  return true;
}

// ============================================================
// 语言校验
// ============================================================

function validateInvariant(formula, options = {}) {
  const errors = [];
  const maxDepth = options.maxDepth || MAX_DEPTH;
  const add = (code, message) => errors.push({ code, message });

  const walk = (node, depth) => {
    if (!isPlainObject(node)) { add('FORMULA', 'formula node must be an object'); return; }
    const kind = node.kind;
    if (QUANTIFIER_KINDS.indexOf(kind) !== -1) {
      if (depth + 1 > maxDepth) { add('UNSUPPORTED_DEPTH', 'quantifier nesting exceeds maxDepth=' + maxDepth); return; }
      if (typeof node.var !== 'string' || !node.var) add('FORMULA', kind + ' needs a var name');
      if (!node.formula) add('FORMULA', kind + ' needs a formula');
      else walk(node.formula, depth + 1);
      return;
    }
    if (kind === 'not') { walk(node.formula, depth); return; }
    if (kind === 'and' || kind === 'or') {
      if (!Array.isArray(node.formulas) || node.formulas.length === 0) { add('FORMULA', kind + ' needs a non-empty formulas array'); return; }
      for (const item of node.formulas) walk(item, depth);
      return;
    }
    if (kind === 'implies') {
      if (!node.if || !node.then) { add('FORMULA', 'implies needs if and then'); return; }
      walk(node.if, depth); walk(node.then, depth);
      return;
    }
    if (kind === 'atom') {
      const tests = ['property', 'truthy', 'derivedStatus', 'hasEdge'];
      if (tests.indexOf(node.test) === -1) { add('UNSUPPORTED_FORMULA', 'unsupported atom test: ' + node.test); return; }
      if (typeof node.var !== 'string' || !node.var) add('FORMULA', 'atom needs a var');
      if (node.test === 'property' || node.test === 'truthy') {
        if (typeof node.name !== 'string' || !node.name) add('FORMULA', node.test + ' atom needs name');
      }
      if (node.test === 'derivedStatus' && !asList(node.oneOf)) add('FORMULA', 'derivedStatus atom needs oneOf');
      if (node.test === 'hasEdge' && (node.direction !== 'in' && node.direction !== 'out')) add('FORMULA', 'hasEdge direction must be in/out');
      return;
    }
    // 递归 / 聚合 / 跨不变量引用：明确拒绝
    add('UNSUPPORTED_FORMULA', 'unsupported formula kind: ' + String(kind));
  };
  walk(formula, 0);
  return errors;
}

// ============================================================
// 求值与求值上下文
// ============================================================

function buildContext(graph, options = {}) {
  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const edges = ((graph && graph.edges) || []).slice().sort((a, b) => compareStrings(edgeKey(a), edgeKey(b)));
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const outEdges = new Map();
  const inEdges = new Map();
  for (const edge of edges) {
    if (!outEdges.has(edge.from)) outEdges.set(edge.from, []);
    outEdges.get(edge.from).push(edge);
    if (!inEdges.has(edge.to)) inEdges.set(edge.to, []);
    inEdges.get(edge.to).push(edge);
  }
  let belief = options.belief || null;
  if (!belief) {
    try {
      belief = require('./belief').computeBelief({ nodes, edges });
    } catch (e) {
      belief = null;
    }
  }
  const beliefById = new Map();
  for (const claim of (belief && belief.claims) || []) beliefById.set(claim.id, claim);
  return { nodes, edges, nodeMap, outEdges, inEdges, belief, beliefById, maxDepth: options.maxDepth || MAX_DEPTH };
}

function usedEmpty() {
  return { nodes: new Set(), edges: new Set() };
}

function usedUnion(...parts) {
  const out = usedEmpty();
  for (const part of parts) {
    if (!part) continue;
    for (const id of part.nodes || []) out.nodes.add(id);
    for (const key of part.edges || []) out.edges.add(key);
  }
  return out;
}

function evalAtom(node, env, ctx) {
  const id = env[node.var];
  const subject = ctx.nodeMap.get(id);
  if (!subject) return { holds: false, used: usedEmpty() };
  if (node.test === 'property') {
    const values = asList(node.oneOf !== undefined ? node.oneOf : node.equals);
    const holds = values ? values.indexOf(String(subject[node.name])) !== -1 : false;
    return { holds, used: { nodes: new Set([id]), edges: new Set() } };
  }
  if (node.test === 'truthy') {
    const value = subject[node.name];
    const holds = value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0);
    return { holds, used: { nodes: new Set([id]), edges: new Set() } };
  }
  if (node.test === 'derivedStatus') {
    const claim = ctx.beliefById.get(id);
    if (!claim) return { holds: false, used: { nodes: new Set([id]), edges: new Set() } };
    const wanted = asList(node.oneOf);
    const holds = wanted.indexOf(String(claim.derivedStatus)) !== -1;
    const used = { nodes: new Set([id]), edges: new Set() };
    for (const step of claim.trace || []) {
      used.nodes.add(step.from);
      used.nodes.add(step.to);
      used.edges.add(String(step.from) + '|' + String(step.edge) + '|' + String(step.to));
    }
    return { holds, used };
  }
  if (node.test === 'hasEdge') {
    const list = (node.direction === 'in' ? ctx.inEdges.get(id) : ctx.outEdges.get(id)) || [];
    for (const edge of list) {
      if (node.edgeType && edge.type !== node.edgeType) continue;
      const otherId = node.direction === 'in' ? edge.from : edge.to;
      const other = ctx.nodeMap.get(otherId);
      if (!other) continue;
      if (node.endpoint && !matchWhere(other, node.endpoint)) continue;
      return { holds: true, used: { nodes: new Set([id, otherId]), edges: new Set([edgeKey(edge)]) } };
    }
    return { holds: false, used: { nodes: new Set([id]), edges: new Set() } };
  }
  throw invariantError('UNSUPPORTED_FORMULA', 'unsupported atom test: ' + node.test);
}

function evalFormula(node, env, ctx, depth = 0) {
  const kind = node.kind;
  if (QUANTIFIER_KINDS.indexOf(kind) !== -1) {
    if (depth + 1 > ctx.maxDepth) throw invariantError('UNSUPPORTED_DEPTH', 'quantifier nesting exceeds maxDepth=' + ctx.maxDepth);
    const domain = ctx.nodes.filter((candidate) => matchWhere(candidate, node.where));
    if (kind === 'exists') {
      for (const candidate of domain) {
        const result = evalFormula(node.formula, Object.assign({}, env, { [node.var]: candidate.id }), ctx, depth + 1);
        if (result.holds) return { holds: true, used: usedUnion({ nodes: new Set([candidate.id]), edges: new Set() }, result.used) };
      }
      return { holds: false, used: usedEmpty() };
    }
    // forall
    for (const candidate of domain) {
      const result = evalFormula(node.formula, Object.assign({}, env, { [node.var]: candidate.id }), ctx, depth + 1);
      if (!result.holds) {
        return {
          holds: false,
          used: usedUnion({ nodes: new Set([candidate.id]), edges: new Set() }, result.used),
          counterexample: { [node.var]: candidate.id },
        };
      }
    }
    return { holds: true, used: usedEmpty() };
  }
  if (kind === 'not') {
    const result = evalFormula(node.formula, env, ctx, depth);
    return { holds: !result.holds, used: result.used, counterexample: result.holds ? undefined : result.counterexample };
  }
  if (kind === 'and') {
    let used = usedEmpty();
    for (const item of node.formulas) {
      const result = evalFormula(item, env, ctx, depth);
      used = usedUnion(used, result.used);
      if (!result.holds) return { holds: false, used, counterexample: result.counterexample };
    }
    return { holds: true, used };
  }
  if (kind === 'or') {
    let used = usedEmpty();
    for (const item of node.formulas) {
      const result = evalFormula(item, env, ctx, depth);
      used = usedUnion(used, result.used);
      if (result.holds) return { holds: true, used };
    }
    return { holds: false, used };
  }
  if (kind === 'implies') {
    const left = evalFormula(node.if, env, ctx, depth);
    if (!left.holds) return { holds: true, used: left.used };
    const right = evalFormula(node.then, env, ctx, depth);
    return { holds: right.holds, used: usedUnion(left.used, right.used), counterexample: right.counterexample };
  }
  if (kind === 'atom') return evalAtom(node, env, ctx);
  throw invariantError('UNSUPPORTED_FORMULA', 'unsupported formula kind: ' + String(kind));
}

/** 在给定图上求值单条不变量（不抛业务错误，返回 structured）。 */
function evaluateInvariant(formula, graph, options = {}) {
  const errors = validateInvariant(formula, options);
  if (errors.length > 0) {
    return { holds: null, errors, error: errors[0].code };
  }
  const ctx = buildContext(graph, options);
  const result = evalFormula(formula, {}, ctx, 0);
  return {
    holds: result.holds,
    counterexample: result.counterexample || null,
    used: { nodes: Array.from(result.used.nodes).sort(compareStrings), edges: Array.from(result.used.edges).sort(compareStrings) },
  };
}

// ============================================================
// graph check --core
// ============================================================

function restrictGraph(graph, keepNodeIds, keepEdgeKeys) {
  const nodes = ((graph && graph.nodes) || []).filter((node) => keepNodeIds.has(node.id));
  const kept = new Set(nodes.map((node) => node.id));
  const edges = ((graph && graph.edges) || []).filter((edge) => kept.has(edge.from) && kept.has(edge.to) && keepEdgeKeys.has(edgeKey(edge)));
  return { nodes, edges };
}

/**
 * 删除式最小化：从整图开始，按确定顺序尝试删除每个事实（节点/边）；
 * 删完仍违反同一条不变量就永久删除，否则恢复。返回一个确定性的极小违反子图。
 */
function minimalCore(graph, formula, options = {}) {
  const full = evaluateInvariant(formula, graph, options);
  if (full.holds === true) return { satisfied: true, core: null, attempts: 0 };
  if (full.holds === null) return { satisfied: null, error: full.error, errors: full.errors, core: null, attempts: 0 };

  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const edges = ((graph && graph.edges) || []).slice().sort((a, b) => compareStrings(edgeKey(a), edgeKey(b)));
  const keepNodes = new Set(nodes.map((node) => node.id));
  const keepEdges = new Set(edges.map((edge) => edgeKey(edge)));
  let attempts = 0;

  const stillViolated = () => {
    attempts += 1;
    const sub = restrictGraph(graph, keepNodes, keepEdges);
    const result = evaluateInvariant(formula, sub, options);
    return result.holds === false;
  };
  if (!stillViolated()) return { satisfied: false, core: null, inconsistent: true, attempts };

  // 边先删，再删节点（节点删除会连带删边，顺序固定保证确定性）
  for (const edge of edges) {
    const key = edgeKey(edge);
    keepEdges.delete(key);
    if (!stillViolated()) keepEdges.add(key);
  }
  for (const node of nodes) {
    keepNodes.delete(node.id);
    const dropped = [];
    for (const edge of edges) {
      const key = edgeKey(edge);
      if (keepEdges.has(key) && (edge.from === node.id || edge.to === node.id)) { keepEdges.delete(key); dropped.push(key); }
    }
    if (!stillViolated()) { keepNodes.add(node.id); for (const key of dropped) keepEdges.add(key); }
  }
  const coreGraph = restrictGraph(graph, keepNodes, keepEdges);
  const witness = evaluateInvariant(formula, coreGraph, options);
  return {
    satisfied: false,
    core: {
      nodes: Array.from(keepNodes).sort(compareStrings),
      edges: Array.from(keepEdges).sort(compareStrings),
    },
    witness: witness.counterexample || null,
    attempts,
  };
}

/**
 * 校验一组不变量；预算耗尽输出 partial 与 covered；违例附带最小核。
 *
 * @param {{nodes: object[], edges: object[]}} graph
 * @param {Array<{id:string, formula:object}>} invariants
 * @param {object} [options] { maxDepth?:3, maxNodes?:5000, withCore?:boolean, maxCores?:number }
 */
function checkInvariants(graph, invariants, options = {}) {
  const maxDepth = options.maxDepth || MAX_DEPTH;
  const maxNodes = options.maxNodes || MAX_NODES;
  const list = (invariants || []).slice();
  const totalNodes = ((graph && graph.nodes) || []).length;
  const truncated = totalNodes > maxNodes;
  // 有界：域按 id 排序后截断到 maxNodes，边只保留两端都在域内的
  let domainGraph = graph;
  if (truncated) {
    const keptNodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id)).slice(0, maxNodes);
    const kept = new Set(keptNodes.map((node) => node.id));
    domainGraph = { nodes: keptNodes, edges: ((graph && graph.edges) || []).filter((edge) => kept.has(edge.from) && kept.has(edge.to)) };
  }

  const results = [];
  let partial = truncated;
  for (let index = 0; index < list.length; index++) {
    const invariant = list[index];
    const id = invariant && invariant.id ? String(invariant.id) : 'I' + (index + 1);
    if (truncated && index >= maxNodes) { partial = true; break; }
    const evaluated = evaluateInvariant(invariant && invariant.formula, domainGraph, { maxDepth });
    if (evaluated.error) {
      partial = true;
      results.push({ id, holds: null, error: evaluated.error, errors: evaluated.errors || null });
      continue;
    }
    const entry = { id, holds: evaluated.holds, counterexample: evaluated.counterexample || null };
    if (evaluated.holds === false && options.withCore !== false) {
      const maxCores = options.maxCores === undefined ? 4 : options.maxCores;
      const already = results.filter((item) => item.core).length;
      if (already < maxCores) {
        const core = minimalCore(domainGraph, invariant.formula, { maxDepth });
        entry.core = core.core;
        entry.coreAttempts = core.attempts;
      } else {
        entry.core = null;
        entry.coreSkipped = 'maxCores';
      }
    }
    results.push(entry);
  }
  const violated = results.filter((item) => item.holds === false).map((item) => item.id);
  return {
    schema: INVARIANT_CHECK_SCHEMA,
    maxDepth,
    maxNodes,
    domainSize: ((domainGraph && domainGraph.nodes) || []).length,
    totalNodes,
    partial,
    covered: { invariantsChecked: results.length, invariantsTotal: list.length },
    satisfied: violated.length === 0 && !results.some((item) => item.holds === null),
    violated,
    results,
    readOnly: true,
  };
}

// ============================================================
// graph why-not <claim> <targetVerdict>
// ============================================================

function findClaimNode(graph, selector) {
  const nodes = (graph && graph.nodes) || [];
  const exact = nodes.find((node) => node.id === selector);
  if (exact) return exact;
  const claims = nodes.filter((node) => node.type === 'Claim');
  const byLabel = claims.find((node) => String(node.label || '').trim() === String(selector).trim());
  if (byLabel) return byLabel;
  const byLegacy = claims.find((node) => node.legacyId === selector);
  return byLegacy || null;
}

function derivedStatusOf(graph, claimId) {
  const belief = require('./belief').computeBelief(graph);
  const entry = (belief.claims || []).find((claim) => claim.id === claimId);
  return { belief, entry };
}

/**
 * 「删除哪个最小证据集会让这个 Claim 的判定不再是 targetVerdict」。
 *   - 当前判定 !== targetVerdict：不翻转，返回 blockedBy（反驳边 / 路径）说明为什么不是。
 *   - 当前判定 === targetVerdict：删除式贪心求一个确定性的最小移除集（先边后节点，
 *     移除 Claim 自身节点除外），并验证移除后判定真的翻转。
 */
function whyNot(graph, selector, targetVerdict, options = {}) {
  const claimNode = findClaimNode(graph, selector);
  if (!claimNode || claimNode.type !== 'Claim') {
    throw invariantError('CLAIM_NOT_FOUND', 'no Claim node matches: ' + selector);
  }
  const full = derivedStatusOf(graph, claimNode.id);
  const currentVerdict = full.entry ? full.entry.derivedStatus : null;
  const base = {
    schema: WHY_NOT_SCHEMA,
    claim: { id: claimNode.id, label: claimNode.label || '' },
    targetVerdict: String(targetVerdict),
    currentVerdict,
    readOnly: true,
  };
  if (currentVerdict !== String(targetVerdict)) {
    return Object.assign(base, {
      flipped: false,
      reason: 'claim does not currently have the target verdict; nothing to remove',
      minimalRemoval: { nodes: [], edges: [] },
      afterVerdict: currentVerdict,
      blockedBy: {
        bestRefuteStrength: full.entry ? full.entry.bestRefuteStrength : null,
        independentSupportCount: full.entry ? full.entry.independentSupportCount : 0,
        trace: full.entry ? full.entry.trace : [],
      },
    });
  }

  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const edges = ((graph && graph.edges) || []).slice().sort((a, b) => compareStrings(edgeKey(a), edgeKey(b)));
  // 删除式最小化（标准做法）：从「移除全部候选证据」开始，逐个尝试放回；
  // 放回后判定不再是 targetVerdict 就保留放回，否则必须继续移除。
  // 目标 Claim 自身节点永远不可移除。候选 = 所有边 + 除目标外的所有节点。
  const removedEdges = new Set(edges.map((edge) => edgeKey(edge)));
  const removedNodes = new Set(nodes.filter((node) => node.id !== claimNode.id).map((node) => node.id));
  let attempts = 0;

  const currentAfterRemoval = () => {
    attempts += 1;
    const sub = {
      nodes: nodes.filter((node) => !removedNodes.has(node.id)),
      edges: edges.filter((edge) => !removedEdges.has(edgeKey(edge)) && !removedNodes.has(edge.from) && !removedNodes.has(edge.to)),
    };
    const result = derivedStatusOf(sub, claimNode.id);
    return result.entry ? result.entry.derivedStatus : null;
  };
  if (currentAfterRemoval() === String(targetVerdict)) {
    return Object.assign(base, {
      flipped: false,
      reason: 'internal: even removing every piece of evidence does not change the verdict',
      minimalRemoval: { nodes: [], edges: [] },
      afterVerdict: currentAfterRemoval(),
    });
  }
  // 先放回节点，再放回边：只要切边就足以翻转判定，最小移除集就只包含边（更贴近「证据集」语义）
  for (const node of nodes) {
    if (node.id === claimNode.id) continue;
    removedNodes.delete(node.id);
    if (currentAfterRemoval() === String(targetVerdict)) removedNodes.add(node.id);
  }
  for (const edge of edges) {
    const key = edgeKey(edge);
    removedEdges.delete(key);
    if (currentAfterRemoval() === String(targetVerdict)) removedEdges.add(key);
  }
  const afterVerdict = currentAfterRemoval();
  return Object.assign(base, {
    flipped: afterVerdict !== String(targetVerdict),
    minimalRemoval: {
      nodes: Array.from(removedNodes).sort(compareStrings),
      edges: Array.from(removedEdges).sort(compareStrings),
    },
    afterVerdict,
    attempts,
    note: 'deletion-based minimal set: no proper subset is guaranteed to flip the verdict; another minimal set may exist',
  });
}

// ============================================================
// 默认不变量（与 docs/INVARIANTS.md 一一对应）
// ============================================================

const DEFAULT_INVARIANTS = [
  {
    id: 'INV-1',
    title: '冲突节点不得处于 verified',
    description: '任何 Claim 的派生状态为 verified 时，不得存在来自 active 节点的 refutes 入边（反驳强度不低于支持时，bestPathStrength 无法独占 verified）。',
    formula: {
      kind: 'forall', var: 'x', where: { type: 'Claim' },
      formula: {
        kind: 'implies',
        if: { kind: 'atom', var: 'x', test: 'derivedStatus', oneOf: ['verified'] },
        then: { kind: 'not', formula: { kind: 'atom', var: 'x', test: 'hasEdge', direction: 'in', edgeType: 'refutes', endpoint: { status: ['active'] } } },
      },
    },
  },
  {
    id: 'INV-2',
    title: '被撤回的 Claim 不得再被支持判定',
    description: 'status=retracted 的 Claim 派生状态只能是 unsupported 或 refuted，不得为 verified/strong/weak/inferred。',
    formula: {
      kind: 'forall', var: 'x', where: { type: 'Claim', status: ['retracted'] },
      formula: { kind: 'atom', var: 'x', test: 'derivedStatus', oneOf: ['unsupported', 'refuted'] },
    },
  },
  {
    id: 'INV-3',
    title: 'Evidence 必须有来源',
    description: '每个 Evidence 节点的 source 字段非空，否则无法追溯证据出处。',
    formula: {
      kind: 'forall', var: 'x', where: { type: 'Evidence' },
      formula: { kind: 'atom', var: 'x', test: 'truthy', name: 'source' },
    },
  },
  {
    id: 'INV-4',
    title: '派生状态不改写原字段',
    description: 'belief/v1 只读：任何 Claim 节点的 status 不得为派生词 verified/refuted/disputed（它们只出现在派生视图）。',
    formula: {
      kind: 'forall', var: 'x', where: { type: 'Claim' },
      formula: { kind: 'not', formula: { kind: 'atom', var: 'x', test: 'property', name: 'status', oneOf: ['verified', 'refuted', 'disputed'] } },
    },
  },
];

module.exports = {
  INVARIANT_CHECK_SCHEMA,
  WHY_NOT_SCHEMA,
  MAX_DEPTH,
  MAX_NODES,
  DEFAULT_INVARIANTS,
  edgeKey,
  validateInvariant,
  evaluateInvariant,
  minimalCore,
  checkInvariants,
  whyNot,
};