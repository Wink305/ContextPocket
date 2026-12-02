'use strict';

const { assert, test, makeLinkedPocket } = require('./harness');
const { buildContextPack } = require('../lib/context-pack');

const GOLD_CASES = [
  {
    name: 'corrected turn',
    task: '初版索引',
    expected: ['T1'],
    forbidden: ['T3'],
    trust: { T1: 'explicitly_corrected' },
  },
  {
    name: 'current decision',
    task: '改成混合检索',
    expected: ['ADR-2'],
    forbidden: [],
    trust: {},
  },
  {
    name: 'changed-file history',
    task: 'no matching task terms',
    changedFiles: ['src/a.ts'],
    expected: ['T1', 'T2', 'T3'],
    forbidden: [],
    trust: {},
  },
];

function runEvaluation(pocketDir) {
  const results = [];
  for (const fixture of GOLD_CASES) {
    const pack = buildContextPack(pocketDir, fixture.task, {
      changedFiles: fixture.changedFiles || [],
      workingTree: fixture.changedFiles ? { status: 'available', files: fixture.changedFiles } : null,
      trust: true,
      audit: true,
      useIndex: false,
      maxChars: 1800,
    });
    const items = pack.items.concat(pack.related);
    const refs = new Set(items.map((item) => item.ref));
    const trustByRef = new Map(items.map((item) => [item.ref, item.trust && item.trust.status]));
    results.push({
      name: fixture.name,
      expected: fixture.expected,
      missing: fixture.expected.filter((ref) => !refs.has(ref)),
      forbidden: fixture.forbidden.filter((ref) => refs.has(ref)),
      trustFailures: Object.entries(fixture.trust)
        .filter(([ref, status]) => trustByRef.get(ref) !== status)
        .map(([ref, status]) => ({ ref, expected: status, actual: trustByRef.get(ref) || null })),
      citationFailures: items.filter((item) => !item.source || !item.ref).map((item) => item.ref || item.title),
      budgetOk: pack.budget.used <= pack.budget.max,
      auditMatches: pack.audit.included.length === items.length,
      selectedEvidence: items.length,
    });
  }

  const expectedCount = results.reduce((sum, item) => sum + item.expected.length, 0);
  const missingCount = results.reduce((sum, item) => sum + item.missing.length, 0);
  const includedCount = results.reduce((sum, item) => sum + item.expected.length - item.missing.length, 0);
  const selectedCount = results.reduce((sum, item) => sum + item.selectedEvidence, 0);
  return {
    schema: 'context-evaluation/1',
    metrics: {
      evidenceRecall: expectedCount === 0 ? 1 : includedCount / expectedCount,
      staleLeakage: results.reduce((sum, item) => sum + item.trustFailures.length, 0),
      forbiddenEvidence: results.reduce((sum, item) => sum + item.forbidden.length, 0),
      citationCoverage: results.every((item) => item.citationFailures.length === 0) ? 1 : 0,
      budgetCompliance: results.every((item) => item.budgetOk) ? 1 : 0,
      auditConsistency: results.every((item) => item.auditMatches) ? 1 : 0,
      selectedEvidence: selectedCount,
    },
    cases: results,
  };
}

test('context evaluation: golden tasks preserve evidence, surface staleness and obey citations/budgets', () => {
  const { pocketDir } = makeLinkedPocket('context-evaluation');
  const report = runEvaluation(pocketDir);

  assert.strictEqual(report.schema, 'context-evaluation/1');
  assert.strictEqual(report.metrics.evidenceRecall, 1, JSON.stringify(report.cases));
  assert.strictEqual(report.metrics.staleLeakage, 0, JSON.stringify(report.cases));
  assert.strictEqual(report.metrics.forbiddenEvidence, 0, JSON.stringify(report.cases));
  assert.strictEqual(report.metrics.citationCoverage, 1);
  assert.strictEqual(report.metrics.budgetCompliance, 1);
  assert.strictEqual(report.metrics.auditConsistency, 1);
  console.log('  metrics: evidenceRecall=1.00 · staleLeakage=0 · citations=1.00 · budget=1.00');
});

module.exports = { GOLD_CASES, runEvaluation };
