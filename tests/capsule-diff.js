'use strict';

/**
 * capsule-diff/v1 与 why-included（3.10 M2）
 *
 * 把「Overlay 改了图」升级成「对这次任务上下文有什么影响」：
 *   - added / removed / changed 覆盖六个区块；
 *   - 硬约束变化单列（禁止静默隐藏）；
 *   - 同一成本模型才相减，不同模型如实拒绝；
 *   - causedBy 能把撤回决策对应到具体算子，对不上进 unexplained；
 *   - Overlay 编译全程只读：真实口袋的 Markdown 与快照图一字不变。
 */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { assert, test, makeLinkedPocket, ROOT } = require('./harness');

const capsuleMod = require(path.join(ROOT, 'lib', 'context-capsule'));
const capsuleDiff = require(path.join(ROOT, 'lib', 'capsule-diff'));
const overlayMod = require(path.join(ROOT, 'lib', 'scenario-overlay'));
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

function addRedLines(pocketDir, entries) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  const blocks = entries.map((entry, index) => '## 🔒 T' + (index + 1) + ' · ' + entry.gist + '\n' + entry.body);
  fs.writeFileSync(file, base + '\n\n' + blocks.join('\n\n') + '\n', 'utf8');
}

function markdownHashes(pocketDir) {
  const out = {};
  for (const file of fs.readdirSync(pocketDir).sort()) {
    if (!file.endsWith('.md')) continue;
    out[file] = crypto.createHash('sha256').update(fs.readFileSync(path.join(pocketDir, file))).digest('hex');
  }
  return out;
}

function provider(dir, query, opts) {
  return buildContextPack(dir, query, opts);
}

test('capsule-diff: retracting the decision claim removes it from the candidate capsule and is attributed to the operator', () => {
  const { pocketDir } = makeLinkedPocket('capsule-diff-overlay');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);
  const before = markdownHashes(pocketDir);
  const snapshot = createSnapshot(pocketDir);
  const graphSnapshot = JSON.stringify(snapshot.nodeGraph);

  const base = capsuleMod.buildCapsule(pocketDir, '倒排索引', { backgroundProvider: provider });
  assert.deepStrictEqual(capsuleMod.validateCapsule(base), []);
  assert.strictEqual(base.decisions.length, 1, 'fixture must have exactly one current decision');

  const decisionAssertion = snapshot.ir.assertions.find((a) => a.kind === 'decision' && a.text === base.decisions[0].text);
  assert.ok(decisionAssertion, 'decision item must map back to an IR assertion');

  const overlay = {
    schema: 'scenario-overlay/v1',
    hypothetical: true,
    mutations: [{ op: 'retractClaim', id: decisionAssertion.id }],
  };
  const compiled = capsuleDiff.compileCapsuleForOverlay(pocketDir, '倒排索引', overlay, {
    snapshot,
    backgroundProvider: provider,
  });
  const candidate = compiled.capsule;
  assert.deepStrictEqual(capsuleMod.validateCapsule(candidate), []);
  assert.strictEqual(candidate.decisions.length, 0, 'retracted claim must not enter the candidate capsule');
  assert.strictEqual(candidate.hardConstraints.length, base.hardConstraints.length, 'hard constraints survive');

  const diff = capsuleDiff.diffCapsules(base, candidate, { overlay, graph: snapshot.nodeGraph });
  assert.deepStrictEqual(capsuleDiff.validateCapsuleDiff(diff), []);
  assert.strictEqual(diff.schema, 'capsule-diff/v1');
  assert.ok(diff.removed.some((item) => item.block === 'decisions' && item.text.includes('图扩展保留倒排')));

  const cause = diff.causedBy.find((entry) => entry.op === 'retractClaim' && entry.target === decisionAssertion.id);
  assert.ok(cause, 'removal must be attributed to the retractClaim mutation');
  assert.strictEqual(cause.effect, 'removed');
  assert.ok(cause.items.some((item) => item.block === 'decisions' && item.text.includes('图扩展保留倒排')));
  assert.strictEqual(diff.unexplained.some((item) => item.block === 'decisions'), false);

  assert.strictEqual(diff.constraintChanges.hidden, 0);
  assert.strictEqual(diff.costDelta.comparable, true);
  assert.strictEqual(diff.costDelta.model, 'codepoint-v1');
  assert.ok(diff.costDelta.delta.bytes < 0, 'removing a decision must reduce cost');
  assert.strictEqual(diff.partial, false);

  // 全程只读：没有临时目录复制、没有改 Markdown、没有改快照图
  assert.deepStrictEqual(markdownHashes(pocketDir), before);
  assert.strictEqual(JSON.stringify(snapshot.nodeGraph), graphSnapshot);
  assert.ok(compiled.graph.hypothetical === true);
  assert.strictEqual(compiled.graph.overlay.id === null || typeof compiled.graph.overlay.id === 'string', true);
});

