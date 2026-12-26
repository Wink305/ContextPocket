'use strict';

/**
 * ContextPocket 4.0 M3 — Journal Event v1 / Memory Op v1（分片日志）
 *
 * 子智能体分片 `inbox/agents/<writerId>.md` 只追加；分片级锁分配 seq；
 * 事件身份内容寻址：eventId = "evt_" + sha256(canonicalJson({writerId, seq, ctx, base, op})).slice(0, 24)。
 * recordedAt 只做显示、租约过期与报告，不参与因果序、胜者或 T 号排序。
 *
 * 契约：docs/contracts/journal-event.v1.md、docs/contracts/memory-op.v1.md
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');
const { withLock, writeAtomic, ensureDir } = require('./io');

const JOURNAL_SCHEMA = 'journal-event/v1';
const OP_SCHEMA = 'memory-op/v1';
const SHARD_DIR = 'inbox/agents';

const OP_KINDS = [
  'assert-note', 'assert-claim', 'add-evidence', 'annotate', 'link', 'unlink', 'correct', 'retract',
  'supersede', 'set-status', 'propose-knowledge', 'propose-decision', 'approve', 'reject',
  'record-test', 'record-outcome', 'resolve-conflict', 'claim-lease', 'renew', 'revoke',
];
const OP_FIELDS = ['schema', 'kind', 'target', 'value', 'evidence', 'anchors', 'files', 'seenTags', 'reason', 'actor'];
const OP_STRENGTHS = ['strong', 'weak', 'inferred', 'verified'];
const OP_STATUSES = ['active', 'needs-review', 'superseded', 'retracted'];
const JOURNAL_FIELDS = ['schema', 'eventId', 'writerId', 'seq', 'ctx', 'base', 'leaseId', 'capId', 'recordedAt', 'prevEventHash', 'op', 'eventSig'];

const WRITER_RE = /^(ag_[0-9a-f]{12}|human|human_[0-9a-f]{8})$/;
const EVT_RE = /^evt_[0-9a-f]{24}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const LEASE_RE = /^lease_[0-9a-f]{16}$/;
const CAP_RE = /^cap_[0-9a-f]{16}$/;
const RUN_RE = /^run_[0-9a-f]{24}$/;
const TESTID_RE = /^test:run_[0-9a-f]{24}\/[0-9a-f]{16}$/;
const TASK_RE = /^task_[0-9a-f]{12}$/;
const AG_RE = /^ag_[0-9a-f]{12}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const KEYID_RE = /^ed25519:[0-9a-f]{16}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStr(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isInt(value, min) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

function isStrArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isIsoTime(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function safePath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.indexOf('\\') !== -1 || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  if (value.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  return true;
}

function hasFloat(value) {
  if (typeof value === 'number') return !Number.isInteger(value);
  if (Array.isArray(value)) return value.some(hasFloat);
  if (isObject(value)) return Object.keys(value).some((key) => hasFloat(value[key]));
  return false;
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

// ── memory-op/v1 校验 ───────────────────────────────────────────────────────

function validateMemoryOp(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'memory op must be an object');
    return errors;
  }
  fieldErrors(errors, doc, OP_FIELDS);
  if (doc.schema !== OP_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + OP_SCHEMA);
  if (OP_KINDS.indexOf(doc.kind) === -1) {
    addErr(errors, 'UNKNOWN_KIND', 'unknown op kind: ' + doc.kind);
    return errors;
  }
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
    if (!isObject(v)) {
      addErr(errors, 'BAD_VALUE', doc.kind + ' value must be an object');
      return false;
    }
    for (const key of fields) {
      if (!(key in v)) {
        addErr(errors, 'BAD_VALUE', doc.kind + ' value needs ' + key);
        return false;
      }
    }
    return true;
  };
  switch (doc.kind) {
    case 'assert-note':
      if (!(typeof v === 'string' || (isObject(v) && isStr(v.text)))) addErr(errors, 'BAD_VALUE', 'assert-note value must be text or {text}');
      break;
    case 'assert-claim':
      if (!(typeof v === 'string' || isObject(v))) addErr(errors, 'BAD_VALUE', 'assert-claim value must be text or object');
      else if (isObject(v) && (!Array.isArray(doc.anchors) || doc.anchors.length === 0) && ['strong', 'confirmed'].indexOf(v.strength) !== -1) {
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
        if (v.councilMinutes !== undefined) {
          const council = require('./council-minutes');
          const cmErrors = council.validateCouncilMinutes(v.councilMinutes);
          for (const err of cmErrors) addErr(errors, err.code, err.message);
          if (isObject(v.councilMinutes) && isStr(v.councilMinutes.councilId) && doc.target !== 'council:' + v.councilMinutes.councilId) {
            addErr(errors, 'BAD_TARGET', 'council proposal target must be council:<councilId>');
          }
        }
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
        if (!isStr(v.text) || typeof v.correctsEventId !== 'string' || !EVT_RE.test(v.correctsEventId)) {
          addErr(errors, 'BAD_VALUE', 'correct needs text and evt_ id');
        }
      }
      break;
    case 'retract':
      if (!(v === null || isObject(v) || typeof v === 'string')) addErr(errors, 'BAD_VALUE', 'retract value must be null/object/string');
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
        if (typeof v.baseSnapshotId !== 'string' || !HASH_RE.test(v.baseSnapshotId)) addErr(errors, 'BAD_VALUE', 'baseSnapshotId must be sha256');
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
        if (typeof v.runId !== 'string' || !RUN_RE.test(v.runId)) addErr(errors, 'BAD_VALUE', 'runId invalid');
        if (typeof v.testId !== 'string' || !TESTID_RE.test(v.testId)) addErr(errors, 'BAD_VALUE', 'testId invalid');
        if (['passed', 'failed', 'error', 'skipped'].indexOf(v.result) === -1) addErr(errors, 'BAD_VALUE', 'test result invalid');
        if (typeof v.artifactDigest !== 'string' || !HASH_RE.test(v.artifactDigest)) addErr(errors, 'BAD_VALUE', 'artifactDigest invalid');
        if (!safePath(v.sourceFile)) addErr(errors, 'BAD_PATH', 'sourceFile must be safe path');
        if (typeof v.sourceHash !== 'string' || !HASH_RE.test(v.sourceHash)) addErr(errors, 'BAD_VALUE', 'sourceHash invalid');
      }
      break;
    case 'record-outcome':
      if (needObj(['outcomeId', 'taskId', 'result'])) {
        if (!isStr(v.outcomeId)) addErr(errors, 'BAD_VALUE', 'outcomeId required');
        if (typeof v.taskId !== 'string' || !TASK_RE.test(v.taskId)) addErr(errors, 'BAD_VALUE', 'taskId invalid');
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
        if (typeof v.leaseId !== 'string' || !LEASE_RE.test(v.leaseId)) addErr(errors, 'BAD_VALUE', 'leaseId invalid');
        if (typeof v.agentId !== 'string' || !AG_RE.test(v.agentId)) addErr(errors, 'BAD_VALUE', 'agentId invalid');
        if (v.expiresAt !== undefined && (typeof v.expiresAt !== 'string' || !isIsoTime(v.expiresAt))) {
          addErr(errors, 'BAD_VALUE', 'expiresAt must be ISO');
        }
      }
      break;
    default:
      break;
  }
  return errors;
}

// ── journal-event/v1 校验 ───────────────────────────────────────────────────

function validateSignatureShape(sig, errors, prefix) {
  if (!isObject(sig)) {
    addErr(errors, 'BAD_SIGNATURE', prefix + ' must be an object');
    return;
  }
  fieldErrors(errors, sig, ['alg', 'keyId', 'sig']);
  if (sig.alg !== 'Ed25519') addErr(errors, 'BAD_SIGNATURE', prefix + '.alg must be Ed25519');
  if (typeof sig.keyId !== 'string' || !KEYID_RE.test(sig.keyId)) addErr(errors, 'BAD_SIGNATURE', prefix + '.keyId invalid');
  if (typeof sig.sig !== 'string' || !BASE64URL_RE.test(sig.sig) || sig.sig.length !== 86) {
    addErr(errors, 'BAD_SIGNATURE', prefix + '.sig must be base64url 64 bytes');
  }
}

function eventIdOf(input) {
  return 'evt_' + sha256Hex(canonicalJson({
    writerId: input.writerId,
    seq: input.seq,
    ctx: input.ctx,
    base: input.base,
    op: input.op,
  })).slice(0, 24);
}

function validateJournalEvent(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'journal event must be an object');
    return errors;
  }
  fieldErrors(errors, doc, JOURNAL_FIELDS);
  if (doc.schema !== JOURNAL_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + JOURNAL_SCHEMA);
  if (typeof doc.eventId !== 'string' || !EVT_RE.test(doc.eventId)) addErr(errors, 'BAD_ID', 'eventId must be evt_<24hex>');
  if (typeof doc.writerId !== 'string' || !WRITER_RE.test(doc.writerId)) addErr(errors, 'BAD_ID', 'writerId invalid');
  if (!isInt(doc.seq, 1)) addErr(errors, 'BAD_SEQ', 'seq must be a positive integer');
  if (!isObject(doc.ctx)) {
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
  if (typeof doc.base !== 'string' || !HASH_RE.test(doc.base)) addErr(errors, 'BAD_HASH', 'base must be sha256');
  if (doc.leaseId !== null && (typeof doc.leaseId !== 'string' || !LEASE_RE.test(doc.leaseId))) {
    addErr(errors, 'BAD_ID', 'leaseId must be lease_ or null');
  }
  if (doc.capId !== null && (typeof doc.capId !== 'string' || !CAP_RE.test(doc.capId))) {
    addErr(errors, 'BAD_ID', 'capId must be cap_ or null');
  }
  if (typeof doc.recordedAt !== 'string' || !isIsoTime(doc.recordedAt)) addErr(errors, 'BAD_TIME', 'recordedAt must be ISO-8601 with zone');
  if (doc.prevEventHash !== null && (typeof doc.prevEventHash !== 'string' || !HASH_RE.test(doc.prevEventHash))) {
    addErr(errors, 'SHARD_CHAIN_FORMAT', 'prevEventHash must be sha256 or null');
  }
  if (doc.eventSig !== null && doc.eventSig !== undefined) validateSignatureShape(doc.eventSig, errors, 'eventSig');
  const opErrors = validateMemoryOp(doc.op);
  if (opErrors.length) addErr(errors, 'INVALID_OP', 'op: ' + opErrors.map((e) => e.code).join(','));
  if (isObject(doc) && typeof doc.writerId === 'string' && isInt(doc.seq, 1) && isObject(doc.ctx) && typeof doc.base === 'string' && isObject(doc.op)) {
    const expected = eventIdOf(doc);
    if (doc.eventId !== expected) addErr(errors, 'EVENT_ID_MISMATCH', 'eventId does not match content');
  }
  return errors;
}

// ── 分片读写 ────────────────────────────────────────────────────────────────

function shardPath(pocketDir, writerId) {
  return path.join(pocketDir, 'inbox', 'agents', writerId + '.md');
}

function shardDir(pocketDir) {
  return path.join(pocketDir, 'inbox', 'agents');
}

function eventHash(event) {
  return 'sha256:' + sha256Hex(canonicalJson(event));
}

function listShardWriters(pocketDir) {
  let names = [];
  try {
    names = fs.readdirSync(shardDir(pocketDir));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith('.md'))
    .map((name) => name.slice(0, -3))
    .filter((writerId) => WRITER_RE.test(writerId))
    .sort();
}

/** 读取分片（不抛错）：返回 {writerId, events, errors, ok, lastEventHash}。 */
function readShard(pocketDir, writerId) {
  const file = shardPath(pocketDir, writerId);
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { writerId, file, events: [], errors: [], ok: true, lastEventHash: null };
    throw error;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const events = [];
  const errors = [];
  let prevHash = null;
  for (let i = 0; i < lines.length; i++) {
    let event;
    try {
      event = JSON.parse(lines[i]);
    } catch (error) {
      errors.push({ code: 'SHARD_CHAIN_BROKEN', message: 'invalid JSON at line ' + (i + 1), line: i + 1 });
      continue;
    }
    const shapeErrors = validateJournalEvent(event);
    for (const item of shapeErrors) errors.push({ code: item.code, message: item.message, line: i + 1 });
    if (event.writerId !== writerId) {
      errors.push({ code: 'SHARD_CHAIN_BROKEN', message: 'event writerId mismatch at line ' + (i + 1), line: i + 1 });
    }
    if (event.seq !== events.length + 1) {
      errors.push({ code: 'SHARD_CHAIN_BROKEN', message: 'seq gap at line ' + (i + 1), line: i + 1 });
    }
    if (event.prevEventHash !== prevHash) {
      errors.push({ code: 'SHARD_CHAIN_BROKEN', message: 'prevEventHash mismatch at line ' + (i + 1), line: i + 1 });
    }
    events.push(event);
    prevHash = eventHash(event);
  }
  return { writerId, file, events, errors, ok: errors.length === 0, lastEventHash: events.length ? prevHash : null };
}

