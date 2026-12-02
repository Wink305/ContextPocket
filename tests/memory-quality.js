'use strict';

const path = require('path');
const { assert, test, makeLinkedPocket, writePocketFile } = require('./harness');
const { checkMemoryQuality } = require('../lib/memory-quality');

test('memory quality: valid evidence passes while possible conflicts remain advisory', () => {
  const { pocketDir } = makeLinkedPocket('memory-quality-clean');
  const report = checkMemoryQuality(pocketDir);

  assert.strictEqual(report.schema, 'memory-quality/1');
  assert.strictEqual(report.ok, true, JSON.stringify(report.blockers));
  assert.strictEqual(report.blockers.length, 0);
  assert.ok(report.advisories.some((finding) => finding.type === 'related_file_changed_later'),
    'later file edits must remain visible as advisory review signals');

  const incremental = checkMemoryQuality(pocketDir, { changedFiles: ['src/a.ts'] });
  assert.strictEqual(incremental.scope.type, 'incremental');
  assert.ok(incremental.advisories.some((finding) =>
    finding.type === 'changed_code_file_linked_to_memory' && finding.evidence === 'src/a.ts'
  ));
});

test('memory quality: unsupported active knowledge claims and broken T references fail', () => {
  const { pocketDir } = makeLinkedPocket('memory-quality-invalid');
  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge · K1',
    '',
    '## K1 · Unsupported assertion',
    '- Topic: test/unsupported',
    '- Kind: fact',
    '- Status: active',
    '- Confidence: inferred',
    '- Sources:',
    '- Updated: 2026-11-03',
    '',
    '### Facts',
    '- This claim has no evidence.',
    '',
  ].join('\n'));

  const report = checkMemoryQuality(pocketDir);
  assert.strictEqual(report.ok, false);
  assert.ok(report.blockers.some((item) => item.category === 'knowledge-format'));
  assert.ok(report.blockers.some((item) => item.category === 'knowledge-source'));
  assert.ok(report.blockers.every((item) => item.severity === 'error'));
});
