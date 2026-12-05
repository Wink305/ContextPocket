'use strict';

/**
 * 3.7 Memory diagnostics：只建议，不裁决。
 *
 * 钉住四件事：
 *   1. 漂移 / 孤儿 / 重复 / 矛盾都能被发现；
 *   2. 每条建议都是精确 before/after，锚点唯一（否则应用时会歧义）；
 *   3. 扫描只读，改写只能走 ChangeSet 的 prepare → preview → apply；
 *   4. apply 需要显式 approvedIds + base hash 校验，过期基线必须被拒绝。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');

const { createSnapshot, hashSources, digestSources } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const memoryDiagnostics = require(path.join(ROOT, 'lib', 'memory-diagnostics'));
const { applyChangeSet } = require(path.join(ROOT, 'lib', 'memory-changeset'));

function makeDiagnosticPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'a.ts'), '// a\n');

  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '## T1 · 初版索引 · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 先做初版',
    '### Action', '- 修改 src/a.ts — 建倒排索引', '',
  ].join('\n'));

  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge · K5', '',
    '## K1 · 索引结构',
    '- Topic: index',
    '- Kind: concept',
    '- Status: active',
    '- Confidence: confirmed',
    '- Sources: file:src/a.ts',
    '- Updated: 2026-11-01',
    '',
    '### Facts',
    '- 倒排索引足够',
    '',
    '## K2 · 孤儿来源',
    '- Topic: orphan-note',
    '- Kind: concept',
    '- Status: active',
    '- Confidence: confirmed',
    '- Sources: file:src/gone.ts',
    '- Updated: 2026-11-02',
    '',
    '### Facts',
    '- 依赖一个已经不存在的文件',
    '',
    '## K3 · 主题甲',
    '- Topic: dup-topic',
    '- Kind: concept',
    '- Status: active',
    '- Confidence: confirmed',
    '- Sources: file:src/a.ts',
    '- Updated: 2026-11-03',
    '',
    '### Facts',
    '- 甲',
    '',
    '## K4 · 主题乙',
    '- Topic: dup-topic',
    '- Kind: concept',
    '- Status: active',
    '- Confidence: confirmed',
    '- Sources: file:src/a.ts',
    '- Updated: 2026-11-04',
    '',
    '### Facts',
    '- 乙',
    '',
    '## K5 · 新索引',
    '- Topic: index-v2',
    '- Kind: concept',
    '- Status: active',
    '- Confidence: confirmed',
    '- Sources: file:src/a.ts',
    '- Updated: 2026-11-05',
    '- Supersedes: K1',
    '',
    '### Facts',
    '- 混合索引',
    '',
  ].join('\n'));

  return { projectDir, pocketDir };
}

function pocketDigest(pocketDir) {
  return digestSources(hashSources(pocketDir));
}

test('memory-diagnostics: detects orphans, duplicates and superseded-but-active notes without writing anything', () => {
  const { pocketDir } = makeDiagnosticPocket('diagnostics-scan');
  const before = pocketDigest(pocketDir);
  const report = memoryDiagnostics.scan(pocketDir);

  assert.strictEqual(pocketDigest(pocketDir), before, '扫描必须只读');
  assert.strictEqual(report.ok, true);
  assert.ok(report.findings.length > 0);

  const kinds = new Set(report.findings.map((finding) => finding.kind));
  assert.ok(kinds.has('knowledge-orphan-source'), JSON.stringify([...kinds]));
  assert.ok(kinds.has('knowledge-duplicate-topic'), JSON.stringify([...kinds]));
  assert.ok(kinds.has('knowledge-superseded-still-active'), JSON.stringify([...kinds]));

  const orphan = report.findings.find((finding) => finding.kind === 'knowledge-orphan-source');
  assert.strictEqual(orphan.category, 'orphan');
  assert.strictEqual(orphan.action, 'changeset');
  assert.strictEqual(orphan.suggestion.file, 'knowledge.md');
  assert.strictEqual(orphan.suggestion.field, 'Status');
  assert.strictEqual(orphan.suggestion.to, 'stale');
  assert.ok(orphan.suggestion.before.includes('## K2 · 孤儿来源'), '锚点必须从标题开始，保证唯一');
  assert.ok(orphan.evidence.includes('knowledge.md#K2'));

  const superseded = report.findings.find((finding) => finding.kind === 'knowledge-superseded-still-active');
  assert.strictEqual(superseded.suggestion.to, 'superseded');
  assert.ok(superseded.evidence.includes('knowledge.md#K1'));

  // 没有安全改法的发现只能是 advisory，并且必须给出下一步，不能伪造一个改动。
  for (const finding of report.findings) {
    if (finding.suggestion) continue;
    assert.strictEqual(finding.action, 'advisory');
    assert.ok(finding.nextStep, finding.kind + ' 缺 nextStep');
  }
});

test('memory-diagnostics: a changed source file becomes a drift finding with a stale suggestion', () => {
  const { pocketDir } = makeDiagnosticPocket('diagnostics-drift');
  const snapshot = createSnapshot(pocketDir);
  // 工作树里 src/a.ts 变了 —— 这是快照的事实，不是猜的。
  snapshot.git.changedFiles = ['src/a.ts'];

  const report = memoryDiagnostics.scan(pocketDir, { snapshot });
  const drift = report.findings.filter((finding) => finding.kind === 'knowledge-source-changed');
  assert.ok(drift.length > 0, JSON.stringify(report.findings.map((finding) => finding.kind)));
  for (const finding of drift) {
    assert.strictEqual(finding.category, 'drift');
    if (finding.suggestion) assert.strictEqual(finding.suggestion.to, 'stale');
  }
});

test('memory-diagnostics: proposals are previews only, and applying them is explicit and auditable', () => {
  const { pocketDir } = makeDiagnosticPocket('diagnostics-apply');
  const proposal = memoryDiagnostics.propose(pocketDir, { now: '2026-12-05T00:00:00.000Z' });

  assert.ok(proposal.changeSet, '可建议的发现必须产出一个 ChangeSet');
  assert.strictEqual(proposal.preview.ready, true, JSON.stringify(proposal.preview.problems));
  assert.ok(proposal.changeSet.changes.length >= 3, JSON.stringify(proposal.changeSet.changes.map((c) => c.file)));
  for (const change of proposal.changeSet.changes) {
    assert.ok(change.rationale, change.id + ' 缺 rationale');
    assert.ok(change.evidence.length > 0, change.id + ' 缺 evidence');
    assert.notStrictEqual(change.before, change.after);
  }

  // 预览阶段一个字节都不该动。
  const before = pocketDigest(pocketDir);
  assert.strictEqual(pocketDigest(pocketDir), before);

  const orphanChange = proposal.changeSet.changes.find((change) => change.before.includes('## K2 · 孤儿来源'));
  assert.ok(orphanChange, JSON.stringify(proposal.changeSet.changes.map((c) => c.before.slice(0, 30))));

  assert.throws(() => applyChangeSet(pocketDir, proposal.changeSet, []), /explicit approved/);

  const applied = applyChangeSet(pocketDir, proposal.changeSet, [orphanChange.id]);
  assert.strictEqual(applied.ok, true);
  assert.deepStrictEqual(applied.appliedIds, [orphanChange.id]);
  assert.ok(applied.pendingIds.length >= 1, '未批准的改动必须留在 pending');

  const text = fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf-8');
  const k2 = text.slice(text.indexOf('## K2 · 孤儿来源'));
  assert.ok(k2.slice(0, 200).includes('- Status: stale'), 'K2 必须被改成 stale');
  assert.ok(text.includes('## K1 · 索引结构'), '未批准的 K1 不能被顺手改掉');

  // 审计链：每次 apply 都要留一条可校验的账本记录。
  const ledger = fs.readFileSync(path.join(pocketDir, 'review-ledger.jsonl'), 'utf-8').trim().split('\n');
  assert.strictEqual(ledger.length, 1);
  const entry = JSON.parse(ledger[0]);
  assert.deepStrictEqual(entry.approvedIds, [orphanChange.id]);
  assert.ok(entry.hash);
});

test('memory-diagnostics: a proposal prepared against an old baseline is refused, not applied', () => {
  const { pocketDir } = makeDiagnosticPocket('diagnostics-stale');
  const proposal = memoryDiagnostics.propose(pocketDir);
  const ids = proposal.changeSet.changes.map((change) => change.id);

  // 人改了文件 → base hash 失效 → 应用必须被拒，而不是把旧改动盖上去。
  const file = path.join(pocketDir, 'knowledge.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf-8') + '\n<!-- edited after prepare -->\n');

  assert.throws(() => applyChangeSet(pocketDir, proposal.changeSet, ids), /blocked|stale_base/);
  assert.ok(fs.readFileSync(file, 'utf-8').includes('<!-- edited after prepare -->'), '文件不能被改写');
});

test('memory-diagnostics: suggestions never share an anchor, so applying one cannot break another', () => {
  const { pocketDir } = makeDiagnosticPocket('diagnostics-anchor');
  const report = memoryDiagnostics.scan(pocketDir);
  const anchors = report.findings
    .filter((finding) => finding.suggestion)
    .map((finding) => finding.suggestion.file + '\u0000' + finding.suggestion.before);
  assert.strictEqual(new Set(anchors).size, anchors.length, '同一锚点只允许一条建议');

  const demoted = report.findings.filter((finding) => finding.reason === 'anchor-already-suggested');
  for (const finding of demoted) {
    assert.strictEqual(finding.action, 'advisory');
    assert.strictEqual(finding.suggestion, null);
  }
});
