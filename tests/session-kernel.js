'use strict';

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, ROOT } = require('./harness');
const sessionKernel = require(path.join(ROOT, 'lib', 'session-kernel'));
const taskState = require(path.join(ROOT, 'lib', 'task-state'));
const writer = require(path.join(ROOT, 'lib', 'writer'));
const { parseLogAll } = require(path.join(ROOT, 'lib', 'parser'));

function markdownHashes(pocketDir) {
  const hashes = {};
  for (const name of fs.readdirSync(pocketDir).filter((entry) => entry.endsWith('.md')).sort()) {
    hashes[name] = fs.readFileSync(path.join(pocketDir, name), 'utf8');
  }
  return hashes;
}

test('session kernel: checkpoint preview is read-only and record is idempotent', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-checkpoint');
  const before = markdownHashes(pocketDir);
  const preview = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Keep the task state explicit',
  });
  assert.strictEqual(preview.wouldOpenTask, true);
  assert.deepStrictEqual(markdownHashes(pocketDir), before);

  const recorded = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Keep the task state explicit',
    record: true,
  });
  assert.strictEqual(recorded.recorded, true);
  assert.strictEqual(recorded.taskState.lifecycle.state, 'checkpointed');
  assert.ok(fs.existsSync(recorded.capsulePath));

  const repeated = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    taskId: recorded.taskId,
    record: true,
  });
  assert.strictEqual(repeated.idempotent, true);
  assert.strictEqual(repeated.checkpointId, recorded.checkpointId);
  assert.strictEqual(parseLogAll(pocketDir).blocks.filter((block) =>
    block.taskMeta && block.taskMeta.taskId === recorded.taskId
      && block.taskMeta.kind === 'checkpoint').length, 1);
});

test('session kernel: resume compiles a task-bound frame without writes by default', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-resume');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Compile a task-bound frame',
    record: true,
  });
  const before = markdownHashes(pocketDir);
  const resumed = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    diff: true,
  });

  assert.strictEqual(resumed.ok, true);
  assert.strictEqual(resumed.frame.taskId, checkpoint.taskId);
  assert.strictEqual(resumed.taskState.lifecycle.state, 'checkpointed');
  assert.strictEqual(resumed.diff.pinned.lost.length, 0);
  assert.deepStrictEqual(markdownHashes(pocketDir), before);
});

test('session kernel: recorded resume is idempotent for the checkpoint/profile/actor key', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-resume-record');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Record a single resume edge',
    record: true,
  });
  const first = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    record: true,
  });
  const second = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    record: true,
  });

  assert.strictEqual(first.recorded, true);
  assert.strictEqual(second.idempotent, true);
  assert.strictEqual(second.taskState.lifecycle.state, 'running');
  assert.strictEqual(parseLogAll(pocketDir).blocks.filter((block) =>
    block.taskMeta && block.taskMeta.taskId === checkpoint.taskId
      && block.taskMeta.kind === 'resume').length, 1);
});

test('session kernel: continuity passes only when checkpoint questions are exposed and cited', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-continuity');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Keep the next action available after resume',
    nextActions: [{ id: 'N1', text: 'Run the targeted test suite', anchor: 'state:next#1' }],
    record: true,
  });
  const pending = sessionKernel.continuityCheck(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
  });
  assert.strictEqual(pending.status, 'pending');
  const question = pending.questions[0];
  const checked = sessionKernel.continuityCheck(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    answers: [{
      questionId: question.id,
      text: 'Run the targeted test suite before continuing.',
      citedAnchors: question.expectedAnchors,
    }],
    modelName: 'scripted-test',
    adapter: 'stub',
    callId: 'session-kernel-test-1',
    issuedAt: '2026-01-02T03:04:05.000Z',
  });

  assert.strictEqual(checked.ok, true, JSON.stringify(checked.certificate.verification));
  assert.strictEqual(checked.certificate.verification.result, 'pass');
});

