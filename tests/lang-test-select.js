'use strict';

/**
 * Yuan 独有 workspace-test-select 测试（PLAN 4.5 / 4.8 / 4.10）：
 *   - 每个口袋独立持有 test-select/v1，unknownCoverage 按口袋分开，绝不合并成一个跨口袋池
 *   - 仅已批准跨口袋边发生跨口袋 mustRun 传播（结果仍写回各口袋自己的 mustRun）
 *   - 未批准跨口袋链接只在源口袋记 unknownCoverage 并把源口袋本地覆盖测试保守提升进源口袋 mustRun，
 *     不把目标口袋测试跨口袋拉入目标口袋 mustRun
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const wts = require(path.join(ROOT, 'lang', 'lib', 'workspace-test-select'));
const { validateTestSelect } = require(path.join(ROOT, 'lang', 'lib', 'test-select'));
const { ingestTestReport } = require(path.join(ROOT, 'lang', 'lib', 'evidence-fabric'));

const CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');

function runLang(args, cwd) {
  const out = execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.trim().split('\n').filter(Boolean).pop());
}

function gitInit(projectDir) {
  const g = (a) => execFileSync('git', a, { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q']);
  g(['config', 'user.name', 'm4-test']);
  g(['config', 'user.email', 'm4@example.com']);
  g(['add', '.']);
  g(['commit', '-q', '-m', 'init']);
}

function makeWorkspace(tag) {
  const root = tmpProject(tag);
  const pockets = {};
  for (const name of ['api', 'web']) {
    const projectDir = path.join(root, name);
    fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
    const code = name === 'web'
      ? "const { add } = require('api');\nexport function render() { return add(1, 2); }\n"
      : 'export function add(a, b) { return a + b; }\n';
    fs.writeFileSync(path.join(projectDir, 'src', 'a.js'), code);
    const b = bootstrap(projectDir, {});
    gitInit(projectDir);
    ingestTestReport(projectDir, b.pocketDir, {
      text: '<testsuite><testcase classname="tests.' + name + '" name="ok"/></testsuite>',
      format: 'junit', runId: 'run_' + (name === 'api' ? 'a' : 'b').repeat(24),
      sourceFile: 'src/a.js', claim: 'file:src/a.js', recordedAt: '2026-12-20T00:00:00Z',
    });
    pockets[name] = { projectDir, pocketDir: b.pocketDir };
  }
  runLang(['workspace', 'init', '--name', tag, '--json'], root);
  runLang(['workspace', 'add', 'api', pockets.api.projectDir, '--json'], root);
  runLang(['workspace', 'add', 'web', pockets.web.projectDir, '--json'], root);
  return { root, pockets };
}

test('lang-test-select: unknownCoverage is per-pocket and never pooled at top level', () => {
  const { root, pockets } = makeWorkspace('wts-perpocket');
  // 在 api 变更一个无测试覆盖的新文件，web 不变更
  fs.writeFileSync(path.join(pockets.api.projectDir, 'src', 'uncovered.js'), 'export const u = 1;\n');
  const res = wts.selectWorkspaceTests(root, { includeProviderCandidates: false });
  assert.strictEqual(res.schema, 'workspace-test-select/v1');
  assert.strictEqual(res.unknownCoverage, undefined, '顶层不得出现混合的 unknownCoverage 池');
  assert.deepStrictEqual(Object.keys(res.pockets).sort(), ['api', 'web']);
  for (const name of ['api', 'web']) {
    assert.deepStrictEqual(validateTestSelect(res.pockets[name]), [], name + ' 口袋文档必须是合法 test-select/v1');
  }
  assert.ok(res.pockets.api.unknownCoverage.some((u) => u.file === 'src/uncovered.js'), 'api 自己的未覆盖文件在 api.unknownCoverage');
  assert.ok(!res.pockets.web.unknownCoverage.some((u) => u.file === 'src/uncovered.js'), 'api 的未知覆盖不得混入 web.unknownCoverage');
});

test('lang-test-select: unapproved cross-pocket links only annotate source unknownCoverage and locally promote source tests', () => {
  const { root } = makeWorkspace('wts-unapproved');
  // web 没有任何本地 git 变更，目标 api 也声明 src/a.js 被覆盖，构造未批准链接 web:src/a.js -> api:src/a.js
  const res = wts.selectWorkspaceTests(root, {
    includeProviderCandidates: false,
    unapprovedLinks: [{ fromPocket: 'web', fromFile: 'src/a.js', toPocket: 'api', toFile: 'src/a.js' }],
  });
  assert.strictEqual(res.crossPocketPropagations.length, 0, '未批准链接不得产生 crossPocketPropagations');
  assert.deepStrictEqual(res.approvedCrossPocketEdges, []);

  const web = res.pockets.web;
  const api = res.pockets.api;
  assert.ok(web.unknownCoverage.some((u) => u.file === 'src/a.js' && u.reason === 'unapproved-cross-pocket-coverage'),
    '未批准跨口袋链接须在源口袋 unknownCoverage 标注 unapproved-cross-pocket-coverage');
  assert.strictEqual(web.mustRun.length, 1, '源口袋覆盖该文件的测试被本地保守提升进源口袋 mustRun');
  assert.ok(web.mustRun[0].reason.indexOf('unapproved-cross-pocket') !== -1, '提升原因须标记 unapproved-cross-pocket');
  assert.deepStrictEqual(validateTestSelect(web), []);

  // 目标口袋 api 的测试绝不因未批准链接被跨口袋拉进 api.mustRun
  assert.strictEqual(api.mustRun.length, 0, '目标口袋测试不得被未批准链接跨口袋拉入目标 mustRun');
  assert.deepStrictEqual(validateTestSelect(api), []);
});

test('lang-test-select: provider unapproved candidates also stay local; only approved relations propagate across pockets', () => {
  const { root, pockets } = makeWorkspace('wts-approved');
  // 默认 includeProviderCandidates=true：web import api 产生 provider 候选 → 在源口袋 web 记 unknownCoverage，不拉 api 测试
  const resDefault = wts.selectWorkspaceTests(root, {});
  assert.ok(resDefault.unapprovedCrossPocketLinks.some((l) => l.fromPocket === 'web' && l.toPocket === 'api'),
    'provider 跨口袋弱候选默认作为未批准链接提示');
  assert.strictEqual(resDefault.crossPocketPropagations.length, 0);

  // 修改 web/src/a.js（目标端），但还没有已批准关系 → api 不会因 provider 候选跨口袋多跑测试
  fs.writeFileSync(path.join(pockets.web.projectDir, 'src', 'a.js'), "const { add } = require('api');\nexport function render() { return add(5, 6); }\n");
  const beforeApprove = wts.selectWorkspaceTests(root, { includeProviderCandidates: true });
  assert.strictEqual(beforeApprove.crossPocketPropagations.length, 0);
  // web 自身 src/a.js 变更只影响 web 口袋测试，api/src/a.js 未变 → api mustRun 为空
  assert.strictEqual(beforeApprove.pockets.api.mustRun.length, 0, '未批准前目标文件变更不得跨口袋拉动 api 测试');
  assert.strictEqual(beforeApprove.pockets.web.mustRun.length, 1, 'web 自身变更选中 web 本地测试');

  // 走正式审批：api:file:src/a.js -> web:file:src/a.js（当 web/src/a.js 变更时反向传播到 api 口袋）
  runLang([
    'workspace', 'relations', 'add', '--from', 'api:file:src/a.js', '--to', 'web:file:src/a.js',
    '--type', 'depends-on', '--apply', '--approve', '--approved-by', 'user:maintainer', '--json',
  ], root);

  const afterApprove = wts.selectWorkspaceTests(root, { includeProviderCandidates: true });
  assert.strictEqual(afterApprove.approvedCrossPocketEdges.length, 1);
  assert.strictEqual(afterApprove.approvedCrossPocketEdges[0].approvedBy, 'user:maintainer');
  assert.ok(afterApprove.crossPocketPropagations.length >= 1, '已批准跨口袋边在目标端变更时必须触发传播');
  const prop = afterApprove.crossPocketPropagations.find((p) => p.changedPocket === 'web' && p.targetPocket === 'api');
  assert.ok(prop, '传播记录应标明 changedPocket=web、targetPocket=api: ' + JSON.stringify(afterApprove.crossPocketPropagations));

  assert.strictEqual(afterApprove.pockets.api.mustRun.length, 1, '已批准关系应把 api 的验证测试拉入 api 自己的 mustRun');
  assert.ok(afterApprove.pockets.api.mustRun[0].via.indexOf('cross-pocket-file:src/a.js') !== -1,
    '跨口袋传播来源应记录在目标口袋 mustRun 的 via 中');
  assert.ok(afterApprove.pockets.web.mustRun.length >= 1);
  for (const name of ['api', 'web']) {
    assert.deepStrictEqual(validateTestSelect(afterApprove.pockets[name]), []);
  }

  // 只读性质：不写 relations.md 以外的文件，也不改测试选择结果稳定性（再跑一次一致）
  const again = wts.selectWorkspaceTests(root, { includeProviderCandidates: true });
  assert.deepStrictEqual(again.pockets, afterApprove.pockets);
});

test('lang-test-select: module only in lang/lib', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'lib', 'workspace-test-select.js')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'lite', 'lib', 'workspace-test-select.js')));
});