function readAllShards(pocketDir) {
  const shards = listShardWriters(pocketDir).map((writerId) => readShard(pocketDir, writerId));
  const events = [];
  for (const shard of shards) for (const event of shard.events) events.push(event);
  return { shards, events };
}

function readAllEvents(pocketDir) {
  return readAllShards(pocketDir).events;
}

function frontierOf(events) {
  const frontier = {};
  for (const event of events || []) {
    if (!event || typeof event.writerId !== 'string') continue;
    if (!Number.isInteger(event.seq) || event.seq < 1) continue;
    if (!frontier[event.writerId] || event.seq > frontier[event.writerId]) frontier[event.writerId] = event.seq;
  }
  return frontier;
}

function defaultBase(pocketDir) {
  const { createSnapshot } = require('./memory-snapshot');
  const snapshot = createSnapshot(pocketDir, { withNodeGraph: false });
  return snapshot.snapshotId;
}

function defaultCtx(pocketDir, writerId, seq) {
  const events = readAllEvents(pocketDir);
  const ctx = frontierOf(events);
  ctx[writerId] = seq - 1;
  return ctx;
}

/**
 * 追加一条事件到写者分片（分片级锁内分配 seq、构造 ctx 与链哈希）。
 * input: {writerId, op, base?, ctx?, seq?, leaseId?, capId?, recordedAt?, eventSig?}
 * 幂等：同一内容重试返回 {ok:true, duplicate:true}；同 eventId 异内容 → EVENT_ID_CONFLICT。
 */
