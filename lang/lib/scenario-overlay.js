'use strict';

/**
 * ContextPocket — 3.10 M2 · Scenario Overlay（`scenario-overlay/v1`）
 *
 * `Overlay = 基线图 + 有序变异集`，纯函数、不可变、hypothetical：
 *   - 六个变异算子：addNode / removeNode / addEdge / removeEdge / setField / retractClaim；
 *   - setField 只允许 status / evidenceStrength / validTo / scope，其余字段稳定报
 *     FIELD_NOT_ALLOWED；
 *   - apply(base, overlay) 不修改 base、幂等；
 *   - compose(a, b) 顺序合并，同目标冲突后者胜并记入 conflicts；
 *   - diff(a, b) 生成使 apply(a, diff) == b 的变异集（白名单外的差异拒绝表达）；
 *   - Hypothesis / Impact 节点永远保持 status=hypothetical；
 *   - 不复制 Pocket、不写盘、不创建临时目录。
 *
 * 零依赖；不反向 require lib/。
 */

const crypto = require('crypto');

const OVERLAY_SCHEMA = 'scenario-overlay/v1';

const OPERATORS = ['addNode', 'removeNode', 'addEdge', 'removeEdge', 'setField', 'retractClaim'];
const SETTABLE_FIELDS = ['status', 'evidenceStrength', 'validTo', 'scope'];
const STRENGTHS = ['inferred', 'weak', 'strong', 'verified'];
const HYPOTHETICAL_TYPES = ['Hypothesis', 'Impact'];

function overlayError(code, message, detail) {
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

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function edgeKey(edge) {
  return [edge.from, edge.type, edge.to].join('\u0000');
}

function hashText(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16);
}

function normalizeOverlayDocument(doc) {
  if (Array.isArray(doc)) return doc.map(normalizeOverlayDocument);
  if (!isPlainObject(doc)) return doc;
  const overlay = Object.assign({ schema: OVERLAY_SCHEMA, hypothetical: true }, doc);
  if (!Array.isArray(overlay.mutations)) overlay.mutations = [];
  return overlay;
}

function validateOverlay(overlay) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(overlay)) {
    add('NOT_OBJECT', 'overlay must be an object');
    return errors;
  }
  if (overlay.schema !== OVERLAY_SCHEMA) add('SCHEMA', 'schema must be ' + OVERLAY_SCHEMA);
  if (!Array.isArray(overlay.mutations)) {
    add('MUTATIONS', 'mutations must be an array');
    return errors;
  }
  overlay.mutations.forEach((mutation, index) => {
    const where = 'mutations[' + index + ']';
    if (!isPlainObject(mutation)) { add('NOT_OBJECT', where + ' must be an object'); return; }
    const op = mutation.op;
    if (OPERATORS.indexOf(op) === -1) {
      add('UNKNOWN_OPERATOR', where + ': unknown operator ' + JSON.stringify(op));
      return;
    }
    const needString = (field) => {
      if (typeof mutation[field] !== 'string' || !mutation[field].trim()) {
        add('MISSING_FIELD', where + ': ' + field + ' is required');
        return false;
      }
      return true;
    };
    if (op === 'addNode') {
      if (!isPlainObject(mutation.node)) { add('MISSING_FIELD', where + ': node is required'); return; }
      if (typeof mutation.node.id !== 'string' || !mutation.node.id.trim()) add('MISSING_FIELD', where + ': node.id is required');
      if (typeof mutation.node.type !== 'string' || !mutation.node.type.trim()) add('MISSING_FIELD', where + ': node.type is required');
      if (mutation.node.evidenceStrength !== undefined && STRENGTHS.indexOf(mutation.node.evidenceStrength) === -1) {
        add('BAD_FIELD_VALUE', where + ': node.evidenceStrength must be one of ' + STRENGTHS.join('/'));
      }
    } else if (op === 'removeNode' || op === 'retractClaim') {
      needString('id');
    } else if (op === 'addEdge') {
      if (!isPlainObject(mutation.edge)) { add('MISSING_FIELD', where + ': edge is required'); return; }
      for (const field of ['from', 'to', 'type']) {
        if (typeof mutation.edge[field] !== 'string' || !mutation.edge[field].trim()) {
          add('MISSING_FIELD', where + ': edge.' + field + ' is required');
        }
      }
      if (mutation.edge.evidenceStrength !== undefined && STRENGTHS.indexOf(mutation.edge.evidenceStrength) === -1) {
        add('BAD_FIELD_VALUE', where + ': edge.evidenceStrength must be one of ' + STRENGTHS.join('/'));
      }
    } else if (op === 'removeEdge') {
      needString('from'); needString('to');
      if (mutation.type !== undefined && (typeof mutation.type !== 'string' || !mutation.type.trim())) {
        add('BAD_FIELD_VALUE', where + ': type must be a non-empty string when given');
      }
    } else if (op === 'setField') {
      needString('id');
      if (typeof mutation.field !== 'string' || SETTABLE_FIELDS.indexOf(mutation.field) === -1) {
        add('FIELD_NOT_ALLOWED', where + ': field ' + JSON.stringify(mutation.field) + ' is not settable (allowed: ' + SETTABLE_FIELDS.join(', ') + ')');
        return;
      }
      if (!('value' in mutation)) { add('MISSING_FIELD', where + ': value is required'); return; }
      if (mutation.field === 'evidenceStrength' && STRENGTHS.indexOf(mutation.value) === -1) {
        add('BAD_FIELD_VALUE', where + ': evidenceStrength must be one of ' + STRENGTHS.join('/'));
      } else if (mutation.field === 'validTo' && mutation.value !== null && !(Number.isInteger(mutation.value))) {
        add('BAD_FIELD_VALUE', where + ': validTo must be an epoch day integer or null');
      } else if ((mutation.field === 'status' || mutation.field === 'scope') &&
        (typeof mutation.value !== 'string' || !mutation.value.trim())) {
        add('BAD_FIELD_VALUE', where + ': ' + mutation.field + ' must be a non-empty string');
      }
    }
  });
  return errors;
}

