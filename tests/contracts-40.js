'use strict';

/**
 * 4.0 M0 契约黄金样本校验（21 份契约）
 *
 * 与 `tests/contracts.js` 同一套约定：valid 必须零错误，invalid 必须命中声明的错误码。
 * 校验器只服务 fixture，不进生产路径；M1–M5 的实现不得 require 本文件。
 *
 * 样本：`tests/fixtures/contracts/v4.samples.json`；证明包篡改向量：
 * `tests/fixtures/proof-packet/vectors.json`（由 generate-v4.js 生成）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test } = require('./harness');
const { canonicalJson } = require('../shared/memory-snapshot');
const { canonicalBytes } = require('../shared/graph-primitives');

const DIR = path.join(__dirname, 'fixtures', 'contracts');
const SAMPLES = JSON.parse(fs.readFileSync(path.join(DIR, 'v4.samples.json'), 'utf8')).contracts;

const HASH = /^sha256:[0-9a-f]{64}$/;
const EVT = /^evt_[0-9a-f]{24}$/;
const OB = /^ob_[0-9a-f]{16}$/;
const CN = /^cn_[0-9a-f]{20}$/;
const CAP = /^cap_[0-9a-f]{16}$/;
const LEASE = /^lease_[0-9a-f]{16}$/;
const TASK = /^task_[0-9a-f]{12}$/;
const FRAME = /^frame_[0-9a-f]{24}$/;
const CERT = /^cert_[0-9a-f]{24}$/;
const CKPT = /^ckpt_[0-9a-f]{16}$/;
const PLAN = /^plan_[0-9a-f]{16}$/;
const RUN = /^run_[0-9a-f]{24}$/;
const TESTID = /^test:run_[0-9a-f]{24}\/[0-9a-f]{16}$/;
const AG = /^ag_[0-9a-f]{12}$/;
const HUMAN = /^human_[0-9a-f]{8}$/;
const ACTOR = /^(human_[0-9a-f]{8}|ag_[0-9a-f]{12})$/;
const KEYID = /^ed25519:[0-9a-f]{16}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
function digestOf(value) {
  return 'sha256:' + sha256Hex(canonicalJson(value));
}
function bytesDigestOf(value) {
  return 'sha256:' + crypto.createHash('sha256').update(canonicalBytes(value)).digest('hex');
}
function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function isInt(v, min, max) {
  return Number.isInteger(v) && (min === undefined || v >= min) && (max === undefined || v <= max);
}
function isStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}
function isStrArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}
function safePath(p) {
  return typeof p === 'string' && p.length > 0
    && p.indexOf('\\') === -1 && !p.startsWith('/') && !/^[A-Za-z]:/.test(p)
    && p.split('/').indexOf('..') === -1;
}
function unknown(doc, allowed) {
  return Object.keys(doc).filter((k) => allowed.indexOf(k) === -1);
}
function hasFloat(value) {
  if (typeof value === 'number') return !Number.isInteger(value);
  if (Array.isArray(value)) return value.some(hasFloat);
  if (isObj(value)) return Object.keys(value).some((k) => hasFloat(value[k]));
  return false;
}
function expectedDepth(leafCount) {
  return leafCount <= 1 ? 0 : Math.ceil(Math.log2(leafCount));
}
function addErr(errors, code, message) {
  errors.push({ code, message });
}
function fieldErrors(errors, doc, allowed) {
  for (const key of unknown(doc, allowed)) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
}

// ── obligation/v1 ───────────────────────────────────────────────────────────

const OBL_FIELDS = ['schema', 'id', 'kind', 'priority', 'statement', 'source', 'match', 'threshold', 'status', 'dependsOn', 'proposedBy'];
const OBL_KINDS = ['redline', 'requirement', 'decision', 'open-question', 'test', 'change', 'conflict'];
const OBL_PRIORITIES = ['P0', 'P1', 'P2'];
const OBL_STATUSES = ['pending', 'covered', 'partial', 'gap', 'debt'];
const OBL_MATCH_BY = ['eventId', 'anchor', 'path', 'test-verifies', 'edge'];
const OBL_THRESHOLDS = ['confirmed', 'inferred', 'weak'];

function validateObligation(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'obligation must be an object'); return errors; }
  fieldErrors(errors, doc, OBL_FIELDS);
  if (doc.schema !== 'obligation/v1') addErr(errors, 'SCHEMA', 'schema must be obligation/v1');
  if (typeof doc.id !== 'string' || !OB.test(doc.id)) addErr(errors, 'BAD_ID', 'id must be ob_<16hex>');
  if (OBL_KINDS.indexOf(doc.kind) === -1) addErr(errors, 'UNKNOWN_KIND', 'unknown obligation kind: ' + doc.kind);
  if (OBL_PRIORITIES.indexOf(doc.priority) === -1) addErr(errors, 'UNKNOWN_PRIORITY', 'priority must be P0/P1/P2');
  if (!isStr(doc.statement)) addErr(errors, 'MISSING_FIELD', 'statement is required');
  if (!isObj(doc.source)) {
    addErr(errors, 'UNKNOWN_SOURCE', 'source must be an object');
  } else {
    const src = doc.source;
    for (const key of unknown(src, ['pocket', 'file', 'eventId', 'anchor', 'derivation'])) {
      addErr(errors, 'UNKNOWN_FIELD', 'unknown source field: ' + key);
    }
    if (!isStr(src.pocket)) addErr(errors, 'UNKNOWN_SOURCE', 'source.pocket is required');
    if (!safePath(src.file)) addErr(errors, 'UNKNOWN_SOURCE', 'source.file must be a safe posix path');
    if (src.eventId !== undefined && typeof src.eventId !== 'string') addErr(errors, 'UNKNOWN_SOURCE', 'source.eventId must be a string');
    if (src.anchor !== undefined && !isObj(src.anchor)) addErr(errors, 'UNKNOWN_SOURCE', 'source.anchor must be an object');
  }
  if (doc.match !== undefined) {
    if (!isObj(doc.match)) {
      addErr(errors, 'BAD_MATCH', 'match must be an object');
    } else {
      for (const key of unknown(doc.match, ['by', 'value'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown match field: ' + key);
      if (OBL_MATCH_BY.indexOf(doc.match.by) === -1) addErr(errors, 'BAD_MATCH', 'match.by is not allowed: ' + doc.match.by);
      if (!isStr(doc.match.value)) addErr(errors, 'BAD_MATCH', 'match.value is required');
    }
  }
  if (doc.threshold !== undefined) {
    if (!isObj(doc.threshold)) {
      addErr(errors, 'BAD_THRESHOLD', 'threshold must be an object');
    } else {
      for (const key of unknown(doc.threshold, ['minStrength', 'minSources', 'tests'])) {
        addErr(errors, 'UNKNOWN_FIELD', 'unknown threshold field: ' + key);
      }
      if (doc.threshold.minStrength !== undefined && OBL_THRESHOLDS.indexOf(doc.threshold.minStrength) === -1) {
        addErr(errors, 'BAD_THRESHOLD', 'threshold.minStrength is not allowed');
      }
      if (doc.threshold.minSources !== undefined && !isInt(doc.threshold.minSources, 1)) {
        addErr(errors, 'BAD_THRESHOLD', 'threshold.minSources must be a positive integer');
      }
      if (doc.threshold.tests !== undefined && typeof doc.threshold.tests !== 'boolean') {
        addErr(errors, 'BAD_THRESHOLD', 'threshold.tests must be a boolean');
      }
    }
  }
  if (OBL_STATUSES.indexOf(doc.status) === -1) addErr(errors, 'UNKNOWN_STATUS', 'unknown obligation status: ' + doc.status);
  if (doc.dependsOn !== undefined) {
    if (!Array.isArray(doc.dependsOn) || doc.dependsOn.some((id) => typeof id !== 'string' || !OB.test(id))) {
      addErr(errors, 'DANGLING_DEP', 'dependsOn must be an array of ob_<16hex>');
    }
  }
  if (doc.proposedBy !== undefined) {
    if (typeof doc.proposedBy !== 'string') addErr(errors, 'FIELD_TYPE', 'proposedBy must be a string');
    else if (doc.proposedBy === 'model' || doc.proposedBy.indexOf('model:') === 0) {
      addErr(errors, 'MODEL_OBLIGATION', 'model-proposed obligations may not enter obligations[]');
    }
  }
  return errors;
}

// ── cir/v1 ──────────────────────────────────────────────────────────────────

const CIR_FIELDS = ['schema', 'snapshot', 'intent', 'profile', 'obligations', 'nodes', 'edges', 'discharges', 'diagnostics'];
const CIR_NODE_FIELDS = ['id', 'kind', 'slot', 'text', 'polarity', 'modality', 'strength', 'status', 'temporal', 'trust', 'anchors', 'origin', 'lineage', 'cost', 'reason'];
const CIR_NODE_KINDS = ['constraint', 'requirement', 'decision', 'fact', 'assumption', 'failure', 'procedure', 'evidence', 'test', 'symbol', 'conflict', 'hypothesis', 'question', 'note'];
const CIR_SLOTS = ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps', 'assumptions', 'omissions', null];
const CIR_STRENGTHS = ['confirmed', 'inferred', 'disputed', 'weak', 'hypothetical', 'imported'];
const CIR_STATUSES = ['active', 'superseded', 'closed', 'stale'];
const CIR_EDGE_TYPES = ['supports', 'refutes', 'supersedes', 'corrects', 'affects', 'verifies', 'violates', 'depends-on', 'implements', 'decided-in', 'discharges', 'derived-from', 'conflicts-with', 'excluded-by'];
const CIR_PASSES = ['lower', 'resolve', 'link', 'type', 'cover', 'rank', 'budget', 'layout', 'prove'];
const CIR_PROOF_KINDS = ['direct', 'closure', 'weak', 'gap', 'debt'];

function validateCir(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'CIR must be an object'); return errors; }
  fieldErrors(errors, doc, CIR_FIELDS);
  if (doc.schema !== 'cir/v1') addErr(errors, 'SCHEMA', 'schema must be cir/v1');

  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot is required');
  else {
    for (const key of ['snapshotId', 'graphRoot', 'memoryDigest']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
    for (const key of unknown(doc.snapshot, ['snapshotId', 'graphRoot', 'memoryDigest'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown snapshot field: ' + key);
  }
  if (!isObj(doc.intent)) addErr(errors, 'MISSING_FIELD', 'intent is required');
  else {
    for (const key of unknown(doc.intent, ['intentDigest', 'taskKind', 'goal', 'role'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown intent field: ' + key);
    if (typeof doc.intent.intentDigest !== 'string' || !HASH.test(doc.intent.intentDigest)) addErr(errors, 'BAD_HASH', 'intent.intentDigest must be sha256');
    if (['fix', 'implement', 'research', 'review', 'test', 'docs', 'other'].indexOf(doc.intent.taskKind) === -1) addErr(errors, 'FIELD_TYPE', 'intent.taskKind invalid');
    if (!isStr(doc.intent.goal)) addErr(errors, 'MISSING_FIELD', 'intent.goal is required');
    if (doc.intent.role !== undefined && ['researcher', 'implementer', 'reviewer', 'tester', 'planner'].indexOf(doc.intent.role) === -1) addErr(errors, 'FIELD_TYPE', 'intent.role invalid');
  }
  if (!isObj(doc.profile)) addErr(errors, 'MISSING_FIELD', 'profile is required');
  else {
    for (const key of unknown(doc.profile, ['id', 'profileDigest', 'effectiveTokens'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown profile field: ' + key);
    if (!isStr(doc.profile.id)) addErr(errors, 'MISSING_FIELD', 'profile.id is required');
    if (typeof doc.profile.profileDigest !== 'string' || !HASH.test(doc.profile.profileDigest)) addErr(errors, 'BAD_HASH', 'profile.profileDigest must be sha256');
    if (!isInt(doc.profile.effectiveTokens, 1)) addErr(errors, 'FIELD_TYPE', 'profile.effectiveTokens must be a positive integer');
  }

  const oblIds = new Set();
  if (!Array.isArray(doc.obligations)) addErr(errors, 'FIELD_TYPE', 'obligations must be an array');
  else {
    doc.obligations.forEach((ob, i) => {
      const sub = validateObligation(ob);
      if (sub.length) addErr(errors, 'INVALID_OBLIGATION', 'obligations[' + i + ']: ' + sub.map((e) => e.code).join(','));
      if (isObj(ob) && typeof ob.id === 'string') {
        if (oblIds.has(ob.id)) addErr(errors, 'DUPLICATE_ID', 'duplicate obligation id ' + ob.id);
        oblIds.add(ob.id);
      }
    });
  }

  const nodeIds = new Set();
  if (!Array.isArray(doc.nodes)) addErr(errors, 'FIELD_TYPE', 'nodes must be an array');
  else {
    doc.nodes.forEach((node, i) => {
      const where = 'nodes[' + i + ']';
      if (!isObj(node)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, node, CIR_NODE_FIELDS);
      if (typeof node.id !== 'string' || !CN.test(node.id)) addErr(errors, 'BAD_ID', where + '.id must be cn_<20hex>');
      else if (nodeIds.has(node.id)) addErr(errors, 'DUPLICATE_ID', 'duplicate node id ' + node.id);
      else nodeIds.add(node.id);
      if (CIR_NODE_KINDS.indexOf(node.kind) === -1) addErr(errors, 'UNKNOWN_KIND', where + '.kind unknown: ' + node.kind);
      if (node.slot !== undefined && CIR_SLOTS.indexOf(node.slot) === -1) addErr(errors, 'FIELD_TYPE', where + '.slot invalid');
      if (typeof node.text !== 'string') addErr(errors, 'FIELD_TYPE', where + '.text must be a string');
      if (node.polarity !== undefined && ['pro', 'con'].indexOf(node.polarity) === -1) addErr(errors, 'FIELD_TYPE', where + '.polarity invalid');
      if (node.modality !== undefined && ['must', 'should', 'may'].indexOf(node.modality) === -1) addErr(errors, 'FIELD_TYPE', where + '.modality invalid');
      if (CIR_STRENGTHS.indexOf(node.strength) === -1) addErr(errors, 'FIELD_TYPE', where + '.strength invalid');
      if (CIR_STATUSES.indexOf(node.status) === -1) addErr(errors, 'FIELD_TYPE', where + '.status invalid');
      if (!Array.isArray(node.anchors)) addErr(errors, 'FIELD_TYPE', where + '.anchors must be an array');
      else if (node.anchors.length === 0 && ['hypothesis', 'question', 'note'].indexOf(node.kind) === -1) {
        addErr(errors, 'UNANCHORED_CLAIM', where + ' has no anchor but kind ' + node.kind);
      }
      if (node.anchors !== undefined && Array.isArray(node.anchors)) {
        node.anchors.forEach((a, j) => {
          if (!isObj(a) || !isStr(a.pocket) || !safePath(a.file) || typeof a.sourceHash !== 'string' || !HASH.test(a.sourceHash)) {
            addErr(errors, 'FIELD_TYPE', where + '.anchors[' + j + '] is not a source-anchor/v1 shape');
          }
        });
      }
      if (!isObj(node.origin) || !isStr(node.origin.source)) addErr(errors, 'FIELD_TYPE', where + '.origin.source is required');
      if (!isObj(node.cost) || !isInt(node.cost.bytes, 0) || !isInt(node.cost.tokens, 0)) {
        addErr(errors, 'FIELD_TYPE', where + '.cost needs non-negative integer bytes/tokens');
      }
      if (node.lineage !== undefined && !Array.isArray(node.lineage)) addErr(errors, 'FIELD_TYPE', where + '.lineage must be an array');
    });
  }

  if (!Array.isArray(doc.edges)) addErr(errors, 'FIELD_TYPE', 'edges must be an array');
  else {
    doc.edges.forEach((edge, i) => {
      const where = 'edges[' + i + ']';
      if (!isObj(edge)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      for (const key of unknown(edge, ['type', 'from', 'to', 'basis', 'strength'])) addErr(errors, 'UNKNOWN_FIELD', where + ' unknown field: ' + key);
      if (CIR_EDGE_TYPES.indexOf(edge.type) === -1) addErr(errors, 'FIELD_TYPE', where + '.type invalid');
      if (!isStr(edge.from) || !isStr(edge.to)) { addErr(errors, 'MISSING_FIELD', where + ' needs from/to'); return; }
      if (edge.type === 'discharges') {
        if (!OB.test(edge.from) || !CN.test(edge.to)) addErr(errors, 'DANGLING_REF', where + ' discharges must be ob_ → cn_');
        else {
          if (!oblIds.has(edge.from)) addErr(errors, 'DANGLING_REF', where + ' references unknown obligation ' + edge.from);
          if (!nodeIds.has(edge.to)) addErr(errors, 'DANGLING_REF', where + ' references unknown node ' + edge.to);
        }
      } else if (!CN.test(edge.from) || !CN.test(edge.to)) {
        addErr(errors, 'DANGLING_REF', where + ' node edges must connect cn_ nodes');
      } else {
        if (!nodeIds.has(edge.from)) addErr(errors, 'DANGLING_REF', where + ' references unknown node ' + edge.from);
        if (!nodeIds.has(edge.to)) addErr(errors, 'DANGLING_REF', where + ' references unknown node ' + edge.to);
      }
      if (edge.basis !== undefined && typeof edge.basis !== 'string') addErr(errors, 'FIELD_TYPE', where + '.basis must be a string');
      if (edge.strength !== undefined && typeof edge.strength !== 'string') addErr(errors, 'FIELD_TYPE', where + '.strength must be a string');
    });
  }

  const discharged = new Map();
  if (!Array.isArray(doc.discharges)) addErr(errors, 'FIELD_TYPE', 'discharges must be an array');
  else {
    doc.discharges.forEach((d, i) => {
      const where = 'discharges[' + i + ']';
      if (!isObj(d)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      for (const key of unknown(d, ['obligation', 'by', 'proof', 'certificate'])) addErr(errors, 'UNKNOWN_FIELD', where + ' unknown field: ' + key);
      if (typeof d.obligation !== 'string' || !OB.test(d.obligation)) addErr(errors, 'BAD_ID', where + '.obligation must be ob_');
      else if (!oblIds.has(d.obligation)) addErr(errors, 'DANGLING_REF', where + ' references unknown obligation ' + d.obligation);
      if (discharged.has(d.obligation)) addErr(errors, 'DISCHARGE_MISMATCH', where + ' duplicate discharge for ' + d.obligation);
      else discharged.set(d.obligation, d);
      if (!Array.isArray(d.by) || d.by.some((id) => typeof id !== 'string' || !CN.test(id))) {
        addErr(errors, 'DANGLING_REF', where + '.by must be an array of cn_ ids');
      } else {
        for (const id of d.by) if (!nodeIds.has(id)) addErr(errors, 'DANGLING_REF', where + ' references unknown node ' + id);
      }
      if (CIR_PROOF_KINDS.indexOf(d.proof) === -1) addErr(errors, 'DISCHARGE_MISMATCH', where + '.proof invalid: ' + d.proof);
      if ((d.proof === 'gap' || d.proof === 'debt') && Array.isArray(d.by) && d.by.length > 0) {
        addErr(errors, 'DISCHARGE_MISMATCH', where + ' gap/debt must not carry by nodes');
      }
      if ((d.proof === 'direct' || d.proof === 'closure' || d.proof === 'weak') && Array.isArray(d.by) && d.by.length === 0) {
        addErr(errors, 'DISCHARGE_MISMATCH', where + ' covered proof needs at least one by node');
      }
    });
  }
  if (Array.isArray(doc.obligations)) {
    // obligation/v1 没有 modality 字段：进入 CIR 的义务一律按 must 处理（C2），每条都必须有 discharge。
    doc.obligations.forEach((ob) => {
      if (!isObj(ob)) return;
      const d = discharged.get(ob.id);
      if (!d) { addErr(errors, 'DISCHARGE_MISMATCH', 'obligation ' + ob.id + ' has no discharge'); return; }
      if (ob.status === 'covered' && ['direct', 'closure', 'weak'].indexOf(d.proof) === -1) {
        addErr(errors, 'DISCHARGE_MISMATCH', 'covered obligation ' + ob.id + ' has proof ' + d.proof);
      }
      if ((ob.status === 'gap' || ob.status === 'debt') && ['gap', 'debt'].indexOf(d.proof) === -1) {
        addErr(errors, 'DISCHARGE_MISMATCH', ob.status + ' obligation ' + ob.id + ' has proof ' + d.proof);
      }
    });
  }

  if (!Array.isArray(doc.diagnostics)) addErr(errors, 'FIELD_TYPE', 'diagnostics must be an array');
  else {
    doc.diagnostics.forEach((diag, i) => {
      const where = 'diagnostics[' + i + ']';
      if (!isObj(diag)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      for (const key of unknown(diag, ['code', 'pass', 'severity', 'message', 'refs'])) addErr(errors, 'UNKNOWN_FIELD', where + ' unknown field: ' + key);
      if (!isStr(diag.code)) addErr(errors, 'MISSING_FIELD', where + '.code is required');
      if (CIR_PASSES.indexOf(diag.pass) === -1) addErr(errors, 'DIAGNOSTIC_PASS', where + '.pass invalid: ' + diag.pass);
      if (['error', 'warn', 'info'].indexOf(diag.severity) === -1) addErr(errors, 'FIELD_TYPE', where + '.severity invalid');
      if (!isStr(diag.message)) addErr(errors, 'MISSING_FIELD', where + '.message is required');
      if (diag.refs !== undefined && !isStrArray(diag.refs)) addErr(errors, 'FIELD_TYPE', where + '.refs must be an array of strings');
    });
  }
  return errors;
}

// ── coverage-certificate/v1 ─────────────────────────────────────────────────

const CERT_FIELDS = ['schema', 'certId', 'frameId', 'frameDigest', 'taskId', 'queryDigest', 'snapshot', 'ruleset', 'generator', 'obligations', 'coveredBy', 'missing', 'coverage', 'verdict', 'complete', 'cgl', 'verificationLevel', 'assumptions', 'certDigest'];
const CERT_REASONS = ['constraint-anchor', 'direct-hit', 'test-verifies', 'decision-linked'];
const CERT_MISSING_REASONS = ['no-evidence', 'omitted-budget', 'omitted-policy', 'unknown'];

function validateCoverageCertificate(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'certificate must be an object'); return errors; }
  fieldErrors(errors, doc, CERT_FIELDS);
  if (doc.schema !== 'coverage-certificate/v1') addErr(errors, 'SCHEMA', 'schema must be coverage-certificate/v1');
  if (typeof doc.certId !== 'string' || !CERT.test(doc.certId)) addErr(errors, 'BAD_ID', 'certId must be cert_<24hex>');
  if (typeof doc.frameId !== 'string' || !FRAME.test(doc.frameId)) addErr(errors, 'BAD_ID', 'frameId must be frame_<24hex>');
  if (typeof doc.frameDigest !== 'string' || !HASH.test(doc.frameDigest)) addErr(errors, 'BAD_HASH', 'frameDigest must be sha256');
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId must be task_<12hex>');
  if (typeof doc.queryDigest !== 'string' || !HASH.test(doc.queryDigest)) addErr(errors, 'BAD_HASH', 'queryDigest must be sha256');
  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot is required');
  else {
    for (const key of unknown(doc.snapshot, ['sourceSnapshotHash', 'graphRoot', 'leafCount'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown snapshot field: ' + key);
    for (const key of ['sourceSnapshotHash', 'graphRoot']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
    if (!isInt(doc.snapshot.leafCount, 0)) addErr(errors, 'FIELD_TYPE', 'snapshot.leafCount must be a non-negative integer');
  }
  if (!isObj(doc.ruleset)) addErr(errors, 'MISSING_FIELD', 'ruleset is required');
  else {
    for (const key of unknown(doc.ruleset, ['id', 'version', 'rulesHash'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown ruleset field: ' + key);
    if (!isStr(doc.ruleset.id) || !isStr(doc.ruleset.version)) addErr(errors, 'MISSING_FIELD', 'ruleset id/version required');
    if (typeof doc.ruleset.rulesHash !== 'string' || !HASH.test(doc.ruleset.rulesHash)) addErr(errors, 'BAD_HASH', 'ruleset.rulesHash must be sha256');
  }
  if (!isObj(doc.generator) || !isStr(doc.generator.name) || !isStr(doc.generator.version)) addErr(errors, 'MISSING_FIELD', 'generator name/version required');
  else fieldErrors(errors, doc.generator, ['name', 'version']);

  const oblIds = new Set();
  if (!Array.isArray(doc.obligations)) addErr(errors, 'FIELD_TYPE', 'obligations must be an array');
  else {
    doc.obligations.forEach((ob, i) => {
      const sub = validateObligation(ob);
      if (sub.length) addErr(errors, 'INVALID_OBLIGATION', 'obligations[' + i + ']: ' + sub.map((e) => e.code).join(','));
      if (isObj(ob) && typeof ob.id === 'string') {
        if (oblIds.has(ob.id)) addErr(errors, 'DUPLICATE_OBLIGATION', 'duplicate obligation ' + ob.id);
        oblIds.add(ob.id);
      }
    });
  }
  const coveredIds = new Set();
  if (!Array.isArray(doc.coveredBy)) addErr(errors, 'FIELD_TYPE', 'coveredBy must be an array');
  else {
    doc.coveredBy.forEach((row, i) => {
      const where = 'coveredBy[' + i + ']';
      if (!isObj(row)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, row, ['obligationId', 'anchor', 'pageIndex', 'framePageHash', 'proof', 'reason']);
      if (typeof row.obligationId !== 'string' || !OB.test(row.obligationId)) addErr(errors, 'BAD_ID', where + '.obligationId must be ob_');
      else if (!oblIds.has(row.obligationId)) addErr(errors, 'UNKNOWN_OBLIGATION', where + ' references unknown obligation ' + row.obligationId);
      else if (coveredIds.has(row.obligationId)) addErr(errors, 'DUPLICATE_OBLIGATION', where + ' duplicates ' + row.obligationId);
      else coveredIds.add(row.obligationId);
      if (!isObj(row.anchor)) addErr(errors, 'MISSING_FIELD', where + '.anchor is required');
      if (!isInt(row.pageIndex, 0)) addErr(errors, 'FIELD_TYPE', where + '.pageIndex must be a non-negative integer');
      if (typeof row.framePageHash !== 'string' || !HASH.test(row.framePageHash)) addErr(errors, 'BAD_HASH', where + '.framePageHash must be sha256');
      if (CERT_REASONS.indexOf(row.reason) === -1) addErr(errors, 'FIELD_TYPE', where + '.reason invalid: ' + row.reason);
      if (!isObj(row.proof)) { addErr(errors, 'INVALID_PROOF', where + '.proof is required'); return; }
      fieldErrors(errors, row.proof, ['kind', 'nodeId', 'leafHash', 'index', 'siblings', 'leafCount']);
      if (row.proof.kind !== 'inclusion') addErr(errors, 'INVALID_PROOF', where + '.proof.kind must be inclusion');
      if (!isStr(row.proof.nodeId)) addErr(errors, 'INVALID_PROOF', where + '.proof.nodeId required');
      if (typeof row.proof.leafHash !== 'string' || !HASH.test(row.proof.leafHash)) addErr(errors, 'INVALID_PROOF', where + '.proof.leafHash must be sha256');
      if (!isInt(row.proof.index, 0)) addErr(errors, 'INVALID_PROOF', where + '.proof.index must be a non-negative integer');
      if (!isInt(row.proof.leafCount, 0)) addErr(errors, 'INVALID_PROOF', where + '.proof.leafCount must be a non-negative integer');
      if (!Array.isArray(row.proof.siblings) || row.proof.siblings.some((s) => typeof s !== 'string' || !HASH.test(s))) {
        addErr(errors, 'INVALID_PROOF', where + '.proof.siblings must be sha256 strings');
      } else if (isObj(doc.snapshot) && isInt(doc.snapshot.leafCount, 0)) {
        if (row.proof.leafCount !== doc.snapshot.leafCount) addErr(errors, 'INVALID_PROOF', where + ' leafCount does not match snapshot');
        if (row.proof.index >= row.proof.leafCount) addErr(errors, 'INVALID_PROOF', where + ' index out of range');
        if (row.proof.siblings.length !== expectedDepth(row.proof.leafCount)) addErr(errors, 'INVALID_PROOF', where + ' sibling path length mismatch');
      }
    });
  }
  const missingIds = new Set();
  if (!Array.isArray(doc.missing)) addErr(errors, 'FIELD_TYPE', 'missing must be an array');
  else {
    doc.missing.forEach((row, i) => {
      const where = 'missing[' + i + ']';
      if (!isObj(row)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, row, ['obligationId', 'reason', 'detail', 'resolvableBy', 'minimalSet', 'exclusionProof']);
      if (typeof row.obligationId !== 'string' || !OB.test(row.obligationId)) addErr(errors, 'BAD_ID', where + '.obligationId must be ob_');
      else if (!oblIds.has(row.obligationId)) addErr(errors, 'UNKNOWN_OBLIGATION', where + ' references unknown obligation ' + row.obligationId);
      else if (coveredIds.has(row.obligationId) || missingIds.has(row.obligationId)) addErr(errors, 'DUPLICATE_OBLIGATION', where + ' duplicates ' + row.obligationId);
      else missingIds.add(row.obligationId);
      if (CERT_MISSING_REASONS.indexOf(row.reason) === -1) addErr(errors, 'FIELD_TYPE', where + '.reason invalid: ' + row.reason);
      if (row.detail !== undefined && typeof row.detail !== 'string') addErr(errors, 'FIELD_TYPE', where + '.detail must be a string');
      if (!isStrArray(row.resolvableBy)) addErr(errors, 'FIELD_TYPE', where + '.resolvableBy must be an array of strings');
      if (!isStrArray(row.minimalSet)) addErr(errors, 'FIELD_TYPE', where + '.minimalSet must be an array of strings');
      if (row.exclusionProof !== undefined && !isObj(row.exclusionProof)) addErr(errors, 'INVALID_PROOF', where + '.exclusionProof must be an object');
    });
  }
  if (!isObj(doc.coverage)) {
    addErr(errors, 'COVERAGE_MISMATCH', 'coverage is required');
  } else {
    fieldErrors(errors, doc.coverage, ['total', 'covered', 'missing', 'ratio']);
    const c = doc.coverage;
    if (!isInt(c.total, 0) || !isInt(c.covered, 0) || !isInt(c.missing, 0)) {
      addErr(errors, 'COVERAGE_MISMATCH', 'coverage counters must be non-negative integers');
    } else {
      const total = Array.isArray(doc.obligations) ? doc.obligations.length : -1;
      const covered = Array.isArray(doc.coveredBy) ? doc.coveredBy.length : -1;
      const missing = Array.isArray(doc.missing) ? doc.missing.length : -1;
      if (c.total !== total || c.covered !== covered || c.missing !== missing || c.covered + c.missing !== c.total) {
        addErr(errors, 'COVERAGE_MISMATCH', 'coverage counters do not match arrays');
      }
      if (!isObj(c.ratio) || !isInt(c.ratio.num, 0) || !isInt(c.ratio.den, 1)) {
        addErr(errors, 'RATIO_INVALID', 'ratio must be {num,den} integers with den >= 1');
      } else if (c.total === 0) {
        if (c.ratio.num !== 0 || c.ratio.den !== 1) addErr(errors, 'RATIO_INVALID', 'empty coverage ratio must be 0/1');
      } else if (c.ratio.num !== c.covered || c.ratio.den !== c.total) {
        addErr(errors, 'RATIO_INVALID', 'ratio must equal covered/total');
      }
    }
  }
  if (['complete', 'incomplete', 'unknown'].indexOf(doc.verdict) === -1) addErr(errors, 'FIELD_TYPE', 'verdict invalid: ' + doc.verdict);
  if (typeof doc.complete !== 'boolean') addErr(errors, 'FIELD_TYPE', 'complete must be a boolean');
  const missingCount = Array.isArray(doc.missing) ? doc.missing.length : 0;
  if (doc.verdict === 'complete' && (missingCount > 0 || doc.complete !== true)) addErr(errors, 'COVERAGE_OVERCLAIM', 'complete verdict requires zero missing and complete=true');
  if (doc.verdict !== 'complete' && doc.complete === true) addErr(errors, 'COVERAGE_OVERCLAIM', 'complete=true requires verdict=complete');
  if (doc.cgl !== undefined && !isInt(doc.cgl, 0, 4)) addErr(errors, 'FIELD_TYPE', 'cgl must be an integer 0..4');
  if (doc.verificationLevel !== undefined && ['self-contained', 'snapshot-bound'].indexOf(doc.verificationLevel) === -1) {
    addErr(errors, 'FIELD_TYPE', 'verificationLevel invalid');
  }
  if (!Array.isArray(doc.assumptions) || doc.assumptions.indexOf('syntactic coverage only; not semantic sufficiency') === -1) {
    addErr(errors, 'ASSUMPTION_MISSING', 'assumptions must state syntactic coverage only');
  }
  if (typeof doc.certDigest !== 'string' || !HASH.test(doc.certDigest)) addErr(errors, 'BAD_HASH', 'certDigest must be sha256');
  else if (isObj(doc)) {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.certId;
    delete without.certDigest;
    const expected = digestOf(without);
    if (doc.certDigest !== expected) addErr(errors, 'DIGEST_MISMATCH', 'certDigest does not match content');
    if (doc.certId !== 'cert_' + expected.slice(7, 31)) addErr(errors, 'CERT_ID_MISMATCH', 'certId does not match content');
  }
  return errors;
}

// ── context-frame/v1 ────────────────────────────────────────────────────────

const FRAME_FIELDS = ['schema', 'frameId', 'frameDigest', 'parentFrameId', 'taskId', 'snapshot', 'queryDigest', 'profile', 'backend', 'cgl', 'pages', 'obligations', 'coverage', 'exposed', 'omissions', 'faults', 'acceptGaps'];
const FRAME_BACKENDS = ['prompt', 'frame', 'lease', 'session', 'proof-packet', 'agents-md', 'capsule'];
const PAGE_KINDS = ['pinned', 'evidence', 'gap', 'omission', 'conflict', 'dynamic', 'footer'];
const PAGE_SLOTS = ['stable_prefix', 'pinned_head', 'evidence_body', 'gaps_omissions', 'pinned_tail', 'dynamic_tail', 'footer'];
const OMIT_REASONS = ['budget', 'policy', 'superseded', 'stale', 'redaction'];

function validateContextFrame(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'frame must be an object'); return errors; }
  fieldErrors(errors, doc, FRAME_FIELDS);
  if (doc.schema !== 'context-frame/v1') addErr(errors, 'SCHEMA', 'schema must be context-frame/v1');
  if (doc.parentFrameId !== null && doc.parentFrameId !== undefined && (typeof doc.parentFrameId !== 'string' || !FRAME.test(doc.parentFrameId))) {
    addErr(errors, 'BAD_ID', 'parentFrameId must be frame_ or null');
  }
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId must be task_<12hex>');
  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot is required');
  else {
    for (const key of unknown(doc.snapshot, ['sourceSnapshotHash', 'graphRoot', 'leafCount'])) addErr(errors, 'UNKNOWN_FIELD', 'unknown snapshot field: ' + key);
    for (const key of ['sourceSnapshotHash', 'graphRoot']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
    if (!isInt(doc.snapshot.leafCount, 0)) addErr(errors, 'FIELD_TYPE', 'snapshot.leafCount invalid');
  }
  if (typeof doc.queryDigest !== 'string' || !HASH.test(doc.queryDigest)) addErr(errors, 'BAD_HASH', 'queryDigest must be sha256');
  if (!isObj(doc.profile) || !isStr(doc.profile.id) || typeof doc.profile.profileDigest !== 'string' || !HASH.test(doc.profile.profileDigest)) {
    addErr(errors, 'MISSING_FIELD', 'profile id/profileDigest required');
  } else fieldErrors(errors, doc.profile, ['id', 'profileDigest']);
  if (FRAME_BACKENDS.indexOf(doc.backend) === -1) addErr(errors, 'UNKNOWN_BACKEND', 'backend invalid: ' + doc.backend);
  if (!isInt(doc.cgl, 0, 4)) addErr(errors, 'FIELD_TYPE', 'cgl must be 0..4');

  const oblById = new Map();
  if (!Array.isArray(doc.obligations)) addErr(errors, 'FIELD_TYPE', 'obligations must be an array');
  else {
    doc.obligations.forEach((ob, i) => {
      const sub = validateObligation(ob);
      if (sub.length) addErr(errors, 'INVALID_OBLIGATION', 'obligations[' + i + ']: ' + sub.map((e) => e.code).join(','));
      if (isObj(ob) && typeof ob.id === 'string') oblById.set(ob.id, ob);
    });
  }

  const pinnedIds = new Set();
  const pageIds = new Set();
  if (!Array.isArray(doc.pages)) addErr(errors, 'FIELD_TYPE', 'pages must be an array');
  else {
    doc.pages.forEach((page, i) => {
      const where = 'pages[' + i + ']';
      if (!isObj(page)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, page, ['pageId', 'kind', 'slot', 'anchor', 'contentHash', 'tokens', 'truncated', 'obligationIds', 'source']);
      if (!isStr(page.pageId)) addErr(errors, 'MISSING_FIELD', where + '.pageId required');
      else if (pageIds.has(page.pageId)) addErr(errors, 'DUPLICATE_PAGE', where + ' duplicates pageId ' + page.pageId);
      else pageIds.add(page.pageId);
      if (PAGE_KINDS.indexOf(page.kind) === -1) addErr(errors, 'FIELD_TYPE', where + '.kind invalid');
      if (page.slot !== undefined && PAGE_SLOTS.indexOf(page.slot) === -1) addErr(errors, 'UNKNOWN_SLOT', where + '.slot invalid');
      if (page.anchor !== undefined && !isObj(page.anchor)) addErr(errors, 'FIELD_TYPE', where + '.anchor must be an object');
      if (typeof page.contentHash !== 'string' || !HASH.test(page.contentHash)) addErr(errors, 'BAD_HASH', where + '.contentHash must be sha256');
      if (!isInt(page.tokens, 0)) addErr(errors, 'FIELD_TYPE', where + '.tokens must be a non-negative integer');
      if (typeof page.truncated !== 'boolean') addErr(errors, 'FIELD_TYPE', where + '.truncated must be a boolean');
      if (page.kind === 'pinned' && page.truncated === true) addErr(errors, 'PINNED_TRUNCATED', where + ' is pinned but truncated');
      if (page.source !== undefined && typeof page.source !== 'string') addErr(errors, 'FIELD_TYPE', where + '.source must be a string');
      if (!Array.isArray(page.obligationIds) || page.obligationIds.some((id) => typeof id !== 'string' || !OB.test(id))) {
        addErr(errors, 'FIELD_TYPE', where + '.obligationIds must be ob_ ids');
      } else {
        for (const id of page.obligationIds) {
          if (!oblById.has(id)) addErr(errors, 'DANGLING_OBLIGATION', where + ' references unknown obligation ' + id);
          if (page.kind === 'pinned' && page.truncated === false) pinnedIds.add(id);
        }
      }
    });
  }
  if (Array.isArray(doc.obligations)) {
    for (const ob of doc.obligations) {
      if (isObj(ob) && ob.priority === 'P0' && !pinnedIds.has(ob.id)) {
        addErr(errors, 'PINNED_MISSING', 'P0 obligation ' + ob.id + ' is not in any pinned, untruncated page');
      }
    }
  }
  if (!isObj(doc.coverage)) addErr(errors, 'COVERAGE_MISMATCH', 'coverage is required');
  else {
    fieldErrors(errors, doc.coverage, ['total', 'covered', 'missing', 'verdict', 'ratio', 'certificateDigest']);
    const c = doc.coverage;
    if (!isInt(c.total, 0) || !isInt(c.covered, 0) || !isInt(c.missing, 0)) addErr(errors, 'COVERAGE_MISMATCH', 'coverage counters invalid');
    else {
      const total = Array.isArray(doc.obligations) ? doc.obligations.length : -1;
      if (c.total !== total || c.covered + c.missing !== c.total) addErr(errors, 'COVERAGE_MISMATCH', 'coverage counters mismatch');
    }
    if (!isObj(c.ratio) || !isInt(c.ratio.num, 0) || !isInt(c.ratio.den, 1)) addErr(errors, 'COVERAGE_MISMATCH', 'coverage.ratio invalid');
    else if (c.total === 0) {
      if (c.ratio.num !== 0 || c.ratio.den !== 1) addErr(errors, 'COVERAGE_MISMATCH', 'empty ratio must be 0/1');
    } else if (c.ratio.num !== c.covered || c.ratio.den !== c.total) addErr(errors, 'COVERAGE_MISMATCH', 'ratio mismatch');
    if (['complete', 'incomplete', 'unknown'].indexOf(c.verdict) === -1) addErr(errors, 'COVERAGE_MISMATCH', 'coverage.verdict invalid');
    if (c.verdict === 'complete' && c.missing !== 0) addErr(errors, 'COVERAGE_MISMATCH', 'complete verdict with missing > 0');
    if (c.certificateDigest !== undefined && (typeof c.certificateDigest !== 'string' || !HASH.test(c.certificateDigest))) {
      addErr(errors, 'BAD_HASH', 'coverage.certificateDigest must be sha256');
    }
  }
  if (!isObj(doc.exposed) || !isStrArray(doc.exposed.anchors)) addErr(errors, 'FIELD_TYPE', 'exposed.anchors must be an array of strings');
  else fieldErrors(errors, doc.exposed, ['anchors']);
  if (!Array.isArray(doc.omissions)) addErr(errors, 'FIELD_TYPE', 'omissions must be an array');
  else {
    doc.omissions.forEach((item, i) => {
      if (!isObj(item)) { addErr(errors, 'FIELD_TYPE', 'omissions[' + i + '] must be an object'); return; }
      fieldErrors(errors, item, ['ref', 'reason', 'detail']);
      if (!isStr(item.ref)) addErr(errors, 'MISSING_FIELD', 'omissions[' + i + '].ref required');
      if (OMIT_REASONS.indexOf(item.reason) === -1) addErr(errors, 'FIELD_TYPE', 'omissions[' + i + '].reason invalid');
      if (item.detail !== undefined && typeof item.detail !== 'string') addErr(errors, 'FIELD_TYPE', 'omissions[' + i + '].detail must be a string');
      if (typeof item.ref === 'string' && oblById.has(item.ref) && oblById.get(item.ref).priority === 'P0') {
        addErr(errors, 'PINNED_MISSING', 'omission may not drop P0 obligation ' + item.ref);
      }
    });
  }
  if (!Array.isArray(doc.faults)) addErr(errors, 'FIELD_TYPE', 'faults must be an array');
  else {
    doc.faults.forEach((f, i) => {
      if (!isObj(f)) { addErr(errors, 'FIELD_TYPE', 'faults[' + i + '] must be an object'); return; }
      fieldErrors(errors, f, ['code', 'severity', 'message']);
      if (!isStr(f.code) || !isStr(f.message)) addErr(errors, 'MISSING_FIELD', 'faults[' + i + '] needs code/message');
      if (['error', 'warn', 'info'].indexOf(f.severity) === -1) addErr(errors, 'FIELD_TYPE', 'faults[' + i + '].severity invalid');
    });
  }
  if (!Array.isArray(doc.acceptGaps)) addErr(errors, 'FIELD_TYPE', 'acceptGaps must be an array');
  else {
    doc.acceptGaps.forEach((g, i) => {
      if (!isObj(g)) { addErr(errors, 'FIELD_TYPE', 'acceptGaps[' + i + '] must be an object'); return; }
      fieldErrors(errors, g, ['obligationId', 'actor', 'reason']);
      if (typeof g.obligationId !== 'string' || !oblById.has(g.obligationId)) addErr(errors, 'DANGLING_OBLIGATION', 'acceptGaps[' + i + '] unknown obligation');
      else if (oblById.get(g.obligationId).priority === 'P0') addErr(errors, 'PINNED_MISSING', 'P0 obligation may not be accepted as gap');
      if (!isStr(g.actor) || !isStr(g.reason)) addErr(errors, 'MISSING_FIELD', 'acceptGaps[' + i + '] needs actor/reason');
    });
  }

  if (typeof doc.frameDigest !== 'string' || !HASH.test(doc.frameDigest)) {
    addErr(errors, 'DIGEST_MISMATCH', 'frameDigest must be sha256');
  } else {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.frameId;
    delete without.frameDigest;
    const expected = digestOf(without);
    if (doc.frameDigest !== expected) addErr(errors, 'DIGEST_MISMATCH', 'frameDigest does not match content');
    if (doc.frameId !== 'frame_' + expected.slice(7, 31)) addErr(errors, 'FRAME_ID_MISMATCH', 'frameId does not match frameDigest');
  }
  return errors;
}

// ── model-profile/v1 ────────────────────────────────────────────────────────

const PROFILE_FIELDS = ['schema', 'id', 'contextTokens', 'effectiveTokens', 'safetyRatio', 'costModel', 'supportsTools', 'supportsAnchors', 'jsonOnly', 'prefersCompact', 'cache', 'layout', 'tokenizer'];

function validateModelProfile(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'profile must be an object'); return errors; }
  fieldErrors(errors, doc, PROFILE_FIELDS);
  if (doc.schema !== 'model-profile/v1') addErr(errors, 'SCHEMA', 'schema must be model-profile/v1');
  if (!isStr(doc.id)) addErr(errors, 'MISSING_FIELD', 'id is required');
  if (!isInt(doc.contextTokens, 1)) addErr(errors, 'BAD_RANGE', 'contextTokens must be a positive integer');
  if (!isInt(doc.safetyRatio, 0, 1000)) addErr(errors, 'BAD_RANGE', 'safetyRatio must be integer 0..1000');
  if (!isInt(doc.effectiveTokens, 1)) addErr(errors, 'BAD_RANGE', 'effectiveTokens must be a positive integer');
  if (isInt(doc.contextTokens, 1) && isInt(doc.effectiveTokens, 1)) {
    if (doc.effectiveTokens > doc.contextTokens) addErr(errors, 'EFFECTIVE_TOKENS_EXCEEDED', 'effectiveTokens exceeds contextTokens');
    if (isInt(doc.safetyRatio, 1, 1000) && doc.effectiveTokens > Math.floor(doc.contextTokens * doc.safetyRatio / 1000)) {
      addErr(errors, 'EFFECTIVE_TOKENS_EXCEEDED', 'effectiveTokens exceeds safetyRatio budget');
    }
  }
  if (doc.costModel !== 'codepoint-v1') addErr(errors, 'UNKNOWN_COST_MODEL', 'costModel must be codepoint-v1');
  for (const key of ['supportsTools', 'supportsAnchors', 'jsonOnly', 'prefersCompact']) {
    if (typeof doc[key] !== 'boolean') addErr(errors, 'BAD_TYPE', key + ' must be a boolean');
  }
  if (!isObj(doc.tokenizer)) addErr(errors, 'MISSING_FIELD', 'tokenizer is required');
  else {
    fieldErrors(errors, doc.tokenizer, ['kind', 'bytesPerTokenPermille']);
    if (doc.tokenizer.kind !== 'estimate') addErr(errors, 'UNKNOWN_TOKENIZER', 'tokenizer.kind must be estimate');
    if (!isInt(doc.tokenizer.bytesPerTokenPermille, 1)) addErr(errors, 'BAD_RANGE', 'bytesPerTokenPermille must be positive integer');
  }
  if (!isObj(doc.cache)) addErr(errors, 'MISSING_FIELD', 'cache is required');
  else {
    fieldErrors(errors, doc.cache, ['mode', 'minPrefixTokens', 'blockTokens', 'ttlSeconds', 'writeMultPermille', 'hitMultPermille', 'breakpoints']);
    if (['none', 'prefix', 'block'].indexOf(doc.cache.mode) === -1) addErr(errors, 'UNKNOWN_CACHE_MODE', 'cache.mode invalid');
    if (!isInt(doc.cache.minPrefixTokens, 0)) addErr(errors, 'BAD_RANGE', 'minPrefixTokens invalid');
    if (!isInt(doc.cache.blockTokens, 1)) addErr(errors, 'BAD_RANGE', 'blockTokens invalid');
    if (!isInt(doc.cache.ttlSeconds, 0)) addErr(errors, 'BAD_RANGE', 'ttlSeconds invalid');
    if (!isInt(doc.cache.writeMultPermille, 1000)) addErr(errors, 'BAD_RANGE', 'writeMultPermille must be >= 1000');
    if (!isInt(doc.cache.hitMultPermille, 0)) addErr(errors, 'BAD_RANGE', 'hitMultPermille invalid');
    if (!isInt(doc.cache.breakpoints, 0)) addErr(errors, 'BAD_RANGE', 'breakpoints invalid');
  }
  if (!isObj(doc.layout)) addErr(errors, 'MISSING_FIELD', 'layout is required');
  else {
    fieldErrors(errors, doc.layout, ['stablePrefix', 'bookend', 'maxRepeat', 'tailRepeatMaxRatioPermille', 'riskWeights']);
    if (typeof doc.layout.stablePrefix !== 'boolean' || typeof doc.layout.bookend !== 'boolean') addErr(errors, 'BAD_TYPE', 'layout booleans invalid');
    if (!isInt(doc.layout.maxRepeat, 0, 2)) addErr(errors, 'BAD_RANGE', 'maxRepeat must be 0..2');
    if (!isInt(doc.layout.tailRepeatMaxRatioPermille, 0, 150)) addErr(errors, 'TAIL_RATIO_EXCEEDED', 'tailRepeatMaxRatioPermille must be <= 150');
    if (!isObj(doc.layout.riskWeights)) addErr(errors, 'BAD_TYPE', 'riskWeights required');
    else {
      fieldErrors(errors, doc.layout.riskWeights, ['hard', 'evidence', 'gaps']);
      for (const key of ['hard', 'evidence', 'gaps']) {
        if (!isInt(doc.layout.riskWeights[key], 1)) addErr(errors, 'BAD_RANGE', 'riskWeights.' + key + ' must be positive integer');
      }
    }
  }
  return errors;
}

// ── layout-plan/v1 ──────────────────────────────────────────────────────────

const LAYOUT_FIELDS = ['schema', 'layoutVersion', 'planId', 'capsuleRef', 'obligations', 'modelProfile', 'budget', 'prefix', 'segments', 'dropped', 'metrics'];
const LAYOUT_SLOTS = ['stable_prefix', 'pinned_head', 'evidence_body', 'gaps_omissions', 'pinned_tail', 'dynamic_tail', 'footer'];

function validateLayoutPlan(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'layout plan must be an object'); return errors; }
  fieldErrors(errors, doc, LAYOUT_FIELDS);
  if (doc.schema !== 'layout-plan/v1') addErr(errors, 'SCHEMA', 'schema must be layout-plan/v1');
  if (doc.layoutVersion !== '1') addErr(errors, 'SCHEMA', 'layoutVersion must be "1"');
  if (!isStr(doc.modelProfile)) addErr(errors, 'MISSING_FIELD', 'modelProfile required');
  if (doc.capsuleRef !== undefined && (typeof doc.capsuleRef !== 'string' || !HASH.test(doc.capsuleRef))) addErr(errors, 'BAD_HASH', 'capsuleRef must be sha256');
  if (!Array.isArray(doc.obligations) || doc.obligations.some((id) => typeof id !== 'string' || !OB.test(id))) {
    addErr(errors, 'OBLIGATION_MISMATCH', 'obligations must be ob_ ids');
  }
  if (!isObj(doc.budget)) addErr(errors, 'MISSING_FIELD', 'budget required');
  else {
    fieldErrors(errors, doc.budget, ['total', 'reservedOutput', 'used']);
    if (!isInt(doc.budget.total, 1) || !isInt(doc.budget.reservedOutput, 0) || !isInt(doc.budget.used, 0)) addErr(errors, 'BAD_RANGE', 'budget fields invalid');
    else if (doc.budget.used > doc.budget.total) addErr(errors, 'BUDGET_MISMATCH', 'budget.used exceeds total');
  }
  const segs = Array.isArray(doc.segments) ? doc.segments : [];
  if (!Array.isArray(doc.segments)) addErr(errors, 'FIELD_TYPE', 'segments must be an array');
  const seenSlots = new Set();
  const coveredBySegs = new Set();
  let lastOrder = -1;
  let tokenSum = 0;
  let hasPinnedHead = false;
  let hasPinnedTail = false;
  let cutoffOrder = -1;
  segs.forEach((seg, i) => {
    const where = 'segments[' + i + ']';
    if (!isObj(seg)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
    fieldErrors(errors, seg, ['slot', 'cache', 'stability', 'tokens', 'sources', 'contentRef', 'obligationIds', 'why', 'positionRisk']);
    const order = LAYOUT_SLOTS.indexOf(seg.slot);
    if (order === -1) { addErr(errors, 'UNKNOWN_SLOT', where + '.slot invalid: ' + seg.slot); return; }
    if (seenSlots.has(seg.slot)) addErr(errors, 'DUPLICATE_SLOT', where + ' duplicates slot ' + seg.slot);
    seenSlots.add(seg.slot);
    if (order < lastOrder) addErr(errors, 'SLOT_ORDER', where + ' breaks canonical slot order');
    lastOrder = Math.max(lastOrder, order);
    if (seg.slot === 'pinned_head') hasPinnedHead = true;
    if (seg.slot === 'pinned_tail') hasPinnedTail = true;
    if (['cacheable', 'dynamic'].indexOf(seg.cache) === -1) addErr(errors, 'UNKNOWN_CACHE', where + '.cache invalid');
    if (['stable', 'session-stable', 'semi-stable', 'dynamic'].indexOf(seg.stability) === -1) addErr(errors, 'UNKNOWN_STABILITY', where + '.stability invalid');
    if (!isInt(seg.tokens, 0)) addErr(errors, 'BAD_RANGE', where + '.tokens invalid');
    else tokenSum += seg.tokens;
    if (!isStrArray(seg.sources)) addErr(errors, 'FIELD_TYPE', where + '.sources must be strings');
    if (typeof seg.contentRef !== 'string' || !HASH.test(seg.contentRef)) addErr(errors, 'BAD_HASH', where + '.contentRef must be sha256');
    if (!Array.isArray(seg.obligationIds) || seg.obligationIds.some((id) => typeof id !== 'string' || !OB.test(id))) {
      addErr(errors, 'OBLIGATION_MISMATCH', where + '.obligationIds must be ob_ ids');
    } else {
      for (const id of seg.obligationIds) coveredBySegs.add(id);
    }
    if (!isStrArray(seg.why)) addErr(errors, 'FIELD_TYPE', where + '.why must be strings');
    if (!isInt(seg.positionRisk, 0, 1000)) addErr(errors, 'BAD_RANGE', where + '.positionRisk must be 0..1000');
  });
  if (!hasPinnedHead) addErr(errors, 'PINNED_PRESENCE', 'pinned_head segment is required');
  if (Array.isArray(doc.obligations)) {
    const want = doc.obligations.slice().sort();
    const got = Array.from(coveredBySegs).sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) addErr(errors, 'OBLIGATION_MISMATCH', 'segment obligationIds must equal top-level obligations');
  }
  if (isObj(doc.budget) && isInt(doc.budget.used, 0) && tokenSum !== doc.budget.used) {
    addErr(errors, 'BUDGET_MISMATCH', 'budget.used must equal sum of segment tokens');
  }
  const cutoffSlot = hasPinnedTail ? 'pinned_tail' : (seenSlots.has('gaps_omissions') ? 'gaps_omissions' : 'pinned_head');
  cutoffOrder = LAYOUT_SLOTS.indexOf(cutoffSlot);
  let cacheableTokens = 0;
  segs.forEach((seg) => {
    if (isObj(seg) && seg.cache === 'cacheable' && LAYOUT_SLOTS.indexOf(seg.slot) !== -1 && LAYOUT_SLOTS.indexOf(seg.slot) <= cutoffOrder && isInt(seg.tokens, 0)) {
      cacheableTokens += seg.tokens;
    }
  });
  if (!isObj(doc.prefix)) addErr(errors, 'MISSING_FIELD', 'prefix required');
  else {
    fieldErrors(errors, doc.prefix, ['cacheableTokens', 'breakpoints', 'hash']);
    if (!isInt(doc.prefix.cacheableTokens, 0)) addErr(errors, 'PREFIX_MISMATCH', 'prefix.cacheableTokens invalid');
    else if (doc.prefix.cacheableTokens !== cacheableTokens) addErr(errors, 'PREFIX_MISMATCH', 'prefix.cacheableTokens does not match segments');
    if (!isStrArray(doc.prefix.breakpoints)) addErr(errors, 'FIELD_TYPE', 'prefix.breakpoints must be strings');
    else {
      for (const bp of doc.prefix.breakpoints) {
        if (['bp:after-pinned_head', 'bp:after-pinned_tail'].indexOf(bp) === -1) addErr(errors, 'PREFIX_MISMATCH', 'unknown breakpoint ' + bp);
        if (bp === 'bp:after-pinned_tail' && !hasPinnedTail) addErr(errors, 'PREFIX_MISMATCH', 'bp:after-pinned_tail requires pinned_tail');
      }
    }
    const expectedHash = digestOf(segs.map((s) => ({ slot: s.slot, tokens: s.tokens, contentRef: s.contentRef })));
    if (typeof doc.prefix.hash !== 'string' || !HASH.test(doc.prefix.hash)) addErr(errors, 'BAD_HASH', 'prefix.hash must be sha256');
    else if (doc.prefix.hash !== expectedHash) addErr(errors, 'PREFIX_MISMATCH', 'prefix.hash mismatch');
  }
  if (!Array.isArray(doc.dropped)) addErr(errors, 'FIELD_TYPE', 'dropped must be an array');
  else {
    doc.dropped.forEach((d, i) => {
      if (!isObj(d)) { addErr(errors, 'FIELD_TYPE', 'dropped[' + i + '] must be an object'); return; }
      fieldErrors(errors, d, ['ref', 'reason', 'recoverable']);
      if (!isStr(d.ref)) addErr(errors, 'MISSING_FIELD', 'dropped[' + i + '].ref required');
      if (['budget', 'policy', 'superseded', 'stale'].indexOf(d.reason) === -1) addErr(errors, 'DROP_REASON', 'dropped[' + i + '].reason invalid');
      if (typeof d.recoverable !== 'boolean') addErr(errors, 'FIELD_TYPE', 'dropped[' + i + '].recoverable must be boolean');
      if (typeof d.ref === 'string' && d.ref.indexOf('ob_') === 0 && segs.some((s) => isObj(s) && s.slot === 'pinned_head' && Array.isArray(s.obligationIds) && s.obligationIds.indexOf(d.ref) !== -1)) {
        addErr(errors, 'PINNED_PRESENCE', 'pinned obligation may not be dropped: ' + d.ref);
      }
    });
  }
  if (!isObj(doc.metrics)) addErr(errors, 'MISSING_FIELD', 'metrics required');
  else {
    fieldErrors(errors, doc.metrics, ['pinnedPresence', 'stablePrefixRatio', 'positionRisk', 'estCacheHitTokens', 'estCostMult', 'layoutDeterminism']);
    if (doc.metrics.pinnedPresence !== 1000) addErr(errors, 'PINNED_PRESENCE', 'metrics.pinnedPresence must be 1000');
    if (doc.metrics.layoutDeterminism !== true) addErr(errors, 'FIELD_TYPE', 'metrics.layoutDeterminism must be true');
    if (!isInt(doc.metrics.stablePrefixRatio, 0, 1000)) addErr(errors, 'BAD_RANGE', 'stablePrefixRatio must be 0..1000');
    else {
      const used = isObj(doc.budget) && isInt(doc.budget.used, 0) ? doc.budget.used : 0;
      const expectedRatio = used > 0 ? Math.floor(cacheableTokens * 1000 / used) : 0;
      if (doc.metrics.stablePrefixRatio !== expectedRatio) addErr(errors, 'PREFIX_MISMATCH', 'stablePrefixRatio mismatch');
    }
    if (!isInt(doc.metrics.positionRisk, 0, 1000)) addErr(errors, 'BAD_RANGE', 'positionRisk must be 0..1000');
    if (!isInt(doc.metrics.estCacheHitTokens, 0)) addErr(errors, 'BAD_RANGE', 'estCacheHitTokens invalid');
    if (!isInt(doc.metrics.estCostMult, 0)) addErr(errors, 'BAD_RANGE', 'estCostMult invalid');
  }
  if (typeof doc.planId !== 'string' || !HASH.test(doc.planId)) addErr(errors, 'PLAN_ID_MISMATCH', 'planId must be sha256');
  else {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.planId;
    if (doc.planId !== digestOf(without)) addErr(errors, 'PLAN_ID_MISMATCH', 'planId does not match content');
  }
  return errors;
}

// ── task-state/v1 ───────────────────────────────────────────────────────────

const TASK_FIELDS = ['schema', 'taskId', 'projection', 'snapshot', 'lifecycle', 'goal', 'acceptance', 'obligations', 'plan', 'decisions', 'openQuestions', 'attempts', 'artifacts', 'filesInPlay', 'nextActions', 'causal', 'gaps', 'budget'];
const ANCHOR_RE = /^(evt:evt_[0-9a-f]{24}(#[A-Za-z0-9._-]+)?|req:R\d+|adr:[A-Za-z0-9._-]+|abs:[A-Za-z0-9._-]+|state:next#\d+|t:evt_[0-9a-f]{24}\/T\d+|file:.+@sha256:[0-9a-f]{64})$/;
const TASK_STATES = ['created', 'running', 'checkpointed', 'blocked', 'completed', 'abandoned'];

function validateTaskState(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'task state must be an object'); return errors; }
  fieldErrors(errors, doc, TASK_FIELDS);
  if (doc.schema !== 'task-state/v1') addErr(errors, 'SCHEMA', 'schema must be task-state/v1');
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId must be task_<12hex>');
  if (doc.projection !== 'task-state/1') addErr(errors, 'SCHEMA', 'projection must be task-state/1');
  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot required');
  else {
    fieldErrors(errors, doc.snapshot, ['sourceSnapshotHash', 'graphRoot', 'cursor']);
    for (const key of ['sourceSnapshotHash', 'graphRoot']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
    if (typeof doc.snapshot.cursor !== 'string' || !EVT.test(doc.snapshot.cursor)) addErr(errors, 'BAD_ID', 'snapshot.cursor must be evt_');
  }
  if (!isObj(doc.lifecycle)) addErr(errors, 'MISSING_FIELD', 'lifecycle required');
  else {
    fieldErrors(errors, doc.lifecycle, ['state', 'lastEvent', 'checkpointId', 'actor']);
    if (TASK_STATES.indexOf(doc.lifecycle.state) === -1) addErr(errors, 'UNKNOWN_STATE', 'lifecycle.state invalid');
    if (typeof doc.lifecycle.lastEvent !== 'string' || !EVT.test(doc.lifecycle.lastEvent)) addErr(errors, 'BAD_ID', 'lifecycle.lastEvent must be evt_');
    if (!isStr(doc.lifecycle.actor)) addErr(errors, 'MISSING_FIELD', 'lifecycle.actor required');
    if (doc.lifecycle.checkpointId !== null && (typeof doc.lifecycle.checkpointId !== 'string' || !CKPT.test(doc.lifecycle.checkpointId))) {
      addErr(errors, 'CHECKPOINT_FORMAT', 'lifecycle.checkpointId must be ckpt_ or null');
    }
    if (doc.lifecycle.state === 'checkpointed' && !doc.lifecycle.checkpointId) addErr(errors, 'LIFECYCLE_MISMATCH', 'checkpointed requires checkpointId');
    if (doc.lifecycle.state === 'created' && doc.lifecycle.checkpointId) addErr(errors, 'LIFECYCLE_MISMATCH', 'created must not carry checkpointId');
  }
  const checkAnchor = (item, where) => {
    if (!isObj(item)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
    if (typeof item.anchor !== 'string' || !item.anchor) { addErr(errors, 'UNANCHORED', where + ' has no anchor'); return; }
    if (!ANCHOR_RE.test(item.anchor)) addErr(errors, 'BAD_ANCHOR', where + '.anchor is not a resolvable anchor: ' + item.anchor);
  };
  if (!isObj(doc.goal)) addErr(errors, 'MISSING_FIELD', 'goal required');
  else { checkAnchor(doc.goal, 'goal'); if (!isStr(doc.goal.text)) addErr(errors, 'MISSING_FIELD', 'goal.text required'); }
  const listCheck = (field, fn, required) => {
    if (!Array.isArray(doc[field])) { if (required !== false) addErr(errors, 'FIELD_TYPE', field + ' must be an array'); return; }
    doc[field].forEach((item, i) => {
      const where = field + '[' + i + ']';
      if (!isObj(item)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      checkAnchor(item, where);
      fn(item, where, i);
    });
  };
  listCheck('acceptance', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
    if (['open', 'done', 'blocked'].indexOf(item.status) === -1) addErr(errors, 'FIELD_TYPE', where + '.status invalid');
    if (!isStrArray(item.evidence)) addErr(errors, 'FIELD_TYPE', where + '.evidence must be strings');
  });
  listCheck('obligations', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
    if (['hard', 'decision', 'soft'].indexOf(item.kind) === -1) addErr(errors, 'FIELD_TYPE', where + '.kind invalid');
    if (['active', 'satisfied', 'gap'].indexOf(item.status) === -1) addErr(errors, 'FIELD_TYPE', where + '.status invalid');
    if (typeof item.pinned !== 'boolean') addErr(errors, 'FIELD_TYPE', where + '.pinned must be boolean');
  });
  if (!isObj(doc.plan) || !Array.isArray(doc.plan.nodes)) addErr(errors, 'MISSING_FIELD', 'plan.nodes required');
  else {
    fieldErrors(errors, doc.plan, ['nodes']);
    const nodeIds = new Set();
    doc.plan.nodes.forEach((n, i) => {
      const where = 'plan.nodes[' + i + ']';
      if (!isObj(n)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      checkAnchor(n, where);
      if (!isStr(n.id) || !isStr(n.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
      else nodeIds.add(n.id);
      if (['todo', 'doing', 'done', 'blocked'].indexOf(n.status) === -1) addErr(errors, 'FIELD_TYPE', where + '.status invalid');
      if (!isStrArray(n.deps)) addErr(errors, 'FIELD_TYPE', where + '.deps must be strings');
    });
    doc.plan.nodes.forEach((n, i) => {
      if (!isObj(n) || !Array.isArray(n.deps)) return;
      for (const dep of n.deps) if (!nodeIds.has(dep)) addErr(errors, 'DANGLING_DEP', 'plan.nodes[' + i + '] depends on unknown node ' + dep);
    });
  }
  listCheck('decisions', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
    if (['proposed', 'accepted', 'superseded'].indexOf(item.status) === -1) addErr(errors, 'FIELD_TYPE', where + '.status invalid');
    if (!isStrArray(item.affects)) addErr(errors, 'FIELD_TYPE', where + '.affects must be strings');
  });
  listCheck('openQuestions', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
    if (typeof item.blocking !== 'boolean') addErr(errors, 'FIELD_TYPE', where + '.blocking must be boolean');
  });
  listCheck('attempts', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text) || !isStr(item.reason)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text/reason');
    if (['failed', 'rejected', 'passed'].indexOf(item.outcome) === -1) addErr(errors, 'FIELD_TYPE', where + '.outcome invalid');
  });
  listCheck('artifacts', (item, where) => {
    if (!safePath(item.path)) addErr(errors, 'BAD_ANCHOR', where + '.path must be a safe posix path');
    if (typeof item.sha256 !== 'string' || !HASH.test(item.sha256)) addErr(errors, 'BAD_HASH', where + '.sha256 must be sha256');
  });
  listCheck('filesInPlay', (item, where) => {
    if (!safePath(item.path)) addErr(errors, 'BAD_ANCHOR', where + '.path must be a safe posix path');
    if (['added', 'modified', 'deleted'].indexOf(item.change) === -1) addErr(errors, 'FIELD_TYPE', where + '.change invalid');
  });
  listCheck('nextActions', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
  });
  if (!isObj(doc.causal)) addErr(errors, 'MISSING_FIELD', 'causal required');
  else {
    fieldErrors(errors, doc.causal, ['openEvent', 'lastCheckpoint', 'resumeOf', 'frames', 'leases']);
    if (typeof doc.causal.openEvent !== 'string' || !EVT.test(doc.causal.openEvent)) addErr(errors, 'BAD_ID', 'causal.openEvent must be evt_');
    if (doc.causal.lastCheckpoint !== null && (typeof doc.causal.lastCheckpoint !== 'string' || !EVT.test(doc.causal.lastCheckpoint))) {
      addErr(errors, 'CHECKPOINT_FORMAT', 'causal.lastCheckpoint must be evt_ or null');
    }
    if (doc.causal.resumeOf !== null && (typeof doc.causal.resumeOf !== 'string' || !CKPT.test(doc.causal.resumeOf))) {
      addErr(errors, 'CHECKPOINT_FORMAT', 'causal.resumeOf must be ckpt_ or null');
    }
    if (!isStrArray(doc.causal.frames)) addErr(errors, 'FIELD_TYPE', 'causal.frames must be strings');
    if (!isStrArray(doc.causal.leases)) addErr(errors, 'FIELD_TYPE', 'causal.leases must be strings');
  }
  listCheck('gaps', (item, where) => {
    if (!isStr(item.id) || !isStr(item.text)) addErr(errors, 'MISSING_FIELD', where + ' needs id/text');
    if (['missing-evidence', 'unanchored', 'accepted-omission'].indexOf(item.kind) === -1) addErr(errors, 'FIELD_TYPE', where + '.kind invalid');
    if (typeof item.accepted !== 'boolean') addErr(errors, 'FIELD_TYPE', where + '.accepted must be boolean');
    if (item.accepted === true && !isStr(item.acceptReason)) addErr(errors, 'ACCEPT_REASON_MISSING', where + ' accepted gap needs acceptReason');
  });
  if (!isObj(doc.budget)) addErr(errors, 'MISSING_FIELD', 'budget required');
  else {
    fieldErrors(errors, doc.budget, ['pinnedTokens', 'frameTokens', 'cost']);
    if (!isInt(doc.budget.pinnedTokens, 0) || !isInt(doc.budget.frameTokens, 0)) addErr(errors, 'FIELD_TYPE', 'budget tokens must be non-negative integers');
    if (doc.budget.cost !== null && !isInt(doc.budget.cost, 0)) addErr(errors, 'FIELD_TYPE', 'budget.cost must be integer or null');
  }
  return errors;
}

// ── continuity-certificate/v1 ───────────────────────────────────────────────

const CONT_FIELDS = ['schema', 'certificateId', 'taskId', 'checkpointId', 'frameId', 'snapshot', 'profile', 'model', 'questions', 'answers', 'verification', 'semanticReview', 'issuedAt', 'issuer'];
const CONT_RULES = ['COVERAGE', 'ANCHOR_EXISTS', 'ANCHOR_IN_SCOPE', 'GROUP_COVER', 'CITATION_EXPOSED', 'HASH_BIND'];
const CONT_QKINDS = ['hard-constraint', 'decision', 'open-question', 'failed-attempt', 'next-step'];

function validateContinuityCertificate(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'continuity certificate must be an object'); return errors; }
  fieldErrors(errors, doc, CONT_FIELDS);
  if (doc.schema !== 'continuity-certificate/v1') addErr(errors, 'SCHEMA', 'schema must be continuity-certificate/v1');
  if (typeof doc.certificateId !== 'string' || !CERT.test(doc.certificateId)) addErr(errors, 'BAD_ID', 'certificateId must be cert_<24hex>');
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId must be task_<12hex>');
  if (typeof doc.checkpointId !== 'string' || !CKPT.test(doc.checkpointId)) addErr(errors, 'BAD_ID', 'checkpointId must be ckpt_<16hex>');
  if (typeof doc.frameId !== 'string' || !FRAME.test(doc.frameId)) addErr(errors, 'BAD_ID', 'frameId must be frame_<24hex>');
  if (!isObj(doc.snapshot) || typeof doc.snapshot.sourceSnapshotHash !== 'string' || !HASH.test(doc.snapshot.sourceSnapshotHash)) {
    addErr(errors, 'BAD_HASH', 'snapshot.sourceSnapshotHash must be sha256');
  } else fieldErrors(errors, doc.snapshot, ['sourceSnapshotHash']);
  if (!isObj(doc.profile) || !isStr(doc.profile.id) || !isInt(doc.profile.contextWindow, 1) || !isStr(doc.profile.tokenizer)) {
    addErr(errors, 'MISSING_FIELD', 'profile id/contextWindow/tokenizer required');
  } else fieldErrors(errors, doc.profile, ['id', 'contextWindow', 'tokenizer']);
  if (!isObj(doc.model) || !isStr(doc.model.name) || ['stub', 'mcp', 'cli'].indexOf(doc.model.adapter) === -1 || !isStr(doc.model.callId)) {
    addErr(errors, 'MISSING_FIELD', 'model name/adapter/callId required');
  } else fieldErrors(errors, doc.model, ['name', 'adapter', 'callId']);

  const questions = Array.isArray(doc.questions) ? doc.questions : [];
  if (!Array.isArray(doc.questions) || questions.length === 0) addErr(errors, 'MISSING_FIELD', 'questions must be a non-empty array');
  const qIds = new Set();
  questions.forEach((q, i) => {
    const where = 'questions[' + i + ']';
    if (!isObj(q)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
    fieldErrors(errors, q, ['id', 'kind', 'text', 'sourceAnchors', 'expectedAnchors', 'minCitations']);
    if (!isStr(q.id)) addErr(errors, 'MISSING_FIELD', where + '.id required');
    else if (qIds.has(q.id)) addErr(errors, 'DUPLICATE_QUESTION', where + ' duplicates question ' + q.id);
    else qIds.add(q.id);
    if (CONT_QKINDS.indexOf(q.kind) === -1) addErr(errors, 'FIELD_TYPE', where + '.kind invalid');
    if (!isStr(q.text)) addErr(errors, 'MISSING_FIELD', where + '.text required');
    if (!isStrArray(q.sourceAnchors) || q.sourceAnchors.length === 0) addErr(errors, 'FIELD_TYPE', where + '.sourceAnchors must be non-empty strings');
    if (!isStrArray(q.expectedAnchors) || q.expectedAnchors.length === 0) addErr(errors, 'FIELD_TYPE', where + '.expectedAnchors must be non-empty strings');
    if (!isInt(q.minCitations, 1)) addErr(errors, 'FIELD_TYPE', where + '.minCitations must be >= 1');
  });
  const answers = Array.isArray(doc.answers) ? doc.answers : [];
  if (!Array.isArray(doc.answers)) addErr(errors, 'FIELD_TYPE', 'answers must be an array');
  const answersByQ = new Map();
  answers.forEach((a, i) => {
    const where = 'answers[' + i + ']';
    if (!isObj(a)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
    fieldErrors(errors, a, ['questionId', 'text', 'citedAnchors', 'answerHash']);
    if (!isStr(a.questionId) || !qIds.has(a.questionId)) addErr(errors, 'UNKNOWN_QUESTION', where + '.questionId unknown');
    else {
      if (!answersByQ.has(a.questionId)) answersByQ.set(a.questionId, []);
      answersByQ.get(a.questionId).push(a);
    }
    if (!isStr(a.text)) addErr(errors, 'MISSING_ANSWER', where + '.text required');
    if (!isStrArray(a.citedAnchors) || a.citedAnchors.length === 0) addErr(errors, 'CITATION_OUT_OF_SCOPE', where + '.citedAnchors must be non-empty');
    if (typeof a.answerHash !== 'string' || !HASH.test(a.answerHash)) addErr(errors, 'BAD_HASH', where + '.answerHash must be sha256');
  });
  for (const q of questions) {
    if (!isObj(q) || !isStr(q.id)) continue;
    if (!answersByQ.has(q.id)) addErr(errors, 'MISSING_ANSWER', 'question ' + q.id + ' has no answer');
  }

  if (!isObj(doc.verification)) addErr(errors, 'MISSING_FIELD', 'verification required');
  else {
    fieldErrors(errors, doc.verification, ['result', 'checks', 'failures']);
    if (['pass', 'fail', 'pending'].indexOf(doc.verification.result) === -1) addErr(errors, 'FIELD_TYPE', 'verification.result invalid');
    const checks = Array.isArray(doc.verification.checks) ? doc.verification.checks : [];
    if (!Array.isArray(doc.verification.checks)) addErr(errors, 'CHECK_SET', 'verification.checks must be an array');
    const ruleSet = new Set();
    checks.forEach((c, i) => {
      if (!isObj(c)) { addErr(errors, 'CHECK_SET', 'checks[' + i + '] must be an object'); return; }
      fieldErrors(errors, c, ['rule', 'ok']);
      if (CONT_RULES.indexOf(c.rule) === -1) addErr(errors, 'CHECK_SET', 'checks[' + i + '] unknown rule ' + c.rule);
      else ruleSet.add(c.rule);
      if (typeof c.ok !== 'boolean') addErr(errors, 'CHECK_SET', 'checks[' + i + '].ok must be boolean');
    });
    if (ruleSet.size !== CONT_RULES.length) addErr(errors, 'CHECK_SET', 'checks must contain all six rules exactly once');
    if (!isStrArray(doc.verification.failures)) addErr(errors, 'FIELD_TYPE', 'verification.failures must be strings');
    const allOk = checks.length === CONT_RULES.length && checks.every((c) => isObj(c) && c.ok === true);
    if (doc.verification.result === 'pass') {
      if (!allOk || (Array.isArray(doc.verification.failures) && doc.verification.failures.length > 0)) {
        addErr(errors, 'RESULT_MISMATCH', 'pass requires all six checks ok and no failures');
      }
      for (const q of questions) {
        if (!isObj(q) || !isStr(q.id)) continue;
        const list = answersByQ.get(q.id) || [];
        const cited = new Set();
        for (const a of list) {
          if (Array.isArray(a.citedAnchors)) a.citedAnchors.forEach((x) => cited.add(x));
          if (Array.isArray(a.citedAnchors) && Array.isArray(q.sourceAnchors) && Array.isArray(q.expectedAnchors)) {
            const scope = new Set(q.sourceAnchors.concat(q.expectedAnchors));
            for (const x of a.citedAnchors) if (!scope.has(x)) addErr(errors, 'CITATION_OUT_OF_SCOPE', 'citation ' + x + ' is outside question scope');
          }
        }
        const expected = Array.isArray(q.expectedAnchors) ? q.expectedAnchors : [];
        const hits = expected.filter((x) => cited.has(x)).length;
        if (isInt(q.minCitations, 1) && hits < q.minCitations) addErr(errors, 'GROUP_COVER_FAILED', 'question ' + q.id + ' cites ' + hits + ' expected anchors, needs ' + q.minCitations);
      }
    }
  }
  if (doc.semanticReview !== null) {
    if (!isObj(doc.semanticReview) || !isStr(doc.semanticReview.by) || !isStr(doc.semanticReview.verdict) || !isStr(doc.semanticReview.notes) || !isStr(doc.semanticReview.anchor)) {
      addErr(errors, 'SEMANTIC_REVIEW_SHAPE', 'semanticReview must be null or {by,verdict,notes,anchor}');
    } else fieldErrors(errors, doc.semanticReview, ['by', 'verdict', 'notes', 'anchor']);
  }
  if (typeof doc.issuedAt !== 'string' || !ISO.test(doc.issuedAt)) addErr(errors, 'FIELD_TYPE', 'issuedAt must be ISO-8601 with zone');
  if (!isStr(doc.issuer)) addErr(errors, 'MISSING_FIELD', 'issuer required');
  if (isObj(doc)) {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.certificateId;
    const expected = 'cert_' + sha256Hex(canonicalJson(without)).slice(0, 24);
    if (doc.certificateId !== expected) addErr(errors, 'CERT_ID_MISMATCH', 'certificateId does not match content');
  }
  return errors;
}

// ── memory-op/v1 ────────────────────────────────────────────────────────────

const OP_FIELDS = ['schema', 'kind', 'target', 'value', 'evidence', 'anchors', 'files', 'seenTags', 'reason', 'actor'];
const OP_KINDS = ['assert-note', 'assert-claim', 'add-evidence', 'annotate', 'link', 'unlink', 'correct', 'retract', 'supersede', 'set-status', 'propose-knowledge', 'propose-decision', 'approve', 'reject', 'record-test', 'record-outcome', 'resolve-conflict', 'claim-lease', 'renew', 'revoke'];
const OP_STRENGTHS = ['strong', 'weak', 'inferred', 'verified'];
const OP_STATUSES = ['active', 'needs-review', 'superseded', 'retracted'];

function validateMemoryOp(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'memory op must be an object'); return errors; }
  fieldErrors(errors, doc, OP_FIELDS);
  if (doc.schema !== 'memory-op/v1') addErr(errors, 'SCHEMA', 'schema must be memory-op/v1');
  if (OP_KINDS.indexOf(doc.kind) === -1) { addErr(errors, 'UNKNOWN_KIND', 'unknown op kind: ' + doc.kind); return errors; }
  if (!isStr(doc.target)) addErr(errors, 'BAD_TARGET', 'target is required');
  if (!('value' in doc)) addErr(errors, 'MISSING_FIELD', 'value is required');
  else if (hasFloat(doc.value)) addErr(errors, 'FLOAT_FORBIDDEN', 'value must not contain floats');
  for (const key of ['evidence', 'anchors', 'files', 'seenTags']) {
    if (doc[key] !== undefined) {
      if (!isStrArray(doc[key])) addErr(errors, 'FIELD_TYPE', key + ' must be an array of strings');
      else if (key === 'files') {
        for (const f of doc[key]) if (!safePath(f)) addErr(errors, 'BAD_PATH', 'files must be safe posix paths: ' + f);
      }
    }
  }
  if (doc.reason !== undefined && typeof doc.reason !== 'string') addErr(errors, 'FIELD_TYPE', 'reason must be a string');
  if (doc.actor !== undefined && typeof doc.actor !== 'string') addErr(errors, 'FIELD_TYPE', 'actor must be a string');

  const v = doc.value;
  const needObj = (fields) => {
    if (!isObj(v)) { addErr(errors, 'BAD_VALUE', doc.kind + ' value must be an object'); return false; }
    for (const key of fields) if (!(key in v)) { addErr(errors, 'BAD_VALUE', doc.kind + ' value needs ' + key); return false; }
    return true;
  };
  switch (doc.kind) {
    case 'assert-note':
      if (!(typeof v === 'string' || (isObj(v) && isStr(v.text)))) addErr(errors, 'BAD_VALUE', 'assert-note value must be text or {text}');
      break;
    case 'assert-claim':
      if (!(typeof v === 'string' || isObj(v))) addErr(errors, 'BAD_VALUE', 'assert-claim value must be text or object');
      else if (isObj(v) && (!Array.isArray(doc.anchors) || doc.anchors.length === 0) && ['strong', 'confirmed'].indexOf(v.strength) !== -1) {
        addErr(errors, 'UNANCHORED_CLAIM', 'unanchored claim may only be inferred');
      }
      break;
    case 'add-evidence':
      if (needObj(['polarity', 'strength'])) {
        if (['support', 'refute'].indexOf(v.polarity) === -1) addErr(errors, 'BAD_VALUE', 'polarity must be support/refute');
        if (OP_STRENGTHS.indexOf(v.strength) === -1) addErr(errors, 'BAD_VALUE', 'strength invalid');
        if (!Array.isArray(doc.evidence) || doc.evidence.length === 0) addErr(errors, 'BAD_VALUE', 'add-evidence needs evidence[]');
      }
      break;
    case 'annotate':
      if (needObj(['annotationId', 'text'])) {
        if (!isStr(v.annotationId) || !isStr(v.text)) addErr(errors, 'BAD_VALUE', 'annotate needs non-empty annotationId/text');
      }
      break;
    case 'link':
      if (needObj(['from', 'to', 'type'])) {
        if (!isStr(v.from) || !isStr(v.to) || !isStr(v.type)) addErr(errors, 'BAD_VALUE', 'link endpoints/type must be non-empty');
      }
      break;
    case 'unlink':
      if (!Array.isArray(doc.seenTags) || doc.seenTags.length === 0) addErr(errors, 'UNLINK_WITHOUT_SEEN_TAG', 'unlink needs seenTags');
      if (needObj(['from', 'to', 'type'])) {
        if (!isStr(v.from) || !isStr(v.to) || !isStr(v.type)) addErr(errors, 'BAD_VALUE', 'unlink endpoints/type must be non-empty');
      }
      break;
    case 'correct':
      if (needObj(['text', 'correctsEventId'])) {
        if (!isStr(v.text) || typeof v.correctsEventId !== 'string' || !EVT.test(v.correctsEventId)) addErr(errors, 'BAD_VALUE', 'correct needs text and evt_ id');
      }
      break;
    case 'retract':
      if (!(v === null || isObj(v) || typeof v === 'string')) addErr(errors, 'BAD_VALUE', 'retract value must be null/object/string');
      break;
    case 'supersede':
      if (needObj(['newRef']) && !isStr(v.newRef)) addErr(errors, 'BAD_VALUE', 'supersede needs newRef');
      break;
    case 'set-status':
      if (needObj(['status']) && OP_STATUSES.indexOf(v.status) === -1) addErr(errors, 'BAD_VALUE', 'set-status status invalid');
      break;
    case 'propose-knowledge':
    case 'propose-decision':
      if (needObj(['baseSnapshotId', 'summary'])) {
        if (typeof v.baseSnapshotId !== 'string' || !HASH.test(v.baseSnapshotId)) addErr(errors, 'BAD_VALUE', 'baseSnapshotId must be sha256');
        if (!isStr(v.summary)) addErr(errors, 'BAD_VALUE', 'summary required');
      }
      break;
    case 'approve':
    case 'reject':
      if (needObj(['changeId', 'actor', 'kind'])) {
        if (!isStr(v.changeId)) addErr(errors, 'BAD_VALUE', 'changeId required');
        if (!isStr(v.actor)) addErr(errors, 'BAD_ACTOR', 'actor required');
        if (['human', 'agent'].indexOf(v.kind) === -1) addErr(errors, 'BAD_ACTOR', 'kind must be human/agent');
      }
      break;
    case 'record-test':
      if (needObj(['runId', 'testId', 'result', 'artifactDigest', 'sourceFile', 'sourceHash'])) {
        if (typeof v.runId !== 'string' || !RUN.test(v.runId)) addErr(errors, 'BAD_VALUE', 'runId invalid');
        if (typeof v.testId !== 'string' || !TESTID.test(v.testId)) addErr(errors, 'BAD_VALUE', 'testId invalid');
        if (['passed', 'failed', 'error', 'skipped'].indexOf(v.result) === -1) addErr(errors, 'BAD_VALUE', 'test result invalid');
        if (typeof v.artifactDigest !== 'string' || !HASH.test(v.artifactDigest)) addErr(errors, 'BAD_VALUE', 'artifactDigest invalid');
        if (!safePath(v.sourceFile)) addErr(errors, 'BAD_PATH', 'sourceFile must be safe path');
        if (typeof v.sourceHash !== 'string' || !HASH.test(v.sourceHash)) addErr(errors, 'BAD_VALUE', 'sourceHash invalid');
      }
      break;
    case 'record-outcome':
      if (needObj(['outcomeId', 'taskId', 'result'])) {
        if (!isStr(v.outcomeId)) addErr(errors, 'BAD_VALUE', 'outcomeId required');
        if (typeof v.taskId !== 'string' || !TASK.test(v.taskId)) addErr(errors, 'BAD_VALUE', 'taskId invalid');
        if (['completed', 'failed', 'blocked'].indexOf(v.result) === -1) addErr(errors, 'BAD_VALUE', 'outcome result invalid');
      }
      break;
    case 'resolve-conflict':
      if (needObj(['conflictId', 'resolution', 'reason'])) {
        if (!isStr(v.conflictId) || !isStr(v.reason)) addErr(errors, 'BAD_VALUE', 'conflictId/reason required');
        if (['choose-a', 'choose-b', 'merge', 'dismiss'].indexOf(v.resolution) === -1) addErr(errors, 'BAD_VALUE', 'resolution invalid');
      }
      break;
    case 'claim-lease':
    case 'renew':
    case 'revoke':
      if (needObj(['leaseId', 'agentId'])) {
        if (typeof v.leaseId !== 'string' || !LEASE.test(v.leaseId)) addErr(errors, 'BAD_VALUE', 'leaseId invalid');
        if (typeof v.agentId !== 'string' || !AG.test(v.agentId)) addErr(errors, 'BAD_VALUE', 'agentId invalid');
        if (v.expiresAt !== undefined && (typeof v.expiresAt !== 'string' || !ISO.test(v.expiresAt))) addErr(errors, 'BAD_VALUE', 'expiresAt must be ISO');
      }
      break;
    default:
      break;
  }
  return errors;
}

// ── journal-event/v1 ────────────────────────────────────────────────────────

const JOURNAL_FIELDS = ['schema', 'eventId', 'writerId', 'seq', 'ctx', 'base', 'leaseId', 'capId', 'recordedAt', 'prevEventHash', 'op', 'eventSig'];
const WRITER_RE = /^(ag_[0-9a-f]{12}|human|human_[0-9a-f]{8})$/;

function validateSignatureShape(sig, errors, prefix) {
  if (!isObj(sig)) { addErr(errors, 'BAD_SIGNATURE', prefix + ' must be an object'); return; }
  fieldErrors(errors, sig, ['alg', 'keyId', 'sig']);
  if (sig.alg !== 'Ed25519') addErr(errors, 'BAD_SIGNATURE', prefix + '.alg must be Ed25519');
  if (typeof sig.keyId !== 'string' || !KEYID.test(sig.keyId)) addErr(errors, 'BAD_SIGNATURE', prefix + '.keyId invalid');
  if (typeof sig.sig !== 'string' || !BASE64URL.test(sig.sig) || sig.sig.length !== 86) addErr(errors, 'BAD_SIGNATURE', prefix + '.sig must be base64url 64 bytes');
}

function validateJournalEvent(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'journal event must be an object'); return errors; }
  fieldErrors(errors, doc, JOURNAL_FIELDS);
  if (doc.schema !== 'journal-event/v1') addErr(errors, 'SCHEMA', 'schema must be journal-event/v1');
  if (typeof doc.eventId !== 'string' || !EVT.test(doc.eventId)) addErr(errors, 'BAD_ID', 'eventId must be evt_<24hex>');
  if (typeof doc.writerId !== 'string' || !WRITER_RE.test(doc.writerId)) addErr(errors, 'BAD_ID', 'writerId invalid');
  if (!isInt(doc.seq, 1)) addErr(errors, 'BAD_SEQ', 'seq must be a positive integer');
  if (!isObj(doc.ctx)) {
    addErr(errors, 'BAD_CTX', 'ctx must be an object');
  } else {
    for (const key of Object.keys(doc.ctx)) {
      if (!WRITER_RE.test(key)) addErr(errors, 'BAD_CTX', 'ctx writer key invalid: ' + key);
      if (!isInt(doc.ctx[key], 0)) addErr(errors, 'BAD_CTX', 'ctx[' + key + '] must be a non-negative integer');
    }
    if (typeof doc.writerId === 'string' && isInt(doc.seq, 1)) {
      const expected = doc.seq - 1;
      const actual = doc.ctx[doc.writerId] === undefined ? 0 : doc.ctx[doc.writerId];
      if (actual !== expected) addErr(errors, 'BAD_CTX', 'ctx[writerId] must equal seq - 1');
    }
  }
  if (typeof doc.base !== 'string' || !HASH.test(doc.base)) addErr(errors, 'BAD_HASH', 'base must be sha256');
  if (doc.leaseId !== null && (typeof doc.leaseId !== 'string' || !LEASE.test(doc.leaseId))) addErr(errors, 'BAD_ID', 'leaseId must be lease_ or null');
  if (doc.capId !== null && (typeof doc.capId !== 'string' || !CAP.test(doc.capId))) addErr(errors, 'BAD_ID', 'capId must be cap_ or null');
  if (typeof doc.recordedAt !== 'string' || !ISO.test(doc.recordedAt)) addErr(errors, 'BAD_TIME', 'recordedAt must be ISO-8601 with zone');
  if (doc.prevEventHash !== null && (typeof doc.prevEventHash !== 'string' || !HASH.test(doc.prevEventHash))) {
    addErr(errors, 'SHARD_CHAIN_FORMAT', 'prevEventHash must be sha256 or null');
  }
  if (doc.eventSig !== null && doc.eventSig !== undefined) validateSignatureShape(doc.eventSig, errors, 'eventSig');
  const opErrors = validateMemoryOp(doc.op);
  if (opErrors.length) addErr(errors, 'INVALID_OP', 'op: ' + opErrors.map((e) => e.code).join(','));
  if (isObj(doc) && typeof doc.writerId === 'string' && isInt(doc.seq, 1) && isObj(doc.ctx) && typeof doc.base === 'string' && isObj(doc.op)) {
    const expected = 'evt_' + sha256Hex(canonicalJson({ writerId: doc.writerId, seq: doc.seq, ctx: doc.ctx, base: doc.base, op: doc.op })).slice(0, 24);
    if (doc.eventId !== expected) addErr(errors, 'EVENT_ID_MISMATCH', 'eventId does not match content');
  }
  return errors;
}

// ── merge-plan/v1 ───────────────────────────────────────────────────────────

const PLAN_FIELDS = ['schema', 'planId', 'kernelVersion', 'base', 'input', 'order', 'actions', 'conflicts', 'rejects', 'pending', 'conservation', 'tentative', 'assumptions'];
const CONFLICT_KINDS = ['divergent-assert', 'retract-vs-assert', 'concurrent-correction', 'knowledge-divergence', 'decision-fork', 'approval-race', 'cross-trust-domain', 'authority-breach', 'stale-overlap', 'orphan-ref', 'outcome-contradiction', 'relation-race', 'writer-fork', 'causal-anomaly', 'projection-divergence'];
const PLAN_ACTIONS = ['append-block', 'changeset', 'conflict', 'coordinate'];
const CONFLICT_RESOLUTIONS = ['pending', 'auto-retract-wins', 'rejected', 'needs-human'];

function validateMergePlan(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'merge plan must be an object'); return errors; }
  fieldErrors(errors, doc, PLAN_FIELDS);
  if (doc.schema !== 'merge-plan/v1') addErr(errors, 'SCHEMA', 'schema must be merge-plan/v1');
  if (doc.kernelVersion !== 'merge-kernel/1') addErr(errors, 'SCHEMA', 'kernelVersion must be merge-kernel/1');
  if (typeof doc.tentative !== 'boolean') addErr(errors, 'FIELD_TYPE', 'tentative must be boolean');
  if (!isStrArray(doc.assumptions)) addErr(errors, 'FIELD_TYPE', 'assumptions must be strings');
  if (!isObj(doc.base)) addErr(errors, 'MISSING_FIELD', 'base required');
  else {
    fieldErrors(errors, doc.base, ['snapshotDigest', 'frontier', 'seen', 'resolved']);
    if (typeof doc.base.snapshotDigest !== 'string' || !HASH.test(doc.base.snapshotDigest)) addErr(errors, 'BAD_HASH', 'base.snapshotDigest must be sha256');
    if (!isObj(doc.base.frontier)) addErr(errors, 'FIELD_TYPE', 'base.frontier must be an object');
    else for (const key of Object.keys(doc.base.frontier)) {
      if (!WRITER_RE.test(key) || !isInt(doc.base.frontier[key], 0)) addErr(errors, 'FIELD_TYPE', 'base.frontier invalid entry: ' + key);
    }
    if (!Array.isArray(doc.base.seen) || doc.base.seen.some((id) => typeof id !== 'string' || !EVT.test(id))) addErr(errors, 'FIELD_TYPE', 'base.seen must be evt_ ids');
    if (doc.base.resolved !== undefined && !isObj(doc.base.resolved)) addErr(errors, 'FIELD_TYPE', 'base.resolved must be an object');
  }
  const inputIds = [];
  if (!isObj(doc.input)) addErr(errors, 'MISSING_FIELD', 'input required');
  else {
    fieldErrors(errors, doc.input, ['eventIds', 'opsDigest', 'eventCount']);
    if (!Array.isArray(doc.input.eventIds) || doc.input.eventIds.some((id) => typeof id !== 'string' || !EVT.test(id))) {
      addErr(errors, 'DANGLING_EVENT', 'input.eventIds must be evt_ ids');
    } else {
      const seen = new Set();
      for (const id of doc.input.eventIds) {
        if (seen.has(id)) addErr(errors, 'DANGLING_EVENT', 'duplicate input event ' + id);
        seen.add(id);
        inputIds.push(id);
      }
    }
    if (typeof doc.input.opsDigest !== 'string' || !HASH.test(doc.input.opsDigest)) addErr(errors, 'BAD_HASH', 'input.opsDigest must be sha256');
    if (!isInt(doc.input.eventCount, 0) || doc.input.eventCount !== inputIds.length) addErr(errors, 'FIELD_TYPE', 'input.eventCount must equal eventIds.length');
  }
  const inputSet = new Set(inputIds);
  const actionIds = [];
  const counts = { applied: 0, changesets: 0, conflicts: 0 };
  if (!Array.isArray(doc.actions)) addErr(errors, 'FIELD_TYPE', 'actions must be an array');
  else {
    doc.actions.forEach((a, i) => {
      const where = 'actions[' + i + ']';
      if (!isObj(a)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, a, ['eventId', 'action', 'target', 'details']);
      if (typeof a.eventId !== 'string' || !inputSet.has(a.eventId)) addErr(errors, 'DANGLING_EVENT', where + ' unknown eventId');
      else actionIds.push(a.eventId);
      if (PLAN_ACTIONS.indexOf(a.action) === -1) addErr(errors, 'UNKNOWN_ACTION', where + '.action invalid: ' + a.action);
      else if (a.action === 'append-block' || a.action === 'coordinate') counts.applied++;
      else if (a.action === 'changeset') counts.changesets++;
      else if (a.action === 'conflict') counts.conflicts++;
      if (a.target !== undefined && typeof a.target !== 'string') addErr(errors, 'FIELD_TYPE', where + '.target must be a string');
      if (a.details !== undefined && !isObj(a.details) && typeof a.details !== 'string') addErr(errors, 'FIELD_TYPE', where + '.details must be object/string');
    });
  }
  const rejectIds = [];
  if (!Array.isArray(doc.rejects)) addErr(errors, 'FIELD_TYPE', 'rejects must be an array');
  else {
    doc.rejects.forEach((r, i) => {
      const where = 'rejects[' + i + ']';
      if (!isObj(r)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, r, ['eventId', 'code', 'message']);
      if (typeof r.eventId !== 'string' || !inputSet.has(r.eventId)) addErr(errors, 'DANGLING_EVENT', where + ' unknown eventId');
      else rejectIds.push(r.eventId);
      if (!isStr(r.code) || !isStr(r.message)) addErr(errors, 'MISSING_FIELD', where + ' needs code/message');
    });
  }
  const pendingIds = [];
  if (!Array.isArray(doc.pending)) addErr(errors, 'FIELD_TYPE', 'pending must be an array');
  else {
    doc.pending.forEach((p, i) => {
      const where = 'pending[' + i + ']';
      if (!isObj(p)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, p, ['eventId', 'missingDeps']);
      if (typeof p.eventId !== 'string' || !inputSet.has(p.eventId)) addErr(errors, 'DANGLING_EVENT', where + ' unknown eventId');
      else pendingIds.push(p.eventId);
      if (!isStrArray(p.missingDeps) || p.missingDeps.length === 0) addErr(errors, 'FIELD_TYPE', where + '.missingDeps must be non-empty strings');
    });
  }
  if (!Array.isArray(doc.conflicts)) addErr(errors, 'FIELD_TYPE', 'conflicts must be an array');
  else {
    doc.conflicts.forEach((c, i) => {
      const where = 'conflicts[' + i + ']';
      if (!isObj(c)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, c, ['conflictId', 'kind', 'target', 'witnessEventIds', 'sides', 'rule', 'resolution']);
      if (!isStr(c.conflictId)) addErr(errors, 'MISSING_FIELD', where + '.conflictId required');
      if (CONFLICT_KINDS.indexOf(c.kind) === -1) addErr(errors, 'UNKNOWN_CONFLICT', where + '.kind invalid: ' + c.kind);
      if (!isStr(c.target)) addErr(errors, 'MISSING_FIELD', where + '.target required');
      if (!Array.isArray(c.witnessEventIds) || c.witnessEventIds.length === 0 || c.witnessEventIds.some((id) => typeof id !== 'string' || !inputSet.has(id))) {
        addErr(errors, 'WITNESS_MISSING', where + '.witnessEventIds must be input events');
      }
      if (!Array.isArray(c.sides) || c.sides.length < 2) addErr(errors, 'BAD_CONFLICT_SIDES', where + '.sides needs at least two sides');
      if (!isStr(c.rule)) addErr(errors, 'MISSING_FIELD', where + '.rule required');
      if (CONFLICT_RESOLUTIONS.indexOf(c.resolution) === -1) addErr(errors, 'UNKNOWN_CONFLICT', where + '.resolution invalid');
    });
  }
  const allActionSet = new Set(actionIds);
  if (!Array.isArray(doc.order) || doc.order.some((id) => typeof id !== 'string' || !EVT.test(id))) {
    addErr(errors, 'ORDER_MISMATCH', 'order must be an array of evt_ ids');
  } else {
    const orderSet = new Set();
    for (const id of doc.order) {
      if (orderSet.has(id)) addErr(errors, 'ORDER_MISMATCH', 'duplicate event in order: ' + id);
      orderSet.add(id);
      if (!allActionSet.has(id)) addErr(errors, 'ORDER_MISMATCH', 'order contains event not in actions: ' + id);
    }
    for (const id of actionIds) if (!orderSet.has(id)) addErr(errors, 'ORDER_MISMATCH', 'action event missing from order: ' + id);
    for (const id of rejectIds.concat(pendingIds)) if (orderSet.has(id)) addErr(errors, 'ORDER_MISMATCH', 'rejected/pending event may not be in order: ' + id);
  }
  if (!isObj(doc.conservation)) addErr(errors, 'MISSING_FIELD', 'conservation required');
  else {
    fieldErrors(errors, doc.conservation, ['input', 'applied', 'changesets', 'conflicts', 'rejects', 'pending']);
    const c = doc.conservation;
    for (const key of ['input', 'applied', 'changesets', 'conflicts', 'rejects', 'pending']) {
      if (!isInt(c[key], 0)) addErr(errors, 'CONSERVATION_MISMATCH', 'conservation.' + key + ' must be a non-negative integer');
    }
    if (c.input !== inputIds.length || c.applied !== counts.applied || c.changesets !== counts.changesets || c.conflicts !== counts.conflicts
      || c.rejects !== rejectIds.length || c.pending !== pendingIds.length) {
      addErr(errors, 'CONSERVATION_MISMATCH', 'conservation counters do not match actions/rejects/pending');
    }
    if (c.applied + c.changesets + c.conflicts + c.rejects + c.pending !== c.input) {
      addErr(errors, 'CONSERVATION_MISMATCH', 'conservation sum does not equal input');
    }
    const actionConflictCount = Array.isArray(doc.conflicts) ? doc.conflicts.length : 0;
    if (c.conflicts !== actionConflictCount) addErr(errors, 'CONSERVATION_MISMATCH', 'conflicts count must equal actions with action=conflict');
  }
  if (isObj(doc)) {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.planId;
    const expected = 'plan_' + sha256Hex(canonicalJson(without)).slice(0, 16);
    if (doc.planId !== expected) addErr(errors, 'PLAN_ID_MISMATCH', 'planId does not match content');
  }
  return errors;
}

// ── merge-proof/v1 ──────────────────────────────────────────────────────────

const MPROOF_FIELDS = ['schema', 'proofDigest', 'kernelVersion', 'baseDigest', 'opsDigest', 'eventIds', 'ruleTrace', 'outputDigest', 'prevLedgerHash', 'verification'];
const MPROOF_RULES = ['monotone-join', 'causal-max', 'conflict-detect', 'retract-wins', 'stale-base-ok', 'stale-overlap', 'writer-fork', 'causal-anomaly', 'pending-late-predecessor', 'projection-union'];

function validateMergeProof(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'merge proof must be an object'); return errors; }
  fieldErrors(errors, doc, MPROOF_FIELDS);
  if (doc.schema !== 'merge-proof/v1') addErr(errors, 'SCHEMA', 'schema must be merge-proof/v1');
  if (doc.kernelVersion !== 'merge-kernel/1') addErr(errors, 'SCHEMA', 'kernelVersion must be merge-kernel/1');
  for (const key of ['baseDigest', 'opsDigest', 'outputDigest']) {
    if (typeof doc[key] !== 'string' || !HASH.test(doc[key])) addErr(errors, 'BAD_HASH', key + ' must be sha256');
  }
  const ids = Array.isArray(doc.eventIds) ? doc.eventIds : [];
  if (!Array.isArray(doc.eventIds)) addErr(errors, 'FIELD_TYPE', 'eventIds must be an array');
  else {
    for (let i = 0; i < ids.length; i++) {
      if (typeof ids[i] !== 'string' || !EVT.test(ids[i])) addErr(errors, 'BAD_EVENT_ID', 'eventIds[' + i + '] invalid');
      if (i > 0 && !(ids[i - 1] < ids[i])) addErr(errors, 'EVENT_ORDER', 'eventIds must be strictly sorted and unique');
    }
  }
  const idSet = new Set(ids);
  if (!Array.isArray(doc.ruleTrace)) addErr(errors, 'FIELD_TYPE', 'ruleTrace must be an array');
  else {
    doc.ruleTrace.forEach((t, i) => {
      const where = 'ruleTrace[' + i + ']';
      if (!isObj(t)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, t, ['rule', 'target', 'witnessIds']);
      if (MPROOF_RULES.indexOf(t.rule) === -1) addErr(errors, 'BAD_RULE', where + '.rule unknown: ' + t.rule);
      if (!isStr(t.target)) addErr(errors, 'MISSING_FIELD', where + '.target required');
      if (!Array.isArray(t.witnessIds) || t.witnessIds.some((id) => typeof id !== 'string' || !idSet.has(id))) {
        addErr(errors, 'WITNESS_MISSING', where + '.witnessIds must reference eventIds');
      }
      if (['causal-max', 'conflict-detect', 'retract-wins', 'writer-fork', 'causal-anomaly'].indexOf(t.rule) !== -1 && (!Array.isArray(t.witnessIds) || t.witnessIds.length === 0)) {
        addErr(errors, 'WITNESS_MISSING', where + ' rule ' + t.rule + ' needs witnesses');
      }
    });
  }
  if (doc.prevLedgerHash !== null && (typeof doc.prevLedgerHash !== 'string' || !HASH.test(doc.prevLedgerHash))) {
    addErr(errors, 'BAD_HASH', 'prevLedgerHash must be sha256 or null');
  }
  if (doc.verification !== undefined) {
    if (!isObj(doc.verification) || doc.verification.method !== 'replay' || typeof doc.verification.ok !== 'boolean') {
      addErr(errors, 'FIELD_TYPE', 'verification must be {method:"replay", ok:boolean}');
    } else fieldErrors(errors, doc.verification, ['method', 'ok']);
  }
  if (typeof doc.proofDigest !== 'string' || !HASH.test(doc.proofDigest)) addErr(errors, 'BAD_HASH', 'proofDigest must be sha256');
  else {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.proofDigest;
    if (doc.proofDigest !== digestOf(without)) addErr(errors, 'PROOF_ID_MISMATCH', 'proofDigest does not match content');
  }
  return errors;
}

// ── agent-cap/v1 ────────────────────────────────────────────────────────────

const CAP_FIELDS = ['schema', 'capId', 'parentCapId', 'leaseId', 'issuer', 'subject', 'taskId', 'scope', 'trust', 'budget', 'validity', 'base', 'caveats', 'revocation', 'createdAt', 'signature'];
const ROLES = ['researcher', 'implementer', 'reviewer', 'tester'];
const TRUST_LEVELS = ['self', 'team', 'external', 'imported', 'untrusted'];

function validateAgentCap(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'agent cap must be an object'); return errors; }
  fieldErrors(errors, doc, CAP_FIELDS);
  if (doc.schema !== 'agent-cap/v1') addErr(errors, 'SCHEMA', 'schema must be agent-cap/v1');
  if (typeof doc.capId !== 'string' || !CAP.test(doc.capId)) addErr(errors, 'BAD_ID', 'capId must be cap_<16hex>');
  if (doc.parentCapId !== null && (typeof doc.parentCapId !== 'string' || !CAP.test(doc.parentCapId))) addErr(errors, 'BAD_ID', 'parentCapId must be cap_ or null');
  if (typeof doc.leaseId !== 'string' || !LEASE.test(doc.leaseId)) addErr(errors, 'BAD_ID', 'leaseId must be lease_<16hex>');
  if (!isObj(doc.issuer)) addErr(errors, 'MISSING_FIELD', 'issuer required');
  else {
    fieldErrors(errors, doc.issuer, ['actorId', 'kind', 'keyId']);
    if (typeof doc.issuer.actorId !== 'string' || !ACTOR.test(doc.issuer.actorId)) addErr(errors, 'BAD_ISSUER', 'issuer.actorId invalid');
    if (['human', 'agent'].indexOf(doc.issuer.kind) === -1) addErr(errors, 'BAD_ISSUER', 'issuer.kind invalid');
    else if (typeof doc.issuer.actorId === 'string') {
      const prefix = doc.issuer.actorId.indexOf('human_') === 0 ? 'human' : 'agent';
      if (prefix !== doc.issuer.kind) addErr(errors, 'BAD_ISSUER', 'issuer.kind does not match actorId prefix');
    }
    if (typeof doc.issuer.keyId !== 'string' || !KEYID.test(doc.issuer.keyId)) addErr(errors, 'BAD_ISSUER', 'issuer.keyId invalid');
  }
  if (!isObj(doc.subject)) addErr(errors, 'MISSING_FIELD', 'subject required');
  else {
    fieldErrors(errors, doc.subject, ['agentId', 'actorId', 'role']);
    if (typeof doc.subject.agentId !== 'string' || !AG.test(doc.subject.agentId)) addErr(errors, 'BAD_SUBJECT', 'subject.agentId invalid');
    if (doc.subject.actorId !== undefined && (typeof doc.subject.actorId !== 'string' || !AG.test(doc.subject.actorId))) addErr(errors, 'BAD_SUBJECT', 'subject.actorId invalid');
    if (ROLES.indexOf(doc.subject.role) === -1) addErr(errors, 'BAD_SUBJECT', 'subject.role invalid');
  }
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId invalid');
  if (!isObj(doc.scope)) addErr(errors, 'MISSING_FIELD', 'scope required');
  else {
    fieldErrors(errors, doc.scope, ['pockets', 'read', 'write', 'merge', 'readOnly']);
    if (!isStrArray(doc.scope.pockets) || doc.scope.pockets.length === 0) addErr(errors, 'BAD_PATH', 'scope.pockets must be non-empty strings');
    if (!isObj(doc.scope.read)) addErr(errors, 'MISSING_FIELD', 'scope.read required');
    else {
      fieldErrors(errors, doc.scope.read, ['pages', 'globs', 'exclude']);
      for (const key of ['pages', 'globs', 'exclude']) {
        if (!isStrArray(doc.scope.read[key])) addErr(errors, 'FIELD_TYPE', 'scope.read.' + key + ' must be strings');
      }
    }
    if (!isObj(doc.scope.write)) addErr(errors, 'MISSING_FIELD', 'scope.write required');
    else {
      fieldErrors(errors, doc.scope.write, ['shard', 'files', 'claims', 'eventTypes']);
      if (typeof doc.scope.write.shard !== 'string' || !safePath(doc.scope.write.shard)) addErr(errors, 'BAD_SHARD', 'scope.write.shard must be a safe path');
      for (const key of ['files', 'claims', 'eventTypes']) {
        if (!isStrArray(doc.scope.write[key])) addErr(errors, 'FIELD_TYPE', 'scope.write.' + key + ' must be strings');
      }
      if (isStrArray(doc.scope.write.files)) {
        for (const f of doc.scope.write.files) if (!safePath(f)) addErr(errors, 'BAD_PATH', 'scope.write.files must be safe paths: ' + f);
      }
      if (isObj(doc.subject) && typeof doc.subject.agentId === 'string' && typeof doc.scope.write.shard === 'string') {
        if (doc.scope.write.shard !== 'inbox/agents/' + doc.subject.agentId + '.md') addErr(errors, 'BAD_SHARD', 'shard must be inbox/agents/<subject.agentId>.md');
      }
    }
    if (!isObj(doc.scope.merge)) addErr(errors, 'MISSING_FIELD', 'scope.merge required');
    else {
      fieldErrors(errors, doc.scope.merge, ['allow', 'targets', 'requiresApproval']);
      if (typeof doc.scope.merge.allow !== 'boolean' || typeof doc.scope.merge.requiresApproval !== 'boolean') addErr(errors, 'FIELD_TYPE', 'scope.merge booleans invalid');
      if (!isStrArray(doc.scope.merge.targets)) addErr(errors, 'FIELD_TYPE', 'scope.merge.targets must be strings');
    }
    if (!isStrArray(doc.scope.readOnly)) addErr(errors, 'FIELD_TYPE', 'scope.readOnly must be strings');
  }
  if (!isObj(doc.trust)) addErr(errors, 'MISSING_FIELD', 'trust required');
  else {
    fieldErrors(errors, doc.trust, ['domain', 'ceiling', 'canImport']);
    if (!isStr(doc.trust.domain)) addErr(errors, 'UNKNOWN_TRUST', 'trust.domain required');
    if (TRUST_LEVELS.indexOf(doc.trust.ceiling) === -1) addErr(errors, 'UNKNOWN_TRUST', 'trust.ceiling invalid');
    if (typeof doc.trust.canImport !== 'boolean') addErr(errors, 'FIELD_TYPE', 'trust.canImport must be boolean');
  }
  if (!isObj(doc.budget)) addErr(errors, 'MISSING_FIELD', 'budget required');
  else {
    fieldErrors(errors, doc.budget, ['events', 'bytes', 'tokens', 'toolCalls']);
    for (const key of ['events', 'bytes', 'tokens', 'toolCalls']) {
      if (!isInt(doc.budget[key], 0)) addErr(errors, 'BAD_RANGE', 'budget.' + key + ' must be a non-negative integer');
    }
  }
  if (!isObj(doc.validity)) addErr(errors, 'MISSING_FIELD', 'validity required');
  else {
    fieldErrors(errors, doc.validity, ['notBefore', 'expiresAt', 'maxDepth', 'delegable']);
    if (typeof doc.validity.notBefore !== 'string' || !ISO.test(doc.validity.notBefore)) addErr(errors, 'BAD_TIME', 'validity.notBefore invalid');
    if (typeof doc.validity.expiresAt !== 'string' || !ISO.test(doc.validity.expiresAt)) addErr(errors, 'BAD_TIME', 'validity.expiresAt invalid');
    if (typeof doc.validity.notBefore === 'string' && typeof doc.validity.expiresAt === 'string' && ISO.test(doc.validity.notBefore) && ISO.test(doc.validity.expiresAt)) {
      if (!(Date.parse(doc.validity.expiresAt) > Date.parse(doc.validity.notBefore))) addErr(errors, 'BAD_TIME', 'expiresAt must be later than notBefore');
    }
    if (!isInt(doc.validity.maxDepth, 0)) addErr(errors, 'BAD_RANGE', 'validity.maxDepth must be a non-negative integer');
    if (typeof doc.validity.delegable !== 'boolean') addErr(errors, 'FIELD_TYPE', 'validity.delegable must be boolean');
  }
  if (!isObj(doc.base)) addErr(errors, 'MISSING_FIELD', 'base required');
  else {
    fieldErrors(errors, doc.base, ['snapshotId', 'frameId']);
    if (typeof doc.base.snapshotId !== 'string' || !HASH.test(doc.base.snapshotId)) addErr(errors, 'BAD_HASH', 'base.snapshotId must be sha256');
    if (typeof doc.base.frameId !== 'string' || !FRAME.test(doc.base.frameId)) addErr(errors, 'BAD_ID', 'base.frameId must be frame_<24hex>');
  }
  if (!Array.isArray(doc.caveats)) addErr(errors, 'FIELD_TYPE', 'caveats must be an array');
  else {
    doc.caveats.forEach((c, i) => {
      if (!isObj(c)) { addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '] must be an object'); return; }
      fieldErrors(errors, c, ['type', 'targets']);
      if (!isStr(c.type)) addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '].type required');
      if (c.type === 'require-human-approval' && (!isStrArray(c.targets) || c.targets.length === 0)) addErr(errors, 'CAVEAT_TYPE', 'require-human-approval needs targets');
      if (c.targets !== undefined && !isStrArray(c.targets)) addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '].targets must be strings');
    });
  }
  if (!isObj(doc.revocation)) addErr(errors, 'MISSING_FIELD', 'revocation required');
  else {
    fieldErrors(errors, doc.revocation, ['minEpoch', 'ledger']);
    if (!isInt(doc.revocation.minEpoch, 0)) addErr(errors, 'BAD_RANGE', 'revocation.minEpoch invalid');
    if (!isStr(doc.revocation.ledger)) addErr(errors, 'BAD_PATH', 'revocation.ledger required');
  }
  if (typeof doc.createdAt !== 'string' || !ISO.test(doc.createdAt)) addErr(errors, 'BAD_TIME', 'createdAt invalid');
  if (!isObj(doc.signature)) addErr(errors, 'MISSING_SIGNATURE', 'agent-cap must be signed');
  else {
    validateSignatureShape(doc.signature, errors, 'signature');
    if (isObj(doc.issuer) && isObj(doc.signature) && doc.signature.keyId !== doc.issuer.keyId) addErr(errors, 'BAD_SIGNATURE', 'signature.keyId must equal issuer.keyId');
  }
  if (isObj(doc) && doc.parentCapId === null && isObj(doc.issuer) && doc.issuer.kind !== 'human') addErr(errors, 'CAP_NO_ROOT', 'root cap must be issued by a human');
  return errors;
}

// ── agent-result/v1 ─────────────────────────────────────────────────────────

const RESULT_FIELDS = ['schema', 'resultId', 'taskId', 'agentId', 'capId', 'baseSnapshotId', 'status', 'summary', 'claims', 'artifacts', 'proposedChanges', 'testsRun', 'blockedBy', 'notes', 'createdAt'];
const RESULT_STATUSES = ['completed', 'failed', 'blocked', 'partial'];

function validateAgentResult(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'agent result must be an object'); return errors; }
  fieldErrors(errors, doc, RESULT_FIELDS);
  if (doc.schema !== 'agent-result/v1') addErr(errors, 'SCHEMA', 'schema must be agent-result/v1');
  if (typeof doc.resultId !== 'string' || !/^res_[0-9a-f]{16}$/.test(doc.resultId)) addErr(errors, 'BAD_ID', 'resultId must be res_<16hex>');
  if (typeof doc.taskId !== 'string' || !TASK.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId invalid');
  if (typeof doc.agentId !== 'string' || !AG.test(doc.agentId)) addErr(errors, 'BAD_ID', 'agentId invalid');
  if (typeof doc.capId !== 'string' || !CAP.test(doc.capId)) addErr(errors, 'BAD_ID', 'capId invalid');
  if (typeof doc.baseSnapshotId !== 'string' || !HASH.test(doc.baseSnapshotId)) addErr(errors, 'BAD_HASH', 'baseSnapshotId must be sha256');
  if (RESULT_STATUSES.indexOf(doc.status) === -1) addErr(errors, 'UNKNOWN_STATUS', 'status invalid: ' + doc.status);
  if (!isStr(doc.summary)) addErr(errors, 'MISSING_FIELD', 'summary required');
  if (!Array.isArray(doc.claims)) addErr(errors, 'FIELD_TYPE', 'claims must be an array');
  else {
    doc.claims.forEach((c, i) => {
      const where = 'claims[' + i + ']';
      if (!isObj(c)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, c, ['id', 'text', 'anchors', 'strength']);
      if (!isStr(c.text)) addErr(errors, 'MISSING_FIELD', where + '.text required');
      if (c.id !== undefined && typeof c.id !== 'string') addErr(errors, 'FIELD_TYPE', where + '.id must be string');
      if (!isStrArray(c.anchors)) addErr(errors, 'FIELD_TYPE', where + '.anchors must be strings');
      if (['inferred', 'weak', 'strong', 'confirmed'].indexOf(c.strength) === -1) addErr(errors, 'FIELD_TYPE', where + '.strength invalid');
      if (Array.isArray(c.anchors) && c.anchors.length === 0 && c.strength !== 'inferred') {
        addErr(errors, 'UNANCHORED_CLAIM', where + ' has no anchor so strength must be inferred');
      }
    });
  }
  if (!Array.isArray(doc.artifacts)) addErr(errors, 'FIELD_TYPE', 'artifacts must be an array');
  else {
    doc.artifacts.forEach((a, i) => {
      const where = 'artifacts[' + i + ']';
      if (!isObj(a)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, a, ['path', 'sha256', 'change']);
      if (!safePath(a.path)) addErr(errors, 'BAD_PATH', where + '.path invalid');
      if (a.sha256 !== undefined && (typeof a.sha256 !== 'string' || !HASH.test(a.sha256))) addErr(errors, 'BAD_HASH', where + '.sha256 must be sha256');
      if (['added', 'modified', 'deleted'].indexOf(a.change) === -1) addErr(errors, 'FIELD_TYPE', where + '.change invalid');
    });
  }
  if (!Array.isArray(doc.proposedChanges)) addErr(errors, 'FIELD_TYPE', 'proposedChanges must be an array');
  else {
    doc.proposedChanges.forEach((p, i) => {
      const where = 'proposedChanges[' + i + ']';
      if (!isObj(p)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, p, ['changeId', 'target', 'diffHash', 'summary']);
      if (!isStr(p.target) || !isStr(p.summary)) addErr(errors, 'MISSING_FIELD', where + ' needs target/summary');
      if (p.diffHash !== undefined && (typeof p.diffHash !== 'string' || !HASH.test(p.diffHash))) addErr(errors, 'BAD_HASH', where + '.diffHash must be sha256');
    });
  }
  if (!Array.isArray(doc.testsRun)) addErr(errors, 'FIELD_TYPE', 'testsRun must be an array');
  else {
    doc.testsRun.forEach((t, i) => {
      const where = 'testsRun[' + i + ']';
      if (!isObj(t)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      if ('result' in t) addErr(errors, 'SELF_REPORTED_PASS', where + ' may not self-report result; use claimedResult');
      fieldErrors(errors, t, ['testId', 'runId', 'reportFile', 'artifactDigest', 'sourceFile', 'sourceHash', 'claimedResult', 'verification', 'verifiedBy', 'hostRunId']);
      if (typeof t.testId !== 'string' || !TESTID.test(t.testId)) addErr(errors, 'BAD_TESTS_RUN', where + '.testId invalid');
      if (typeof t.runId !== 'string' || !RUN.test(t.runId)) addErr(errors, 'BAD_TESTS_RUN', where + '.runId invalid');
      if (!safePath(t.reportFile)) addErr(errors, 'BAD_PATH', where + '.reportFile invalid');
      if (!safePath(t.sourceFile)) addErr(errors, 'BAD_PATH', where + '.sourceFile invalid');
      if (typeof t.artifactDigest !== 'string' || !HASH.test(t.artifactDigest)) addErr(errors, 'BAD_HASH', where + '.artifactDigest invalid');
      if (typeof t.sourceHash !== 'string' || !HASH.test(t.sourceHash)) addErr(errors, 'BAD_HASH', where + '.sourceHash invalid');
      if (['passed', 'failed', 'error', 'skipped'].indexOf(t.claimedResult) === -1) addErr(errors, 'BAD_TESTS_RUN', where + '.claimedResult invalid');
      if (['pending', 'host-verified'].indexOf(t.verification) === -1) addErr(errors, 'BAD_TESTS_RUN', where + '.verification invalid');
      if (t.verification === 'host-verified') {
        if (!isStr(t.verifiedBy) || t.verifiedBy.indexOf('host:') !== 0 || typeof t.hostRunId !== 'string' || !RUN.test(t.hostRunId)) {
          addErr(errors, 'VERIFICATION_MISSING', where + ' host-verified needs verifiedBy host: and hostRunId');
        }
      }
    });
  }
  if (!isStrArray(doc.blockedBy)) addErr(errors, 'FIELD_TYPE', 'blockedBy must be strings');
  if (doc.notes !== undefined && typeof doc.notes !== 'string') addErr(errors, 'FIELD_TYPE', 'notes must be string');
  if (typeof doc.createdAt !== 'string' || !ISO.test(doc.createdAt)) addErr(errors, 'FIELD_TYPE', 'createdAt invalid');
  return errors;
}

// ── actor/v1 ────────────────────────────────────────────────────────────────

const ACTOR_FIELDS = ['schema', 'actorId', 'kind', 'displayName', 'roles', 'trustDomain', 'keyId', 'publicKey', 'parentActorId', 'createdAt', 'signature'];
const ACTOR_ROLES = ['owner', 'reviewer', 'contributor', 'reader'];

function validateActor(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'actor must be an object'); return errors; }
  fieldErrors(errors, doc, ACTOR_FIELDS);
  if (doc.schema !== 'actor/v1') addErr(errors, 'SCHEMA', 'schema must be actor/v1');
  if (typeof doc.actorId !== 'string' || !ACTOR.test(doc.actorId)) addErr(errors, 'BAD_ID', 'actorId invalid');
  if (['human', 'agent'].indexOf(doc.kind) === -1) addErr(errors, 'KIND_MISMATCH', 'kind must be human/agent');
  else if (typeof doc.actorId === 'string') {
    const expected = doc.actorId.indexOf('human_') === 0 ? 'human' : 'agent';
    if (doc.kind !== expected) addErr(errors, 'KIND_MISMATCH', 'kind does not match actorId prefix');
  }
  if (!isStr(doc.displayName)) addErr(errors, 'MISSING_FIELD', 'displayName required');
  if (!isStr(doc.trustDomain)) addErr(errors, 'MISSING_FIELD', 'trustDomain required');
  if (!Array.isArray(doc.roles) || doc.roles.length === 0) addErr(errors, 'UNKNOWN_ROLE', 'roles must be non-empty');
  else {
    const seen = new Set();
    for (const role of doc.roles) {
      if (ACTOR_ROLES.indexOf(role) === -1) addErr(errors, 'UNKNOWN_ROLE', 'unknown role: ' + role);
      if (seen.has(role)) addErr(errors, 'DUPLICATE_ROLE', 'duplicate role: ' + role);
      seen.add(role);
    }
  }
  const hasKeyId = doc.keyId !== null && doc.keyId !== undefined;
  const hasPub = doc.publicKey !== null && doc.publicKey !== undefined;
  if (hasKeyId !== hasPub) addErr(errors, 'BAD_KEY', 'keyId and publicKey must appear together');
  if (hasKeyId && (typeof doc.keyId !== 'string' || !KEYID.test(doc.keyId))) addErr(errors, 'BAD_KEY', 'keyId invalid');
  if (hasPub) {
    if (typeof doc.publicKey !== 'string' || !BASE64URL.test(doc.publicKey) || doc.publicKey.length !== 43) addErr(errors, 'BAD_KEY', 'publicKey must be base64url 32 bytes');
  }
  if (doc.parentActorId !== null && doc.parentActorId !== undefined && (typeof doc.parentActorId !== 'string' || !ACTOR.test(doc.parentActorId))) {
    addErr(errors, 'BAD_ID', 'parentActorId invalid');
  }
  if (typeof doc.createdAt !== 'string' || !ISO.test(doc.createdAt)) addErr(errors, 'BAD_TIME', 'createdAt invalid');
  if (doc.signature !== null && doc.signature !== undefined) {
    validateSignatureShape(doc.signature, errors, 'signature');
    if (isObj(doc.signature) && doc.signature.keyId !== doc.keyId) addErr(errors, 'BAD_SIGNATURE', 'signature.keyId must equal actor.keyId');
  }
  return errors;
}

// ── provider-abi/v1 ─────────────────────────────────────────────────────────

const PROV_FIELDS = ['abi', 'id', 'version', 'entry', 'runtime', 'inputs', 'outputs', 'deterministic', 'maxStrength', 'sandbox', 'limits'];
const V5_NODE_TYPES = ['Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision', 'Commit', 'Test', 'Workflow', 'Symbol', 'Hypothesis', 'Impact', 'Rule', 'Conflict'];
const V5_EDGE_TYPES = ['affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates', 'supersedes', 'corrects', 'implements', 'assumed-in', 'declared', 'hypothetical', 'predicts', 'conflicts-with'];
const V5_STATUSES = ['active', 'ended', 'corrected', 'superseded', 'uncertain', 'draft', 'stale', 'declared', 'unverified', 'unresolved', 'blocked', 'hypothetical', 'retracted', 'open', 'resolved', 'dismissed'];
const V5_STRENGTHS = ['unknown', 'inferred', 'weak', 'strong', 'verified'];

function validateProviderAbi(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'provider manifest must be an object'); return errors; }
  for (const key of Object.keys(doc)) {
    if (key === 'digest') addErr(errors, 'MANIFEST_DIGEST_FORBIDDEN', 'provider.json must not carry digest; use providers.lock.json');
    else if (PROV_FIELDS.indexOf(key) === -1) addErr(errors, 'UNKNOWN_FIELD', 'unknown provider field: ' + key);
  }
  if (doc.abi !== 'provider-abi/v1') addErr(errors, 'ABI', 'abi must be provider-abi/v1');
  if (typeof doc.id !== 'string' || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/.test(doc.id)) addErr(errors, 'BAD_ID', 'id must be dot-separated lowercase identifier');
  if (typeof doc.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(doc.version)) addErr(errors, 'BAD_VERSION', 'version must be x.y.z');
  if (!safePath(doc.entry) || !/\.js$/.test(doc.entry || '')) addErr(errors, 'BAD_ENTRY', 'entry must be a safe relative .js path');
  if (doc.runtime !== 'node') addErr(errors, 'BAD_RUNTIME', 'runtime must be node');
  if (!Array.isArray(doc.inputs)) addErr(errors, 'BAD_INPUTS', 'inputs must be an array');
  else {
    doc.inputs.forEach((input, i) => {
      const where = 'inputs[' + i + ']';
      if (!isObj(input)) { addErr(errors, 'BAD_INPUTS', where + ' must be an object'); return; }
      fieldErrors(errors, input, ['role', 'glob', 'maxBytes']);
      if (!isStr(input.role) || !isStr(input.glob)) addErr(errors, 'BAD_INPUTS', where + ' needs role/glob');
      if (!isInt(input.maxBytes, 1)) addErr(errors, 'BAD_INPUTS', where + '.maxBytes must be positive integer');
    });
  }
  if (!isObj(doc.outputs)) addErr(errors, 'BAD_OUTPUTS', 'outputs required');
  else {
    fieldErrors(errors, doc.outputs, ['nodeTypes', 'edgeTypes']);
    if (!isStrArray(doc.outputs.nodeTypes) || doc.outputs.nodeTypes.some((t) => V5_NODE_TYPES.indexOf(t) === -1)) addErr(errors, 'BAD_OUTPUTS', 'outputs.nodeTypes must be v5 node types');
    if (!isStrArray(doc.outputs.edgeTypes) || doc.outputs.edgeTypes.some((t) => V5_EDGE_TYPES.indexOf(t) === -1)) addErr(errors, 'BAD_OUTPUTS', 'outputs.edgeTypes must be v5 edge types');
  }
  if (doc.deterministic !== true) addErr(errors, 'NOT_DETERMINISTIC', 'deterministic must be true');
  if (['inferred', 'weak', 'strong'].indexOf(doc.maxStrength) === -1) addErr(errors, 'UNKNOWN_STRENGTH', 'maxStrength must be inferred/weak/strong');
  if (doc.sandbox !== 'worker') addErr(errors, 'BAD_SANDBOX', 'sandbox must be worker');
  if (!isObj(doc.limits)) addErr(errors, 'BAD_LIMITS', 'limits required');
  else {
    fieldErrors(errors, doc.limits, ['timeoutMs', 'maxNodes', 'maxEdges', 'maxOutputBytes', 'maxRssMb']);
    for (const key of ['timeoutMs', 'maxNodes', 'maxEdges', 'maxOutputBytes', 'maxRssMb']) {
      if (!isInt(doc.limits[key], 1)) addErr(errors, 'BAD_LIMITS', 'limits.' + key + ' must be positive integer');
    }
  }
  return errors;
}

// ── test-evidence/v1 ────────────────────────────────────────────────────────

const TE_FIELDS = ['schema', 'runId', 'actor', 'artifactDigest', 'sourceFile', 'sourceHash', 'format', 'recordedAt', 'tests', 'coverage', 'verifies', 'warnings'];
const TE_RESULTS = ['passed', 'failed', 'error', 'skipped'];
const TE_VERIFY_BASIS = ['ingested-result', 'explicit-ingested-binding'];

function validateTestEvidence(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'test evidence must be an object'); return errors; }
  fieldErrors(errors, doc, TE_FIELDS);
  if (doc.schema !== 'test-evidence/v1') addErr(errors, 'SCHEMA', 'schema must be test-evidence/v1');
  if (typeof doc.runId !== 'string' || !RUN.test(doc.runId)) addErr(errors, 'BAD_ID', 'runId must be run_<24hex>');
  if (!isStr(doc.actor)) addErr(errors, 'MISSING_FIELD', 'actor required');
  if (typeof doc.artifactDigest !== 'string' || !HASH.test(doc.artifactDigest)) addErr(errors, 'BAD_HASH', 'artifactDigest must be sha256');
  if (!safePath(doc.sourceFile)) addErr(errors, 'BAD_PATH', 'sourceFile must be safe path');
  if (typeof doc.sourceHash !== 'string' || !HASH.test(doc.sourceHash)) addErr(errors, 'BAD_HASH', 'sourceHash must be sha256');
  if (['junit', 'tap', 'coverage'].indexOf(doc.format) === -1) addErr(errors, 'UNKNOWN_FORMAT', 'format invalid');
  if (typeof doc.recordedAt !== 'string' || !ISO.test(doc.recordedAt)) addErr(errors, 'BAD_TIME', 'recordedAt invalid');
  const testIds = new Set();
  if (!Array.isArray(doc.tests)) addErr(errors, 'FIELD_TYPE', 'tests must be an array');
  else {
    doc.tests.forEach((t, i) => {
      const where = 'tests[' + i + ']';
      if (!isObj(t)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, t, ['classname', 'name', 'result', 'durationMs', 'testId']);
      if (typeof t.classname !== 'string') addErr(errors, 'FIELD_TYPE', where + '.classname must be string');
      if (!isStr(t.name)) addErr(errors, 'MISSING_FIELD', where + '.name required');
      if (TE_RESULTS.indexOf(t.result) === -1) addErr(errors, 'UNKNOWN_RESULT', where + '.result invalid');
      if (t.durationMs !== null && !isInt(t.durationMs, 0)) addErr(errors, 'FIELD_TYPE', where + '.durationMs must be non-negative integer or null');
      if (typeof t.testId !== 'string' || !TESTID.test(t.testId)) addErr(errors, 'BAD_ID', where + '.testId invalid');
      else {
        if (typeof doc.runId === 'string' && typeof t.classname === 'string' && typeof t.name === 'string') {
          const expected = 'test:' + doc.runId + '/' + sha256Hex(t.classname + '\u0000' + t.name).slice(0, 16);
          if (t.testId !== expected) addErr(errors, 'TEST_ID_MISMATCH', where + '.testId does not match classname/name');
        }
        if (testIds.has(t.testId)) addErr(errors, 'UNKNOWN_TEST', where + ' duplicate testId ' + t.testId);
        testIds.add(t.testId);
      }
    });
  }
  if (doc.coverage !== undefined) {
    if (!isObj(doc.coverage)) addErr(errors, 'BAD_COVERAGE', 'coverage must be an object');
    else {
      fieldErrors(errors, doc.coverage, ['files']);
      if (!isObj(doc.coverage.files)) addErr(errors, 'BAD_COVERAGE', 'coverage.files must be an object');
      else {
        for (const file of Object.keys(doc.coverage.files)) {
          if (!safePath(file)) addErr(errors, 'BAD_PATH', 'coverage file path invalid: ' + file);
          if (typeof doc.coverage.files[file] !== 'boolean') addErr(errors, 'BAD_COVERAGE', 'coverage values must be booleans');
        }
      }
    }
  }
  if (!Array.isArray(doc.verifies)) addErr(errors, 'FIELD_TYPE', 'verifies must be an array');
  else {
    doc.verifies.forEach((v, i) => {
      const where = 'verifies[' + i + ']';
      if (!isObj(v)) { addErr(errors, 'BAD_VERIFIES', where + ' must be an object'); return; }
      fieldErrors(errors, v, ['testId', 'claimId', 'basis']);
      if (typeof v.testId !== 'string' || !testIds.has(v.testId)) addErr(errors, 'UNKNOWN_TEST', where + '.testId unknown');
      if (!isStr(v.claimId)) addErr(errors, 'BAD_VERIFIES', where + '.claimId required');
      if (TE_VERIFY_BASIS.indexOf(v.basis) === -1) addErr(errors, 'BAD_VERIFIES', where + '.basis must be ingested-result or explicit-ingested-binding');
    });
  }
  if (!isStrArray(doc.warnings)) addErr(errors, 'FIELD_TYPE', 'warnings must be strings');
  return errors;
}

// ── test-select/v1 ──────────────────────────────────────────────────────────

const TS_FIELDS = ['schema', 'base', 'head', 'snapshot', 'mustRun', 'unknownCoverage', 'skipped', 'truncated', 'fallback', 'confidence', 'reason'];
const TS_CONF = ['high', 'medium', 'low'];
const PASS_PROMISES = ['will pass', 'guaranteed pass', '会通过', '一定通过'];

function collectStrings(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (isObj(value)) Object.keys(value).forEach((k) => collectStrings(value[k], out));
  return out;
}

function validateTestSelect(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'test-select must be an object'); return errors; }
  fieldErrors(errors, doc, TS_FIELDS);
  if (doc.schema !== 'test-select/v1') addErr(errors, 'SCHEMA', 'schema must be test-select/v1');
  if (!isStr(doc.base) || !isStr(doc.head)) addErr(errors, 'MISSING_FIELD', 'base/head required');
  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot required');
  else {
    fieldErrors(errors, doc.snapshot, ['sourceSnapshotHash', 'graphRoot']);
    for (const key of ['sourceSnapshotHash', 'graphRoot']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
  }
  const seenIds = new Set();
  const checkList = (field, fields, idField) => {
    if (!Array.isArray(doc[field])) { addErr(errors, 'FIELD_TYPE', field + ' must be an array'); return; }
    doc[field].forEach((item, i) => {
      const where = field + '[' + i + ']';
      if (!isObj(item)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, item, fields);
      if (field === 'unknownCoverage') {
        if (!safePath(item.file)) addErr(errors, 'BAD_PATH', where + '.file invalid');
        if (!isStr(item.reason)) addErr(errors, 'MISSING_FIELD', where + '.reason required');
      } else {
        if (typeof item.testId !== 'string' || !TESTID.test(item.testId)) addErr(errors, 'BAD_TEST_ID', where + '.testId invalid');
        else {
          if (seenIds.has(item.testId)) addErr(errors, 'DUPLICATE_TEST', where + ' duplicates ' + item.testId);
          seenIds.add(item.testId);
        }
        if (!isStr(item.label) || !isStr(item.reason)) addErr(errors, 'MISSING_FIELD', where + ' needs label/reason');
        if (field === 'mustRun' && !isStrArray(item.via)) addErr(errors, 'FIELD_TYPE', where + '.via must be strings');
      }
    });
  };
  checkList('mustRun', ['testId', 'label', 'reason', 'via']);
  checkList('skipped', ['testId', 'label', 'reason']);
  checkList('unknownCoverage', ['file', 'reason']);
  if (typeof doc.truncated !== 'boolean') addErr(errors, 'FIELD_TYPE', 'truncated must be boolean');
  if (doc.fallback !== null && doc.fallback !== 'run-all') addErr(errors, 'BAD_FALLBACK', 'fallback must be null or run-all');
  if (TS_CONF.indexOf(doc.confidence) === -1) addErr(errors, 'UNKNOWN_CONFIDENCE', 'confidence invalid');
  if (doc.fallback === 'run-all' && doc.confidence !== 'low') addErr(errors, 'BAD_CONFIDENCE', 'fallback=run-all requires confidence=low');
  if (doc.truncated === true && doc.confidence === 'high') addErr(errors, 'BAD_CONFIDENCE', 'truncated=true cannot be high confidence');
  if (!isStr(doc.reason)) addErr(errors, 'MISSING_FIELD', 'reason required');
  for (const text of collectStrings(doc, [])) {
    const lower = text.toLowerCase();
    for (const phrase of PASS_PROMISES) {
      if (lower.indexOf(phrase) !== -1) { addErr(errors, 'PASS_PROMISE', 'output must not promise passing: ' + phrase); break; }
    }
  }
  return errors;
}

// ── conflict-node/v5 ────────────────────────────────────────────────────────

const CONFLICT_FIELDS = ['schema', 'node', 'edges'];
const NODE14 = ['id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo', 'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label'];
const EDGE13 = ['from', 'to', 'type', 'source', 'evidenceStrength', 'scope', 'recordedAt', 'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance'];
const CONFLICT_PROV_KINDS = ['divergent-assert', 'divergent-edit', 'overlapping-claim', 'import-conflict', 'refutes-cross', 'knowledge-divergence', 'decision-fork', 'outcome-contradiction', 'relation-race'];
const CONFLICT_STATUSES = ['open', 'resolved', 'dismissed', 'superseded'];

function validateConflictNode(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'conflict node wrapper must be an object'); return errors; }
  fieldErrors(errors, doc, CONFLICT_FIELDS);
  if (doc.schema !== 'conflict-node/v5') addErr(errors, 'SCHEMA', 'schema must be conflict-node/v5');
  const node = doc.node;
  const sideRefs = new Set();
  if (!isObj(node)) addErr(errors, 'MISSING_FIELD', 'node required');
  else {
    fieldErrors(errors, node, NODE14);
    if (node.type !== 'Conflict') addErr(errors, 'NOT_CONFLICT', 'node.type must be Conflict');
    if (typeof node.id !== 'string' || node.id.indexOf('conflict:') !== 0) addErr(errors, 'BAD_ID', 'node.id must start with conflict:');
    if (typeof node.contentHash !== 'string' || !HASH.test(node.contentHash)) addErr(errors, 'BAD_HASH', 'node.contentHash must be sha256');
    if (typeof node.scope !== 'string' || !node.scope) addErr(errors, 'FIELD_TYPE', 'node.scope required');
    if (CONFLICT_STATUSES.indexOf(node.status) === -1) addErr(errors, 'UNKNOWN_STATUS', 'node.status invalid');
    if (['weak', 'unknown'].indexOf(node.evidenceStrength) === -1) addErr(errors, 'WEAK_REQUIRED', 'Conflict evidenceStrength must be weak or unknown');
    if (typeof node.label !== 'string') addErr(errors, 'FIELD_TYPE', 'node.label must be string');
    if (!isObj(node.provenance)) addErr(errors, 'BAD_PROVENANCE', 'node.provenance required');
    else {
      fieldErrors(errors, node.provenance, ['kind', 'sides', 'mergeConflictId', 'planId', 'rule', 'resolution']);
      if (CONFLICT_PROV_KINDS.indexOf(node.provenance.kind) === -1) addErr(errors, 'BAD_PROVENANCE', 'provenance.kind invalid');
      if (!isStr(node.provenance.mergeConflictId) || !isStr(node.provenance.planId) || !isStr(node.provenance.rule)) {
        addErr(errors, 'BAD_PROVENANCE', 'provenance needs mergeConflictId/planId/rule');
      }
      if (!Array.isArray(node.provenance.sides) || node.provenance.sides.length < 2) addErr(errors, 'SIDES_REQUIRED', 'provenance.sides needs at least two sides');
      else {
        node.provenance.sides.forEach((side, i) => {
          const where = 'provenance.sides[' + i + ']';
          if (!isObj(side)) { addErr(errors, 'SIDES_REQUIRED', where + ' must be an object'); return; }
          fieldErrors(errors, side, ['ref', 'digest', 'actor', 'trustDomain']);
          if (!isStr(side.ref)) addErr(errors, 'SIDES_REQUIRED', where + '.ref required');
          else sideRefs.add(side.ref);
          if (typeof side.digest !== 'string' || !HASH.test(side.digest)) addErr(errors, 'BAD_PROVENANCE', where + '.digest must be sha256');
          if (!isStr(side.actor) || !isStr(side.trustDomain)) addErr(errors, 'BAD_PROVENANCE', where + ' needs actor/trustDomain');
        });
      }
      if (node.status === 'resolved') {
        if (!isObj(node.provenance.resolution)) addErr(errors, 'RESOLUTION_REQUIRED', 'resolved Conflict needs provenance.resolution');
        else {
          fieldErrors(errors, node.provenance.resolution, ['by', 'changeId', 'chosenSide', 'mergedText', 'approvedAt']);
          const r = node.provenance.resolution;
          if (!isStr(r.by) || !isStr(r.changeId) || (!isStr(r.chosenSide) && !isStr(r.mergedText))) {
            addErr(errors, 'BAD_RESOLUTION', 'resolution needs by/changeId and chosenSide or mergedText');
          }
          if (typeof r.approvedAt !== 'string' || !ISO.test(r.approvedAt)) addErr(errors, 'BAD_RESOLUTION', 'resolution.approvedAt must be ISO');
        }
      }
    }
  }
  if (!Array.isArray(doc.edges) || doc.edges.length === 0) addErr(errors, 'BAD_EDGE', 'edges must be a non-empty array');
  else {
    doc.edges.forEach((edge, i) => {
      const where = 'edges[' + i + ']';
      if (!isObj(edge)) { addErr(errors, 'BAD_EDGE', where + ' must be an object'); return; }
      fieldErrors(errors, edge, EDGE13);
      if (edge.type !== 'conflicts-with') addErr(errors, 'BAD_EDGE', where + '.type must be conflicts-with');
      if (isObj(node) && edge.from !== node.id) addErr(errors, 'EDGE_DIRECTION', where + '.from must be the Conflict node');
      if (!sideRefs.has(edge.to)) addErr(errors, 'EDGE_TARGET', where + '.to must be one of provenance.sides[].ref');
      if (['detected', 'approved'].indexOf(edge.basis) === -1) addErr(errors, 'BAD_EDGE', where + '.basis must be detected/approved');
      if (['weak', 'unknown'].indexOf(edge.evidenceStrength) === -1) addErr(errors, 'WEAK_REQUIRED', where + '.evidenceStrength must be weak or unknown');
      if (!isStr(edge.source)) addErr(errors, 'BAD_EDGE', where + '.source required');
      if (!['intra', 'cross'].includes(edge.span)) addErr(errors, 'BAD_EDGE', where + '.span invalid');
      if (!isObj(edge.provenance)) addErr(errors, 'BAD_EDGE', where + '.provenance required');
    });
  }
  return errors;
}

// ── proof-packet/v1 ─────────────────────────────────────────────────────────

const PACKET_FIELDS = ['packetVersion', 'graphSchema', 'workspaceSchema', 'canonicalization', 'graphRoot', 'leafCount', 'sourceGraphRoot', 'sourceLeafCount', 'createdAt', 'issuer', 'scope', 'selection', 'externalRefs', 'nodes', 'edges', 'proofs', 'redactions', 'frames', 'sessions', 'attestations', 'signature'];
const PROOF_ARTIFACT_FIELDS = ['schema', 'canonicalization', 'graphSchema', 'kind', 'nodeId', 'root', 'leafCount', 'index', 'leafHash', 'siblings'];
const EXCLUSION_ARTIFACT_FIELDS = ['schema', 'canonicalization', 'graphSchema', 'kind', 'nodeId', 'root', 'leafCount', 'predecessor', 'successor'];
const REDACT_REASONS = ['pii', 'secret', 'third-party', 'policy'];

function validateNodeRecord(node, errors, where) {
  if (!isObj(node)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
  fieldErrors(errors, node, NODE14);
  if (!isStr(node.id)) addErr(errors, 'MISSING_FIELD', where + '.id required');
  if (V5_NODE_TYPES.indexOf(node.type) === -1) addErr(errors, 'SCHEMA_MISMATCH', where + '.type invalid: ' + node.type);
  if (typeof node.contentHash !== 'string' || !HASH.test(node.contentHash)) addErr(errors, 'BAD_HASH', where + '.contentHash must be sha256');
  if (!isStr(node.scope)) addErr(errors, 'FIELD_TYPE', where + '.scope required');
  if (V5_STATUSES.indexOf(node.status) === -1) addErr(errors, 'SCHEMA_MISMATCH', where + '.status invalid: ' + node.status);
  if (V5_STRENGTHS.indexOf(node.evidenceStrength) === -1) addErr(errors, 'SCHEMA_MISMATCH', where + '.evidenceStrength invalid: ' + node.evidenceStrength);
  if (typeof node.label !== 'string') addErr(errors, 'FIELD_TYPE', where + '.label must be string');
}

function validateEdgeRecord(edge, errors, where) {
  if (!isObj(edge)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
  fieldErrors(errors, edge, EDGE13);
  if (!isStr(edge.from) || !isStr(edge.to)) addErr(errors, 'MISSING_FIELD', where + ' needs from/to');
  if (V5_EDGE_TYPES.indexOf(edge.type) === -1) addErr(errors, 'SCHEMA_MISMATCH', where + '.type invalid: ' + edge.type);
  if (V5_STRENGTHS.indexOf(edge.evidenceStrength) === -1) addErr(errors, 'SCHEMA_MISMATCH', where + '.evidenceStrength invalid');
  if (!isStr(edge.source)) addErr(errors, 'FIELD_TYPE', where + '.source required');
  if (['intra', 'cross'].indexOf(edge.span) === -1) addErr(errors, 'FIELD_TYPE', where + '.span invalid');
}

function compareStr(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function verifyPacketSignature(packet) {
  const sig = packet.signature;
  const unsigned = JSON.parse(JSON.stringify(packet));
  delete unsigned.signature;
  const input = Buffer.concat([
    Buffer.from('ctxproof\u0000proof-packet/v1\u0000', 'utf8'),
    canonicalBytes(unsigned),
  ]);
  const rawPub = Buffer.from(sig.publicKey, 'base64url');
  if (rawPub.length !== 32) return false;
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawPub]);
  let key;
  try {
    key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
  } catch (e) { return false; }
  try {
    return crypto.verify(null, input, key, Buffer.from(sig.sig, 'base64url'));
  } catch (e) { return false; }
}

function validateProofPacket(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'proof packet must be an object'); return errors; }
  fieldErrors(errors, doc, PACKET_FIELDS);
  if (doc.packetVersion !== 'proof-packet/v1') addErr(errors, 'PACKET_VERSION', 'packetVersion must be proof-packet/v1');
  if (doc.graphSchema !== 'node-graph/v5') addErr(errors, 'SCHEMA_MISMATCH', 'graphSchema must be node-graph/v5');
  if (doc.workspaceSchema !== 'workspace-graph/v6') addErr(errors, 'SCHEMA_MISMATCH', 'workspaceSchema must be workspace-graph/v6');
  if (doc.canonicalization !== 'canonicalization/v3') addErr(errors, 'SCHEMA_MISMATCH', 'canonicalization must be canonicalization/v3');
  if (typeof doc.graphRoot !== 'string' || !HASH.test(doc.graphRoot)) addErr(errors, 'BAD_HASH', 'graphRoot must be sha256');
  if (!isInt(doc.leafCount, 0)) addErr(errors, 'FIELD_TYPE', 'leafCount must be non-negative integer');
  if (doc.sourceGraphRoot !== null && (typeof doc.sourceGraphRoot !== 'string' || !HASH.test(doc.sourceGraphRoot))) addErr(errors, 'BAD_HASH', 'sourceGraphRoot must be sha256 or null');
  if (doc.sourceLeafCount !== null && !isInt(doc.sourceLeafCount, 0)) addErr(errors, 'FIELD_TYPE', 'sourceLeafCount must be integer or null');
  if (typeof doc.createdAt !== 'string' || !ISO.test(doc.createdAt)) addErr(errors, 'BAD_TIME', 'createdAt must be ISO-8601 with zone');
  if (!isObj(doc.issuer)) addErr(errors, 'MISSING_FIELD', 'issuer required');
  else {
    fieldErrors(errors, doc.issuer, ['actorId', 'displayName', 'workspace', 'pockets']);
    if (!isStr(doc.issuer.actorId) || !isStr(doc.issuer.displayName) || !isStr(doc.issuer.workspace)) addErr(errors, 'BAD_ISSUER', 'issuer needs actorId/displayName/workspace');
    if (!isStrArray(doc.issuer.pockets) || doc.issuer.pockets.length === 0) addErr(errors, 'BAD_ISSUER', 'issuer.pockets must be non-empty');
  }
  if (!isObj(doc.scope)) addErr(errors, 'MISSING_FIELD', 'scope required');
  else {
    fieldErrors(errors, doc.scope, ['pockets', 'asOf', 'includeDerived', 'trustDomains']);
    if (!isStrArray(doc.scope.pockets) || doc.scope.pockets.length === 0) addErr(errors, 'BAD_SCOPE', 'scope.pockets must be non-empty');
    if (doc.scope.asOf !== null && (typeof doc.scope.asOf !== 'string' || !DATE.test(doc.scope.asOf))) addErr(errors, 'BAD_SCOPE', 'scope.asOf must be YYYY-MM-DD or null');
    if (typeof doc.scope.includeDerived !== 'boolean') addErr(errors, 'BAD_SCOPE', 'scope.includeDerived must be boolean');
    if (!isStrArray(doc.scope.trustDomains)) addErr(errors, 'BAD_SCOPE', 'scope.trustDomains must be strings');
  }
  if (!isObj(doc.selection)) addErr(errors, 'MISSING_FIELD', 'selection required');
  else {
    fieldErrors(errors, doc.selection, ['policy', 'roots', 'queryDigest', 'maxHops', 'budget', 'trimmed']);
    if (doc.selection.policy !== 'minimal-sufficient-subgraph/v1') addErr(errors, 'BAD_SELECTION', 'selection.policy invalid');
    if (!isStrArray(doc.selection.roots) || doc.selection.roots.length === 0) addErr(errors, 'BAD_SELECTION', 'selection.roots must be non-empty');
    if (typeof doc.selection.queryDigest !== 'string' || !HASH.test(doc.selection.queryDigest)) addErr(errors, 'BAD_SELECTION', 'selection.queryDigest must be sha256');
    if (!isInt(doc.selection.maxHops, 0)) addErr(errors, 'BAD_SELECTION', 'selection.maxHops invalid');
    if (!isObj(doc.selection.budget) || !isInt(doc.selection.budget.maxNodes, 0) || !isInt(doc.selection.budget.maxEdges, 0)) {
      addErr(errors, 'BAD_SELECTION', 'selection.budget maxNodes/maxEdges invalid');
    } else fieldErrors(errors, doc.selection.budget, ['maxNodes', 'maxEdges']);
    if (!Array.isArray(doc.selection.trimmed)) addErr(errors, 'BAD_SELECTION', 'selection.trimmed must be an array');
  }
  if (doc.externalRefs !== undefined) {
    if (!Array.isArray(doc.externalRefs)) addErr(errors, 'FIELD_TYPE', 'externalRefs must be an array');
    else doc.externalRefs.forEach((ref, i) => {
      if (!isObj(ref) || !isStr(ref.id) || !isStr(ref.kind) || !isStr(ref.reason)) addErr(errors, 'FIELD_TYPE', 'externalRefs[' + i + '] needs id/kind/reason');
      else fieldErrors(errors, ref, ['id', 'kind', 'reason']);
    });
  }
  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  if (!Array.isArray(doc.nodes)) addErr(errors, 'FIELD_TYPE', 'nodes must be an array');
  const nodeIds = new Set();
  nodes.forEach((node, i) => {
    const where = 'nodes[' + i + ']';
    validateNodeRecord(node, errors, where);
    if (!isObj(node)) return;
    if (typeof node.id === 'string') {
      if (nodeIds.has(node.id)) addErr(errors, 'DUPLICATE_NODE', where + ' duplicate id ' + node.id);
      nodeIds.add(node.id);
      if (i > 0 && isObj(nodes[i - 1]) && typeof nodes[i - 1].id === 'string' && compareStr(nodes[i - 1].id, node.id) >= 0) {
        addErr(errors, 'NODE_ORDER', where + ' is not sorted by id');
      }
    }
  });
  const extIds = new Set((doc.externalRefs || []).filter(isObj).map((r) => r.id));
  const edges = Array.isArray(doc.edges) ? doc.edges : [];
  if (!Array.isArray(doc.edges)) addErr(errors, 'FIELD_TYPE', 'edges must be an array');
  const edgeKeys = new Set();
  edges.forEach((edge, i) => {
    const where = 'edges[' + i + ']';
    validateEdgeRecord(edge, errors, where);
    if (!isObj(edge)) return;
    const key = [edge.from, edge.to, edge.type].join('|');
    if (edgeKeys.has(key)) addErr(errors, 'DUPLICATE_EDGE', where + ' duplicate edge');
    edgeKeys.add(key);
    if (i > 0 && isObj(edges[i - 1])) {
      const prev = [edges[i - 1].from, edges[i - 1].to, edges[i - 1].type].join('|');
      if (compareStr(prev, key) >= 0) addErr(errors, 'EDGE_ORDER', where + ' is not sorted');
    }
    if (typeof edge.from === 'string' && !nodeIds.has(edge.from) && !extIds.has(edge.from)) addErr(errors, 'EDGE_DANGLING', where + '.from not in nodes/externalRefs');
    if (typeof edge.to === 'string' && !nodeIds.has(edge.to) && !extIds.has(edge.to)) addErr(errors, 'EDGE_DANGLING', where + '.to not in nodes/externalRefs');
  });
  const proofIds = new Set();
  if (!Array.isArray(doc.proofs)) addErr(errors, 'FIELD_TYPE', 'proofs must be an array');
  else {
    doc.proofs.forEach((p, i) => {
      const where = 'proofs[' + i + ']';
      if (!isObj(p)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, p, ['kind', 'nodeId', 'artifact']);
      if (p.kind !== 'inclusion') addErr(errors, 'PROOF_MISMATCH', where + '.kind must be inclusion');
      if (!isStr(p.nodeId)) addErr(errors, 'PROOF_MISMATCH', where + '.nodeId required');
      else if (!nodeIds.has(p.nodeId)) addErr(errors, 'PROOF_MISMATCH', where + ' proves a node not in nodes');
      else if (proofIds.has(p.nodeId)) addErr(errors, 'PROOF_MISMATCH', where + ' duplicate proof for ' + p.nodeId);
      else proofIds.add(p.nodeId);
      const a = p.artifact;
      if (!isObj(a)) { addErr(errors, 'PROOF_INVALID', where + '.artifact required'); return; }
      fieldErrors(errors, a, PROOF_ARTIFACT_FIELDS);
      if (a.schema !== 'graph-proof/v1' || a.kind !== 'inclusion') addErr(errors, 'PROOF_INVALID', where + '.artifact schema/kind invalid');
      if (a.canonicalization !== 'canonicalization/v3' || a.graphSchema !== 'node-graph/v5') addErr(errors, 'PROOF_INVALID', where + '.artifact version invalid');
      if (a.nodeId !== p.nodeId) addErr(errors, 'PROOF_INVALID', where + '.artifact.nodeId mismatch');
      if (a.root !== doc.graphRoot) addErr(errors, 'PROOF_INVALID', where + '.artifact.root must equal graphRoot');
      if (a.leafCount !== doc.leafCount) addErr(errors, 'PROOF_INVALID', where + '.artifact.leafCount must equal packet leafCount');
      if (!isInt(a.index, 0) || !isInt(a.leafCount, 0) || a.index >= a.leafCount) addErr(errors, 'PROOF_INVALID', where + '.artifact.index out of range');
      if (typeof a.leafHash !== 'string' || !HASH.test(a.leafHash)) addErr(errors, 'PROOF_INVALID', where + '.artifact.leafHash invalid');
      let siblingsOk = Array.isArray(a.siblings);
      if (siblingsOk) {
        for (let si = 0; si < a.siblings.length; si++) {
          if (!(si in a.siblings) || typeof a.siblings[si] !== 'string' || !HASH.test(a.siblings[si])) { siblingsOk = false; break; }
        }
      }
      if (!siblingsOk) addErr(errors, 'PROOF_INVALID', where + '.artifact.siblings invalid');
      else if (isInt(a.leafCount, 0) && a.siblings.length !== expectedDepth(a.leafCount)) addErr(errors, 'PROOF_INVALID', where + '.artifact.siblings length mismatch');
    });
    for (const id of nodeIds) if (!proofIds.has(id)) addErr(errors, 'PROOF_MISSING', 'node ' + id + ' has no inclusion proof');
  }
  const redactedIds = new Set();
  if (!Array.isArray(doc.redactions)) addErr(errors, 'FIELD_TYPE', 'redactions must be an array');
  else {
    doc.redactions.forEach((r, i) => {
      const where = 'redactions[' + i + ']';
      if (!isObj(r)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, r, ['nodeId', 'reason', 'exclusionProof']);
      if (!isStr(r.nodeId)) addErr(errors, 'MISSING_FIELD', where + '.nodeId required');
      else {
        if (nodeIds.has(r.nodeId)) addErr(errors, 'REDACTION_LEAK', where + ' redacted node is still present');
        redactedIds.add(r.nodeId);
      }
      if (REDACT_REASONS.indexOf(r.reason) === -1) addErr(errors, 'FIELD_TYPE', where + '.reason invalid');
      const ex = r.exclusionProof;
      if (!isObj(ex)) { addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof required'); return; }
      fieldErrors(errors, ex, EXCLUSION_ARTIFACT_FIELDS);
      if (ex.schema !== 'graph-proof/v1' || ex.kind !== 'exclusion') addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof schema/kind invalid');
      if (ex.canonicalization !== 'canonicalization/v3' || ex.graphSchema !== 'node-graph/v5') addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof version invalid');
      if (ex.nodeId !== r.nodeId) addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof.nodeId mismatch');
      if (ex.root !== doc.graphRoot) addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof.root must equal graphRoot');
      if (ex.leafCount !== doc.leafCount) addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof.leafCount must equal packet leafCount');
      if (!isObj(ex.predecessor) || !isObj(ex.successor)) addErr(errors, 'EXCLUSION_INVALID', where + '.exclusionProof needs predecessor/successor');
    });
  }
  for (const edge of edges) {
    if (isObj(edge) && (redactedIds.has(edge.from) || redactedIds.has(edge.to))) {
      addErr(errors, 'REDACTION_LEAK', 'edge still references a redacted node: ' + edge.from + ' → ' + edge.to);
    }
  }
  const payloadCheck = (list, field) => {
    if (!Array.isArray(doc[field])) { addErr(errors, 'FIELD_TYPE', field + ' must be an array'); return; }
    doc[field].forEach((item, i) => {
      const where = field + '[' + i + ']';
      if (!isObj(item) || !isObj(item.body)) { addErr(errors, 'FIELD_TYPE', where + ' needs body'); return; }
      if (field === 'frames') {
        fieldErrors(errors, item, ['frameId', 'schema', 'body', 'digest']);
        if (typeof item.frameId !== 'string' || !FRAME.test(item.frameId)) addErr(errors, 'BAD_ID', where + '.frameId invalid');
        if (item.schema !== 'context-frame/v1') addErr(errors, 'SCHEMA_MISMATCH', where + '.schema invalid');
      } else {
        fieldErrors(errors, item, ['taskId', 'schema', 'body', 'digest']);
        if (typeof item.taskId !== 'string' || !TASK.test(item.taskId)) addErr(errors, 'BAD_ID', where + '.taskId invalid');
        if (item.schema !== 'session-capsule/v1') addErr(errors, 'SCHEMA_MISMATCH', where + '.schema invalid');
      }
      if (typeof item.digest !== 'string' || !HASH.test(item.digest)) addErr(errors, 'BAD_HASH', where + '.digest must be sha256');
      else {
        let expected;
        try { expected = bytesDigestOf(item.body); } catch (e) { addErr(errors, 'PAYLOAD_DIGEST', where + '.body is not canonicalizable'); return; }
        if (item.digest !== expected) addErr(errors, 'PAYLOAD_DIGEST', where + '.digest does not match body');
      }
    });
  };
  payloadCheck(doc.frames, 'frames');
  payloadCheck(doc.sessions, 'sessions');
  if (!isObj(doc.attestations)) addErr(errors, 'MISSING_FIELD', 'attestations required');
  else {
    fieldErrors(errors, doc.attestations, ['coverage', 'receipts']);
    if (doc.attestations.coverage !== null && !isObj(doc.attestations.coverage)) addErr(errors, 'FIELD_TYPE', 'attestations.coverage must be null or object');
    if (!Array.isArray(doc.attestations.receipts)) addErr(errors, 'FIELD_TYPE', 'attestations.receipts must be an array');
  }
  if (doc.signature !== undefined) {
    const sig = doc.signature;
    if (!isObj(sig)) addErr(errors, 'BAD_SIGNATURE', 'signature must be an object');
    else {
      fieldErrors(errors, sig, ['alg', 'keyId', 'publicKey', 'sig']);
      if (sig.alg !== 'Ed25519') addErr(errors, 'BAD_SIGNATURE', 'signature.alg must be Ed25519');
      if (typeof sig.keyId !== 'string' || !KEYID.test(sig.keyId)) addErr(errors, 'BAD_SIGNATURE', 'signature.keyId invalid');
      if (typeof sig.publicKey !== 'string' || !BASE64URL.test(sig.publicKey) || sig.publicKey.length !== 43) addErr(errors, 'BAD_SIGNATURE', 'signature.publicKey must be base64url 32 bytes');
      if (typeof sig.sig !== 'string' || !BASE64URL.test(sig.sig) || sig.sig.length !== 86) addErr(errors, 'BAD_SIGNATURE', 'signature.sig must be base64url 64 bytes');
      if (typeof sig.publicKey === 'string' && BASE64URL.test(sig.publicKey) && sig.publicKey.length === 43) {
        const rawPub = Buffer.from(sig.publicKey, 'base64url');
        const expectedKeyId = 'ed25519:' + crypto.createHash('sha256').update(rawPub).digest('hex').slice(0, 16);
        if (sig.keyId !== expectedKeyId) addErr(errors, 'BAD_SIGNATURE', 'signature.keyId does not match publicKey');
      }
      if (errors.length === 0 && !verifyPacketSignature(doc)) addErr(errors, 'SIGNATURE_INVALID', 'Ed25519 signature does not verify over unsigned packet');
    }
  }
  return errors;
}

// ── proof-selection/v1 ──────────────────────────────────────────────────────

const SEL_FIELDS = ['schema', 'policy', 'roots', 'queryDigest', 'maxHops', 'closure', 'minimized', 'trimmed', 'result', 'budget', 'deterministic'];

function validateProofSelection(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'proof selection must be an object'); return errors; }
  fieldErrors(errors, doc, SEL_FIELDS);
  if (doc.schema !== 'proof-selection/v1') addErr(errors, 'SCHEMA', 'schema must be proof-selection/v1');
  if (doc.policy !== 'minimal-sufficient-subgraph/v1') addErr(errors, 'BAD_POLICY', 'policy invalid');
  if (!isStrArray(doc.roots) || doc.roots.length === 0) addErr(errors, 'MISSING_FIELD', 'roots must be non-empty strings');
  if (typeof doc.queryDigest !== 'string' || !HASH.test(doc.queryDigest)) addErr(errors, 'BAD_HASH', 'queryDigest must be sha256');
  if (!isInt(doc.maxHops, 0)) addErr(errors, 'FIELD_TYPE', 'maxHops must be non-negative integer');
  if (doc.deterministic !== true) addErr(errors, 'NOT_DETERMINISTIC', 'deterministic must be true');

  const checkGraph = (g, label) => {
    if (!isObj(g) || !isStrArray(g.nodes) || !Array.isArray(g.edges)) { addErr(errors, 'FIELD_TYPE', label + ' needs nodes/edges'); return null; }
    fieldErrors(errors, g, ['nodes', 'edges']);
    const nodeSet = new Set();
    g.nodes.forEach((id, i) => {
      if (!isStr(id)) addErr(errors, 'FIELD_TYPE', label + '.nodes[' + i + '] must be string');
      else {
        if (nodeSet.has(id)) addErr(errors, 'DUPLICATE_NODE', label + ' duplicate node ' + id);
        nodeSet.add(id);
        if (i > 0 && compareStr(g.nodes[i - 1], id) >= 0) addErr(errors, 'NODE_ORDER', label + '.nodes must be sorted');
      }
    });
    const edgeKeys = new Set();
    g.edges.forEach((e, i) => {
      const where = label + '.edges[' + i + ']';
      if (!isObj(e)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, e, ['from', 'to', 'type']);
      if (!isStr(e.from) || !isStr(e.to) || !isStr(e.type)) { addErr(errors, 'FIELD_TYPE', where + ' needs from/to/type'); return; }
      if (!nodeSet.has(e.from) || !nodeSet.has(e.to)) addErr(errors, 'EDGE_DANGLING', where + ' endpoints must be in nodes');
      const key = [e.from, e.to, e.type].join('|');
      if (edgeKeys.has(key)) addErr(errors, 'DUPLICATE_EDGE', where + ' duplicate edge');
      edgeKeys.add(key);
      if (i > 0 && isObj(g.edges[i - 1]) && isStr(g.edges[i - 1].from)) {
        const prev = [g.edges[i - 1].from, g.edges[i - 1].to, g.edges[i - 1].type].join('|');
        if (compareStr(prev, key) >= 0) addErr(errors, 'EDGE_ORDER', where + ' not sorted');
      }
    });
    return nodeSet;
  };
  const closureNodes = checkGraph(doc.closure, 'closure');
  const resultNodes = checkGraph(doc.result, 'result');
  if (!isObj(doc.minimized)) addErr(errors, 'MISSING_FIELD', 'minimized required');
  else {
    fieldErrors(errors, doc.minimized, ['removed', 'verdictUnchanged']);
    if (!isStrArray(doc.minimized.removed)) addErr(errors, 'FIELD_TYPE', 'minimized.removed must be strings');
    else if (resultNodes) {
      for (const id of doc.minimized.removed) if (resultNodes.has(id)) addErr(errors, 'REMOVED_PRESENT', 'removed node still in result: ' + id);
    }
    if (doc.minimized.verdictUnchanged !== true) addErr(errors, 'FIELD_TYPE', 'minimized.verdictUnchanged must be true');
  }
  if (!Array.isArray(doc.trimmed)) addErr(errors, 'FIELD_TYPE', 'trimmed must be an array');
  else {
    doc.trimmed.forEach((t, i) => {
      const where = 'trimmed[' + i + ']';
      if (!isObj(t)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, t, ['nodeId', 'reason']);
      if (!isStr(t.nodeId)) addErr(errors, 'MISSING_FIELD', where + '.nodeId required');
      else if (resultNodes && resultNodes.has(t.nodeId)) addErr(errors, 'TRIMMED_PRESENT', where + ' trimmed node still in result');
      if (t.reason !== 'budget') addErr(errors, 'FIELD_TYPE', where + '.reason must be budget');
    });
  }
  if (!isObj(doc.budget)) addErr(errors, 'MISSING_FIELD', 'budget required');
  else {
    fieldErrors(errors, doc.budget, ['maxNodes', 'maxEdges', 'usedNodes', 'usedEdges']);
    const b = doc.budget;
    if (!isInt(b.maxNodes, 0) || !isInt(b.maxEdges, 0) || !isInt(b.usedNodes, 0) || !isInt(b.usedEdges, 0)) addErr(errors, 'BAD_BUDGET', 'budget fields must be non-negative integers');
    else if (isObj(doc.result)) {
      if (b.usedNodes !== doc.result.nodes.length || b.usedEdges !== doc.result.edges.length) addErr(errors, 'BAD_BUDGET', 'used counts must match result');
      if (b.usedNodes > b.maxNodes || b.usedEdges > b.maxEdges) addErr(errors, 'BUDGET_EXCEEDED', 'result exceeds budget');
    }
  }
  if (closureNodes && resultNodes) {
    for (const id of resultNodes) if (!closureNodes.has(id)) addErr(errors, 'FIELD_TYPE', 'result node not in closure: ' + id);
  }
  return errors;
}

// ── 注册表与用例 ────────────────────────────────────────────────────────────

const CONTRACTS_40 = [
  { name: 'cir', validate: validateCir },
  { name: 'obligation', validate: validateObligation },
  { name: 'coverage-certificate', validate: validateCoverageCertificate },
  { name: 'context-frame', validate: validateContextFrame },
  { name: 'model-profile', validate: validateModelProfile },
  { name: 'layout-plan', validate: validateLayoutPlan },
  { name: 'task-state', validate: validateTaskState },
  { name: 'continuity-certificate', validate: validateContinuityCertificate },
  { name: 'journal-event', validate: validateJournalEvent },
  { name: 'memory-op', validate: validateMemoryOp },
  { name: 'merge-plan', validate: validateMergePlan },
  { name: 'merge-proof', validate: validateMergeProof },
  { name: 'agent-cap', validate: validateAgentCap },
  { name: 'agent-result', validate: validateAgentResult },
  { name: 'actor', validate: validateActor },
  { name: 'provider-abi', validate: validateProviderAbi },
  { name: 'test-evidence', validate: validateTestEvidence },
  { name: 'test-select', validate: validateTestSelect },
  { name: 'conflict-node', validate: validateConflictNode },
  { name: 'proof-packet', validate: validateProofPacket },
  { name: 'proof-selection', validate: validateProofSelection },
];

test('contracts 4.0: all 21 contracts are registered with golden samples', () => {
  assert.strictEqual(CONTRACTS_40.length, 21);
  for (const c of CONTRACTS_40) {
    assert.ok(SAMPLES[c.name], 'missing sample section: ' + c.name);
    assert.ok(Array.isArray(SAMPLES[c.name].valid) && SAMPLES[c.name].valid.length > 0, c.name + ' has no valid samples');
    assert.ok(Array.isArray(SAMPLES[c.name].invalid) && SAMPLES[c.name].invalid.length > 0, c.name + ' has no invalid samples');
  }
});

test('contracts 4.0: every valid golden sample passes its validator', () => {
  for (const contract of CONTRACTS_40) {
    for (const sample of SAMPLES[contract.name].valid) {
      const errors = contract.validate(sample.doc);
      assert.deepStrictEqual(errors, [], contract.name + ' / ' + sample.name + ' should be valid but got: '
        + errors.map((e) => e.code + ' (' + e.message + ')').join('; '));
    }
  }
});

test('contracts 4.0: every invalid golden sample is rejected with the declared code', () => {
  for (const contract of CONTRACTS_40) {
    for (const sample of SAMPLES[contract.name].invalid) {
      const codes = contract.validate(sample.doc).map((e) => e.code);
      assert.ok(codes.indexOf(sample.expect) !== -1,
        contract.name + ' / ' + sample.name + ' expected ' + sample.expect + ', got [' + codes.join(', ') + ']');
    }
  }
});

test('contracts 4.0: proof packet tamper vectors each fail with the declared code', () => {
  const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'proof-packet', 'vectors.json'), 'utf8'));
  assert.deepStrictEqual(validateProofPacket(vectors.base), [], 'base proof packet must be valid');
  assert.ok(vectors.tamper.length >= 20, 'tamper matrix should cover every field group');
  const setPath = (obj, pathStr, value) => {
    const parts = pathStr.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
      cur = cur[key];
    }
    const last = parts[parts.length - 1];
    cur[/^\d+$/.test(last) ? Number(last) : last] = value;
  };
  for (const t of vectors.tamper) {
    const doc = JSON.parse(JSON.stringify(vectors.base));
    if (t.op === 'delete') {
      const parts = t.path.split('.');
      let cur = doc;
      for (let i = 0; i < parts.length - 1; i++) {
        const key = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
        cur = cur[key];
      }
      const last = parts[parts.length - 1];
      if (Array.isArray(cur) && /^\d+$/.test(last)) cur.splice(Number(last), 1);
      else delete cur[last];
    } else {
      setPath(doc, t.path, t.value);
    }
    const codes = validateProofPacket(doc).map((e) => e.code);
    assert.ok(codes.indexOf(t.expect) !== -1,
      'tamper "' + t.name + '" expected ' + t.expect + ', got [' + codes.join(', ') + ']');
  }
});

module.exports = {
  CONTRACTS_40,
  validateObligation,
  validateCir,
  validateCoverageCertificate,
  validateContextFrame,
  validateModelProfile,
  validateLayoutPlan,
  validateTaskState,
  validateContinuityCertificate,
  validateJournalEvent,
  validateMemoryOp,
  validateMergePlan,
  validateMergeProof,
  validateAgentCap,
  validateAgentResult,
  validateActor,
  validateProviderAbi,
  validateTestEvidence,
  validateTestSelect,
  validateConflictNode,
  validateProofPacket,
  validateProofSelection,
  digestOf,
  bytesDigestOf,
  sha256Hex,
};