function appendEvent(pocketDir, input = {}) {
  const writerId = input.writerId;
  if (typeof writerId !== 'string' || !WRITER_RE.test(writerId)) {
    const error = new Error('writerId invalid: ' + writerId);
    error.code = 'BAD_ID';
    throw error;
  }
  if (!isObject(input.op)) {
    const error = new Error('op is required');
    error.code = 'INVALID_OP';
    throw error;
  }
  const file = shardPath(pocketDir, writerId);
  ensureDir(path.dirname(file));
  return withLock(file, () => {
    const shard = readShard(pocketDir, writerId);
    if (!shard.ok) {
      const error = new Error('SHARD_CHAIN_BROKEN: ' + shard.errors[0].message);
      error.code = 'SHARD_CHAIN_BROKEN';
      error.errors = shard.errors;
      throw error;
    }
    const last = shard.events.length ? shard.events[shard.events.length - 1] : null;
    const seq = input.seq === undefined ? (last ? last.seq + 1 : 1) : input.seq;
    if (!isInt(seq, 1)) {
      const error = new Error('seq must be a positive integer');
      error.code = 'BAD_SEQ';
      throw error;
    }
    if (last && seq !== last.seq + 1) {
      const error = new Error('seq must be contiguous: expected ' + (last.seq + 1));
      error.code = 'BAD_SEQ';
      throw error;
    }
    const ctx = input.ctx ? Object.assign({}, input.ctx) : defaultCtx(pocketDir, writerId, seq);
    ctx[writerId] = seq - 1;
    const base = input.base || defaultBase(pocketDir);
    const eventId = eventIdOf({ writerId, seq, ctx, base, op: input.op });
    const event = {
      schema: JOURNAL_SCHEMA,
      eventId,
      writerId,
      seq,
      ctx,
      base,
      leaseId: input.leaseId === undefined ? null : input.leaseId,
      capId: input.capId === undefined ? null : input.capId,
      recordedAt: input.recordedAt || new Date().toISOString(),
      prevEventHash: last ? eventHash(last) : null,
      op: input.op,
      eventSig: input.eventSig === undefined ? null : input.eventSig,
    };
    const existing = shard.events.find((item) => item.eventId === eventId);
    if (existing) {
      if (canonicalJson(existing) === canonicalJson(event)) {
        return { ok: true, duplicate: true, event: existing };
      }
      const error = new Error('EVENT_ID_CONFLICT: same eventId with different content');
      error.code = 'EVENT_ID_CONFLICT';
      throw error;
    }
    if (last && last.seq === seq) {
      const error = new Error('EVENT_ID_CONFLICT: writer fork at ' + writerId + '#' + seq);
      error.code = 'EVENT_ID_CONFLICT';
      throw error;
    }
    const errors = validateJournalEvent(event);
    if (errors.length) {
      const error = new Error(errors[0].code + ': ' + errors[0].message);
      error.code = errors[0].code;
      error.errors = errors;
      throw error;
    }
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const prefix = current && !current.endsWith('\n') ? current + '\n' : current;
    writeAtomic(file, prefix + canonicalJson(event) + '\n');
    return { ok: true, duplicate: false, event };
  });
}