/** 变异的「同目标」键：用于 compose 的后者胜与 conflicts 记录。 */
function mutationTarget(mutation) {
  if (!isPlainObject(mutation)) return null;
  switch (mutation.op) {
    case 'addNode': return 'node:' + (mutation.node && mutation.node.id);
    case 'removeNode': return 'node:' + mutation.id;
    case 'setField': return 'node:' + mutation.id;
    case 'retractClaim': return 'node:' + mutation.id;
    case 'addEdge': return 'edge:' + [mutation.edge && mutation.edge.from, mutation.edge && mutation.edge.type, mutation.edge && mutation.edge.to].join('>');
    case 'removeEdge': return 'edge:' + [mutation.from, mutation.type || '*', mutation.to].join('>');
    default: return null;
  }
}

function defaultNode(node, overlayId) {
  const type = String(node.type);
  const status = HYPOTHETICAL_TYPES.indexOf(type) !== -1 ? 'hypothetical' : (node.status || 'active');
  return Object.assign({
    id: '',
    type: '',
    // 与 graph-primitives.NODE_FIELD_SPEC 对齐：contentHash 必须是字符串，
    // 否则 Overlay 图在 Capsule 计算 graphRoot 时会抛 E_CANON_UNSUPPORTED。
    contentHash: '',
    source: null,
    recordedAt: null,
    occurredAt: null,
    validFrom: null,
    validTo: null,
    scope: 'pocket',
    status,
    evidenceStrength: 'strong',
    provenance: overlayId ? { overlay: overlayId, hypothetical: true } : null,
    legacyId: null,
    label: '',
  }, node, { status });
}

function defaultEdge(edge, overlayId) {
  return Object.assign({
    from: '',
    to: '',
    type: '',
    source: null,
    evidenceStrength: 'strong',
    scope: 'pocket',
    recordedAt: null,
    occurredAt: null,
    span: 'intra',
    basis: null,
    validFrom: null,
    validTo: null,
    provenance: overlayId ? { overlay: overlayId, hypothetical: true } : null,
  }, edge);
}

/**
 * 应用 Overlay：返回新图对象，不修改 base。
 * 对同一 Overlay 二次应用结果相同（幂等）。
 */
