'use strict';

/**
 * ContextPocket 4.0 M3 — Conflict Node v5（conflict-node/v5）
 *
 * node-graph/v5 新增 `Conflict` 节点与 `conflicts-with` 边，作为冲突的唯一真相表示。
 * `merge-conflict/v1` 只存在于 merge-plan 预览里；agent merge --apply --approve 时由
 * 确定性函数 `conflictNodeFromMergeConflict(mc)` 物化为 Conflict 节点。
 *
 * 契约：docs/contracts/conflict-node.v5.md
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');
const { writeAtomic, ensureDir } = require('./io');
const { toEpochDay } = require('./graph-primitives');

const CONFLICT_NODE_SCHEMA = 'conflict-node/v5';
const CONFLICT_STATUSES = ['open', 'resolved', 'dismissed', 'superseded'];
const CONFLICT_PROV_KINDS = ['divergent-assert', 'divergent-edit', 'overlapping-claim', 'import-conflict', 'refutes-cross', 'knowledge-divergence', 'decision-fork', 'outcome-contradiction', 'relation-race'];
const CONFLICT_FIELDS = ['schema', 'node', 'edges'];
const NODE14 = ['id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo', 'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label'];
const EDGE13 = ['from', 'to', 'type', 'source', 'evidenceStrength', 'scope', 'recordedAt', 'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance'];
const PROV_FIELDS = ['kind', 'sides', 'mergeConflictId', 'planId', 'rule', 'resolution'];
const SIDE_FIELDS = ['ref', 'digest', 'actor', 'trustDomain'];
const RESOLUTION_FIELDS = ['by', 'changeId', 'chosenSide', 'mergedText', 'approvedAt'];

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ZERO_DIGEST = 'sha256:' + '0'.repeat(64);

/** 合并冲突 kind → Conflict 节点 provenance.kind（封闭枚举）。 */
const KIND_TO_PROVENANCE = {
  'divergent-assert': 'divergent-assert',
  'retract-vs-assert': 'overlapping-claim',
  'concurrent-correction': 'divergent-edit',
  'knowledge-divergence': 'knowledge-divergence',
  'decision-fork': 'decision-fork',
  'approval-race': 'divergent-assert',
  'cross-trust-domain': 'import-conflict',
  'authority-breach': 'overlapping-claim',
  'stale-overlap': 'divergent-edit',
  'orphan-ref': 'overlapping-claim',
  'outcome-contradiction': 'outcome-contradiction',
  'relation-race': 'relation-race',
  'writer-fork': 'divergent-edit',
  'causal-anomaly': 'divergent-edit',
  'projection-divergence': 'divergent-edit',
};

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStr(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoTime(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function addErr(errors, code, message) {
  errors.push({ code, message });
}

function fieldErrors(errors, doc, allowed) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(doc)) {
    if (!allowedSet.has(key)) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
  }
}

