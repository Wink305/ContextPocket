'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makeLinkedPocket, readPocketFile, writePocketFile } = require('./harness');
const { prepareChangeSet, previewChangeSet, applyChangeSet } = require('../lib/memory-changeset');

test('memory ChangeSet: preview is read-only and apply requires exact approval ids', () => {
  const { pocketDir } = makeLinkedPocket('memory-changeset');
  const before = readPocketFile(pocketDir, 'state.md');
  const marker = before.split(/\r?\n/).find((line) => line.trim() && !line.startsWith('#'));
  assert.ok(marker, 'fixture should provide a replaceable state line');

  const changeSet = prepareChangeSet(pocketDir, [{
    id: 'state-update',
    file: 'state.md',
    before: marker,
    after: marker + ' — reviewed',
    rationale: 'Make the verified status explicit.',
    evidence: ['log.md#T2'],
  }], { id: 'cs-fixture' });
  const preview = previewChangeSet(pocketDir, changeSet);

  assert.strictEqual(preview.ready, true);
  assert.strictEqual(preview.statuses[0].status, 'ready');
  assert.strictEqual(readPocketFile(pocketDir, 'state.md'), before);
  assert.throws(() => applyChangeSet(pocketDir, changeSet, []), /explicit approved/);
  const applied = applyChangeSet(pocketDir, changeSet, ['state-update']);
  assert.deepStrictEqual(applied.appliedIds, ['state-update']);
  assert.ok(readPocketFile(pocketDir, 'state.md').includes(marker + ' — reviewed'));
  const ledger = readPocketFile(pocketDir, 'review-ledger.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.strictEqual(ledger.length, 1);
  assert.strictEqual(ledger[0].hash, applied.ledgerHash);
  assert.strictEqual(ledger[0].files[0].file, 'state.md');
});

test('memory ChangeSet: stale bases are refused and unapproved items remain pending', () => {
  const { pocketDir } = makeLinkedPocket('memory-changeset-stale');
  const state = readPocketFile(pocketDir, 'state.md');
  const markers = state.split(/\r?\n/).filter((line) => line.startsWith('- <'));
  const [firstMarker, secondMarker] = markers;
  const changeSet = prepareChangeSet(pocketDir, [
    { id: 'first', file: 'state.md', before: firstMarker, after: firstMarker + ' A', rationale: 'A', evidence: ['log.md#T1'] },
    { id: 'second', file: 'state.md', before: secondMarker, after: secondMarker + ' B', rationale: 'B', evidence: ['log.md#T2'] },
  ]);
  const applied = applyChangeSet(pocketDir, changeSet, ['first']);
  assert.deepStrictEqual(applied.pendingIds, ['second']);
  assert.ok(readPocketFile(pocketDir, 'state.md').includes(firstMarker + ' A'));

  writePocketFile(pocketDir, 'state.md', state + '\nExternal edit.\n');
  assert.strictEqual(previewChangeSet(pocketDir, changeSet).ready, false);
  assert.throws(() => applyChangeSet(pocketDir, changeSet, ['first']), /changed after this ChangeSet/);
});

test('memory ChangeSet: invalid Markdown is rolled back and source files cannot escape the Pocket', () => {
  const { pocketDir } = makeLinkedPocket('memory-changeset-rollback');
  const knowledge = [
    '# Knowledge · K1',
    '',
    '## K1 · Verified note',
    '- Topic: test/verified',
    '- Kind: fact',
    '- Status: active',
    '- Confidence: inferred',
    '- Sources: T1',
    '- Updated: 2026-11-03',
    '',
    '### Facts',
    '- Evidence-backed statement.',
    '',
  ].join('\n');
  writePocketFile(pocketDir, 'knowledge.md', knowledge);
  const changeSet = prepareChangeSet(pocketDir, [{
    id: 'invalid-confidence',
    file: 'knowledge.md',
    before: '- Confidence: inferred',
    after: '- Confidence: not-a-confidence',
    rationale: 'This deliberately invalid change checks rollback.',
    evidence: ['log.md#T1'],
  }]);

  assert.throws(() => applyChangeSet(pocketDir, changeSet, ['invalid-confidence']), /verification/);
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md'), knowledge);
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'review-ledger.jsonl')), false,
    'a failed transaction must not leave an approval ledger record');
  assert.throws(() => prepareChangeSet(pocketDir, [{
    file: '../outside.md', before: 'a', after: 'b', rationale: 'unsafe path', evidence: ['T1'],
  }]), /cannot edit/);
  assert.ok(fs.existsSync(path.join(pocketDir, 'knowledge.md')));
});