test('session kernel: verify reports stale capsules instead of repairing them', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-stale');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Detect snapshot drift',
    record: true,
  });
  fs.appendFileSync(path.join(pocketDir, 'state.md'), '\n\n## New context\nchanged\n', 'utf8');
  const result = sessionKernel.verify(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
  });

  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'STALE_SESSION');
});

test('session kernel: epistemic queries use recorded frame exposure and task time', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-epistemic');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Preserve the next action',
    record: true,
  });
  const resumed = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    record: true,
  });
  const known = sessionKernel.epistemic(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    at: 'T' + resumed.resumeEvent.tId,
    subject: 'state:next#1',
  });
  assert.strictEqual(known.status, 'known@t');
  assert.strictEqual(known.frameId, resumed.frame.frameId);
  assert.ok(Number.isInteger(known.pageIndex));
  assert.deepStrictEqual(known.anchors, ['state:next#1']);
  const notExposed = sessionKernel.epistemic(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    at: 'T' + resumed.resumeEvent.tId,
    subject: resumed.taskState.goal.anchor,
  });
  assert.strictEqual(notExposed.status, 'not-exposed@t');

  const unknown = sessionKernel.epistemic(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    at: 'T1',
    subject: 'state:next#1',
  });
  assert.strictEqual(unknown.status, 'unknown');
  assert.strictEqual(unknown.reason, 'NO_RECORDED_FRAME');
});

test('session kernel: epistemic rejects a tampered recorded frame', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-epistemic-tamper');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Detect frame evidence tampering',
    record: true,
  });
  const resumed = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    record: true,
  });
  const artifactPath = path.join(sessionKernel.framesDir(pocketDir), resumed.frame.frameId + '.json');
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
  artifact.frame.exposed.anchors = [];
  fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2) + '\n', 'utf8');

  assert.throws(() => sessionKernel.epistemic(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    at: 'T' + resumed.resumeEvent.tId,
    subject: 'state:next#1',
  }), (error) => error.code === 'EPISTEMIC_EVIDENCE_INVALID');
});

test('session kernel: epistemic rejects a broken task-event parent chain', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-epistemic-chain');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Detect a broken task-event chain',
    record: true,
  });
  const resumed = sessionKernel.resume(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    record: true,
  });
  taskState.appendTaskEvent(pocketDir, {
    taskId: checkpoint.taskId,
    kind: 'gap-accept',
    parentEventId: 'evt_' + '0'.repeat(32),
  });

  assert.throws(() => sessionKernel.epistemic(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    at: 'T' + resumed.resumeEvent.tId,
    subject: 'state:next#1',
  }), (error) => error.code === 'TASK_CHAIN_INVALID');
});

