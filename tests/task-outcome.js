'use strict';

/**
 * task-outcome/v1 与 maintenance-proposal/v1（3.10 M3）
 *
 * 锁死的边界：
 *   - 来源级别 user-report / ci-artifact / tool-observed 各有真实性约束；
 *   - 「未使用」不等于「无用」；一次结果不单独触发归档/降级；
 *   - 提案带基础快照、来源、影响文件、审批 ID；基线变了旧提案拒绝应用；
 *   - 写回只走 ChangeSet 的 before/after（只做有确定性文本编辑的动作）。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const outcomeMod = require(path.join(ROOT, 'lib', 'task-outcome'));
const { snapshotIdentity } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

const SEED_KNOWLEDGE = [
  '# Knowledge · K1',
  '',
  '## K1 · 倒排索引策略',
  '- Topic: retrieval/index',
  '- Kind: decision',
  '- Status: active',
  '- Confidence: confirmed',
  '- Sources: T1',
  '- Updated: 2026-11-03',
  '',
  '### Facts',
  '- 用倒排索引。',
  '',
].join('\n');

function fakeCapsule() {
  return {
    schema: 'context-capsule/v1',
    hardConstraints: [{ text: '不得引入运行时依赖', reason: 'hard-constraint' }],
    directEvidence: [{ text: 'T1 记录：倒排索引写入路径', reason: 'direct-hit', anchor: { file: 'log.md' } }],
    decisions: [{ text: '用倒排索引', reason: 'active-decision', anchor: { file: 'decisions.md' } }],
    testsAndFiles: [{ path: 'src/a.ts', basis: 'decision' }],
    conflicts: [],
    gaps: [],
  };
}

function baseOutcome(extra) {
  return Object.assign({
    schema: 'task-outcome/v1',
    capsuleId: 'cap-1',
    snapshotId: 'snap-1',
    task: '实现倒排索引',
    changedFiles: ['src/a.ts', 'src/b.ts'],
    tests: [{ id: 'unit', reportedExit: 1, sourceKind: 'user-report' }],
    usedSources: ['倒排索引写入路径', 'decisions.md'],
    missingEvidence: ['为什么多跳会慢'],
    corrections: ['倒排需要前缀过滤'],
    userConfirmed: true,
  }, extra || {});
}

test('outcome: source levels are enforced — a model self-report cannot masquerade as tool observation', () => {
  assert.ok(outcomeMod.validateOutcome(baseOutcome()).length === 0, 'a clean user-reported outcome passes');

  const badKind = baseOutcome({ tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'model-says' }] });
  assert.ok(outcomeMod.validateOutcome(badKind).some((e) => e.code === 'SOURCE_KIND'));

  const fakeObservation = baseOutcome({ tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'tool-observed', evidence: 'out/test.log' }] });
  assert.ok(outcomeMod.validateOutcome(fakeObservation).some((e) => e.code === 'OBSERVATION_UNVERIFIED'),
    'without explicit ContextPocket approval a tool-observed entry is refused');

  const modelApproved = baseOutcome({ observedBy: 'the-model-itself', tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'tool-observed', evidence: 'out/test.log' }] });
  assert.ok(outcomeMod.validateOutcome(modelApproved).some((e) => e.code === 'OBSERVATION_UNVERIFIED'));

  const realObservation = baseOutcome({ observedBy: 'context-packet', tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'tool-observed', evidence: 'out/test.log' }] });
  assert.deepStrictEqual(outcomeMod.validateOutcome(realObservation), [], 'explicit ContextPocket observation with evidence is accepted');

  const ciWithoutArtifact = baseOutcome({ tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'ci-artifact' }] });
  assert.ok(outcomeMod.validateOutcome(ciWithoutArtifact).some((e) => e.code === 'MISSING_FIELD'));

  assert.ok(outcomeMod.validateOutcome(baseOutcome({ capsuleId: '' })).some((e) => e.code === 'MISSING_FIELD'));
  assert.ok(outcomeMod.validateOutcome(null).some((e) => e.code === 'NOT_OBJECT'));
  assert.ok(outcomeMod.validateOutcome(baseOutcome({ schema: 'task-outcome/v2' })).some((e) => e.code === 'SCHEMA'));
});

test('outcome: feedback analysis separates used / unused / missing, file delta and test evidence classes', () => {
  const outcome = baseOutcome({
    tests: [
      { id: 'unit', reportedExit: 1, sourceKind: 'user-report' },
      { id: 'ci-lint', reportedExit: 0, sourceKind: 'ci-artifact', evidence: 'out/lint.log' },
      { id: 'e2e', reportedExit: 0, sourceKind: 'tool-observed', evidence: 'out/e2e.log' },
    ],
    observedBy: 'context-packet',
  });
  const feedback = outcomeMod.analyzeOutcome(outcome, { capsule: fakeCapsule() });

  assert.strictEqual(feedback.schema, 'task-feedback/v1');
  assert.deepStrictEqual(feedback.usedSources.matched.sort(), ['倒排索引写入路径', 'decisions.md'].sort());
  assert.strictEqual(feedback.unusedIsNotUseless, true);
  const unusedTexts = feedback.unusedSources.map((item) => item.text).sort();
  assert.deepStrictEqual(unusedTexts, ['src/a.ts', '不得引入运行时依赖'].sort(), 'unused is reported, never labelled useless');

  assert.deepStrictEqual(feedback.fileDelta.inCapsule, ['src/a.ts']);
  assert.deepStrictEqual(feedback.fileDelta.notInCapsule, ['src/b.ts']);
  assert.deepStrictEqual(feedback.fileDelta.predictedNotChanged, []);

  const byId = new Map(feedback.tests.map((item) => [item.id, item]));
  assert.strictEqual(byId.get('unit').treatedAs, 'report-only');
  assert.strictEqual(byId.get('unit').independentEvidence, false);
  assert.strictEqual(byId.get('ci-lint').treatedAs, 'external-artifact');
  assert.strictEqual(byId.get('ci-lint').independentEvidence, true);
  assert.strictEqual(byId.get('e2e').treatedAs, 'tool-observed');
  assert.strictEqual(feedback.missingEvidence.length, 1);
  assert.strictEqual(feedback.corrections.length, 1);
});

test('outcome: proposal carries base snapshot, sources, affected files, approval id and is deterministic', () => {
  const outcome = baseOutcome();
  const feedback = outcomeMod.analyzeOutcome(outcome, { capsule: fakeCapsule() });
  const proposal = outcomeMod.generateProposal(outcome, feedback, { snapshotId: 'snap-1', sources: ['log.md', 'decisions.md'] });

  assert.strictEqual(proposal.schema, 'maintenance-proposal/v1');
  assert.match(proposal.id, /^mp:[0-9a-f]{16}$/);
  assert.strictEqual(proposal.approvalId, 'approval:' + proposal.id);
  assert.strictEqual(proposal.baseSnapshotId, 'snap-1');
  assert.deepStrictEqual(proposal.affectedFiles, ['src/a.ts', 'src/b.ts']);
  assert.deepStrictEqual(outcomeMod.validateProposal(proposal), []);

  const kinds = proposal.actions.map((action) => action.action);
  assert.ok(kinds.includes('keep-open'), 'missing evidence => keep-open');
  assert.ok(kinds.includes('supersede'), 'user correction => supersede needs approval');
  assert.ok(kinds.includes('add-relation'), 'changed file outside the capsule => add-relation');
  assert.ok(kinds.includes('mark-conflict'), 'non-zero reported exit => mark-conflict');
  for (const action of proposal.actions) {
    assert.ok(outcomeMod.PROPOSAL_ACTIONS.includes(action.action));
    assert.ok(action.reason && action.target);
  }

  const again = outcomeMod.generateProposal(outcome, feedback, { snapshotId: 'snap-1', sources: ['decisions.md', 'log.md'] });
  assert.deepStrictEqual(again, proposal, 'same outcome + options => identical proposal and id');

  // 干净结果不会生成任何降级/归档动作
  const clean = baseOutcome({ tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'user-report' }], missingEvidence: [], corrections: [], changedFiles: ['src/a.ts'] });
  const cleanFeedback = outcomeMod.analyzeOutcome(clean, { capsule: fakeCapsule() });
  const cleanProposal = outcomeMod.generateProposal(clean, cleanFeedback, { snapshotId: 'snap-1' });
  assert.deepStrictEqual(cleanProposal.actions.map((a) => a.action), ['keep-open'], 'a clean single outcome never proposes downgrade or archive');

  // 多条未使用来源只建议调整供给策略，不自动改权重
  const policyOutcome = baseOutcome({ usedSources: [], changedFiles: ['src/a.ts'], tests: [], missingEvidence: [], corrections: [] });
  const policyFeedback = outcomeMod.analyzeOutcome(policyOutcome, { capsule: fakeCapsule() });
  const policyProposal = outcomeMod.generateProposal(policyOutcome, policyFeedback, { snapshotId: 'snap-1' });
  assert.ok(policyProposal.actions.some((action) => action.action === 'adjust-capsule-policy'));

  assert.ok(outcomeMod.validateProposal({ schema: 'maintenance-proposal/v1' }).length >= 3);
  assert.ok(outcomeMod.validateProposal(Object.assign({}, proposal, { actions: [{ id: 'a1', action: 'teleport', target: 'x', reason: 'r' }] })).some((e) => e.code === 'ACTION'));
});

test('outcome: proposal → ChangeSet is a before/after edit of the K note, and a stale baseline is refused', () => {
  const { pocketDir } = makePocket('task-outcome-apply');
  writePocketFile(pocketDir, 'knowledge.md', SEED_KNOWLEDGE);
  const baseId = snapshotIdentity(pocketDir).snapshotId;

  const proposal = {
    schema: 'maintenance-proposal/v1',
    id: 'mp:0123456789abcdef',
    approvalId: 'approval:mp:0123456789abcdef',
    baseSnapshotId: baseId,
    capsuleId: 'cap-1',
    task: '实现倒排索引',
    affectedFiles: ['src/a.ts'],
    sources: ['log.md'],
    actions: [
      { id: 'a1', action: 'mark-stale', target: 'K1', reason: '来源已被改写', sources: ['task-outcome:cap-1'] },
      { id: 'a2', action: 'mark-conflict', target: 'K1', reason: '用户纠正', sources: ['task-outcome:cap-1'] },
      { id: 'a3', action: 'add-relation', target: 'src/b.ts', reason: '无确定性文本编辑', sources: [] },
    ],
  };
  const before = fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf8');
  const result = outcomeMod.proposalToChangeSet(pocketDir, proposal);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.changeSet.schema, 'memory-changeset/1');
  assert.strictEqual(result.changeSet.changes.length, 2, 'only actions with deterministic text edits become changes');
  assert.ok(result.skipped.some((item) => item.id === 'a3' && item.reason === 'NO_DIRECT_EDIT'));
  for (const change of result.changeSet.changes) {
    assert.strictEqual(change.file, 'knowledge.md');
    assert.deepStrictEqual(change.evidence, ['knowledge.md#K1']);
    assert.ok(before.includes(change.before));
    assert.notStrictEqual(change.before, change.after);
  }
  const joined = result.changeSet.changes.map((c) => c.after).join('\n');
  assert.ok(joined.includes('- Status: stale'));
  assert.ok(joined.includes('- Confidence: disputed'));
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf8'), before, 'preparing a ChangeSet must not write the pocket');

  // 基线漂移后旧提案被拒绝应用
  writePocketFile(pocketDir, 'readme.md', fs.readFileSync(path.join(pocketDir, 'readme.md'), 'utf8') + '\n<!-- drift -->\n');
  let caught = null;
  try { outcomeMod.proposalToChangeSet(pocketDir, proposal); } catch (error) { caught = error; }
  assert.ok(caught, 'stale proposal must throw');
  assert.strictEqual(caught.code, 'STALE_PROPOSAL');

  // 只含无文本编辑动作的提案：如实返回 NO_APPLICABLE_ACTIONS
  const unsupported = Object.assign({}, proposal, {
    baseSnapshotId: snapshotIdentity(pocketDir).snapshotId,
    actions: [{ id: 'a1', action: 'distill', target: 'x', reason: 'r', sources: [] }],
  });
  const none = outcomeMod.proposalToChangeSet(pocketDir, unsupported);
  assert.strictEqual(none.ok, false);
  assert.strictEqual(none.code, 'NO_APPLICABLE_ACTIONS');
  assert.strictEqual(none.changeSet, null);
});