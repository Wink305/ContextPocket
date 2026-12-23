'use strict';

const path = require('path');
const { assert, test, makePocket, makeV1Pocket, ROOT } = require('./harness');
const {
  appendTaskEvent,
  createTask,
  deriveTaskState,
  validateTaskState,
} = require(path.join(ROOT, 'lib', 'task-state'));

test('M2 task-state projects explicit task events deterministically', () => {
  const { projectDir, pocketDir } = makePocket('task-state-projection');
  const opened = createTask(pocketDir, {
    goal: 'Implement deterministic task projection',
    acceptance: [
      'Projection can be reconstructed',
      { text: 'Invalid source anchor is explicit', anchor: 'not-an-anchor' },
    ],
  });
  const first = deriveTaskState(pocketDir, opened.taskId, { projectDir });
  const second = deriveTaskState(pocketDir, opened.taskId, { projectDir });

  assert.deepStrictEqual(first, second);
  assert.strictEqual(first.taskId, opened.taskId);
  assert.strictEqual(first.lifecycle.state, 'running');
  assert.strictEqual(first.goal.text, 'Implement deterministic task projection');
  assert.strictEqual(first.acceptance[0].status, 'open');
  assert.strictEqual(first.gaps[0].kind, 'unanchored');
  assert.deepStrictEqual(validateTaskState(first), []);

  appendTaskEvent(pocketDir, {
    taskId: opened.taskId,
    kind: 'checkpoint',
    data: {
      checkpointId: 'ckpt_1111111111111111',
      nextActions: [{ id: 'N1', text: 'Resume implementation' }],
    },
  });
  const checkpointed = deriveTaskState(pocketDir, opened.taskId, { projectDir });
  assert.strictEqual(checkpointed.lifecycle.state, 'checkpointed');
  assert.strictEqual(checkpointed.lifecycle.checkpointId, 'ckpt_1111111111111111');
  assert.strictEqual(checkpointed.nextActions[0].anchor, 'state:next#1');

  appendTaskEvent(pocketDir, {
    taskId: opened.taskId,
    kind: 'resume',
    data: { resumeOf: 'ckpt_1111111111111111' },
  });
  const resumed = deriveTaskState(pocketDir, opened.taskId, { projectDir });
  assert.strictEqual(resumed.lifecycle.state, 'running');
  assert.strictEqual(resumed.causal.resumeOf, 'ckpt_1111111111111111');
});

test('M2 task-state rejects unanchored items and v1 task writes', () => {
  const { projectDir, pocketDir } = makePocket('task-state-anchor-validation');
  const opened = createTask(pocketDir, { goal: 'Validate anchor safety' });
  const state = deriveTaskState(pocketDir, opened.taskId, { projectDir });
  state.goal.anchor = '';
  assert.strictEqual(validateTaskState(state)[0].code, 'UNANCHORED');

  const v1 = makeV1Pocket('task-state-v1-guard');
  assert.throws(() => createTask(v1.pocketDir, { goal: 'Must not write task metadata' }), {
    code: 'SESSION_REQUIRES_FORMAT_V2',
  });
});

test('M2 task-state detects two resumes from the same checkpoint as a fork', () => {
  const { projectDir, pocketDir } = makePocket('task-state-fork');
  const opened = createTask(pocketDir, { goal: 'Detect forked resumes' });
  appendTaskEvent(pocketDir, {
    taskId: opened.taskId,
    kind: 'checkpoint',
    data: { checkpointId: 'ckpt_2222222222222222' },
  });
  appendTaskEvent(pocketDir, {
    taskId: opened.taskId,
    kind: 'resume',
    data: { resumeOf: 'ckpt_2222222222222222' },
  });
  appendTaskEvent(pocketDir, {
    taskId: opened.taskId,
    kind: 'resume',
    data: { resumeOf: 'ckpt_2222222222222222' },
  });
  assert.throws(() => deriveTaskState(pocketDir, opened.taskId, { projectDir }), {
    code: 'TASK_FORKED',
  });
});
