'use strict';

/**
 * Yuan 独有 workspace-provider 测试（PLAN 4.8 / 4.10）：
 *   - 只在 lang/lib/，不进 shared/manifest.json、不进 Quan lib/ 与 Xi lite/lib/
 *   - 同一套 ABI 清单校验 / 输出校验 / 稳定错误码（直接复用同步到 lang/lib 的 provider-abi）
 *   - 本地与跨口袋 Symbol 边全部 evidenceStrength='weak'，跨口袋 basis='workspace-provider'、approved=false
 *   - provider 永不产 approved 边：provider 候选绝不进入 approvedCrossPocketEdges；账本中未审批（proposed 或无 approvedBy）记录也不进入
 *   - 经 workspace relations add --apply --approve 批准的关系可见于 approvedCrossPocketEdges
 *   - 跨口袋 CI Test 节点 scope='pocket:<name>'；共享相对路径生成带 owners 的共享 File 节点
 *   - 同 ABI 错误码契约：Yuan 暴露的校验器与 Quan lib/provider-abi 对全部黄金样本结果完全一致
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const wp = require(path.join(ROOT, 'lang', 'lib', 'workspace-provider'));
const yuanAbi = require(path.join(ROOT, 'lang', 'lib', 'provider-abi'));
const quanAbi = require(path.join(ROOT, 'lib', 'provider-abi'));
const rs = require(path.join(ROOT, 'lang', 'lib', 'relation-source'));
const { ingestTestReport } = require(path.join(ROOT, 'lang', 'lib', 'evidence-fabric'));

const CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'contracts', 'v4.samples.json'), 'utf8'))
  .contracts['provider-abi'];

function runLang(args, cwd) {
  const out = execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.trim().split('\n').filter(Boolean).pop());
}

function initGit(projectDir) {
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
      ? "import { add } from 'api';\nexport function render() { return add(1, 2); }\n"
      : 'export function add(a, b) { return a + b; }\n';
    fs.writeFileSync(path.join(projectDir, 'src', 'a.js'), code);
    fs.writeFileSync(path.join(projectDir, 'src', 'common.js'), 'export const sharedToken = 1;\n');
    const b = bootstrap(projectDir, {});
    initGit(projectDir);
    ingestTestReport(projectDir, b.pocketDir, {
      text: '<testsuite><testcase classname="tests.' + name + '" name="ok"/></testsuite>',
      format: 'junit', runId: 'run_' + (name === 'api' ? '1' : '2').repeat(24),
      sourceFile: 'src/a.js', claim: 'file:src/a.js', recordedAt: '2026-12-20T00:00:00Z',
    });
    pockets[name] = { projectDir, pocketDir: b.pocketDir };
  }
  runLang(['workspace', 'init', '--name', tag, '--json'], root);
  runLang(['workspace', 'add', 'api', pockets.api.projectDir, '--json'], root);
  runLang(['workspace', 'add', 'web', pockets.web.projectDir, '--json'], root);
  return { root, pockets };
}

test('lang-provider: module placement and ABI validator / stable error codes identical to Quan', () => {
  assert.strictEqual(typeof wp.deriveWorkspaceSymbolsSync, 'function');
  assert.strictEqual(typeof wp.deriveWorkspaceSymbols, 'function');
  assert.ok(!fs.existsSync(path.join(ROOT, 'lib', 'workspace-provider.js')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'lite', 'lib', 'workspace-provider.js')));
  assert.strictEqual(wp.ABI_VERSION, quanAbi.ABI_VERSION);
  assert.deepStrictEqual(wp.STABLE_ERROR_CODES, quanAbi.STABLE_ERROR_CODES);
  for (const item of GOLDEN.valid) {
    assert.deepStrictEqual(wp.validateProviderManifest(item.doc), yuanAbi.validateProviderManifest(item.doc));
  }
  for (const item of GOLDEN.invalid) {
    const yuanRes = wp.validateProviderManifest(item.doc);
    const quanRes = quanAbi.validateProviderManifest(item.doc);
    assert.deepStrictEqual(yuanRes, quanRes, '同一非法 manifest 在 Yuan 与 Quan 下校验结果必须一致: ' + item.name);
    assert.ok(yuanRes.some((e) => e.code === item.expect));
  }
});

test('lang-provider: weak cross-pocket basis, no provider-produced approved edges, scope and shared owners (sync & async)', async () => {
  const { root } = makeWorkspace('wsp-weak');
  const out = wp.deriveWorkspaceSymbolsSync(root);
  assert.strictEqual(out.ok, true, JSON.stringify(out.errors));
  assert.strictEqual(out.schema, 'workspace-provider/v1');

  // 所有节点和边（除 relation-ledger approved 列表外）都是 weak
  for (const n of out.nodes) {
    assert.strictEqual(n.evidenceStrength, 'weak', '节点 evidenceStrength 恒为 weak');
  }
  for (const e of out.edges) {
    assert.strictEqual(e.evidenceStrength, 'weak', '边 evidenceStrength 恒为 weak');
    if (e.scope === 'workspace' && e.type === 'depends-on') {
      assert.strictEqual(e.basis, 'workspace-provider');
      assert.strictEqual(e.provenance.approved, false, 'provider 跨口袋边 provenance.approved 必须为 false');
      assert.strictEqual(e.provenance.crossPocket, true);
    }
    // 图内端点必须闭合（无悬挂边）
    assert.ok(out.nodes.some((n) => n.id === e.from), '边起点应在 nodes 中: ' + e.from);
    assert.ok(out.nodes.some((n) => n.id === e.to), '边终点应在 nodes 中: ' + e.to);
  }

  // 跨口袋候选存在且非空，但不产生任何 approved 边
  assert.ok(out.crossPocketCandidates.length > 0, 'web import api 应产生跨口袋弱候选');
  assert.strictEqual(out.approvedCrossPocketEdges.length, 0, '未经 relation-source 审批的 provider 候选不得出现在 approvedCrossPocketEdges');

  // 跨口袋 CI Test 节点 scope = pocket:<name>
  const apiTests = out.nodes.filter((n) => n.type === 'Test' && n.scope === 'pocket:api');
  const webTests = out.nodes.filter((n) => n.type === 'Test' && n.scope === 'pocket:web');
  assert.strictEqual(apiTests.length, 1);
  assert.strictEqual(webTests.length, 1);
  assert.strictEqual(apiTests[0].provenance.pocket, 'api');

  // 共享文件 src/common.js 在两个口袋都存在 → File 节点 provenance.owners 含两者
  const sharedFile = out.nodes.find((n) => n.type === 'File' && n.label === 'src/common.js' && Array.isArray(n.provenance.owners));
  assert.ok(sharedFile, '同名相对路径在多个口袋出现时应生成带 owners 的共享 File 节点');
  assert.deepStrictEqual(sharedFile.provenance.owners, ['api', 'web']);

  // 异步 worker 沙箱版本同样满足弱边约束且节点集合一致
  const asyncOut = await wp.deriveWorkspaceSymbols(root, {});
  assert.strictEqual(asyncOut.ok, true, JSON.stringify(asyncOut.errors));
  assert.strictEqual(asyncOut.nodes.length, out.nodes.length, '同步与 worker 异步工作区投影 Symbol/File 节点数应一致');
  assert.strictEqual(asyncOut.approvedCrossPocketEdges.length, 0);
  assert.ok(asyncOut.crossPocketCandidates.every((c) => c.evidenceStrength === 'weak' && c.basis === 'workspace-provider' && c.provenance.approved === false));
});

test('lang-provider: proposed/unapproved ledger records stay out of approved view; CLI approved relation is visible', () => {
  const { root } = makeWorkspace('wsp-ledger');
  // 1) 手工写入 proposed 无 approvedBy 记录 + 一个 confirmed 但 approvedBy 为空（basis=explicit）的记录
  const docs = [
    { id: 'REL-1', doc: {
      schema: 'relation-source/v1',
      from: { pocket: 'web', kind: 'file', id: 'file:src/a.js' },
      to: { pocket: 'api', kind: 'file', id: 'file:src/a.js' },
      type: 'depends-on', basis: 'explicit', status: 'proposed', evidence: [], approvedBy: null, validFrom: null, supersedes: null,
    } },
    { id: 'REL-2', doc: {
      schema: 'relation-source/v1',
      from: { pocket: 'api', kind: 'file', id: 'file:src/a.js' },
      to: { pocket: 'web', kind: 'file', id: 'file:src/a.js' },
      type: 'depends-on', basis: 'explicit', status: 'confirmed', evidence: [], approvedBy: null, validFrom: null, supersedes: null,
    } },
  ];
  fs.mkdirSync(path.dirname(rs.relationsPath(root)), { recursive: true });
  fs.writeFileSync(rs.relationsPath(root), rs.renderRelationSource(docs));
  const unOut = wp.deriveWorkspaceSymbolsSync(root);
  assert.strictEqual(unOut.approvedCrossPocketEdges.length, 0, 'proposed 或无 approvedBy 的账本记录不能作为显式 approved 边');
  assert.ok(unOut.crossPocketCandidates.length > 0, 'provider 候选仍可独立存在');

  // 2) CLI 正式 --apply --approve 写入另一条已批准跨口袋关系（使用不冲突的 src/common.js 端点对）
  const approved = runLang([
    'workspace', 'relations', 'add', '--from', 'api:file:src/common.js', '--to', 'web:file:src/common.js',
    '--type', 'depends-on', '--apply', '--approve', '--approved-by', 'user:reviewer', '--json',
  ], root);
  assert.strictEqual(approved.ok, true, JSON.stringify(approved));

  const apOut = wp.deriveWorkspaceSymbolsSync(root);
  assert.strictEqual(apOut.approvedCrossPocketEdges.length, 1, '已审批跨口袋关系应出现在 approvedCrossPocketEdges');
  const edge = apOut.approvedCrossPocketEdges[0];
  assert.strictEqual(edge.approvedBy, 'user:reviewer');
  assert.strictEqual(edge.from.pocket, 'api');
  assert.strictEqual(edge.to.pocket, 'web');
  // provider 自己的弱候选仍然 approved=false，不冒充显式批准边
  assert.ok(apOut.crossPocketCandidates.every((c) => c.provenance.approved === false));
});
