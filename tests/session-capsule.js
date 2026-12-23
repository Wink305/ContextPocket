'use strict';

const path = require('path');
const { assert, test, makePocket, ROOT } = require('./harness');
const { appendTaskEvent, createTask, deriveTaskState } = require(path.join(ROOT, 'lib', 'task-state'));
const sessionCapsule = require(path.join(ROOT, 'lib', 'session-capsule'));

function makeState(tag) {
  const made = makePocket(tag);
  const opened = createTask(made.pocketDir, { goal: 'Resume without losing the next action' });
  appendTaskEvent(made.pocketDir, {
    taskId: opened.taskId,
    kind: 'checkpoint',
    data: { checkpointId: 'ckpt_4444444444444444' },
  });
  return deriveTaskState(made.pocketDir, opened.taskId, { projectDir: made.projectDir });
}

test('session capsule: portable Markdown round-trips with task and checkpoint bindings', () => {
  const taskState = makeState('session-capsule-roundtrip');
  const capsule = sessionCapsule.createSessionCapsule({
    taskState,
    profileId: 'm2-profile',
  });
  const markdown = sessionCapsule.renderSessionCapsule(capsule);
  const parsed = sessionCapsule.parseSessionCapsule(markdown);

  assert.deepStrictEqual(parsed, capsule);
  assert.strictEqual(sessionCapsule.verifySessionCapsule(markdown).ok, true);
  assert.strictEqual(
    sessionCapsule.verifySessionCapsule(markdown, {
      taskState: { snapshot: { sourceSnapshotHash: 'sha256:' + '0'.repeat(64) } },
    }).code,
    'STALE_SESSION'
  );
});

test('session capsule: payload tampering fails its canonical hash', () => {
  const capsule = sessionCapsule.createSessionCapsule({
    taskState: makeState('session-capsule-tamper'),
    profileId: 'm2-profile',
  });
  const markdown = sessionCapsule.renderSessionCapsule(capsule)
    .replace('Resume without losing the next action', 'Changed without rehashing');
  assert.throws(() => sessionCapsule.parseSessionCapsule(markdown), {
    code: 'CAPSULE_HASH_MISMATCH',
  });
});
