'use strict';

/**
 * 3.7 影响半径：从"给一个分数"变成"指到具体证据"。
 *
 * 钉住四件事：
 *   1. 文件目标的后果写在入边上 —— 只走出边会得到空集，所以默认双向；
 *   2. 分组能回答"哪些结论被推翻 / 哪些 ADR 要重审 / 哪些测试证据失效"；
 *   3. 每条结果都带 via（凭哪条边来的）与 source（凭哪份证据）；
 *   4. 有界终止，截断必须显式报出来，不能假装算完了。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');

const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));

function makeImpactPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'cache.js'), '// cache\n');
  fs.mkdirSync(path.join(projectDir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'tests', 'cache.test.js'), '// test\n');

  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '## T1 · 接 redis · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 用 redis 做缓存',
    '### Action', '- 修改 src/cache.js — 接 redis', '- 验证通过',
    '### Decisions & Constraints', '- 缓存必须跨实例共享',
    '### Attachments', '- test:tests/cache.test.js', '',
  ].join('\n'));

  writePocketFile(pocketDir, 'decisions.md', [
    '# Decisions · T1', '',
    '## ADR-1 · 用 redis 共享缓存 · T1',
    '- Context: 多实例部署',
    '- Options: redis / 进程内',
    '- Decision: 用 redis 共享缓存',
    '- Consequences: 多一个运行时依赖',
    '- Supersedes: none', '',
  ].join('\n'));

  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge · K1', '',
    '## K1 · 缓存必须共享', '- Topic: cache', '- Kind: decision', '- Status: active',
    '- Confidence: confirmed', '- Sources: file:src/cache.js', '- Updated: 2026-11-01', '',
    '### Facts', '- 进程内缓存在多实例下不一致', '',
  ].join('\n'));

  return { projectDir, pocketDir };
}

test('impact report: a file target reaches dependents through inbound edges and groups them by consequence', () => {
  const { pocketDir } = makeImpactPocket('impact-groups');
  const snapshot = createSnapshot(pocketDir);
  const report = graphQuery.impactReport(pocketDir, 'file:src/cache.js', { snapshot, depth: 4 });

  assert.strictEqual(report.ok, true);
  assert.strictEqual(report.hypothetical, true, '影响半径是预测，必须标记 hypothetical');
  assert.strictEqual(report.target, 'file:src/cache.js');

  // 关键：ADR 的依赖写在入边上（`adr:ADR-1 --depends-on--> event:T1`）。
  // 只走出边的话，"哪些 ADR 需要重审"永远是空的 —— 这正是默认双向的理由。
  const outOnly = graphQuery.impactReport(pocketDir, 'file:src/cache.js', {
    snapshot, depth: 4, direction: 'out',
  });
  assert.strictEqual(outOnly.groups.decisionsToReview.length, 0,
    '只走出边不可能发现需要重审的 ADR：' + JSON.stringify(outOnly.groups.decisionsToReview.map((i) => i.id)));
  assert.ok(report.groups.decisionsToReview.length > 0, '双向才能回答"哪些 ADR 需要重审"');

  const claimSources = report.groups.overturnedClaims.map((item) => item.source);
  assert.ok(claimSources.includes('knowledge.md#K1'),
    '知识结论必须出现在"会被推翻"里：' + JSON.stringify(claimSources));

  const adrSources = report.groups.decisionsToReview.map((item) => item.source);
  assert.ok(adrSources.includes('decisions.md#ADR-1'),
    'ADR 必须出现在"需要重审"里：' + JSON.stringify(adrSources));

  const tests = report.groups.invalidatedTestEvidence.map((item) => item.id);
  assert.ok(tests.includes('test:tests/cache.test.js'),
    '显式绑定的测试证据必须出现在"失效"里：' + JSON.stringify(tests));

  // 每条结论都要能解释来源：via 是到达它的那条边，source 是证据出处。
  for (const group of ['overturnedClaims', 'decisionsToReview', 'invalidatedTestEvidence']) {
    for (const item of report.groups[group]) {
      assert.ok(item.via && item.via.edge, group + ' 的 ' + item.id + ' 缺 via');
      assert.ok(['in', 'out'].includes(item.via.direction), 'via.direction 必须是 in/out');
    }
  }
  for (const item of report.groups.overturnedClaims) {
    assert.ok(item.source, '被推翻的结论必须带 source：' + item.id);
  }

  // 证据缺口：测试绑定是 weak 证据，必须单独列出来而不是混在结论里。
  assert.ok(report.evidenceGaps.some((gap) => gap.reason === 'weak-evidence'),
    JSON.stringify(report.evidenceGaps));
  assert.strictEqual(report.truncated, false);
});

test('impact report: bounded traversal reports truncation instead of pretending it finished', () => {
  const { pocketDir } = makeImpactPocket('impact-bounded');
  const snapshot = createSnapshot(pocketDir);

  const tight = graphQuery.impactReport(pocketDir, 'file:src/cache.js', {
    snapshot, depth: 1, maxNodes: 2, maxVisited: 2,
  });
  assert.strictEqual(tight.truncated, true);
  assert.strictEqual(tight.summary.truncated, true);
  assert.ok(tight.evidenceGaps.some((gap) => gap.reason === 'truncated'),
    '截断必须进证据缺口：' + JSON.stringify(tight.evidenceGaps.map((gap) => gap.reason)));
  assert.strictEqual(tight.limits.maxDepth, 1);
  assert.strictEqual(tight.limits.maxNodes, 2);

  // 影响报告的假设子图：一个 Impact 节点，所有边都是预测，不是事实。
  assert.strictEqual(tight.graph.hypothetical, true);
  const impactNode = tight.graph.nodes.find((node) => node.type === 'Impact');
  assert.ok(impactNode);
  assert.strictEqual(impactNode.status, 'hypothetical');
  assert.strictEqual(impactNode.provenance.hypothetical, true);
  for (const edge of tight.graph.edges) {
    assert.strictEqual(edge.provenance.hypothetical, true);
    assert.strictEqual(edge.type, 'predicts');
  }
});

test('impact report: same snapshot yields byte-identical output', () => {
  const { pocketDir } = makeImpactPocket('impact-deterministic');
  const snapshot = createSnapshot(pocketDir);
  const first = graphQuery.impactReport(pocketDir, 'file:src/cache.js', { snapshot });
  const second = graphQuery.impactReport(pocketDir, 'file:src/cache.js', { snapshot });
  assert.strictEqual(JSON.stringify(first), JSON.stringify(second));
});

test('impact: the plain closure keeps its shape and only gains via when explain is on', () => {
  const { pocketDir } = makeImpactPocket('impact-shape');
  const snapshot = createSnapshot(pocketDir);
  const plain = graphQuery.impact(pocketDir, 'event:T1', { snapshot, depth: 1 });
  assert.ok(plain.nodes.every((node) => node.via === undefined), '默认输出不带 via');
  assert.strictEqual(typeof plain.truncated, 'boolean');
  assert.strictEqual(plain.limits.direction, 'out', '默认方向仍是出边，行为不变');

  const explained = graphQuery.impact(pocketDir, 'event:T1', { snapshot, depth: 1, explain: true });
  assert.ok(explained.nodes.filter((node) => node.depth > 0).every((node) => node.via && node.via.edge));
});
