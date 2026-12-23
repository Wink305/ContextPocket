'use strict';

const crypto = require('crypto');
const path = require('path');
const { assert, test, makePocket, ROOT } = require('./harness');
const { appendTaskEvent, createTask, deriveTaskState } = require(path.join(ROOT, 'lib', 'task-state'));
const frameMod = require(path.join(ROOT, 'lib', 'context-frame'));
const continuity = require(path.join(ROOT, 'lib', 'continuity'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { graphRootOf } = require(path.join(ROOT, 'lib', 'merkle'));

const PROFILE = {
  id: 'm2-test-profile',
  contextWindow: 8192,
  tokenizer: 'est-v1',
  profileDigest: 'sha256:' + crypto.createHash('sha256').update('test-profile').digest('hex'),
};
const MODEL = { name: 'scripted-test', adapter: 'stub', callId: 'call-test-1' };
const ISSUED_AT = '2026-01-02T03:04:05.000Z';

function makeCheckpointedTask(tag) {
  const made = makePocket(tag);
  const opened = createTask(made.pocketDir, { goal: 'Resume without losing the next action' });
  appendTaskEvent(made.pocketDir, {
    taskId: opened.taskId,
    kind: 'checkpoint',
    data: { checkpointId: 'ckpt_3333333333333333' },
  });
  const taskState = deriveTaskState(made.pocketDir, opened.taskId, { projectDir: made.projectDir });
  const snapshot = createSnapshot(made.pocketDir, { projectDir: made.projectDir });
  const root = graphRootOf(snapshot.nodeGraph);
  const frame = frameMod.buildFrame({
    taskId: opened.taskId,
    snapshot: {
      sourceSnapshotHash: taskState.snapshot.sourceSnapshotHash,
      graphRoot: root.root,
      leafCount: root.leafCount,
    },
    queryDigest: 'sha256:' + crypto.createHash('sha256').update('test-query').digest('hex'),
    profile: {
      id: PROFILE.id,
      profileDigest: PROFILE.profileDigest,
    },
    backend: 'session',
    pages: [],
    obligations: [],
    coverage: { total: 0, covered: 0, missing: 0, verdict: 'complete', ratio: { num: 0, den: 1 } },
    exposed: { anchors: taskState.nextActions.map((item) => item.anchor) },
  });
  return { made, taskState, frame };
}

test('continuity: control questions and certificate validate against the frozen contract', () => {
  const { taskState, frame } = makeCheckpointedTask('continuity-pass');
  const questions = continuity.deriveControlQuestions(taskState);
  assert.strictEqual(questions.length, 1);
  assert.strictEqual(questions[0].kind, 'next-step');
  const certificate = continuity.createContinuityCertificate({
    taskState,
    frame,
    profile: PROFILE,
    model: MODEL,
    questions,
    answers: [{
      questionId: questions[0].id,
      text: 'Continue with the recorded next action.',
      citedAnchors: questions[0].expectedAnchors,
    }],
    issuedAt: ISSUED_AT,
  });

  assert.strictEqual(certificate.verification.result, 'pass');
  assert.deepStrictEqual(continuity.validateContinuityCertificate(certificate), []);
  assert.strictEqual(continuity.verifyContinuityCertificate(certificate, {
    taskState,
    frame,
    profile: PROFILE,
    model: MODEL,
  }).ok, true);

  certificate.questions[0].text = 'tampered';
  assert.strictEqual(continuity.verifyContinuityCertificate(certificate, {
    taskState,
    frame,
    profile: PROFILE,
    model: MODEL,
  }).code, 'CERT_ID_MISMATCH');
});

test('continuity: citations absent from the exposed ledger fail verification', () => {
  const { taskState, frame } = makeCheckpointedTask('continuity-not-exposed');
  frame.exposed.anchors = [];
  const questions = continuity.deriveControlQuestions(taskState);
  const certificate = continuity.createContinuityCertificate({
    taskState,
    frame,
    profile: PROFILE,
    model: MODEL,
    questions,
    answers: [{
      questionId: questions[0].id,
      text: 'I remember the next action.',
      citedAnchors: questions[0].expectedAnchors,
    }],
    issuedAt: ISSUED_AT,
  });

  assert.strictEqual(certificate.verification.result, 'fail');
  assert.ok(certificate.verification.failures.includes('CITATION_NOT_EXPOSED'));
  assert.deepStrictEqual(continuity.validateContinuityCertificate(certificate), []);
});
