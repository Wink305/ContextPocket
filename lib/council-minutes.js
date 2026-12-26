'use strict';

/**
 * ContextPocket 4.0-yuan-wb (WB3) — council-minutes/v1
 *
 * 会商纪要只是「提案」：参与 Agent、发言与结论都以提案形式记录。
 * 原则：消息不是事实，会议不是记忆。
 * 本模块只做纯函数校验与规范化摘要，不落盘、不写真相、不碰密钥。
 * 落盘载体是既有 memory-op/v1 的 annotate（不改动 M0 冻结的 OP_KINDS），
 * merge 后只进入 merge-state 的 proposed ChangeSet 审计清单，不进入 log.md / 图。
 */

const crypto = require('crypto');

const SCHEMA = 'council-minutes/v1';
const DOC_FIELDS = [
  'schema', 'councilId', 'topic', 'participants', 'statements', 'conclusions',
  'createdAt', 'proposalOnly', 'digest',
];
const STATEMENT_FIELDS = ['agentId', 'text'];
const COUNCIL_ID_RE = /^council_[0-9a-f]{12}$/;
const PARTICIPANT_RE = /^(ag_[0-9a-f]{12}|human_[0-9a-f]{8})$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStr(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasFloat(value) {
  if (typeof value === 'number') return !Number.isInteger(value);
  if (Array.isArray(value)) return value.some(hasFloat);
  if (isObject(value)) return Object.keys(value).some((key) => hasFloat(value[key]));
  return false;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function digestOf(doc) {
  const body = {};
  for (const key of Object.keys(doc || {})) {
    if (key !== 'digest' && key !== undefined && doc[key] !== undefined) body[key] = doc[key];
  }
  return 'sha256:' + crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

function addErr(errors, code, message) {
  errors.push({ code, message });
}

function validateCouncilMinutes(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'council-minutes must be an object');
    return errors;
  }
  const allowed = new Set(DOC_FIELDS);
  for (const key of Object.keys(doc)) {
    if (!allowed.has(key)) addErr(errors, 'UNKNOWN_FIELD', 'unknown council-minutes field: ' + key);
  }
  if (hasFloat(doc)) addErr(errors, 'FLOAT_FORBIDDEN', 'council-minutes value must not contain floats');
  if (doc.schema !== SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + SCHEMA);
  if (!isStr(doc.councilId) || !COUNCIL_ID_RE.test(doc.councilId)) {
    addErr(errors, 'BAD_COUNCIL_ID', 'councilId must be council_<12 hex>');
  }
  if (!isStr(doc.topic) || doc.topic.length > 500) addErr(errors, 'BAD_TOPIC', 'topic must be non-empty text (<= 500 chars)');
  if (doc.proposalOnly !== true) addErr(errors, 'PROPOSAL_ONLY_REQUIRED', 'proposalOnly must be true: minutes are proposals, never facts');
  if (typeof doc.createdAt !== 'string' || !ISO_RE.test(doc.createdAt) || !Number.isFinite(Date.parse(doc.createdAt))) {
    addErr(errors, 'BAD_TIME', 'createdAt must be an ISO timestamp');
  }

  const participantSet = new Set();
  if (!Array.isArray(doc.participants) || doc.participants.length === 0) {
    addErr(errors, 'BAD_PARTICIPANTS', 'participants must be a non-empty array');
  } else {
    for (const p of doc.participants) {
      if (typeof p !== 'string' || !PARTICIPANT_RE.test(p)) {
        addErr(errors, 'BAD_PARTICIPANTS', 'participant must be ag_<12 hex> or human_<8 hex>: ' + String(p));
      } else {
        participantSet.add(p);
      }
    }
  }

  if (!Array.isArray(doc.statements)) {
    addErr(errors, 'BAD_STATEMENTS', 'statements must be an array');
  } else {
    for (const s of doc.statements) {
      if (!isObject(s)) {
        addErr(errors, 'BAD_STATEMENTS', 'each statement must be an object {agentId, text}');
        continue;
      }
      for (const key of Object.keys(s)) {
        if (STATEMENT_FIELDS.indexOf(key) === -1) addErr(errors, 'UNKNOWN_FIELD', 'unknown statement field: ' + key);
      }
      if (typeof s.agentId !== 'string' || !PARTICIPANT_RE.test(s.agentId)) {
        addErr(errors, 'BAD_STATEMENTS', 'statement agentId invalid');
      } else if (participantSet.size > 0 && !participantSet.has(s.agentId)) {
        addErr(errors, 'COUNCIL_NON_PARTICIPANT', 'statement author is not in participants: ' + s.agentId);
      }
      if (!isStr(s.text)) addErr(errors, 'BAD_STATEMENTS', 'statement text must be non-empty');
    }
  }

  if (!Array.isArray(doc.conclusions) || doc.conclusions.some((c) => !isStr(c))) {
    addErr(errors, 'BAD_CONCLUSIONS', 'conclusions must be an array of non-empty strings (proposals, not facts)');
  }

  if (doc.digest !== undefined) {
    if (typeof doc.digest !== 'string' || !DIGEST_RE.test(doc.digest)) addErr(errors, 'BAD_DIGEST', 'digest must be sha256:<64 hex>');
    else if (errors.length === 0 && digestOf(doc) !== doc.digest) addErr(errors, 'COUNCIL_DIGEST_MISMATCH', 'council-minutes digest mismatch');
  }
  return errors;
}

function createCouncilMinutes(input) {
  const doc = Object.assign({}, input || {});
  doc.schema = SCHEMA;
  if (doc.proposalOnly === undefined) doc.proposalOnly = true;
  if (!doc.createdAt) doc.createdAt = new Date().toISOString();
  const errors = validateCouncilMinutes(doc);
  if (errors.length) return { ok: false, code: errors[0].code, reason: errors[0].message, errors };
  doc.digest = digestOf(doc);
  return { ok: true, minutes: doc };
}

function isCouncilMinutesValue(value) {
  return isObject(value) && isObject(value.councilMinutes) && value.councilMinutes.schema === SCHEMA;
}

function isCouncilMinutesOp(op) {
  return !!op && op.kind === 'annotate' && isCouncilMinutesValue(op.value);
}

module.exports = {
  SCHEMA,
  DOC_FIELDS,
  canonicalJson,
  digestOf,
  validateCouncilMinutes,
  createCouncilMinutes,
  isCouncilMinutesValue,
  isCouncilMinutesOp,
};