/** 因果偏序：e1 ≺ e2 ⇔ e1.seq ≤ e2.ctx[e1.writerId]（同写者按 seq）。 */
function causalBefore(a, b) {
  if (!a || !b) return false;
  if (a.eventId === b.eventId) return false;
  if (a.writerId === b.writerId) return a.seq < b.seq;
  return (b.ctx && (b.ctx[a.writerId] || 0)) >= a.seq;
}

function concurrentWith(a, b) {
  return !causalBefore(a, b) && !causalBefore(b, a);
}

/**
 * 晚到前驱：ctx 引用了本地尚未收到的事件。
 * available: {events, base:{frontier}}；返回缺失依赖的稳定引用（evt:<writerId>#<seq>）。
 */
function missingDepsOf(event, options = {}) {
  const baseFrontier = (options.base && options.base.frontier) || {};
  const events = options.events || [];
  const byWriter = new Map();
  for (const item of events) {
    if (!byWriter.has(item.writerId)) byWriter.set(item.writerId, new Set());
    byWriter.get(item.writerId).add(item.seq);
  }
  for (const writerId of Object.keys(baseFrontier)) {
    if (!byWriter.has(writerId)) byWriter.set(writerId, new Set());
    const set = byWriter.get(writerId);
    for (let seq = 1; seq <= baseFrontier[writerId]; seq++) set.add(seq);
  }
  const missing = [];
  const ctx = event.ctx || {};
  for (const writerId of Object.keys(ctx).sort()) {
    const need = ctx[writerId] || 0;
    if (need <= 0) continue;
    const have = byWriter.get(writerId) || new Set();
    for (let seq = 1; seq <= need; seq++) {
      if (!have.has(seq)) missing.push('evt:' + writerId + '#' + seq);
    }
  }
  return missing;
}

function shardDigest(events) {
  const sorted = (events || []).slice().sort((a, b) => (a.writerId + '#' + String(a.seq).padStart(12, '0')).localeCompare(b.writerId + '#' + String(b.seq).padStart(12, '0')));
  return 'sha256:' + sha256Hex(sorted.map((event) => canonicalJson(event)).join('\n'));
}

module.exports = {
  JOURNAL_SCHEMA,
  OP_SCHEMA,
  SHARD_DIR,
  OP_KINDS,
  OP_STRENGTHS,
  OP_STATUSES,
  WRITER_RE,
  EVT_RE,
  validateMemoryOp,
  validateJournalEvent,
  validateSignatureShape,
  eventIdOf,
  eventHash,
  shardPath,
  shardDir,
  listShardWriters,
  readShard,
  readAllShards,
  readAllEvents,
  frontierOf,
  defaultBase,
  appendEvent,
  causalBefore,
  concurrentWith,
  missingDepsOf,
  shardDigest,
};
