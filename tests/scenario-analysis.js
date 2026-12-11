'use strict';

/**
 * 3.7 Scenario analysis：隔离契约对比。
 *
 * 钉住四件事：
 *   1. 主记忆与 Git 一个字节都不写（跑完重算摘要，不是嘴上保证）；
 *   2. 产物永远 hypothetical，假设节点只在 overlay 里，绝不混进真实图；
 *   3. 判定差异能解释到"哪条原因码、由哪条约束引起"；
 *   4. 同一快照 + 同一场景 → 同一结果（可复跑、可对账）。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');

const { createSnapshot, hashSources, digestSources } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const scenarioAnalysis = require(path.join(ROOT, 'lib', 'scenario-analysis'));
const primitives = require(path.join(ROOT, 'lib', 'graph-primitives'));

function makeCleanPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'cache.js'), '// cache\n');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '## T1 · 接 redis · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 用 redis 做缓存',
    '### Action', '- 修改 src/cache.js — 接 redis',
    '### Decisions & Constraints', '- 缓存必须跨实例共享', '',
  ].join('\n'));
  return { projectDir, pocketDir };
}

function openQuestionBlock() {
  return [
    '',
    '## T2 · 进程内缓存会不会不一致 · [open-question]',
    '--- WHEN: 2026-11-02 ---', '',
    '### User', '- 多实例部署时进程内缓存会不会不一致',
    '### Action', '- 修改 src/cache.js — 记录未决问题', '',
  ].join('\n');
}

const SCENARIO = {
  schema: 'scenario/v1',
  task: '把 redis 换成进程内缓存',
  branches: [
    {
      id: 'in-process',
      label: '改成进程内缓存并记下未决问题',
      changes: ['src/cache.js'],
      mutations: [{ op: 'append-text', file: 'log.md', text: openQuestionBlock() }],
    },
    {
      id: 'with-veto',
      label: '同时新增一条红线',
      mutations: [{
        op: 'append-text',
        file: 'absolute.md',
        text: '\n## 🔒 T9 · 不许引入新运行时依赖\n> 离线优先，包体积是产品承诺。\n',
      }],
    },
    { id: 'noop', label: '什么都不改' },
  ],
};

function pocketDigest(pocketDir) {
  return digestSources(hashSources(pocketDir));
}

function scenarioTempDirs() {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.indexOf('cp-scenario-') === 0);
}

test('scenario: a memory mutation moves the verdict and explains exactly why', () => {
  const { pocketDir } = makeCleanPocket('cf-verdict');
  const snapshot = createSnapshot(pocketDir);
  const result = scenarioAnalysis.runScenario(pocketDir, SCENARIO, { snapshot });

  assert.strictEqual(result.hypothetical, true);
  assert.strictEqual(result.base.verdict, 'GO', JSON.stringify(result.base));
  assert.strictEqual(result.branches.length, 3);

  const byId = new Map(result.branches.map((branch) => [branch.id, branch]));
  const inProcess = byId.get('in-process');
  assert.strictEqual(inProcess.verdict, 'ASK', JSON.stringify(inProcess.reasonCodes));
  assert.strictEqual(inProcess.transition, 'GO→ASK');
  assert.strictEqual(inProcess.verdictChanged, true);
  assert.ok(inProcess.reasonCodes.includes('MISSING_EVIDENCE'));
  assert.strictEqual(inProcess.why.added.length, 1);
  assert.strictEqual(inProcess.why.added[0].code, 'MISSING_EVIDENCE');
  assert.ok(inProcess.why.added[0].items.length > 0, '新增原因码必须指回具体条目');
  assert.ok(inProcess.why.added[0].items[0].claimId, '条目必须带可审计的 claimId');
  assert.ok(inProcess.why.added[0].items[0].source, '条目必须带来源');
  assert.ok(inProcess.diff.reasonCodes.added.includes('MISSING_EVIDENCE'));

  // 代码改动本身不改变记忆，但它会进入影响分析。
  assert.strictEqual(inProcess.impact.length, 1);
  assert.strictEqual(inProcess.impact[0].target, 'file:src/cache.js');
  assert.ok(inProcess.impact[0].summary.reached >= 1);

  // 红线只增加硬约束，不改变 GO —— 判定与约束是两件事。
  const withVeto = byId.get('with-veto');
  assert.strictEqual(withVeto.verdict, 'GO', JSON.stringify(withVeto.reasonCodes));
  assert.strictEqual(withVeto.verdictChanged, false);
  assert.ok(withVeto.diff.constraints.added.length >= 1, '新增红线必须出现在契约差异里');

  const noop = byId.get('noop');
  assert.strictEqual(noop.verdict, 'GO');
  assert.strictEqual(noop.verdictChanged, false);
  assert.strictEqual(noop.impact.length, 0);
});

test('scenario: the main pocket is never written and no temp branch is left behind', () => {
  const { pocketDir } = makeCleanPocket('cf-isolation');
  const before = pocketDigest(pocketDir);
  const beforeFiles = fs.readdirSync(pocketDir).sort();
  const beforeTemp = scenarioTempDirs().length;

  const result = scenarioAnalysis.runScenario(pocketDir, SCENARIO, { snapshot: createSnapshot(pocketDir) });

  const after = pocketDigest(pocketDir);
  assert.strictEqual(after, before, '主记忆必须一个字节都不变');
  assert.strictEqual(result.isolation.mainPocketUnchanged, true);
  assert.strictEqual(result.isolation.writesGit, false);
  assert.strictEqual(result.isolation.memoryDigest, after);
  assert.deepStrictEqual(fs.readdirSync(pocketDir).sort(), beforeFiles, '不能往口袋里塞文件');
  assert.strictEqual(scenarioTempDirs().length, beforeTemp, '临时分支目录必须清理干净');
});

test('scenario: hypothesis nodes are hypothetical and never enter the real graph', () => {
  const { pocketDir } = makeCleanPocket('cf-hypothetical');
  const snapshot = createSnapshot(pocketDir);
  const realTypes = new Set(snapshot.nodeGraph.nodes.map((node) => node.type));
  assert.ok(!realTypes.has('Hypothesis') && !realTypes.has('Impact'), '真实图里不许出现假设节点');

  const result = scenarioAnalysis.runScenario(pocketDir, SCENARIO, { snapshot });
  assert.strictEqual(result.graph.hypothetical, true);
  const types = new Set(result.graph.nodes.map((node) => node.type));
  assert.ok(types.has('Hypothesis'), JSON.stringify([...types]));
  assert.ok(types.has('Impact'));
  for (const node of result.graph.nodes) {
    assert.strictEqual(node.status, 'hypothetical', node.id + ' 必须标记 hypothetical');
    assert.strictEqual(node.provenance.hypothetical, true, node.id + ' 的 provenance 必须自证是假设');
    // v4 的 occurredAt 在两条节点构造路径上都必须是「null 或整数 epoch day」。
    assert.ok(node.occurredAt === null || Number.isInteger(node.occurredAt),
      node.id + ' 的 occurredAt 必须是 null 或整数 epoch day，实得 ' + JSON.stringify(node.occurredAt));
  }
  for (const edge of result.graph.edges) {
    assert.strictEqual(edge.provenance.hypothetical, true, edge.type + ' 边必须标记假设');
    assert.ok(['predicts', 'hypothetical'].includes(edge.type), '假设边类型只能是 predicts/hypothetical');
    // overlay 是第二条边构造路径：`span` 缺省必须与 schema 一致（`intra`），
    // 不能补 null —— null 过不了 EDGE_FIELD_SPEC，这条边一旦进 store 就抛 E_CANON_*。
    assert.ok(['intra', 'cross'].includes(edge.span), edge.type + ' 边的 span 必须是 intra|cross，实得 ' + edge.span);
    assert.ok(!['intra', 'cross'].includes(edge.scope), 'scope 不得承载 intra/cross');
    assert.strictEqual(edge.basis, null, '假设边没有证据基准，basis 必须为 null');
    // 真正投影一次：形状不对在这里就抛，而不是等到某天被写进缓存。
    primitives.projectEdge(edge);
  }
});

test('scenario: same snapshot and same scenario produce the same digest', () => {
  const { pocketDir } = makeCleanPocket('cf-determinism');
  const snapshot = createSnapshot(pocketDir);
  const first = scenarioAnalysis.runScenario(pocketDir, SCENARIO, { snapshot });
  const second = scenarioAnalysis.runScenario(pocketDir, SCENARIO, { snapshot });
  assert.strictEqual(first.resultDigest, second.resultDigest);
  assert.strictEqual(JSON.stringify(first.graph.nodes), JSON.stringify(second.graph.nodes));
  assert.deepStrictEqual(
    first.branches.map((branch) => [branch.id, branch.verdict, branch.reasonCodes]),
    second.branches.map((branch) => [branch.id, branch.verdict, branch.reasonCodes])
  );
});

test('scenario: mutations are data — unsupported ops, escapes and bad targets are refused', () => {
  const { pocketDir } = makeCleanPocket('cf-guards');
  const snapshot = createSnapshot(pocketDir);
  const run = (scenario) => scenarioAnalysis.runScenario(pocketDir, scenario, { snapshot });

  assert.throws(() => run({
    schema: 'scenario/v1',
    task: 'x',
    branches: [{ id: 'b', mutations: [{ op: 'run-command', file: 'log.md', text: 'rm -rf /' }] }],
  }), /unsupported op/);

  assert.throws(() => run({
    schema: 'scenario/v1',
    task: 'x',
    branches: [{ id: 'b', mutations: [{ op: 'append-text', file: '../evil.md', text: 'x' }] }],
  }), /bare file name/);

  assert.throws(() => run({
    schema: 'scenario/v1',
    task: 'x',
    branches: [{ id: 'b', mutations: [{ op: 'append-text', file: 'nope.md', text: 'x' }] }],
  }), /does not exist/);

  assert.throws(() => run({
    schema: 'scenario/v1',
    branches: [{ id: 'b' }],
  }), /task is required/);

  assert.throws(() => run({
    schema: 'scenario/v1',
    task: 'x',
    branches: [{ id: 'dup' }, { id: 'dup' }],
  }), /duplicate branch id/);

  // replace-text 必须唯一命中，否则宁可报错也不猜改哪一处。
  assert.throws(() => run({
    schema: 'scenario/v1',
    task: 'x',
    branches: [{ id: 'b', mutations: [{ op: 'replace-text', file: 'log.md', before: '---', after: '===' }] }],
  }), /expected exactly one match/);
});
