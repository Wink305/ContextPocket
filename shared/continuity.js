'use strict';

/**
 * ContextPocket 4.0 M2 — citation-valid continuity certificates.
 * The certificate checks references and exposure, not semantic correctness.
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');
const { validateFrame } = require('./context-frame');

const CERT_SCHEMA = 'continuity-certificate/v1';
const RULES = ['COVERAGE', 'ANCHOR_EXISTS', 'ANCHOR_IN_SCOPE', 'GROUP_COVER', 'CITATION_EXPOSED', 'HASH_BIND'];
const KIND_ORDER = ['hard-constraint', 'decision', 'open-question', 'failed-attempt', 'next-step'];
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const CHECKPOINT_RE = /^ckpt_[0-9a-f]{16}$/;
const FRAME_RE = /^frame_[0-9a-f]{24}$/;

function continuityError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function sha256(value) {
  return 'sha256:' + crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function uniqueSorted(values) {
  return [...new Set((values || []).filter((value) => typeof value === 'string' && value))].sort();
}

function compareText(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  return left === right ? 0 : (left < right ? -1 : 1);
}

function addQuestion(rows, kind, text, anchors) {
  const expectedAnchors = uniqueSorted(anchors);
  if (expectedAnchors.length === 0) return;
  rows.push({
    kind,
    text,
    sourceAnchors: expectedAnchors.slice(),
    expectedAnchors,
    minCitations: 1,
  });
}

function deriveControlQuestions(taskState) {
  if (!taskState || taskState.schema !== 'task-state/v1') {
    throw continuityError('BAD_TASK_STATE', 'taskState must be task-state/v1');
  }
  const rows = [];
  const pinned = (taskState.obligations || []).filter((item) => item.pinned || item.kind === 'hard');
  for (const item of pinned) {
    addQuestion(rows, 'hard-constraint', 'Which hard constraint must remain satisfied? ' + item.text, [item.anchor]);
  }
  const files = new Set((taskState.filesInPlay || []).map((item) => item.path));
  const decisions = (taskState.decisions || []).filter((item) => item.status === 'accepted'
    && (item.affects || []).some((file) => files.has(file)));
  for (const item of decisions) {
    addQuestion(rows, 'decision', 'Which accepted decision applies to the files in play? ' + item.text, [item.anchor]);
  }
  for (const item of (taskState.openQuestions || []).filter((question) => question.blocking)) {
    addQuestion(rows, 'open-question', 'What blocking question remains unresolved? ' + item.text, [item.anchor]);
  }
  for (const item of (taskState.attempts || []).filter((attempt) => ['failed', 'rejected'].includes(attempt.outcome))) {
    addQuestion(rows, 'failed-attempt', 'Which failed or rejected approach must not be repeated? ' + item.text, [item.anchor]);
  }
  for (const item of taskState.nextActions || []) {
    addQuestion(rows, 'next-step', 'What is the next action? ' + item.text, [item.anchor]);
  }
  rows.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || compareText(a.expectedAnchors[0], b.expectedAnchors[0])
    || compareText(a.text, b.text));
  return rows.map((row, index) => Object.assign({ id: 'q' + (index + 1) }, row));
}

function taskStateAnchors(taskState) {
  const anchors = [];
  if (taskState.goal) anchors.push(taskState.goal.anchor);
  for (const field of ['acceptance', 'obligations', 'decisions', 'openQuestions', 'attempts', 'artifacts', 'filesInPlay', 'nextActions', 'gaps']) {
    for (const item of taskState[field] || []) {
      if (item.anchor) anchors.push(item.anchor);
      if (item.path && item.sha256) anchors.push('file:' + item.path + '@' + item.sha256);
    }
  }
  return new Set(anchors.filter((value) => typeof value === 'string' && value));
}

function evaluate(doc, context = {}) {
  const failures = [];
  const fail = (code) => { if (!failures.includes(code)) failures.push(code); };
  const taskState = context.taskState || {};
  const frame = context.frame || {};
  const questions = Array.isArray(doc.questions) ? doc.questions : [];
  const answers = Array.isArray(doc.answers) ? doc.answers : [];
  const answersByQuestion = new Map();
  const knownQuestionIds = questionIds(questions);
  for (const answer of answers) {
    if (!answer || typeof answer !== 'object') continue;
    if (!answersByQuestion.has(answer.questionId)) answersByQuestion.set(answer.questionId, []);
    answersByQuestion.get(answer.questionId).push(answer);
  }
  const knownAnchors = taskStateAnchors(taskState);
  const exposedAnchors = new Set(frame.exposed && Array.isArray(frame.exposed.anchors) ? frame.exposed.anchors : []);
  for (const anchor of exposedAnchors) knownAnchors.add(anchor);

  let coverageOk = questions.length > 0;
  let anchorsExist = questions.length > 0;
  let inScope = questions.length > 0;
  let groupCover = questions.length > 0;
  let exposed = questions.length > 0;

  for (const question of questions) {
    if (!question || typeof question.id !== 'string') {
      coverageOk = false;
      anchorsExist = false;
      inScope = false;
      groupCover = false;
      continue;
    }
    const matches = answersByQuestion.get(question.id) || [];
    if (matches.length !== 1 || !matches[0].text) {
      coverageOk = false;
      fail('CONTINUITY_FAILED');
    }
    const scope = new Set([...(question.sourceAnchors || []), ...(question.expectedAnchors || [])]);
    for (const anchor of [...(question.sourceAnchors || []), ...(question.expectedAnchors || [])]) {
      if (!knownAnchors.has(anchor) && !(context.anchorExists && context.anchorExists(anchor))) {
        anchorsExist = false;
        fail('ANCHOR_NOT_FOUND');
      }
    }
    const cited = new Set();
    for (const answer of matches) {
      if (answer.answerHash !== sha256(String(answer.text || ''))) {
        coverageOk = false;
        fail('CONTINUITY_FAILED');
      }
      for (const anchor of answer.citedAnchors || []) {
        cited.add(anchor);
        if (!knownAnchors.has(anchor) && !(context.anchorExists && context.anchorExists(anchor))) {
          anchorsExist = false;
          fail('ANCHOR_NOT_FOUND');
        }
        if (!scope.has(anchor)) {
          inScope = false;
          fail('ANCHOR_OUT_OF_SCOPE');
        }
        if (!exposedAnchors.has(anchor)) {
          exposed = false;
          fail('CITATION_NOT_EXPOSED');
        }
      }
    }
    const hits = (question.expectedAnchors || []).filter((anchor) => cited.has(anchor)).length;
    if (hits < question.minCitations) {
      groupCover = false;
      fail('CONTINUITY_FAILED');
    }
    if (matches.some((answer) => !answer.text || !Array.isArray(answer.citedAnchors) || answer.citedAnchors.length === 0)) {
      coverageOk = false;
      fail('CONTINUITY_FAILED');
    }
  }
  for (const answer of answers) {
    if (!knownQuestionIds.has(answer.questionId)) {
      coverageOk = false;
      fail('CONTINUITY_FAILED');
    }
  }

  const expectedCheckpoint = context.checkpointId || (taskState.lifecycle && taskState.lifecycle.checkpointId);
  const expectedProfile = context.profile || {};
  const expectedSnapshot = context.snapshotHash || (taskState.snapshot && taskState.snapshot.sourceSnapshotHash);
  const frameErrors = frame && frame.schema === 'context-frame/v1' ? validateFrame(frame) : [{ code: 'FRAME_MISSING' }];
  const model = context.model || {};
  const hashBindOk = frameErrors.length === 0
    && doc.taskId === taskState.taskId
    && doc.checkpointId === expectedCheckpoint
    && doc.frameId === frame.frameId
    && doc.snapshot && doc.snapshot.sourceSnapshotHash === expectedSnapshot
    && doc.profile && doc.profile.id === expectedProfile.id
    && (!expectedProfile.profileDigest || frame.profile.profileDigest === expectedProfile.profileDigest)
    && frame.taskId === doc.taskId
    && frame.snapshot && frame.snapshot.sourceSnapshotHash === expectedSnapshot
    && frame.profile && frame.profile.id === expectedProfile.id
    && doc.model && doc.model.name === model.name && doc.model.adapter === model.adapter && doc.model.callId === model.callId;
  if (!hashBindOk) fail('CONTINUITY_FAILED');

  const checks = [
    { rule: 'COVERAGE', ok: coverageOk },
    { rule: 'ANCHOR_EXISTS', ok: anchorsExist },
    { rule: 'ANCHOR_IN_SCOPE', ok: inScope },
    { rule: 'GROUP_COVER', ok: groupCover },
    { rule: 'CITATION_EXPOSED', ok: exposed },
    { rule: 'HASH_BIND', ok: hashBindOk },
  ];
  if (checks.some((check) => !check.ok) && failures.length === 0) fail('CONTINUITY_FAILED');
  return {
    result: checks.every((check) => check.ok) && failures.length === 0 ? 'pass' : 'fail',
    checks,
    failures,
  };
}

function questionIds(questions) {
  return new Set(questions.map((question) => question && question.id));
}

function certificateId(certificate) {
  const body = Object.assign({}, certificate);
  delete body.certificateId;
  return 'cert_' + crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex').slice(0, 24);
}

function createContinuityCertificate(input) {
  const options = input || {};
  const taskState = options.taskState;
  const frame = options.frame;
  const profile = options.profile;
  const model = options.model;
  const questions = options.questions || deriveControlQuestions(taskState);
  if (!Array.isArray(questions) || questions.length === 0) {
    throw continuityError('NO_CONTROL_QUESTIONS', 'cannot issue a certificate without control questions');
  }
  const checkpointId = options.checkpointId || (taskState.lifecycle && taskState.lifecycle.checkpointId);
  if (!CHECKPOINT_RE.test(String(checkpointId || ''))) {
    throw continuityError('CHECKPOINT_REQUIRED', 'a checkpointed task is required');
  }
  if (!frame || !FRAME_RE.test(String(frame.frameId || ''))) throw continuityError('FRAME_REQUIRED', 'a valid compiled frame is required');
  if (!profile || !profile.id || !Number.isInteger(profile.contextWindow) || profile.contextWindow < 1 || !profile.tokenizer) {
    throw continuityError('PROFILE_REQUIRED', 'profile id, contextWindow and tokenizer are required');
  }
  if (!model || !model.name || !['stub', 'mcp', 'cli'].includes(model.adapter) || !model.callId) {
    throw continuityError('MODEL_REQUIRED', 'model name, adapter and callId are required');
  }
  const answers = (Array.isArray(options.answers) ? options.answers : []).map((answer) => {
    const row = answer && typeof answer === 'object' ? answer : {};
    const text = String(row.text === undefined ? '' : row.text);
    return {
      questionId: String(row.questionId || ''),
      text,
      citedAnchors: uniqueSorted(row.citedAnchors),
      answerHash: sha256(text),
    };
  });
  const certificate = {
    schema: CERT_SCHEMA,
    certificateId: '',
    taskId: taskState.taskId,
    checkpointId,
    frameId: frame.frameId,
    snapshot: { sourceSnapshotHash: taskState.snapshot.sourceSnapshotHash },
    profile: {
      id: profile.id,
      contextWindow: profile.contextWindow,
      tokenizer: profile.tokenizer,
    },
    model: {
      name: model.name,
      adapter: model.adapter,
      callId: model.callId,
    },
    questions,
    answers,
    verification: { result: 'fail', checks: [], failures: [] },
    semanticReview: options.semanticReview || null,
    issuedAt: options.issuedAt || new Date().toISOString(),
    issuer: options.issuer || 'tool:contextpocket',
  };
  certificate.verification = evaluate(certificate, {
    taskState,
    frame,
    profile,
    model: certificate.model,
    checkpointId,
  });
  certificate.certificateId = certificateId(certificate);
  return certificate;
}

function verifyContinuityCertificate(certificate, context = {}) {
  if (!certificate || certificate.schema !== CERT_SCHEMA) {
    return { ok: false, code: 'UNSUPPORTED_SCHEMA', errors: ['schema must be ' + CERT_SCHEMA] };
  }
  if (certificate.certificateId !== certificateId(certificate)) {
    return { ok: false, code: 'CERT_ID_MISMATCH', errors: ['certificateId does not match content'] };
  }
  const verification = evaluate(certificate, context);
  if (verification.result !== certificate.verification.result
    || canonicalJson(verification.checks) !== canonicalJson(certificate.verification.checks)
    || canonicalJson(verification.failures) !== canonicalJson(certificate.verification.failures)) {
    return { ok: false, code: 'CONTINUITY_FAILED', errors: ['verification does not match the evidence'] };
  }
  return { ok: verification.result === 'pass', code: verification.result === 'pass' ? 'OK' : 'CONTINUITY_FAILED', verification };
}

function validateContinuityCertificate(certificate) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!certificate || typeof certificate !== 'object' || Array.isArray(certificate)) {
    return [{ code: 'NOT_OBJECT', message: 'continuity certificate must be an object' }];
  }
  const allowed = ['schema', 'certificateId', 'taskId', 'checkpointId', 'frameId', 'snapshot', 'profile', 'model',
    'questions', 'answers', 'verification', 'semanticReview', 'issuedAt', 'issuer'];
  for (const key of Object.keys(certificate)) if (!allowed.includes(key)) add('UNKNOWN_FIELD', 'unknown field: ' + key);
  if (certificate.schema !== CERT_SCHEMA) add('SCHEMA', 'schema must be ' + CERT_SCHEMA);
  if (!/^cert_[0-9a-f]{24}$/.test(String(certificate.certificateId || ''))) add('BAD_ID', 'certificateId invalid');
  if (!/^task_[0-9a-f]{12}$/.test(String(certificate.taskId || ''))) add('BAD_ID', 'taskId invalid');
  if (!CHECKPOINT_RE.test(String(certificate.checkpointId || ''))) add('BAD_ID', 'checkpointId invalid');
  if (!FRAME_RE.test(String(certificate.frameId || ''))) add('BAD_ID', 'frameId invalid');
  if (!certificate.snapshot || !HASH_RE.test(String(certificate.snapshot.sourceSnapshotHash || ''))) add('BAD_HASH', 'snapshot hash invalid');
  if (!certificate.profile || typeof certificate.profile.id !== 'string'
    || !Number.isInteger(certificate.profile.contextWindow) || !certificate.profile.tokenizer) {
    add('MISSING_FIELD', 'profile is incomplete');
  }
  if (!certificate.model || typeof certificate.model.name !== 'string'
    || !['stub', 'mcp', 'cli'].includes(certificate.model.adapter) || !certificate.model.callId) {
    add('MISSING_FIELD', 'model is incomplete');
  }
  const questions = Array.isArray(certificate.questions) ? certificate.questions : [];
  if (!Array.isArray(certificate.questions) || questions.length === 0) add('MISSING_FIELD', 'questions must be non-empty');
  const questionIdsSet = new Set();
  for (const question of questions) {
    if (!question || typeof question !== 'object' || Array.isArray(question)) {
      add('FIELD_TYPE', 'question must be an object');
      continue;
    }
    if (typeof question.id !== 'string') add('MISSING_FIELD', 'question id required');
    else if (questionIdsSet.has(question.id)) add('DUPLICATE_QUESTION', 'duplicate question ' + question.id);
    else questionIdsSet.add(question.id);
    if (!KIND_ORDER.includes(question.kind)) add('FIELD_TYPE', 'question kind invalid');
    if (typeof question.text !== 'string') add('MISSING_FIELD', 'question text required');
    if (!Array.isArray(question.sourceAnchors) || question.sourceAnchors.length === 0
      || question.sourceAnchors.some((anchor) => typeof anchor !== 'string' || !anchor)) add('FIELD_TYPE', 'sourceAnchors must be non-empty strings');
    if (!Array.isArray(question.expectedAnchors) || question.expectedAnchors.length === 0
      || question.expectedAnchors.some((anchor) => typeof anchor !== 'string' || !anchor)) add('FIELD_TYPE', 'expectedAnchors must be non-empty strings');
    if (!Number.isInteger(question.minCitations) || question.minCitations < 1) add('FIELD_TYPE', 'minCitations must be >= 1');
  }
  const answers = Array.isArray(certificate.answers) ? certificate.answers : [];
  if (!Array.isArray(certificate.answers)) add('FIELD_TYPE', 'answers must be an array');
  const answersByQuestion = new Map();
  for (const answer of answers) {
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
      add('FIELD_TYPE', 'answer must be an object');
      continue;
    }
    if (typeof answer.questionId !== 'string' || !questionIdsSet.has(answer.questionId)) add('UNKNOWN_QUESTION', 'answer questionId unknown');
    else answersByQuestion.set(answer.questionId, (answersByQuestion.get(answer.questionId) || 0) + 1);
    if (typeof answer.text !== 'string') add('MISSING_ANSWER', 'answer text required');
    if (!Array.isArray(answer.citedAnchors) || answer.citedAnchors.length === 0
      || answer.citedAnchors.some((anchor) => typeof anchor !== 'string' || !anchor)) add('CITATION_OUT_OF_SCOPE', 'citedAnchors must be non-empty strings');
    if (!HASH_RE.test(String(answer.answerHash || ''))) add('BAD_HASH', 'answerHash invalid');
  }
  for (const questionId of questionIdsSet) {
    if (!answersByQuestion.has(questionId)) add('MISSING_ANSWER', 'question ' + questionId + ' has no answer');
  }
  if (!certificate.verification || !['pass', 'fail', 'pending'].includes(certificate.verification.result)) {
    add('FIELD_TYPE', 'verification.result invalid');
  } else {
    const checks = Array.isArray(certificate.verification.checks) ? certificate.verification.checks : [];
    if (checks.length !== RULES.length || RULES.some((rule) => checks.filter((check) => check && check.rule === rule).length !== 1)
      || checks.some((check) => !check || typeof check.ok !== 'boolean')) {
      add('CHECK_SET', 'all six checks must appear exactly once with boolean results');
    }
    if (!Array.isArray(certificate.verification.failures)
      || certificate.verification.failures.some((failure) => typeof failure !== 'string')) add('FIELD_TYPE', 'verification.failures must be strings');
    if (certificate.verification.result === 'pass'
      && (checks.some((check) => !check || !check.ok)
        || !Array.isArray(certificate.verification.failures) || certificate.verification.failures.length > 0)) {
      add('RESULT_MISMATCH', 'pass requires all checks and no failures');
    }
    if (certificate.verification.result === 'pass') {
      for (const question of questions) {
        if (!question || typeof question.id !== 'string') continue;
        const cited = new Set();
        for (const answer of answers.filter((item) => item && item.questionId === question.id)) {
          for (const anchor of answer.citedAnchors || []) {
            cited.add(anchor);
            if (![...(question.sourceAnchors || []), ...(question.expectedAnchors || [])].includes(anchor)) {
              add('CITATION_OUT_OF_SCOPE', 'citation outside question scope: ' + anchor);
            }
          }
        }
        const hits = (question.expectedAnchors || []).filter((anchor) => cited.has(anchor)).length;
        if (hits < question.minCitations) add('GROUP_COVER_FAILED', 'question ' + question.id + ' lacks required expected citations');
      }
    }
  }
  if (certificate.semanticReview !== null) {
    const review = certificate.semanticReview;
    if (!review || typeof review !== 'object' || Array.isArray(review)
      || typeof review.by !== 'string' || typeof review.verdict !== 'string'
      || typeof review.notes !== 'string' || typeof review.anchor !== 'string') {
      add('SEMANTIC_REVIEW_SHAPE', 'semanticReview must be null or {by, verdict, notes, anchor}');
    } else if (Object.keys(review).some((key) => !['by', 'verdict', 'notes', 'anchor'].includes(key))) {
      add('UNKNOWN_FIELD', 'semanticReview contains unknown fields');
    }
  }
  if (typeof certificate.issuedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(certificate.issuedAt)) {
    add('FIELD_TYPE', 'issuedAt must be ISO-8601 with zone');
  }
  if (typeof certificate.issuer !== 'string' || !certificate.issuer) add('MISSING_FIELD', 'issuer required');
  if (certificate.certificateId !== certificateId(certificate)) add('CERT_ID_MISMATCH', 'certificateId does not match content');
  return errors;
}

module.exports = {
  CERT_SCHEMA,
  RULES,
  deriveControlQuestions,
  createContinuityCertificate,
  verifyContinuityCertificate,
  validateContinuityCertificate,
};
