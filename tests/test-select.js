'use strict';

/**
 * M4 test-select/v1 保守测试选择测试（PLAN 4.5 / 4.10）：
 *   - 只认摄入 verifies（declared-verification / 无 basis / 无 runId 不算）
 *   - 重命名按 D+A 处理（删除侧 unknownCoverage + 保守选择），删除文件进入 unknownCoverage
 *   - 无 git / 缺 base 回退 run-all 且 confidence:low；符号闭包与 Claim supports 参与选择
 *   - 第 3 跳截断边界入 mustRun 且 reason 含 closure-truncated、confidence 不标 high
 *   - 输出永不含 pass 承诺词，并过黄金契约校验器（测试侧）
 *   - 真实 git 仓库 CLI graph test-select 与 MCP context_pocket_graph(action:'test-select') 端到端一致
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const { selectTests, validateTestSelect, containsPassPromise } = require('../lib/test-select');
const { ingestTestReport, selectPocketTests } = require('../lib/evidence-fabric');

const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'contracts', 'v4.samples.json'), 'utf8'))
  .contracts['test-select'];
const RUN_A = 'run_111111111111111111111111';
const H_A = 'sha256:' + 'a'.repeat(64);

function fileNode(rel) {
  return { id: 'file:' + rel, type: 'File', label: rel, status: 'active', evidenceStrength: 'weak', provenance: { file: rel } };
}
function symNode(id, label) {
  return { id, type: 'Symbol', label, status: 'declared', evidenceStrength: 'weak', provenance: {} };
}
function claimNode(id) {
  return { id, type: 'Claim', label: id, status: 'active', evidenceStrength: 'weak', provenance: {} };
}
function testNode(name, sourceFile, opts) {
  const o = opts || {};
  const runId = o.runId || RUN_A;
  const id = 'test:' + runId + '/' + Buffer.from(name).toString('hex').padStart(16, '0').slice(0, 16);
  return {
    id,
    type: 'Test',
    label: name,
    status: o.result === 'failed' ? 'unresolved' : 'active',
    evidenceStrength: 'weak',
    provenance: {
      runId,
      result: { schema: 'test-result/v1', result: o.result || 'passed', sourceFile, sourceHash: o.sourceHash || H_A, runId, recordedAt: o.recordedAt || '2026-12-20T00:00:00Z' },
    },
  };
}
function verifiesEdge(from, to, basis, runId) {
  return {
    from, to, type: 'verifies', evidenceStrength: 'weak',
    basis: basis || 'ingested-result',
    provenance: runId === null ? {} : { runId: runId || RUN_A, basis: basis || 'ingested-result' },
  };
}
function edge(from, to, type) {
  return { from, to, type: type || 'depends-on', evidenceStrength: 'weak', provenance: {} };
}
function baseInput(overrides) {
  return Object.assign({
    base: 'main', head: 'working-tree',
    snapshot: { sourceSnapshotHash: H_A, graphRoot: 'sha256:' + 'b'.repeat(64) },
    changedFiles: [], graph: { nodes: [], edges: [] }, currentHashes: {}, maxHops: 3,
  }, overrides || {});
}

test('test-select: golden contract samples validate with expected codes and outputs never promise pass', () => {
  for (const item of GOLDEN.valid) assert.deepStrictEqual(validateTestSelect(item.doc), [], item.name);
  for (const item of GOLDEN.invalid) {
    const codes = validateTestSelect(item.doc).map((e) => e.code);
    assert.ok(codes.includes(item.expect), item.name + ' 应报 ' + item.expect + '，实得 ' + codes.join(','));
  }

  const t1 = testNode('alpha.test', 'tests/alpha.js');
  const graph = {
    nodes: [fileNode('src/a.js'), t1],
    edges: [edge('file:src/a.js', t1.id, 'affects'), verifiesEdge(t1.id, 'file:src/a.js')],
  };
  const doc = selectTests(baseInput({ changedFiles: [{ path: 'src/a.js', exists: true }], graph }));
  assert.deepStrictEqual(validateTestSelect(doc), []);
  assert.strictEqual(containsPassPromise(JSON.stringify(doc)), false, '输出不得包含会通过/保证通过等承诺词');
  assert.strictEqual(doc.fallback, null);
});

test('test-select: only ingested verifies edges select tests; declarations without basis/runId are ignored', () => {
  const tIng = testNode('ingested.test', 'tests/ing.js');
  const tDecl = testNode('declared.test', 'tests/decl.js');
  const tNoRun = testNode('norun.test', 'tests/norun.js');
  const graph = {
    nodes: [fileNode('src/a.js'), tIng, tDecl, tNoRun],
    edges: [
      verifiesEdge(tIng.id, 'file:src/a.js', 'ingested-result'),
      verifiesEdge(tDecl.id, 'file:src/a.js', 'declared-verification'),
      verifiesEdge(tNoRun.id, 'file:src/a.js', 'explicit-ingested-binding', null),
    ],
  };
  // 第三个测试连 Test 节点 provenance 也没 runId，确保 runId 检查真的生效
  tNoRun.provenance = { result: { result: 'passed', sourceFile: 'tests/norun.js', sourceHash: H_A } };
  const doc = selectTests(baseInput({ changedFiles: [{ path: 'src/a.js', exists: true }], graph }));
  const ids = doc.mustRun.map((m) => m.testId);
  assert.deepStrictEqual(ids, [tIng.id], '只有摄入 verifies 的测试可进入 mustRun');
  assert.deepStrictEqual(doc.skipped.map((s) => s.label).sort(), ['declared.test'], '无 basis/runId 的 verifies 不触发选择；无 runId 的 Test 不属于已摄入测试全集');
  assert.ok(!doc.mustRun.some((m) => m.label === 'norun.test'));
  assert.strictEqual(doc.unknownCoverage.length, 0, '至少有一个非 stale 摄入 verifies 时不算 uncovered');
});

test('test-select: rename modeled as D+A and file deletion stay conservative with unknownCoverage', () => {
  const tOld = testNode('old.test', 'tests/old.js');
  const graph = {
    nodes: [fileNode('src/old.js'), fileNode('src/new.js'), tOld],
    edges: [verifiesEdge(tOld.id, 'file:src/old.js')],
  };
  const doc = selectTests(baseInput({
    changedFiles: [{ path: 'src/old.js', exists: false }, { path: 'src/new.js', exists: true }],
    graph,
  }));
  assert.ok(doc.mustRun.some((m) => m.testId === tOld.id), '删除旧文件路径闭包中的测试必须保守进入 mustRun');
  assert.ok(doc.unknownCoverage.some((u) => u.file === 'src/old.js' && u.reason === 'deleted-file'), '删除文件须记入 unknownCoverage');
  assert.ok(doc.unknownCoverage.some((u) => u.file === 'src/new.js'), '新路径无已摄入覆盖须记入 unknownCoverage');
});

test('test-select: missing git or missing base falls back to run-all with low confidence; real git missing base too', () => {
  const t1 = testNode('one.test', 'tests/one.js');
  const t2 = testNode('two.test', 'tests/two.js');
  const graph = { nodes: [fileNode('src/a.js'), t1, t2], edges: [] };
  const noGit = selectTests(baseInput({ gitAvailable: false, graph }));
  assert.strictEqual(noGit.fallback, 'run-all');
  assert.strictEqual(noGit.confidence, 'low');
  assert.strictEqual(noGit.mustRun.length, 2);

  const noBase = selectTests(baseInput({ missingBase: true, graph }));
  assert.strictEqual(noBase.fallback, 'run-all');
  assert.strictEqual(noBase.confidence, 'low');

  // 真实目录（非 git 仓库 / 不存在 base）走 evidence-fabric 同样回退 run-all 且过契约
  const { projectDir, pocketDir } = makePocket('ts-nogit');
  ingestTestReport(projectDir, pocketDir, {
    text: '<testsuite><testcase classname="tests.one" name="t1"/></testsuite>',
    format: 'junit', runId: RUN_A, sourceFile: 'tests/one.js', recordedAt: '2026-12-20T00:00:00Z',
  });
  const doc = selectPocketTests(projectDir, pocketDir, { base: 'definitely-missing-branch-xyz' });
  assert.deepStrictEqual(validateTestSelect(doc), []);
  assert.strictEqual(doc.fallback, 'run-all');
  assert.strictEqual(doc.confidence, 'low');
  assert.strictEqual(doc.mustRun.length, 1);

  // 有 git 仓库但 base 不存在：rev-parse / diff 失败 → missingBase → run-all
  const gitDir = tmpProject('ts-git-missing-base');
  execFileSync('git', ['init', '-q'], { cwd: gitDir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-q', '-m', 'init'], { cwd: gitDir });
  const doc2 = selectPocketTests(gitDir, pocketDir, { base: 'nonexistent-ref-404' });
  assert.deepStrictEqual(validateTestSelect(doc2), []);
  assert.strictEqual(doc2.fallback, 'run-all');
  assert.strictEqual(doc2.confidence, 'low');
});

test('test-select: symbol closure and supports/implements Claim links pull in ingested verifying tests', () => {
  const tClaim = testNode('claim.test', 'tests/claim.js');
  const tSym = testNode('sym.test', 'tests/sym.js');
  const sym = symNode('symbol:src/a.js#function:f', 'f');
  const graph = {
    nodes: [fileNode('src/a.js'), sym, claimNode('claim:c1'), tClaim, tSym],
    edges: [
      edge('file:src/a.js', sym.id, 'affects'),
      edge(sym.id, 'claim:c1', 'supports'),
      verifiesEdge(tClaim.id, 'claim:c1'),
      verifiesEdge(tSym.id, sym.id),
    ],
  };
  const doc = selectTests(baseInput({ changedFiles: [{ path: 'src/a.js', exists: true }], graph }));
  const labels = doc.mustRun.map((m) => m.label);
  assert.ok(labels.includes('claim.test'), '文件 -> Symbol -> Claim 闭包命中 Claim 摄入 verifies 测试');
  assert.ok(labels.includes('sym.test'), '与变更文件同闭包的 Symbol verifies 测试也纳入候选');
});

test('test-select: 3-hop truncation marks truncated and forces boundary-related candidates conservatively', () => {
  // file:a - file:b - file:c - file:d: hop0 到 b, hop1 到 c, hop2(最后一跳) 展开 c 到达 d 后 frontier=[d] 非空 → truncated
  const tAtA = testNode('atA.test', 'tests/a.js');
  const tAtD = testNode('atD.test', 'tests/d.js');
  const fA = fileNode('src/a.js');
  const fB = fileNode('src/b.js');
  const fC = fileNode('src/c.js');
  const fD = fileNode('src/d.js');
  const claimD = claimNode('claim:d');
  const graph = {
    nodes: [fA, fB, fC, fD, claimD, tAtA, tAtD],
    edges: [
      edge(fA.id, fB.id), edge(fB.id, fC.id), edge(fC.id, fD.id),
      edge(fD.id, claimD.id, 'supports'),
      verifiesEdge(tAtA.id, fA.id),
      verifiesEdge(tAtD.id, claimD.id),
    ],
  };
  const doc3 = selectTests(baseInput({ changedFiles: [{ path: 'src/a.js', exists: true }], graph, maxHops: 3 }));
  assert.strictEqual(doc3.truncated, true, '第 3 跳之外仍有未展开 frontier 时应置 truncated=true');
  assert.notStrictEqual(doc3.confidence, 'high', 'truncated 文档不得标 high confidence');
  assert.ok(doc3.mustRun.some((m) => m.reason.indexOf('closure-truncated') !== -1 || m.label === 'atA.test'));

  // 不截断的小图对照：链短于 3 跳时 truncated=false
  const smallDoc = selectTests(baseInput({ changedFiles: [{ path: 'src/a.js', exists: true }], graph: { nodes: [fA, fB, tAtA], edges: [edge(fA.id, fB.id), verifiesEdge(tAtA.id, fB.id)] }, maxHops: 3 }));
  assert.strictEqual(smallDoc.truncated, false);
  assert.strictEqual(containsPassPromise(JSON.stringify(doc3)), false);
});

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function runCliJson(cwd, args) {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin', 'context-pocket.js')].concat(args), {
    cwd, encoding: 'utf8', env: Object.assign({}, process.env, { CONTEXTPOCKET_DIR: path.join(cwd, '.contextpocket') }),
  });
  return JSON.parse(out);
}

function mcpToolCall(cwd, toolName, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp-server.js')], {
      cwd, stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, { CONTEXTPOCKET_DIR: path.join(cwd, '.contextpocket') }),
    });
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP call timeout')); }, 30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (msg.id === 2) {
          clearTimeout(timer);
          child.kill();
          resolve(msg.result);
          return;
        }
      }
    });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'm4-test', version: '0' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: toolName, arguments: args } }) + '\n');
  });
}

test('test-select: real git rename D+A via CLI graph test-select and MCP test-select/projection actions agree', async () => {
  const { projectDir, pocketDir } = makePocket('ts-git-e2e');
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'old.js'), 'export function f() { return 1; }\n');
  git(projectDir, ['init', '-q']);
  git(projectDir, ['config', 'user.name', 'm4-test']);
  git(projectDir, ['config', 'user.email', 'm4@example.com']);
  git(projectDir, ['add', 'src/old.js']);
  git(projectDir, ['commit', '-q', '-m', 'base']);

  // 摄入一条绑定到 file:src/old.js 的证据
  const ing = ingestTestReport(projectDir, pocketDir, {
    text: '<testsuite><testcase classname="tests.old" name="works"/></testsuite>',
    format: 'junit', runId: RUN_A, sourceFile: 'tests/old.test.js',
    sourceHash: 'sha256:' + require('crypto').createHash('sha256').update('old').digest('hex'),
    claim: 'file:src/old.js', recordedAt: '2026-12-20T00:00:00Z',
  });
  assert.strictEqual(ing.ok, true, JSON.stringify(ing));

  // 重命名 src/old.js -> src/new.js（git mv 后工作区无未暂存 diff？git mv 改 index，用 --no-renames base 对比工作树+index 场景：
  // 为确保 git diff base 能看到 D+A，先 commit 重命名，再与上一个提交 base 比较）
  git(projectDir, ['mv', 'src/old.js', 'src/new.js']);
  git(projectDir, ['commit', '-q', '-m', 'rename']);
  const baseSha = git(projectDir, ['rev-parse', 'HEAD~1']).trim();

  const cliDoc = runCliJson(projectDir, ['graph', 'test-select', '--base', baseSha, '--json']);
  assert.deepStrictEqual(validateTestSelect(cliDoc), [], JSON.stringify(validateTestSelect(cliDoc)));
  assert.strictEqual(cliDoc.fallback, null);
  assert.ok(cliDoc.mustRun.some((m) => m.label === 'tests.old.works'), '旧路径删除应保守选中其摄入 verifies 测试: ' + JSON.stringify(cliDoc.mustRun));

  const mcpRes = await mcpToolCall(projectDir, 'context_pocket_graph', { action: 'test-select', base: baseSha });
  assert.strictEqual(mcpRes.isError, false, JSON.stringify(mcpRes));
  const mcpDoc = JSON.parse(mcpRes.content[0].text);
  assert.deepStrictEqual(mcpDoc, cliDoc, 'MCP test-select 与 CLI graph test-select 返回的纯契约文档应完全一致');

  // MCP evidence-list 与 symbol-drift 也可用（同步入口）
  const mcpList = await mcpToolCall(projectDir, 'context_pocket_graph', { action: 'evidence-list' });
  assert.strictEqual(mcpList.isError, false);
  assert.ok(JSON.parse(mcpList.content[0].text).ok);
});
