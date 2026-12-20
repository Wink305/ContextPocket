'use strict';

/**
 * ContextPocket 4.0 M1 — `context-frame/v1`：一次编译的运行时视图与暴露账本。
 * 帧是派生数据，不是真相；`frameDigest`/`frameId` 绑定全部字段。
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');
const { verifyCertificate } = require('./context-cover');

const FRAME_SCHEMA = 'context-frame/v1';
const FRAME_FIELDS = ['schema', 'frameId', 'frameDigest', 'parentFrameId', 'taskId', 'snapshot', 'queryDigest',
  'profile', 'backend', 'cgl', 'pages', 'obligations', 'coverage', 'exposed', 'omissions', 'faults', 'acceptGaps'];
const FRAME_BACKENDS = ['prompt', 'frame', 'lease', 'session', 'proof-packet', 'agents-md', 'capsule'];
const PAGE_KINDS = ['pinned', 'evidence', 'gap', 'omission', 'conflict', 'dynamic', 'footer'];
const PAGE_SLOTS = ['stable_prefix', 'pinned_head', 'evidence_body', 'gaps_omissions', 'pinned_tail', 'dynamic_tail', 'footer'];
const OMIT_REASONS = ['budget', 'policy', 'superseded', 'stale', 'redaction'];

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256Of(obj) {
  return sha256(canonicalJson(obj));
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && (max === undefined || value <= max);
}

function isStrArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function frameError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function buildFrame(input) {
  const body = {
    schema: FRAME_SCHEMA,
    parentFrameId: input.parentFrameId === undefined ? null : input.parentFrameId,
    taskId: input.taskId,
    snapshot: input.snapshot,
    queryDigest: input.queryDigest,
    profile: input.profile,
    backend: input.backend,
    cgl: input.cgl === undefined ? 3 : input.cgl,
    pages: input.pages || [],
    obligations: input.obligations || [],
    coverage: input.coverage,
    exposed: input.exposed || { anchors: [] },
    omissions: input.omissions || [],
    faults: input.faults || [],
    acceptGaps: input.acceptGaps || [],
  };
  const digest = sha256Of(body);
  const frame = Object.assign({
    schema: FRAME_SCHEMA,
    frameId: 'frame_' + digest.slice(7, 31),
    frameDigest: digest,
  }, body);
  // 键顺序不影响 canonicalJson，但保持与契约一致的字段顺序便于阅读。
  const ordered = {};
  for (const key of FRAME_FIELDS) ordered[key] = frame[key];
  const errors = validateFrame(ordered);
  if (errors.length > 0) throw frameError(errors[0].code, errors[0].message);
  return ordered;
}

function validateFrame(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isObj(doc)) return [{ code: 'NOT_OBJECT', message: 'frame must be an object' }];
  for (const key of Object.keys(doc)) {
    if (FRAME_FIELDS.indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown frame field: ' + key);
  }
  if (doc.schema !== FRAME_SCHEMA) add('SCHEMA', 'schema must be context-frame/v1');
  if (doc.parentFrameId !== null && doc.parentFrameId !== undefined
    && !/^frame_[0-9a-f]{24}$/.test(String(doc.parentFrameId))) add('BAD_ID', 'parentFrameId invalid');
  if (!/^task_[0-9a-f]{12}$/.test(String(doc.taskId))) add('BAD_ID', 'taskId invalid');
  if (!isObj(doc.snapshot)) add('MISSING_FIELD', 'snapshot required');
  else {
    if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.snapshot.sourceSnapshotHash))) add('BAD_HASH', 'sourceSnapshotHash invalid');
    if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.snapshot.graphRoot))) add('BAD_HASH', 'graphRoot invalid');
    if (!isInt(doc.snapshot.leafCount, 0)) add('FIELD_TYPE', 'leafCount invalid');
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.queryDigest))) add('BAD_HASH', 'queryDigest invalid');
  if (!isObj(doc.profile) || typeof doc.profile.id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(String(doc.profile.profileDigest))) {
    add('MISSING_FIELD', 'profile id/profileDigest required');
  }
  if (FRAME_BACKENDS.indexOf(doc.backend) === -1) add('UNKNOWN_BACKEND', 'backend invalid');
  if (!isInt(doc.cgl, 0, 4)) add('FIELD_TYPE', 'cgl must be 0..4');
  const oblById = new Map();
  if (!Array.isArray(doc.obligations)) add('FIELD_TYPE', 'obligations must be an array');
  else {
    for (const ob of doc.obligations) {
      if (!isObj(ob) || typeof ob.id !== 'string' || !/^ob_[0-9a-f]{16}$/.test(ob.id)) add('INVALID_OBLIGATION', 'obligation invalid');
      else oblById.set(ob.id, ob);
    }
  }
  const pinnedIds = new Set();
  const pageIds = new Set();
  if (!Array.isArray(doc.pages)) add('FIELD_TYPE', 'pages must be an array');
  else {
    doc.pages.forEach((page, i) => {
      const where = 'pages[' + i + ']';
      if (!isObj(page)) { add('FIELD_TYPE', where + ' must be an object'); return; }
      for (const key of Object.keys(page)) {
        if (['pageId', 'kind', 'slot', 'anchor', 'contentHash', 'tokens', 'truncated', 'obligationIds', 'source'].indexOf(key) === -1) {
          add('UNKNOWN_FIELD', where + ' unknown field: ' + key);
        }
      }
      if (typeof page.pageId !== 'string' || !page.pageId) add('MISSING_FIELD', where + '.pageId required');
      else if (pageIds.has(page.pageId)) add('DUPLICATE_PAGE', where + ' duplicates pageId');
      else pageIds.add(page.pageId);
      if (PAGE_KINDS.indexOf(page.kind) === -1) add('FIELD_TYPE', where + '.kind invalid');
      if (page.slot !== undefined && PAGE_SLOTS.indexOf(page.slot) === -1) add('UNKNOWN_SLOT', where + '.slot invalid');
      if (!/^sha256:[0-9a-f]{64}$/.test(String(page.contentHash))) add('BAD_HASH', where + '.contentHash invalid');
      if (!isInt(page.tokens, 0)) add('FIELD_TYPE', where + '.tokens invalid');
      if (typeof page.truncated !== 'boolean') add('FIELD_TYPE', where + '.truncated must be boolean');
      if (page.kind === 'pinned' && page.truncated === true) add('PINNED_TRUNCATED', where + ' is pinned but truncated');
      if (!Array.isArray(page.obligationIds) || page.obligationIds.some((id) => typeof id !== 'string')) {
        add('FIELD_TYPE', where + '.obligationIds must be strings');
      } else {
        for (const id of page.obligationIds) {
          if (!oblById.has(id)) add('DANGLING_OBLIGATION', where + ' references unknown obligation ' + id);
          if (page.kind === 'pinned' && page.truncated === false) pinnedIds.add(id);
        }
      }
    });
  }
  for (const ob of doc.obligations || []) {
    if (isObj(ob) && ob.priority === 'P0' && !pinnedIds.has(ob.id)) add('PINNED_MISSING', 'P0 obligation ' + ob.id + ' not pinned');
  }
  if (!isObj(doc.coverage)) add('COVERAGE_MISMATCH', 'coverage required');
  else {
    const c = doc.coverage;
    if (!isInt(c.total, 0) || !isInt(c.covered, 0) || !isInt(c.missing, 0)
      || c.total !== (doc.obligations || []).length || c.covered + c.missing !== c.total) {
      add('COVERAGE_MISMATCH', 'coverage counters mismatch');
    }
    if (!isObj(c.ratio) || !isInt(c.ratio.num, 0) || !isInt(c.ratio.den, 1)) add('COVERAGE_MISMATCH', 'ratio invalid');
    else if (c.total === 0 && (c.ratio.num !== 0 || c.ratio.den !== 1)) add('COVERAGE_MISMATCH', 'empty ratio must be 0/1');
    else if (c.total > 0 && (c.ratio.num !== c.covered || c.ratio.den !== c.total)) add('COVERAGE_MISMATCH', 'ratio mismatch');
    if (['complete', 'incomplete', 'unknown'].indexOf(c.verdict) === -1) add('COVERAGE_MISMATCH', 'verdict invalid');
    if (c.verdict === 'complete' && c.missing !== 0) add('COVERAGE_MISMATCH', 'complete with missing');
  }
  if (!isObj(doc.exposed) || !isStrArray(doc.exposed.anchors)) add('FIELD_TYPE', 'exposed.anchors must be strings');
  if (!Array.isArray(doc.omissions)) add('FIELD_TYPE', 'omissions must be an array');
  else {
    for (const item of doc.omissions) {
      if (!isObj(item) || typeof item.ref !== 'string' || OMIT_REASONS.indexOf(item.reason) === -1) {
        add('FIELD_TYPE', 'omission invalid');
        continue;
      }
      if (oblById.has(item.ref) && oblById.get(item.ref).priority === 'P0') add('PINNED_MISSING', 'P0 may not be omitted');
    }
  }
  if (!Array.isArray(doc.faults)) add('FIELD_TYPE', 'faults must be an array');
  if (!Array.isArray(doc.acceptGaps)) add('FIELD_TYPE', 'acceptGaps must be an array');
  else {
    for (const gap of doc.acceptGaps) {
      if (!isObj(gap) || !oblById.has(gap.obligationId)) add('DANGLING_OBLIGATION', 'acceptGap unknown obligation');
      else if (oblById.get(gap.obligationId).priority === 'P0') add('PINNED_MISSING', 'P0 may not be accepted as gap');
    }
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.frameDigest))) add('DIGEST_MISMATCH', 'frameDigest invalid');
  else {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.frameId;
    delete without.frameDigest;
    const expected = sha256Of(without);
    if (doc.frameDigest !== expected) add('DIGEST_MISMATCH', 'frameDigest does not match content');
    if (doc.frameId !== 'frame_' + expected.slice(7, 31)) add('FRAME_ID_MISMATCH', 'frameId does not match frameDigest');
  }
  return errors;
}

function verifyFrame(frame, options = {}) {
  const errors = validateFrame(frame);
  if (errors.length > 0) return { ok: false, code: errors[0].code, errors, level: 1 };
  const level = options.level === undefined ? 1 : options.level;
  if (level >= 2) {
    if (options.snapshot) {
      const rootInfo = require('./merkle').graphRootOf(options.snapshot.nodeGraph || { nodes: [], edges: [] });
      if (rootInfo.root !== frame.snapshot.graphRoot || rootInfo.leafCount !== frame.snapshot.leafCount
        || options.snapshot.memoryDigest !== frame.snapshot.sourceSnapshotHash) {
        return { ok: false, code: 'FRAME_SNAPSHOT_MISMATCH', errors: [{ code: 'FRAME_SNAPSHOT_MISMATCH', message: 'snapshot mismatch' }], level };
      }
    }
    if (level >= 3) {
      if (!options.certificate) {
        return { ok: false, code: 'CERTIFICATE_REQUIRED', errors: [{ code: 'CERTIFICATE_REQUIRED', message: 'level 3 requires certificate' }], level };
      }
      const cert = verifyCertificate(options.certificate, { frame, snapshot: options.snapshot });
      if (!cert.ok) return { ok: false, code: cert.code || 'CERTIFICATE_INVALID', errors: cert.errors || [], level };
    }
  }
  return { ok: true, level, frameId: frame.frameId, frameDigest: frame.frameDigest, cgl: frame.cgl };
}

function auditFrame(frame, obligationId) {
  const obligations = frame.obligations || [];
  const known = obligations.some((ob) => ob.id === obligationId);
  if (!known) return { obligationId, status: 'unknown', pageIndex: null, detail: 'not in obligation set' };
  const pages = frame.pages || [];
  for (let i = 0; i < pages.length; i++) {
    if ((pages[i].obligationIds || []).indexOf(obligationId) !== -1) {
      return { obligationId, status: 'included', pageIndex: i, pageId: pages[i].pageId, detail: pages[i].kind };
    }
  }
  for (const omission of frame.omissions || []) {
    if (omission.ref === obligationId) {
      return {
        obligationId,
        status: omission.reason === 'budget' ? 'omitted-budget'
          : omission.reason === 'policy' ? 'omitted-policy' : 'omitted-policy',
        pageIndex: null,
        detail: omission.detail || omission.reason,
      };
    }
  }
  return { obligationId, status: 'not-selected', pageIndex: null, detail: 'no page or omission entry' };
}

module.exports = {
  FRAME_SCHEMA,
  FRAME_FIELDS,
  FRAME_BACKENDS,
  PAGE_KINDS,
  PAGE_SLOTS,
  OMIT_REASONS,
  buildFrame,
  validateFrame,
  verifyFrame,
  auditFrame,
  frameError,
};