function applyOverlay(baseGraph, overlay) {
  const errors = validateOverlay(overlay);
  if (errors.length > 0) {
    throw overlayError(errors[0].code, errors[0].message, { errors });
  }
  const base = cloneJson({ nodes: (baseGraph && baseGraph.nodes) || [], edges: (baseGraph && baseGraph.edges) || [] });
  const nodes = new Map();
  for (const node of base.nodes) nodes.set(node.id, node);
  let edges = base.edges.map((edge) => Object.assign({}, edge));
  const overlayId = overlay.id ? String(overlay.id) : null;

  for (const mutation of overlay.mutations) {
    if (mutation.op === 'addNode') {
      const node = defaultNode(cloneJson(mutation.node), overlayId);
      if (HYPOTHETICAL_TYPES.indexOf(node.type) !== -1) node.status = 'hypothetical';
      nodes.set(node.id, node);
    } else if (mutation.op === 'removeNode') {
      if (!nodes.has(mutation.id)) continue;
      nodes.delete(mutation.id);
      edges = edges.filter((edge) => edge.from !== mutation.id && edge.to !== mutation.id);
    } else if (mutation.op === 'addEdge') {
      const edge = defaultEdge(cloneJson(mutation.edge), overlayId);
      if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
        throw overlayError('DANGLING_EDGE', 'addEdge endpoints must exist in the overlay graph: ' + edge.from + ' -> ' + edge.to);
      }
      edges = edges.filter((item) => edgeKey(item) !== edgeKey(edge));
      edges.push(edge);
    } else if (mutation.op === 'removeEdge') {
      edges = edges.filter((edge) => {
        if (edge.from !== mutation.from || edge.to !== mutation.to) return true;
        if (mutation.type !== undefined && mutation.type !== null) return edge.type !== mutation.type;
        return false;
      });
    } else if (mutation.op === 'setField') {
      const node = nodes.get(mutation.id);
      if (!node) throw overlayError('TARGET_MISSING', 'setField target not found: ' + mutation.id);
      node[mutation.field] = mutation.value;
    } else if (mutation.op === 'retractClaim') {
      const node = nodes.get(mutation.id);
      if (!node) throw overlayError('TARGET_MISSING', 'retractClaim target not found: ' + mutation.id);
      if (node.type !== 'Claim') throw overlayError('NOT_CLAIM', 'retractClaim target is not a Claim: ' + mutation.id);
      node.status = 'retracted';
    }
  }

  const sortedNodes = Array.from(nodes.values()).sort((a, b) => compareStrings(a.id, b.id));
  const sortedEdges = edges.sort((a, b) =>
    compareStrings(a.from, b.from) || compareStrings(a.type, b.type) || compareStrings(a.to, b.to));
  return {
    schema: (baseGraph && baseGraph.schema) || 'node-graph/v5',
    nodes: sortedNodes,
    edges: sortedEdges,
    hypothetical: true,
    overlay: { id: overlayId, mutations: overlay.mutations.length },
  };
}

/** 扫描整串变异里的同目标冲突（后者胜）。作为纯函数，天然随结合律一致。 */
function scanConflicts(mutations) {
  const seen = new Map();
  const conflicts = [];
  mutations.forEach((mutation, index) => {
    const target = mutationTarget(mutation);
    if (!target) return;
    if (seen.has(target)) {
      const earlier = seen.get(target);
      conflicts.push({
        target,
        earlier: earlier.index,
        earlierOp: earlier.op,
        later: index,
        laterOp: mutation.op,
        resolution: 'later-wins',
      });
    }
    seen.set(target, { index, op: mutation.op });
  });
  return conflicts;
}

/** 顺序合并两个 Overlay；同目标冲突后者胜并记入 conflicts。 */
function composeOverlays(a, b) {
  const left = normalizeOverlayDocument(a);
  const right = normalizeOverlayDocument(b);
  for (const overlay of [left, right]) {
    const errors = validateOverlay(overlay);
    if (errors.length > 0) throw overlayError(errors[0].code, errors[0].message, { errors });
  }
  const mutations = left.mutations.concat(right.mutations);
  const id = 'ov:' + hashText(JSON.stringify(mutations));
  return {
    schema: OVERLAY_SCHEMA,
    hypothetical: true,
    id,
    mutations: cloneJson(mutations),
    conflicts: scanConflicts(mutations),
  };
}

/** 只比较「图内容」，忽略 hypothetical / overlay 元数据。 */
function canonicalGraph(graph) {
  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const edges = ((graph && graph.edges) || []).slice().sort((a, b) =>
    compareStrings(a.from, b.from) || compareStrings(a.type, b.type) || compareStrings(a.to, b.to));
  return JSON.stringify({ nodes, edges });
}

function graphsEquivalent(a, b) {
  return canonicalGraph(a) === canonicalGraph(b);
}

const NODE_FIELDS = [
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo',
  'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label',
];

/**
 * 生成从 a 到 b 的 Overlay，使 applyOverlay(a, diff) 与 b 等价。
 * b 中不在白名单里的字段差异无法用变异算子表达 → DIFF_UNREPRESENTABLE。
 */