/** 契约校验：返回 [{code, message}]。 */
function validateConflictNode(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'conflict node wrapper must be an object');
    return errors;
  }
  fieldErrors(errors, doc, CONFLICT_FIELDS);
  if (doc.schema !== CONFLICT_NODE_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + CONFLICT_NODE_SCHEMA);
  const node = doc.node;
  const sideRefs = new Set();
  if (!isObject(node)) addErr(errors, 'MISSING_FIELD', 'node required');
  else {
    fieldErrors(errors, node, NODE14);
    if (node.type !== 'Conflict') addErr(errors, 'NOT_CONFLICT', 'node.type must be Conflict');
    if (typeof node.id !== 'string' || node.id.indexOf('conflict:') !== 0) addErr(errors, 'BAD_ID', 'node.id must start with conflict:');
    if (typeof node.contentHash !== 'string' || !HASH_RE.test(node.contentHash)) addErr(errors, 'BAD_HASH', 'node.contentHash must be sha256');
    if (!isStr(node.scope)) addErr(errors, 'FIELD_TYPE', 'node.scope required');
    if (CONFLICT_STATUSES.indexOf(node.status) === -1) addErr(errors, 'UNKNOWN_STATUS', 'node.status invalid');
    if (['weak', 'unknown'].indexOf(node.evidenceStrength) === -1) addErr(errors, 'WEAK_REQUIRED', 'Conflict evidenceStrength must be weak or unknown');
    if (typeof node.label !== 'string') addErr(errors, 'FIELD_TYPE', 'node.label must be string');
    if (!isObject(node.provenance)) addErr(errors, 'BAD_PROVENANCE', 'node.provenance required');
    else {
      fieldErrors(errors, node.provenance, PROV_FIELDS);
      if (CONFLICT_PROV_KINDS.indexOf(node.provenance.kind) === -1) addErr(errors, 'BAD_PROVENANCE', 'provenance.kind invalid');
      if (!isStr(node.provenance.mergeConflictId) || !isStr(node.provenance.planId) || !isStr(node.provenance.rule)) {
        addErr(errors, 'BAD_PROVENANCE', 'provenance needs mergeConflictId/planId/rule');
      }
      if (!Array.isArray(node.provenance.sides) || node.provenance.sides.length < 2) {
        addErr(errors, 'SIDES_REQUIRED', 'provenance.sides needs at least two sides');
      } else {
        node.provenance.sides.forEach((side, i) => {
          const where = 'provenance.sides[' + i + ']';
          if (!isObject(side)) {
            addErr(errors, 'SIDES_REQUIRED', where + ' must be an object');
            return;
          }
          fieldErrors(errors, side, SIDE_FIELDS);
          if (!isStr(side.ref)) addErr(errors, 'SIDES_REQUIRED', where + '.ref required');
          else sideRefs.add(side.ref);
          if (typeof side.digest !== 'string' || !HASH_RE.test(side.digest)) addErr(errors, 'BAD_PROVENANCE', where + '.digest must be sha256');
          if (!isStr(side.actor) || !isStr(side.trustDomain)) addErr(errors, 'BAD_PROVENANCE', where + ' needs actor/trustDomain');
        });
      }
      if (node.status === 'resolved') {
        if (!isObject(node.provenance.resolution)) addErr(errors, 'RESOLUTION_REQUIRED', 'resolved Conflict needs provenance.resolution');
        else {
          fieldErrors(errors, node.provenance.resolution, RESOLUTION_FIELDS);
          const r = node.provenance.resolution;
          if (!isStr(r.by) || !isStr(r.changeId) || (!isStr(r.chosenSide) && !isStr(r.mergedText))) {
            addErr(errors, 'BAD_RESOLUTION', 'resolution needs by/changeId and chosenSide or mergedText');
          }
          if (!isIsoTime(r.approvedAt)) addErr(errors, 'BAD_RESOLUTION', 'resolution.approvedAt must be ISO');
        }
      }
    }
  }
  if (!Array.isArray(doc.edges) || doc.edges.length === 0) addErr(errors, 'BAD_EDGE', 'edges must be a non-empty array');
  else {
    doc.edges.forEach((edge, i) => {
      const where = 'edges[' + i + ']';
      if (!isObject(edge)) {
        addErr(errors, 'BAD_EDGE', where + ' must be an object');
        return;
      }
      fieldErrors(errors, edge, EDGE13);
      if (edge.type !== 'conflicts-with') addErr(errors, 'BAD_EDGE', where + '.type must be conflicts-with');
      if (isObject(node) && edge.from !== node.id) addErr(errors, 'EDGE_DIRECTION', where + '.from must be the Conflict node');
      if (!sideRefs.has(edge.to)) addErr(errors, 'EDGE_TARGET', where + '.to must be one of provenance.sides[].ref');
      if (['detected', 'approved'].indexOf(edge.basis) === -1) addErr(errors, 'BAD_EDGE', where + '.basis must be detected/approved');
      if (['weak', 'unknown'].indexOf(edge.evidenceStrength) === -1) addErr(errors, 'WEAK_REQUIRED', where + '.evidenceStrength must be weak or unknown');
      if (!isStr(edge.source)) addErr(errors, 'BAD_EDGE', where + '.source required');
      if (['intra', 'cross'].indexOf(edge.span) === -1) addErr(errors, 'BAD_EDGE', where + '.span invalid');
      if (!isObject(edge.provenance)) addErr(errors, 'BAD_EDGE', where + '.provenance required');
    });
  }
  return errors;
}

function epochDayOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  if (value === undefined || value === null) {
    return toEpochDay(new Date().toISOString());
  }
  if (isIsoTime(value)) return toEpochDay(value);
  return toEpochDay(String(value));
}

function conflictIdForMergeConflict(mc) {
  const key = mc && mc.key ? mc.key : {
    kind: mc && mc.kind,
    target: mc && mc.target,
    witnessEventIds: mc && mc.witnessEventIds,
  };
  return 'conflict:' + sha256Hex(canonicalJson(key)).slice(0, 16);
}

function contentHashOfNode(node) {
  return 'sha256:' + sha256Hex(canonicalJson({
    id: node.id,
    type: node.type,
    label: node.label,
    provenance: node.provenance,
    scope: node.scope,
    status: node.status,
    evidenceStrength: node.evidenceStrength,
  }));
}

/**
 * 确定性物化：merge-plan conflict → Conflict 节点包装 {schema, node, edges}。
 * options: {planId, recordedAt, actor, trustDomain, sidesMeta, label, status, basis}
 */
function conflictNodeFromMergeConflict(mc, options = {}) {
  if (!isObject(mc)) throw new Error('merge conflict is required');
  const planId = options.planId || 'plan_0000000000000000';
  const recordedAt = epochDayOf(options.recordedAt);
  const id = conflictIdForMergeConflict(mc);
  const rawSides = Array.isArray(mc.sides) && mc.sides.length ? mc.sides.slice() : [];
  while (rawSides.length < 2) {
    rawSides.push({ ref: 'base:' + ZERO_DIGEST, digest: ZERO_DIGEST });
  }
  const sidesMeta = options.sidesMeta || {};
  const sides = rawSides.map((side) => {
    const meta = sidesMeta[side.ref] || {};
    return {
      ref: String(side.ref),
      digest: /^sha256:[0-9a-f]{64}$/.test(side.digest || '') ? side.digest : ZERO_DIGEST,
      actor: side.actor || meta.actor || options.actor || 'unknown',
      trustDomain: side.trustDomain || meta.trustDomain || options.trustDomain || 'td:local',
    };
  });
  const provenanceKind = KIND_TO_PROVENANCE[mc.kind] || 'divergent-assert';
  const provenance = {
    kind: provenanceKind,
    sides,
    mergeConflictId: mc.conflictId || 'mc_unknown',
    planId,
    rule: mc.rule || (mc.kind + '/v1'),
  };
  if (options.resolution) provenance.resolution = options.resolution;
  const node = {
    id,
    type: 'Conflict',
    contentHash: null,
    source: 'merge-plan:' + planId,
    recordedAt,
    occurredAt: null,
    validFrom: null,
    validTo: null,
    scope: 'pocket',
    status: options.status || 'open',
    evidenceStrength: 'weak',
    provenance,
    legacyId: null,
    label: options.label || ('冲突：' + mc.kind + ' @ ' + mc.target),
  };
  node.contentHash = contentHashOfNode(node);
  const edges = sides.map((side) => ({
    from: id,
    to: side.ref,
    type: 'conflicts-with',
    source: 'merge-plan:' + planId,
    evidenceStrength: 'weak',
    scope: 'pocket',
    recordedAt,
    occurredAt: null,
    span: side.span || 'intra',
    basis: options.basis || 'detected',
    validFrom: null,
    validTo: null,
    provenance: { mergeConflictId: mc.conflictId || 'mc_unknown' },
  }));
  return { schema: CONFLICT_NODE_SCHEMA, node, edges };
}

// ── 落盘：.contextpocket/conflicts/<hash>.json ───────────────────────────────

function conflictNodesDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'conflicts');
}

function conflictNodeFile(pocketDir, nodeId) {
  const suffix = String(nodeId).replace(/^conflict:/, '');
  return path.join(conflictNodesDir(pocketDir), suffix + '.json');
}

function saveConflictNode(pocketDir, wrapper) {
  const errors = validateConflictNode(wrapper);
  if (errors.length) {
    const error = new Error(errors[0].code + ': ' + errors[0].message);
    error.code = errors[0].code;
    error.errors = errors;
    throw error;
  }
  ensureDir(conflictNodesDir(pocketDir));
  writeAtomic(conflictNodeFile(pocketDir, wrapper.node.id), JSON.stringify(wrapper, null, 2) + '\n');
  return wrapper;
}

function readConflictNode(pocketDir, nodeId) {
  try {
    return JSON.parse(fs.readFileSync(conflictNodeFile(pocketDir, nodeId), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function listConflictNodes(pocketDir) {
  let names = [];
  try {
    names = fs.readdirSync(conflictNodesDir(pocketDir)).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const out = [];
  for (const name of names) {
    try {
      const wrapper = JSON.parse(fs.readFileSync(path.join(conflictNodesDir(pocketDir), name), 'utf8'));
      if (wrapper && wrapper.schema === CONFLICT_NODE_SCHEMA && validateConflictNode(wrapper).length === 0) out.push(wrapper);
    } catch (e) { /* 损坏文件跳过，由 audit 报告 */ }
  }
  out.sort((a, b) => (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0));
  return out;
}

/**
 * 更新 Conflict 生命周期：open → resolved | dismissed | superseded。
 * resolution: {by, changeId, chosenSide?, mergedText?, approvedAt}
 */
function resolveConflictNode(pocketDir, nodeId, resolution = {}) {
  const wrapper = readConflictNode(pocketDir, nodeId);
  if (!wrapper) {
    const error = new Error('conflict node not found: ' + nodeId);
    error.code = 'NOT_FOUND';
    throw error;
  }
  const status = resolution.status || 'resolved';
  if (CONFLICT_STATUSES.indexOf(status) === -1 || status === 'open') {
    const error = new Error('invalid conflict resolution status: ' + status);
    error.code = 'UNKNOWN_STATUS';
    throw error;
  }
  const node = Object.assign({}, wrapper.node);
  const provenance = Object.assign({}, node.provenance);
  node.status = status;
  if (status === 'resolved') {
    const entry = {
      by: resolution.by,
      changeId: resolution.changeId,
      approvedAt: resolution.approvedAt || new Date().toISOString(),
    };
    if (resolution.chosenSide !== undefined) entry.chosenSide = resolution.chosenSide;
    if (resolution.mergedText !== undefined) entry.mergedText = resolution.mergedText;
    provenance.resolution = entry;
  } else if (resolution.reason !== undefined) {
    provenance.resolution = undefined;
    delete provenance.resolution;
  }
  node.provenance = provenance;
  node.contentHash = contentHashOfNode(node);
  const edges = wrapper.edges.map((edge) => Object.assign({}, edge, {
    basis: status === 'resolved' ? 'approved' : edge.basis,
  }));
  const updated = { schema: CONFLICT_NODE_SCHEMA, node, edges };
  return saveConflictNode(pocketDir, updated);
}

function openConflictNodes(pocketDir) {
  return listConflictNodes(pocketDir).filter((wrapper) => wrapper.node.status === 'open');
}

module.exports = {
  CONFLICT_NODE_SCHEMA,
  CONFLICT_STATUSES,
  CONFLICT_PROV_KINDS,
  KIND_TO_PROVENANCE,
  validateConflictNode,
  conflictIdForMergeConflict,
  contentHashOfNode,
  conflictNodeFromMergeConflict,
  conflictNodesDir,
  conflictNodeFile,
  saveConflictNode,
  readConflictNode,
  listConflictNodes,
  resolveConflictNode,
  openConflictNodes,
};