test('session kernel: preflight blocks stale state and unaccepted gaps', () => {
  const stale = makePocket('session-kernel-preflight-stale');
  const staleCheckpoint = sessionKernel.checkpoint(stale.pocketDir, {
    projectDir: stale.projectDir,
    goal: 'Block stale session state',
    record: true,
  });
  fs.appendFileSync(path.join(stale.pocketDir, 'state.md'), '\n\n## Drift\nchanged\n', 'utf8');
  const staleResult = sessionKernel.preflight(stale.pocketDir, {
    projectDir: stale.projectDir,
    taskId: staleCheckpoint.taskId,
  });
  assert.strictEqual(staleResult.ok, false);
  assert.ok(staleResult.checks.some((check) => check.id === 'stale-session' && !check.ok));

  const gap = makePocket('session-kernel-preflight-gap');
  const opened = taskState.createTask(gap.pocketDir, {
    goal: 'Require an explicit gap decision',
    gaps: [{
      id: 'G1',
      kind: 'missing-evidence',
      text: 'A required source is missing.',
      accepted: false,
      anchor: 'state:next#2',
    }],
  });
  const gapCheckpoint = sessionKernel.checkpoint(gap.pocketDir, {
    projectDir: gap.projectDir,
    taskId: opened.taskId,
    record: true,
  });
  const gapResult = sessionKernel.preflight(gap.pocketDir, {
    projectDir: gap.projectDir,
    taskId: gapCheckpoint.taskId,
  });
  assert.strictEqual(gapResult.ok, false);
  assert.ok(gapResult.checks.some((check) =>
    check.id === 'unaccepted-blocking-gaps' && check.items.includes('G1')));

  const accepted = makePocket('session-kernel-preflight-accepted-gap');
  const acceptedTask = taskState.createTask(accepted.pocketDir, {
    goal: 'Record an accepted gap',
    gaps: [{
      id: 'G2',
      kind: 'missing-evidence',
      text: 'A source is unavailable.',
      accepted: false,
      anchor: 'state:next#2',
    }],
  });
  taskState.appendTaskEvent(accepted.pocketDir, {
    taskId: acceptedTask.taskId,
    kind: 'gap-accept',
    data: {
      gap: {
        id: 'G2',
        kind: 'missing-evidence',
        text: 'A source is unavailable.',
        accepted: false,
        anchor: 'state:next#2',
      },
      reason: 'Proceed with the documented limitation.',
    },
  });
  const acceptedCheckpoint = sessionKernel.checkpoint(accepted.pocketDir, {
    projectDir: accepted.projectDir,
    taskId: acceptedTask.taskId,
    record: true,
  });
  const acceptedResult = sessionKernel.preflight(accepted.pocketDir, {
    projectDir: accepted.projectDir,
    taskId: acceptedCheckpoint.taskId,
  });
  assert.ok(acceptedResult.checks.some((check) =>
    check.id === 'unaccepted-blocking-gaps' && check.ok));
});

test('session kernel: preflight requires and accepts a control-question certificate', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-preflight-question');
  const opened = taskState.createTask(pocketDir, {
    goal: 'Require a control-question answer',
    openQuestions: [{
      id: 'Q1',
      blocking: true,
      text: 'Which migration path is approved?',
      anchor: 'state:next#2',
    }],
  });
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    taskId: opened.taskId,
    record: true,
  });
  const pending = sessionKernel.preflight(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
  });
  assert.strictEqual(pending.ok, false);
  assert.ok(pending.checks.some((check) =>
    check.id === 'unanswered-control-questions' && check.items.length > 0));

  const pendingContinuity = sessionKernel.continuityCheck(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
  });
  sessionKernel.continuityCheck(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
    answers: pendingContinuity.questions.map((question) => ({
      questionId: question.id,
      text: question.text,
      citedAnchors: question.expectedAnchors,
    })),
    modelName: 'scripted-test',
    adapter: 'stub',
    callId: 'preflight-test-1',
    issuedAt: '2026-01-02T03:04:05.000Z',
    record: true,
  });
  const ready = sessionKernel.preflight(pocketDir, {
    projectDir,
    taskId: checkpoint.taskId,
  });
  assert.strictEqual(ready.ok, true, JSON.stringify(ready));
});

test('session kernel: generated handoff points to the current session capsule', () => {
  const { projectDir, pocketDir } = makePocket('session-kernel-handoff-pointer');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Expose the resumable session from handoff',
    record: true,
  });
  const legacyHandoff = writer.generateHandoff(pocketDir);
  const legacyContent = fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf8');
  assert.strictEqual(legacyHandoff.session, undefined);
  assert.ok(!legacyContent.includes('Continuity Kernel'));

  const handoff = writer.generateHandoff(pocketDir, { format: 'v2' });
  const content = fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf8');
  assert.deepStrictEqual(handoff.session, {
    taskId: checkpoint.taskId,
    path: '.contextpocket/sessions/' + checkpoint.taskId + '.ctxsession.md',
  });
  assert.ok(content.includes(JSON.stringify(handoff.session)));
  assert.ok(content.includes('[' + handoff.session.path + '](' + handoff.session.path + ')'));
});