function diffGraphs(a, b) {
  const aNodes = new Map(((a && a.nodes) || []).map((node) => [node.id, node]));
  const bNodes = new Map(((b && b.nodes) || []).map((node) => [node.id, node]));
  const aEdges = new Map(((a && a.edges) || []).map((edge) => [edgeKey(edge), edge]));
  const bEdges = new Map(((b && b.edges) || []).map((edge) => [edgeKey(edge), edge]));

  const mutations = [];

  // 边：先删后加
  const removedEdges = [];
  for (const [key, edge] of aEdges) {
    if (!bEdges.has(key)) removedEdges.push(edge);
  }
  removedEdges.sort((x, y) => compareStrings(edgeKey(x), edgeKey(y)));
  for (const edge of removedEdges) mutations.push({ op: 'removeEdge', from: edge.from, to: edge.to, type: edge.type });

  // 节点：删除 → 新增 → 共有节点字段差异
  const removedNodes = [];
  for (const id of aNodes.keys()) if (!bNodes.has(id)) removedNodes.push(id);
  removedNodes.sort(compareStrings);
  for (const id of removedNodes) mutations.push({ op: 'removeNode', id });

  const addedNodes = [];
  for (const id of bNodes.keys()) if (!aNodes.has(id)) addedNodes.push(id);
  addedNodes.sort(compareStrings);
  for (const id of addedNodes) mutations.push({ op: 'addNode', node: cloneJson(bNodes.get(id)) });

  const common = [];
  for (const id of aNodes.keys()) if (bNodes.has(id)) common.push(id);
  common.sort(compareStrings);
  for (const id of common) {
    const left = aNodes.get(id);
    const right = bNodes.get(id);
    for (const field of SETTABLE_FIELDS) {
      const lv = left[field] === undefined ? null : left[field];
      const rv = right[field] === undefined ? null : right[field];
      if (lv !== rv && JSON.stringify(lv) !== JSON.stringify(rv)) {
        mutations.push({ op: 'setField', id, field, value: rv });
      }
    }
    for (const field of NODE_FIELDS) {
      if (SETTABLE_FIELDS.indexOf(field) !== -1) continue;
      if (JSON.stringify(left[field]) !== JSON.stringify(right[field])) {
        throw overlayError('DIFF_UNREPRESENTABLE', 'field "' + field + '" of node ' + id + ' differs and is not settable by an overlay');
      }
    }
    const extraLeft = Object.keys(left).filter((key) => NODE_FIELDS.indexOf(key) === -1);
    const extraRight = Object.keys(right).filter((key) => NODE_FIELDS.indexOf(key) === -1);
    if (JSON.stringify(extraLeft.map((k) => [k, left[k]])) !== JSON.stringify(extraRight.map((k) => [k, right[k]]))) {
      throw overlayError('DIFF_UNREPRESENTABLE', 'extra fields of node ' + id + ' differ');
    }
  }

  // 边：新增
  const addedEdges = [];
  for (const [key, edge] of bEdges) if (!aEdges.has(key)) addedEdges.push(edge);
  addedEdges.sort((x, y) => compareStrings(edgeKey(x), edgeKey(y)));
  for (const edge of addedEdges) mutations.push({ op: 'addEdge', edge: cloneJson(edge) });

  // 共有边若字段有差异：除 evidenceStrength 外不支持 setField（边没有 setField 算子）→ 用删+加表达
  const edgeRewrites = [];
  for (const [key, edge] of aEdges) {
    const right = bEdges.get(key);
    if (!right) continue;
    if (JSON.stringify(edge) !== JSON.stringify(right)) edgeRewrites.push({ key, left: edge, right });
  }
  edgeRewrites.sort((x, y) => compareStrings(x.key, y.key));
  for (const { left, right } of edgeRewrites) {
    mutations.push({ op: 'removeEdge', from: left.from, to: left.to, type: left.type });
    mutations.push({ op: 'addEdge', edge: cloneJson(right) });
  }

  const id = 'ov:' + hashText(JSON.stringify(mutations));
  return {
    schema: OVERLAY_SCHEMA,
    hypothetical: true,
    id,
    mutations,
    // 共有节点的 setField 差异 + 边重写（删+加）属于确定性冲突，不是用户输入冲突
    conflicts: scanConflicts(mutations),
  };
}

module.exports = {
  OVERLAY_SCHEMA,
  OPERATORS,
  SETTABLE_FIELDS,
  STRENGTHS,
  overlayError,
  normalizeOverlayDocument,
  validateOverlay,
  mutationTarget,
  applyOverlay,
  composeOverlays,
  scanConflicts,
  diffGraphs,
  canonicalGraph,
  graphsEquivalent,
};