test('capsule-diff: dropping a hard constraint is never silent, and different cost models refuse subtraction', () => {
  const { pocketDir } = makeLinkedPocket('capsule-diff-units');
  addRedLines(pocketDir, [
    { gist: '零依赖', body: '> 不得引入运行时依赖' },
    { gist: '只读', body: '> 不写派生缓存' },
  ]);
  const base = capsuleMod.buildCapsule(pocketDir, '倒排索引', { backgroundProvider: provider });

  const candidate = JSON.parse(JSON.stringify(base));
  const dropped = candidate.hardConstraints.shift();
  const diff = capsuleDiff.diffCapsules(base, candidate);
  assert.strictEqual(diff.constraintChanges.hidden, 1, 'a dropped hard constraint must be counted loudly');
  assert.strictEqual(diff.constraintChanges.removed.length, 1);
  assert.strictEqual(diff.constraintChanges.removed[0].text, dropped.text);

  const otherModel = JSON.parse(JSON.stringify(base));
  otherModel.budget.model = 'other-model-v9';
  const incomparable = capsuleDiff.diffCapsules(base, otherModel);
  assert.strictEqual(incomparable.costDelta.comparable, false);
  assert.ok(String(incomparable.costDelta.reason).includes('model'));
  assert.strictEqual(incomparable.costDelta.delta, undefined, 'no numeric delta across cost models');
  assert.ok(incomparable.costDelta.before && incomparable.costDelta.after);
});

test('capsule-diff: added gaps and changed items are detected with gapDelta', () => {
  const { pocketDir } = makeLinkedPocket('capsule-diff-gaps');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);
  const base = capsuleMod.buildCapsule(pocketDir, '倒排索引', { backgroundProvider: provider });
  const candidate = JSON.parse(JSON.stringify(base));
  const templateGap = candidate.gaps[0];
  candidate.gaps.push({ what: '新出现的缺口', reasonCode: 'uncertain', cost: { bytes: 12, tokens: 4 }, anchor: templateGap ? templateGap.anchor : undefined });
  candidate.directEvidence[0].reason = 'changed-reason';

  const diff = capsuleDiff.diffCapsules(base, candidate);
  assert.strictEqual(diff.gapDelta.added, 1);
  assert.strictEqual(diff.gapDelta.before, base.gaps.length);
  assert.strictEqual(diff.gapDelta.after, base.gaps.length + 1);
  assert.ok(diff.added.some((item) => item.block === 'gaps' && item.text === '新出现的缺口'));
  assert.ok(diff.changed.some((item) => item.block === 'directEvidence'));
  assert.ok(diff.unexplained.length >= 2, 'without an overlay nothing can be attributed');
  assert.deepStrictEqual(capsuleDiff.validateCapsuleDiff(diff), []);
});

test('capsule-diff: why-included explains block, reason and anchor for a known source', () => {
  const { pocketDir } = makeLinkedPocket('capsule-why-included');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);
  const base = capsuleMod.buildCapsule(pocketDir, '倒排索引', { backgroundProvider: provider });

  const answer = capsuleDiff.explainIncluded(base, '图扩展保留倒排');
  assert.strictEqual(answer.schema, 'why-included/v1');
  assert.strictEqual(answer.total, 1);
  assert.strictEqual(answer.matches[0].block, 'decisions');
  assert.ok(answer.matches[0].anchor && answer.matches[0].anchor.file === 'decisions.md');

  const byFile = capsuleDiff.explainIncluded(base, 'absolute.md');
  assert.ok(byFile.total >= 1 && byFile.matches.some((m) => m.block === 'hardConstraints' && m.reason === 'hard-constraint'));

  const none = capsuleDiff.explainIncluded(base, '完全不存在的内容zzz');
  assert.strictEqual(none.total, 0);
  assert.deepStrictEqual(none.matches, []);
});

test('capsule-diff: validator rejects malformed diff documents', () => {
  assert.ok(capsuleDiff.validateCapsuleDiff(null).some((e) => e.code === 'NOT_OBJECT'));
  assert.ok(capsuleDiff.validateCapsuleDiff({ schema: 'wrong' }).some((e) => e.code === 'SCHEMA'));
  assert.ok(capsuleDiff.validateCapsuleDiff({ schema: 'capsule-diff/v1', added: [], removed: [], changed: [], unexplained: [], constraintChanges: {}, coverageDelta: {}, costDelta: {}, gapDelta: {}, partial: 'yes' }).length > 0);
});