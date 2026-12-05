'use strict';

/**
 * 3.7 Project Constitution：声明式规则求值。
 *
 * 钉住三件事：
 *   1. 只有三种结果（satisfied / violated / unknown），证据不足不许猜"通过"；
 *   2. 规则是数据，不是代码 —— 没有 eval、没有算子能执行命令；
 *   3. 解析失败会如实上报，不会被吞掉变成"没有规则"。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, makeLinkedPocket, ROOT, writePocketFile } = require('./harness');

const constitution = require(path.join(ROOT, 'lib', 'constitution'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildNodeGraph } = require(path.join(ROOT, 'lib', 'node-graph'));

function writeConstitution(pocketDir, rules) {
  writePocketFile(pocketDir, 'constitution.md', [
    '# Constitution',
    '',
    '<!-- contextpocket-constitution/v1',
    JSON.stringify({ schema: 'constitution/v1', rules }, null, 2),
    '-->',
    '',
  ].join('\n'));
}

test('constitution: rules resolve to satisfied, violated or unknown — never a guessed pass', () => {
  const { projectDir, pocketDir } = makePocket('constitution-basic');
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { left: '^1' } }));

  writeConstitution(pocketDir, [
    {
      id: 'rule:no-deps',
      title: 'zero runtime dependencies',
      severity: 'block',
      scope: 'project',
      assert: { op: 'json-path-absent', path: 'package.json', pointer: 'dependencies' },
      rationale: 'offline first',
      evidence: ['absolute.md#T1'],
    },
    {
      id: 'rule:app-exists',
      title: 'app entry exists',
      severity: 'warn',
      scope: 'project',
      assert: { op: 'file-exists', path: 'app.js' },
    },
    {
      id: 'rule:shell',
      title: 'this operator does not exist',
      severity: 'block',
      assert: { op: 'exec', command: 'rm -rf /' },
    },
    {
      id: 'rule:missing-file',
      title: 'evidence file is gone',
      severity: 'warn',
      assert: { op: 'json-path-absent', path: 'no-such-file.json', pointer: 'dependencies' },
    },
  ]);

  const report = constitution.checkConstitution(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.strictEqual(report.counts.rules, 4);
  assert.strictEqual(report.counts.satisfied, 1);
  assert.strictEqual(report.counts.violated, 1);
  assert.strictEqual(report.counts.unknown, 2, JSON.stringify(report.rules));
  assert.strictEqual(report.counts.blocking, 1);
  assert.strictEqual(report.ok, false);

  const byId = new Map(report.rules.map((rule) => [rule.id, rule]));
  assert.strictEqual(byId.get('rule:no-deps').status, 'violated');
  assert.strictEqual(byId.get('rule:no-deps').observed, 'present');
  assert.strictEqual(byId.get('rule:app-exists').status, 'satisfied');
  assert.strictEqual(byId.get('rule:shell').status, 'unknown');
  assert.match(byId.get('rule:shell').reason, /unsupported-op/);
  assert.strictEqual(byId.get('rule:missing-file').status, 'unknown');
  assert.strictEqual(byId.get('rule:missing-file').reason, 'file-missing');

  // 规则是数据：算子表里没有任何能执行代码的入口。
  assert.strictEqual(constitution.OPS.exec, undefined);
  assert.strictEqual(constitution.OPS.eval, undefined);
  assert.strictEqual(constitution.OPS['run-script'], undefined);
});

test('constitution: a broken block is reported instead of silently becoming "no rules"', () => {
  const { pocketDir } = makePocket('constitution-broken');
  writePocketFile(pocketDir, 'constitution.md', [
    '# Constitution', '', '<!-- contextpocket-constitution/v1', '{ not json', '-->', '',
  ].join('\n'));
  const broken = constitution.checkConstitution(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.strictEqual(broken.exists, true);
  assert.strictEqual(broken.errors[0].code, 'invalid-json');
  assert.strictEqual(broken.rules.length, 0);
  // 没有规则就没有可违反的规则 —— 但错误必须留在报告里，让人知道为什么是空的。
  assert.strictEqual(broken.ok, true);

  writePocketFile(pocketDir, 'constitution.md', '# Constitution\n\nno block here\n');
  const missing = constitution.checkConstitution(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.strictEqual(missing.errors[0].code, 'missing-block');

  fs.unlinkSync(path.join(pocketDir, 'constitution.md'));
  const absent = constitution.checkConstitution(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.strictEqual(absent.exists, false);
  assert.strictEqual(absent.errors.length, 0);
  assert.strictEqual(absent.counts.rules, 0);
});

test('constitution: --init writes a starter file once and never overwrites an existing one', () => {
  const { pocketDir } = makePocket('constitution-init');
  const first = constitution.initConstitution(pocketDir);
  assert.strictEqual(first.action, 'created');
  const file = path.join(pocketDir, 'constitution.md');
  const text = fs.readFileSync(file, 'utf-8');
  assert.ok(text.includes('contextpocket-constitution/v1'), '模板必须自带可解析的规则块');
  // 模板自带的那条示例规则必须能解析（否则用户复制粘贴就红）
  const report = constitution.checkConstitution(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.strictEqual(report.errors.length, 0, JSON.stringify(report.errors));
  assert.strictEqual(report.counts.rules, 1);

  fs.writeFileSync(file, text + '\n<!-- user edit -->\n');
  const second = constitution.initConstitution(pocketDir);
  assert.strictEqual(second.action, 'kept');
  assert.ok(fs.readFileSync(file, 'utf-8').includes('<!-- user edit -->'), '已有宪法不能被覆盖');
});

test('constitution: graph v3 projects Rule nodes and a violates edge to the offending file', () => {
  const { pocketDir } = makeLinkedPocket('constitution-graph');
  // src/a.ts 在 code-map 里有节点，但磁盘上没有 —— file-exists 必然违反。
  writeConstitution(pocketDir, [
    {
      id: 'rule:src-exists',
      title: 'src/a.ts must exist',
      severity: 'block',
      scope: 'project',
      assert: { op: 'file-exists', path: 'src/a.ts' },
    },
  ]);

  const snapshot = createSnapshot(pocketDir);
  const graph = buildNodeGraph(pocketDir, { snapshot });
  const rule = graph.nodes.find((node) => node.type === 'Rule');
  assert.ok(rule, 'constitution.md 存在时必须有 Rule 节点');
  assert.strictEqual(rule.id, 'rule:src-exists');
  assert.strictEqual(rule.source, 'constitution.md');
  assert.strictEqual(rule.provenance.kind, 'declarative-rule');

  const violation = graph.edges.find((edge) => edge.type === 'violates' && edge.from === rule.id);
  assert.ok(violation, JSON.stringify(graph.edges.filter((edge) => edge.type === 'violates')));
  assert.strictEqual(violation.to, 'file:src/a.ts');

  // 满足的规则不出 verifies 边：规则通过不等于某个 claim 为真。
  assert.strictEqual(graph.edges.filter((edge) => edge.type === 'verifies').length, 0);
});

test('constitution: an unknown rule still projects a node but never a violates edge', () => {
  const { pocketDir } = makeLinkedPocket('constitution-unknown');
  writeConstitution(pocketDir, [
    {
      id: 'rule:no-evidence',
      title: 'unknown operator',
      severity: 'block',
      assert: { op: 'nope' },
    },
  ]);
  const graph = buildNodeGraph(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.ok(graph.nodes.find((node) => node.id === 'rule:no-evidence'));
  assert.strictEqual(graph.edges.filter((edge) => edge.type === 'violates').length, 0);
});
