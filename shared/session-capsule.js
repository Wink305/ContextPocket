'use strict';

/**
 * ContextPocket 4.0 M2 — portable, hash-bound rendering of a task projection.
 * The Markdown file is a transport artifact; task events remain the source of truth.
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');
const { TASK_ID_RE } = require('./event-id');
const { validateTaskState } = require('./task-state');
const {
  deriveControlQuestions,
  validateContinuityCertificate,
  verifyContinuityCertificate,
} = require('./continuity');

const CAPSULE_SCHEMA = 'ctxsession/v1';
const PROJECTION = 'task-state/1';
const CHECKPOINT_RE = /^ckpt_[0-9a-f]{16}$/;
const FRAME_RE = /^frame_[0-9a-f]{24}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const CAPSULE_FIELDS = ['schema', 'taskId', 'checkpointId', 'sourceSnapshotHash', 'projection', 'profileId',
  'frameId', 'taskState', 'questions', 'capsuleHash', 'certificate', 'certificateHash'];

function capsuleError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function sha256(value) {
  return 'sha256:' + crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function hashPayload(capsule) {
  return sha256(canonicalJson({
    taskState: capsule.taskState,
    questions: capsule.questions,
    frameId: capsule.frameId,
    profileId: capsule.profileId,
  }));
}

function certificateHash(certificate) {
  return certificate ? sha256(canonicalJson(certificate)) : null;
}

function createSessionCapsule(input) {
  const options = input || {};
  const taskState = options.taskState;
  if (!taskState || taskState.schema !== 'task-state/v1') {
    throw capsuleError('BAD_TASK_STATE', 'taskState must be task-state/v1');
  }
  const taskErrors = validateTaskState(taskState);
  if (taskErrors.length > 0) throw capsuleError('BAD_TASK_STATE', taskErrors[0].code + ': ' + taskErrors[0].message);
  const checkpointId = options.checkpointId || (taskState.lifecycle && taskState.lifecycle.checkpointId);
  if (!CHECKPOINT_RE.test(String(checkpointId || ''))) throw capsuleError('CHECKPOINT_REQUIRED', 'checkpointId is required');
  if (taskState.lifecycle.checkpointId !== checkpointId) {
    throw capsuleError('CHECKPOINT_MISMATCH', 'task state is not bound to the requested checkpoint');
  }
  const profileId = String(options.profileId || (options.profile && options.profile.id) || '');
  if (!profileId) throw capsuleError('PROFILE_REQUIRED', 'profileId is required');
  const frameId = options.frameId === undefined || options.frameId === null ? null : options.frameId;
  if (frameId !== null && !FRAME_RE.test(String(frameId))) throw capsuleError('BAD_FRAME_ID', 'frameId is invalid');
  const questions = options.questions || deriveControlQuestions(taskState);
  if (!Array.isArray(questions)) throw capsuleError('BAD_QUESTIONS', 'questions must be an array');
  const certificate = options.certificate || null;
  if (certificate) {
    const errors = validateContinuityCertificate(certificate);
    if (errors.length > 0) throw capsuleError('BAD_CERTIFICATE', errors[0].code + ': ' + errors[0].message);
    if (certificate.taskId !== taskState.taskId || certificate.checkpointId !== checkpointId
      || (frameId && certificate.frameId !== frameId)) {
      throw capsuleError('CERTIFICATE_BINDING_MISMATCH', 'certificate task/checkpoint/frame does not match the session capsule');
    }
  }
  const capsule = {
    schema: CAPSULE_SCHEMA,
    taskId: taskState.taskId,
    checkpointId,
    sourceSnapshotHash: taskState.snapshot.sourceSnapshotHash,
    projection: PROJECTION,
    profileId,
    frameId,
    taskState,
    questions,
    capsuleHash: '',
    certificate,
    certificateHash: certificateHash(certificate),
  };
  capsule.capsuleHash = hashPayload(capsule);
  const errors = validateSessionCapsule(capsule);
  if (errors.length > 0) throw capsuleError('SESSION_CAPSULE_INVALID', errors[0].code + ': ' + errors[0].message);
  return capsule;
}

function validateSessionCapsule(capsule) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!capsule || typeof capsule !== 'object' || Array.isArray(capsule)) {
    return [{ code: 'NOT_OBJECT', message: 'session capsule must be an object' }];
  }
  for (const key of Object.keys(capsule)) if (!CAPSULE_FIELDS.includes(key)) add('UNKNOWN_FIELD', 'unknown field: ' + key);
  if (capsule.schema !== CAPSULE_SCHEMA) add('SCHEMA', 'schema must be ' + CAPSULE_SCHEMA);
  if (!TASK_ID_RE.test(String(capsule.taskId || ''))) add('BAD_ID', 'taskId invalid');
  if (!CHECKPOINT_RE.test(String(capsule.checkpointId || ''))) add('BAD_ID', 'checkpointId invalid');
  if (!HASH_RE.test(String(capsule.sourceSnapshotHash || ''))) add('BAD_HASH', 'sourceSnapshotHash invalid');
  if (capsule.projection !== PROJECTION) add('SCHEMA', 'projection must be ' + PROJECTION);
  if (typeof capsule.profileId !== 'string' || !capsule.profileId) add('MISSING_FIELD', 'profileId required');
  if (capsule.frameId !== null && !FRAME_RE.test(String(capsule.frameId))) add('BAD_ID', 'frameId invalid');
  if (!capsule.taskState || typeof capsule.taskState !== 'object'
    || capsule.taskState.taskId !== capsule.taskId
    || !capsule.taskState.snapshot
    || capsule.taskState.snapshot.sourceSnapshotHash !== capsule.sourceSnapshotHash
    || !capsule.taskState.lifecycle
    || capsule.taskState.lifecycle.checkpointId !== capsule.checkpointId) {
    add('CAPSULE_BINDING_MISMATCH', 'taskState identity, snapshot or checkpoint differs from capsule header');
  } else {
    const stateErrors = validateTaskState(capsule.taskState);
    if (stateErrors.length > 0) add('BAD_TASK_STATE', stateErrors[0].code + ': ' + stateErrors[0].message);
  }
  if (!Array.isArray(capsule.questions)) add('FIELD_TYPE', 'questions must be an array');
  else {
    const questionIds = new Set();
    for (const question of capsule.questions) {
      if (!question || typeof question !== 'object' || typeof question.id !== 'string'
        || questionIds.has(question.id) || !['hard-constraint', 'decision', 'open-question', 'failed-attempt', 'next-step'].includes(question.kind)
        || typeof question.text !== 'string' || !question.text
        || !Array.isArray(question.sourceAnchors) || !Array.isArray(question.expectedAnchors)
        || question.sourceAnchors.length === 0 || question.expectedAnchors.length === 0
        || question.sourceAnchors.some((anchor) => typeof anchor !== 'string' || !anchor)
        || question.expectedAnchors.some((anchor) => typeof anchor !== 'string' || !anchor)
        || !Number.isInteger(question.minCitations) || question.minCitations < 1) {
        add('BAD_QUESTIONS', 'question entry is malformed');
        break;
      }
      questionIds.add(question.id);
    }
  }
  if (!HASH_RE.test(String(capsule.capsuleHash || '')) || capsule.capsuleHash !== hashPayload(capsule)) {
    add('CAPSULE_HASH_MISMATCH', 'capsuleHash does not match task state, questions, frame and profile');
  }
  if (capsule.certificate === null) {
    if (capsule.certificateHash !== null) add('CERTIFICATE_HASH_MISMATCH', 'certificateHash must be null without a certificate');
  } else {
    const certificateErrors = validateContinuityCertificate(capsule.certificate);
    if (certificateErrors.length > 0) add('BAD_CERTIFICATE', certificateErrors[0].code + ': ' + certificateErrors[0].message);
    if (capsule.certificateHash !== certificateHash(capsule.certificate)) add('CERTIFICATE_HASH_MISMATCH', 'certificateHash does not match certificate');
    if (capsule.certificate.taskId !== capsule.taskId || capsule.certificate.checkpointId !== capsule.checkpointId
      || (capsule.frameId && capsule.certificate.frameId !== capsule.frameId)) {
      add('CERTIFICATE_BINDING_MISMATCH', 'certificate does not match capsule task/checkpoint/frame');
    }
  }
  return errors;
}

function renderSessionCapsule(capsule) {
  const errors = validateSessionCapsule(capsule);
  if (errors.length > 0) throw capsuleError('SESSION_CAPSULE_INVALID', errors[0].code + ': ' + errors[0].message);
  const frontmatter = {
    schema: capsule.schema,
    taskId: capsule.taskId,
    checkpointId: capsule.checkpointId,
    sourceSnapshotHash: capsule.sourceSnapshotHash,
    projection: capsule.projection,
    profile: capsule.profileId,
    capsuleHash: capsule.capsuleHash,
    certificateHash: capsule.certificateHash,
  };
  if (capsule.frameId) frontmatter.frameId = capsule.frameId;
  const lines = ['---'];
  for (const key of Object.keys(frontmatter)) lines.push(key + ': ' + JSON.stringify(frontmatter[key]));
  lines.push('---', '', '## Capsule', '', '```json');
  lines.push(canonicalJson({
    taskState: capsule.taskState,
    questions: capsule.questions,
    frameId: capsule.frameId,
    profileId: capsule.profileId,
    certificate: capsule.certificate,
  }));
  lines.push('```', '');
  return lines.join('\n');
}

function parseSessionCapsule(markdown) {
  const text = String(markdown || '').replace(/\r\n?/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n\n## Capsule\n\n```json\n([\s\S]*?)\n```\n?$/);
  if (!match) throw capsuleError('SESSION_CAPSULE_FORMAT', 'expected ctxsession frontmatter and a single Capsule JSON block');
  const header = {};
  const allowedHeaderKeys = ['schema', 'taskId', 'checkpointId', 'sourceSnapshotHash', 'projection', 'profile',
    'capsuleHash', 'certificateHash', 'frameId'];
  for (const line of match[1].split('\n')) {
    const row = line.match(/^([A-Za-z][A-Za-z0-9]*): (.+)$/);
    if (!row) throw capsuleError('SESSION_CAPSULE_FORMAT', 'invalid frontmatter row');
    if (!allowedHeaderKeys.includes(row[1])) throw capsuleError('SESSION_CAPSULE_FORMAT', 'unknown frontmatter key: ' + row[1]);
    if (Object.prototype.hasOwnProperty.call(header, row[1])) throw capsuleError('SESSION_CAPSULE_FORMAT', 'duplicate frontmatter key');
    try {
      header[row[1]] = JSON.parse(row[2]);
    } catch (error) {
      throw capsuleError('SESSION_CAPSULE_FORMAT', 'frontmatter values must be JSON scalars');
    }
  }
  let payload;
  try {
    payload = JSON.parse(match[2]);
  } catch (error) {
    throw capsuleError('SESSION_CAPSULE_FORMAT', 'capsule JSON is invalid');
  }
  const allowedPayloadKeys = ['taskState', 'questions', 'frameId', 'profileId', 'certificate'];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some((key) => !allowedPayloadKeys.includes(key))) {
    throw capsuleError('SESSION_CAPSULE_FORMAT', 'capsule payload contains unknown fields');
  }
  const capsule = {
    schema: header.schema,
    taskId: header.taskId,
    checkpointId: header.checkpointId,
    sourceSnapshotHash: header.sourceSnapshotHash,
    projection: header.projection,
    profileId: header.profile,
    frameId: header.frameId === undefined ? null : header.frameId,
    taskState: payload.taskState,
    questions: payload.questions,
    capsuleHash: header.capsuleHash,
    certificate: payload.certificate === undefined ? null : payload.certificate,
    certificateHash: header.certificateHash === undefined ? null : header.certificateHash,
  };
  if (payload.frameId !== capsule.frameId || payload.profileId !== capsule.profileId) {
    throw capsuleError('CAPSULE_BINDING_MISMATCH', 'frontmatter and capsule payload identity differ');
  }
  const errors = validateSessionCapsule(capsule);
  if (errors.length > 0) throw capsuleError(errors[0].code, errors[0].message);
  return capsule;
}

function verifySessionCapsule(markdown, options = {}) {
  const capsule = typeof markdown === 'string' ? parseSessionCapsule(markdown) : markdown;
  const errors = validateSessionCapsule(capsule);
  if (errors.length > 0) return { ok: false, code: errors[0].code, errors };
  if (options.taskState && options.taskState.snapshot.sourceSnapshotHash !== capsule.sourceSnapshotHash) {
    return { ok: false, code: 'STALE_SESSION', errors: ['source snapshot changed'] };
  }
  if (options.frame && capsule.frameId !== options.frame.frameId) {
    return { ok: false, code: 'STALE_SESSION', errors: ['frame changed'] };
  }
  if (capsule.certificate && options.continuityContext) {
    const result = verifyContinuityCertificate(capsule.certificate, options.continuityContext);
    if (!result.ok) return { ok: false, code: result.code, errors: result.errors };
  }
  return { ok: true, capsule };
}

module.exports = {
  CAPSULE_SCHEMA,
  createSessionCapsule,
  validateSessionCapsule,
  renderSessionCapsule,
  parseSessionCapsule,
  verifySessionCapsule,
};
