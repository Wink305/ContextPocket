'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');
const merge = require(path.join(ROOT, 'lib', 'merge'));
const eventId = require(path.join(ROOT, 'lib', 'event-id'));
const writer = require(path.join(ROOT, 'lib', 'writer'));
const { parseLog } = require(path.join(ROOT, 'lib', 'parser'));

test('merge event-id: preview includes stable plan fields and repeated merge stays duplicate', () => {
  const source = makePocket('merge-event-source');
  const target = makePocket('merge-event-target');
  const appended = writer.appendLogBlock(source.pocketDir, {
    gist: 'source',
    user: 'merge identity test',
    action: '修改 src/cache.js',
  });
  assert.strictEqual(appended.success, true);
  const id = parseLog(source.pocketDir).blocks[0].eventId;
  const preview = merge.mergePocketImpl(target.pocketDir, { from: source.projectDir, dryRun: true });
  assert.strictEqual(preview.ok, true);
  assert.ok(preview.planId);
  assert.ok(preview.baseSnapshotHash);
  assert.strictEqual(preview.eventIdMap['1'], id);
  const first = merge.mergePocketImpl(target.pocketDir, { from: source.projectDir, dryRun: false, planId: preview.planId, baseSnapshotHash: preview.baseSnapshotHash, approved: true });
  assert.strictEqual(first.ok, true);
  const text = fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf8');
  assert.ok(text.indexOf(id) !== -1);
  const second = merge.mergePocketImpl(target.pocketDir, { from: source.projectDir, dryRun: true });
  assert.strictEqual(second.alreadyMerged, true);
});

test('merge event-id: stale plan is refused', () => {
  const source = makePocket('merge-stale-source');
  const target = makePocket('merge-stale-target');
  const appended = writer.appendLogBlock(source.pocketDir, {
    gist: 'stale',
    user: 'stale plan test',
    action: '修改 src/stale.js',
  });
  assert.strictEqual(appended.success, true);
  const stale = merge.mergePocketImpl(target.pocketDir, { from: source.projectDir, dryRun: false, planId: 'expired', baseSnapshotHash: 'expired' });
  assert.strictEqual(stale.ok, false);
  assert.match(stale.error, /planId|baseSnapshotHash/);
});

test('merge event-id: replaying a consumed plan is a no-op, not a stale failure', () => {
  const source = makePocket('merge-replay-source');
  const target = makePocket('merge-replay-target');
  writer.appendLogBlock(source.pocketDir, {
    gist: 'replay',
    user: 'replay test',
    action: '修改 src/replay.js',
  });

  const preview = merge.mergePocketImpl(target.pocketDir, { from: source.projectDir, dryRun: true });
  assert.strictEqual(preview.ok, true);
  const args = {
    from: source.projectDir,
    dryRun: false,
    planId: preview.planId,
    baseSnapshotHash: preview.baseSnapshotHash,
    approved: true,
  };
  const first = merge.mergePocketImpl(target.pocketDir, args);
  assert.strictEqual(first.ok, true);
  const afterFirst = fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf8');

  // 同一 planId 再放一次：计划因为自己已落地而"过期"，但目标已无新内容，
  // 所以这是幂等 no-op，不能报成 stale 失败
  const replay = merge.mergePocketImpl(target.pocketDir, args);
  assert.strictEqual(replay.ok, true, JSON.stringify(replay));
  assert.strictEqual(replay.alreadyMerged, true, JSON.stringify(replay));
  assert.strictEqual(fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf8'), afterFirst, '重放不能改动目标');
});
