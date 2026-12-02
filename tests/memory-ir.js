'use strict';

const { assert, test, makeLinkedPocket, writePocketFile } = require('./harness');
const { compileMemoryIR, reviewMemory } = require('../lib/memory-ir');

test('memory IR: compiles stable, cited claims and temporal relationships without writing caches', () => {
  const { pocketDir } = makeLinkedPocket('memory-ir');
  const before = require('fs').readdirSync(require('path').join(pocketDir, 'assets')).sort();
  const first = compileMemoryIR(pocketDir);
  const second = compileMemoryIR(pocketDir);

  assert.strictEqual(first.schema, 'memory-ir/2');
  assert.strictEqual(first.sourceOfTruth, 'ContextPocket Markdown');
  assert.deepStrictEqual(first.assertions, second.assertions, 'derived IDs and ordering must be reproducible');
  assert.ok(first.assertions.some((claim) =>
    claim.kind === 'decision' && claim.text === '倒排，零依赖' && claim.source === 'decisions.md#ADR-1'
  ));
  assert.ok(first.assertions.some((claim) =>
    claim.kind === 'uncertainty' && claim.source === 'log.md#T3'
  ));
  const corrected = first.assertions.find((claim) => claim.node === 'T1');
  assert.strictEqual(corrected.temporalState, 'corrected');
  assert.strictEqual(corrected.validTo, 2);
  assert.strictEqual(corrected.recordedOn, '2026-11-01');
  assert.strictEqual(corrected.validToOn, '2026-11-02');
  assert.strictEqual(corrected.scope, 'pocket');
  assert.ok(corrected.lineage.some((entry) => entry.type === 'corrects' && entry.to === 'T1'));
  assert.ok(first.relations.some((edge) =>
    edge.type === 'supersedes' && edge.from === 'adr:ADR-2' && edge.to === 'adr:ADR-1'
  ));
  assert.deepStrictEqual(require('fs').readdirSync(require('path').join(pocketDir, 'assets')).sort(), before,
    'compiling the IR must not materialize caches');
});

test('memory review: separates explicit corrections and supersession from suggestive file changes', () => {
  const { pocketDir } = makeLinkedPocket('memory-review');
  const report = reviewMemory(pocketDir);

  assert.ok(report.findings.some((finding) =>
    finding.type === 'explicit_correction' && finding.certainty === 'explicit' &&
    finding.source === 'log.md#T1' && finding.evidence === 'log.md#T2'
  ));
  assert.ok(report.findings.some((finding) =>
    finding.type === 'decision_superseded' && finding.source === 'decisions.md#ADR-1'
  ));
  assert.ok(report.findings.some((finding) =>
    finding.type === 'related_file_changed_later' && finding.certainty === 'suggestive'
  ));
  assert.ok(report.findings.some((finding) =>
    finding.type === 'declared_uncertainty' && finding.source === 'log.md#T3'
  ));
});

test('memory review: missing structured evidence sources are surfaced without editing Markdown', () => {
  const { pocketDir } = makeLinkedPocket('memory-source-review');
  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge · K1',
    '',
    '## K1 · Missing source example',
    '- Topic: test/example',
    '- Kind: reference',
    '- Status: draft',
    '- Confidence: inferred',
    '- Sources: T99',
    '- Updated: 2026-11-03',
    '',
    '### Facts',
    '- This claim cites a missing turn.',
    '',
  ].join('\n'));

  const before = require('fs').readFileSync(require('path').join(pocketDir, 'knowledge.md'), 'utf8');
  const report = reviewMemory(pocketDir);
  assert.ok(report.findings.some((finding) =>
    finding.type === 'missing_evidence_source' && finding.evidence === 'T99'
  ));
  writePocketFile(pocketDir, 'knowledge.md', before.replace('Sources: T99', 'Sources: file:src/missing.js'));
  const fileSourceBeforeReview = require('fs').readFileSync(require('path').join(pocketDir, 'knowledge.md'), 'utf8');
  const fileSourceReport = reviewMemory(pocketDir);
  assert.ok(fileSourceReport.findings.some((finding) =>
    finding.type === 'missing_evidence_source' && finding.evidence === 'file:src/missing.js'
  ));
  assert.strictEqual(require('fs').readFileSync(require('path').join(pocketDir, 'knowledge.md'), 'utf8'), fileSourceBeforeReview);
});
