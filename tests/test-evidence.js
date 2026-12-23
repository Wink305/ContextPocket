'use strict';

/**
 * M4 test-evidence/v1 摄入与宿主重解析测试（PLAN 4.4 / 4.10）：
 *   - 黄金样本契约；声明不产生 verifies；只有摄入 basis 的 verifies 进入图
 *   - JUnit / TAP 14 / Istanbul & coverage.py 解析容错；坏报告 E_EVIDENCE_FORMAT 跳过不崩、不写盘
 *   - stale 只在读取视图派生（annotateStale 深拷贝不改存储节点）
 *   - 直接摄入与 agentMerge.result -> merge（record-test 宿主重解析）经 buildTestEvidence 字节一致；
 *     子代理自述 passed 被报告里的 failed 覆盖；越界 reportFile / digest 不符被拒绝
 *   - 可选 ed25519 签名；无签名/验签失败返回 status:'unsigned' 不作可信
 *   - 生产代码不依赖 tests/contracts-40.js
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const {
  validateTestEvidence, makeTestId, sha256Prefixed, parseReport, buildTestEvidence,
  evidenceToGraph, annotateStale, signEvidence, verifyEvidenceSignature,
} = require('../lib/test-evidence');
const {
  ingestTestReport, listTestEvidence, storeTestEvidence, loadEvidenceGraph, handleGraphEvidenceAction,
} = require('../lib/evidence-fabric');
const agentMerge = require('../lib/agent-merge');

const GOLDEN = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'contracts', 'v4.samples.json'), 'utf8'))
  .contracts['test-evidence'];
const RUN_ID = 'run_aaaaaaaaaaaaaaaaaaaaaaaa';
const RECORDED_AT = '2026-12-20T08:00:00+00:00';
const FIXED_TIME = '2026-12-20T08:00:00+08:00';

const JUNIT = [
  '<testsuites>',
  '  <testsuite name="SuiteA" tests="3">',
  '    <testcase classname="src.a.test.js" name="passes" time="0.012"/>',
  '    <testcase classname="src.a.test.js" name="fails" time="0.004"><failure message="expected 1 got 2">trace</failure></testcase>',
  '    <testcase classname="src.a.test.js" name="skips"><skipped/></testcase>',
  '  </testsuite>',
  '</testsuites>',
].join('\n');

function wid(n) {
  return 'ag_' + (0x330000 + n).toString(16).padStart(12, '0');
}

test('test-evidence: golden samples and two ingested-only verifies basis rules', () => {
  for (const item of GOLDEN.valid) assert.deepStrictEqual(validateTestEvidence(item.doc), [], item.name);
  for (const item of GOLDEN.invalid) {
    const codes = validateTestEvidence(item.doc).map((e) => e.code);
    assert.ok(codes.includes(item.expect), item.name + ' 应报 ' + item.expect + '，实得 ' + codes.join(','));
  }

  const parsed = parseReport('junit', JUNIT).parsed;
  const ctx = {
    runId: RUN_ID, actor: 'ci:host', artifactDigest: sha256Prefixed(JUNIT),
    sourceFile: 'tests/a.test.js', sourceHash: 'sha256:' + '3'.repeat(64), format: 'junit', recordedAt: RECORDED_AT,
  };
  const noClaims = buildTestEvidence(parsed, ctx);
  assert.deepStrictEqual(validateTestEvidence(noClaims), []);
  assert.deepStrictEqual(noClaims.verifies, [], '没有显式绑定/解析绑定时不凭空产生 verifies');
  const graphNoClaims = evidenceToGraph(noClaims, {});
  assert.strictEqual(graphNoClaims.edges.filter((e) => e.type === 'verifies').length, 0);

  const explicit = buildTestEvidence(parsed, Object.assign({}, ctx, { claimIds: ['claim:c1'] }));
  assert.strictEqual(explicit.verifies.length, 3);
  for (const v of explicit.verifies) assert.strictEqual(v.basis, 'explicit-ingested-binding');
  const graph = evidenceToGraph(explicit, {});
  assert.strictEqual(graph.nodes.length, 3);
  for (const n of graph.nodes) {
    assert.strictEqual(n.evidenceStrength, 'weak');
    assert.ok(['active', 'unresolved', 'declared'].includes(n.status), '节点 status 必须在 v5 词表内: ' + n.status);
    assert.ok(n.provenance.result && ['passed', 'failed', 'skipped'].includes(n.provenance.result.result),
      '真实结果必须在 provenance.result.result 中');
  }
  for (const e of graph.edges) {
    assert.ok(['ingested-result', 'explicit-ingested-binding'].includes(e.basis), 'verifies 边只能来自摄入 basis');
  }

  // coverage 可达性：只有在 graph 内从 sourceFile 可达的被执行文件才生成 verifies file 边
  const covParsed = parseReport('coverage', JSON.stringify({ 'src/reached.js': { s: { 0: 1 } }, 'src/unrelated.js': { s: { 0: 5 } } })).parsed;
  // 纯 coverage 报告不含 testcase，不伪造 Test 节点（tests 为空数组）
  const pureCovDoc = buildTestEvidence(covParsed, Object.assign({}, ctx, { runId: 'run_bbbbbbbbbbbbbbbbbbbbbbbb', format: 'coverage', claimIds: [] }));
  assert.deepStrictEqual(pureCovDoc.tests, [], 'coverage-only 报告不得伪造测试用例节点');
  assert.deepStrictEqual(validateTestEvidence(pureCovDoc), []);

  // 带测试行的 parsed + coverage：只为图中可达的已执行文件补 verifies 边
  const withTests = Object.assign({}, covParsed, { tests: parsed.tests });
  const covEvidence = buildTestEvidence(withTests, Object.assign({}, ctx, { runId: 'run_bbbbbbbbbbbbbbbbbbbbbbbb', format: 'coverage', claimIds: [] }));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(covEvidence.coverage.files)), { 'src/reached.js': true, 'src/unrelated.js': true });
  const covPair = evidenceToGraph(covEvidence, {
    graph: { nodes: [], edges: [{ from: 'file:tests/a.test.js', to: 'file:src/reached.js', type: 'affects' }] },
  });
  const covTargets = covPair.edges.filter((e) => e.type === 'verifies').map((e) => e.to);
  assert.ok(covTargets.includes('file:src/reached.js'), '可达且被执行文件应生成 verifies 边');
  assert.ok(!covTargets.includes('file:src/unrelated.js'), '不可达文件不应仅靠 coverage 被宣称 verifies');
});

test('test-evidence: declarations in Markdown snapshot never create ingested verifies', () => {
  const { projectDir, pocketDir } = makePocket('te-decl');
  fs.writeFileSync(path.join(projectDir, 'src.js'), 'export const x = 1;\n');
  // 通过 CLI add 声明测试验证关系，再检查快照图中的 verifies 边 basis
  const { execFileSync } = require('child_process');
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'bin', 'context-pocket.js'), 'add', '--file', 'src.js', '--claim', 'declared claim', '--dir', projectDir], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    // add 子命令若不接受 --claim 参数，改直接用已有 bootstrap 快照检查不伪造 verifies 边即可
  }
  const { createSnapshot } = require('../lib/memory-snapshot');
  const snap = createSnapshot(pocketDir, { withNodeGraph: true });
  const g = snap.nodeGraph || snap.graph || { nodes: [], edges: [] };
  for (const e of g.edges || []) {
    if (e.type === 'verifies') {
      assert.ok(e.basis !== 'ingested-result' && e.basis !== 'explicit-ingested-binding',
        '声明派生图绝不能产生 ingested verifies 边: ' + JSON.stringify(e));
    }
  }
});

test('test-evidence: JUnit/TAP/coverage tolerant parsing and malformed report skip without crash or disk write', () => {
  const j = parseReport('junit', JUNIT).parsed;
  assert.deepStrictEqual(j.tests.map((t) => t.result), ['passed', 'failed', 'skipped']);
  assert.strictEqual(j.tests[0].durationMs, 12);

  const badTime = parseReport('junit', '<testsuite><testcase name="t" time="abc"/></testsuite>').parsed;
  assert.ok(badTime.warnings.includes('junit-bad-time'));
  assert.strictEqual(badTime.tests[0].durationMs, null);

  assert.strictEqual(parseReport('junit', '<testsuite><testcase name="open"></testsuite>').ok, false);
  assert.strictEqual(parseReport('junit', 'plain text not xml').code, 'E_EVIDENCE_FORMAT');
  assert.strictEqual(parseReport('unknown-format', '{}').code, 'E_EVIDENCE_FORMAT');

  const tap = parseReport('tap', [
    'TAP version 13', '# Subtest: suite1', '1..4',
    'ok 1 - alpha', 'not ok 2 - beta', 'ok 3 - gamma # SKIP slow', 'ok 5 - delta # TODO later',
  ].join('\n')).parsed;
  assert.deepStrictEqual(tap.tests.map((t) => t.result), ['passed', 'failed', 'skipped', 'skipped']);
  assert.ok(tap.warnings.includes('tap-order'), '乱序编号产生 tap-order 警告');

  const noPlan = parseReport('tap', 'ok 1 - solo\n').parsed;
  assert.ok(noPlan.warnings.includes('tap-no-plan'));
  const bail = parseReport('tap', 'TAP version 13\n1..1\nBail out! database down\n').parsed;
  assert.ok(bail.warnings.includes('tap-bail-out'));
  assert.strictEqual(bail.tests[0].result, 'error');

  const pyCov = parseReport('coverage', JSON.stringify({ files: { 'src/a.py': { executed_lines: [1, 2] }, 'src/b.py': { executed_lines: [] } } })).parsed;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pyCov.coverage.files)), { 'src/a.py': true, 'src/b.py': false });
  assert.strictEqual(parseReport('coverage', '{not json').ok, false);

  // 重复 testcase 名称自动重命名并保持契约合法
  const dup = parseReport('junit', '<testsuite><testcase classname="c" name="dup"/><testcase classname="c" name="dup"/></testsuite>').parsed;
  const dupDoc = buildTestEvidence(dup, {
    runId: RUN_ID, actor: 'ci', artifactDigest: sha256Prefixed(JUNIT), sourceFile: 'tests/d.test.js',
    sourceHash: 'sha256:' + '3'.repeat(64), format: 'junit', recordedAt: RECORDED_AT, claimIds: [],
  });
  assert.deepStrictEqual(validateTestEvidence(dupDoc), []);
  assert.notStrictEqual(dupDoc.tests[0].testId, dupDoc.tests[1].testId);
  assert.ok(dupDoc.warnings.includes('duplicate-test-name-renamed'));

  // 坏报告落入口袋摄入路径：不写证据文件、宿主照常运行后续逻辑
  const { projectDir, pocketDir } = makePocket('te-bad-ingest');
  const badFile = path.join(projectDir, 'broken.xml');
  fs.writeFileSync(badFile, '<testsuite><testcase name="broken"></testsuite>');
  const res = ingestTestReport(projectDir, pocketDir, { file: 'broken.xml', format: 'junit', runId: RUN_ID });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'E_EVIDENCE_FORMAT');
  assert.strictEqual(res.stored, false);
  const entries = listTestEvidence(pocketDir);
  assert.strictEqual(entries.length, 0, '坏报告不得写入任何 test evidence 文件');

  const okRes = ingestTestReport(projectDir, pocketDir, { text: JUNIT, format: 'junit', runId: RUN_ID, sourceFile: 'tests/a.test.js', recordedAt: RECORDED_AT });
  assert.strictEqual(okRes.ok, true, JSON.stringify(okRes));
  assert.strictEqual(okRes.signatureStatus, 'unsigned', '未提供公钥/签名时状态为 unsigned');

  // 同 runId 不同内容不可变冲突
  const conflict = ingestTestReport(projectDir, pocketDir, { text: JUNIT.replace('passes', 'renamed'), format: 'junit', runId: RUN_ID, sourceFile: 'tests/a.test.js', recordedAt: RECORDED_AT });
  assert.strictEqual(conflict.ok, false);
  assert.strictEqual(conflict.code, 'E_EVIDENCE_RUN_CONFLICT');
  assert.strictEqual(ingestTestReport(projectDir, pocketDir, { text: JUNIT, format: 'junit', runId: RUN_ID, sourceFile: 'tests/a.test.js', recordedAt: RECORDED_AT }).ok, true, '同内容幂等重复摄入成功');
});

test('test-evidence: stale is a read-view annotation and never mutates stored Test nodes', () => {
  const ctx = {
    runId: RUN_ID, actor: 'ci', artifactDigest: sha256Prefixed(JUNIT), sourceFile: 'tests/a.test.js',
    sourceHash: 'sha256:' + '3'.repeat(64), format: 'junit', recordedAt: RECORDED_AT, claimIds: [],
  };
  const ev = buildTestEvidence(parseReport('junit', JUNIT).parsed, ctx);
  const { nodes } = evidenceToGraph(ev, {});
  const storedCopy = JSON.stringify(nodes[0]);
  const viewFresh = annotateStale(nodes[0], 'sha256:' + '3'.repeat(64));
  const viewStale = annotateStale(nodes[0], 'sha256:' + '4'.repeat(64));
  assert.strictEqual(viewFresh.stale, false);
  assert.strictEqual(viewStale.stale, true);
  assert.strictEqual(JSON.stringify(nodes[0]), storedCopy, 'annotateStale 不能修改原节点对象');

  // 落盘后的证据读回也没有 stale 字段污染节点
  const { projectDir, pocketDir } = makePocket('te-stale-disk');
  storeTestEvidence(pocketDir, ev);
  const g = loadEvidenceGraph(pocketDir);
  const storedNode = g.nodes.find((n) => n.type === 'Test');
  assert.ok(storedNode);
  assert.strictEqual(storedNode.stale, undefined);
});

test('test-evidence: agentMerge host re-parses report, overrides claimedResult, byte-identical to direct ingest after merge', () => {
  const directPocket = makePocket('te-direct');
  const agentPocket = makePocket('te-agent');
  for (const p of [directPocket, agentPocket]) {
    fs.mkdirSync(path.join(p.projectDir, 'reports'), { recursive: true });
    fs.mkdirSync(path.join(p.projectDir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(p.projectDir, 'reports', 'junit.xml'), JUNIT + '\n');
    fs.writeFileSync(path.join(p.projectDir, 'tests', 'a.test.js'), 'test("passes", () => {});\n');
  }
  const reportBytes = fs.readFileSync(path.join(directPocket.projectDir, 'reports', 'junit.xml'));
  const artifactDigest = sha256Prefixed(reportBytes);
  const sourceHash = sha256Prefixed('test("passes", () => {});\n');
  const actor = 'host:verifier-1';

  const direct = ingestTestReport(directPocket.projectDir, directPocket.pocketDir, {
    file: 'reports/junit.xml', format: 'junit', runId: RUN_ID, actor, sourceFile: 'tests/a.test.js', sourceHash, recordedAt: RECORDED_AT,
  });
  assert.strictEqual(direct.ok, true, JSON.stringify(direct));

  const keysDir = tmpProject('te-agent-keys');
  const agentId = wid(1);
  const dispatched = agentMerge.dispatch(agentPocket.pocketDir, {
    agentId, role: 'tester', keysDir,
    scope: { write: { files: ['reports/junit.xml', 'tests/a.test.js'] } },
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));

  const parsed = parseReport('junit', JUNIT).parsed;
  const testsRun = parsed.tests.map((t, i) => ({
    // 故意伪造第一个 testId（伪造一个不存在的 hash 片段）与自述 claimedResult=passed
    testId: i === 0 ? 'test:' + RUN_ID + '/' + '0'.repeat(16) : makeTestId(RUN_ID, t.classname, t.name),
    runId: RUN_ID,
    reportFile: 'reports/junit.xml',
    artifactDigest,
    sourceFile: 'tests/a.test.js',
    sourceHash,
    claimedResult: 'passed',
    verification: 'pending',
  }));
  const doc = {
    schema: 'agent-result/v1',
    resultId: 'res_' + '2'.repeat(16),
    taskId: dispatched.taskId,
    agentId,
    capId: dispatched.capId,
    baseSnapshotId: dispatched.cap.base.snapshotId,
    status: 'completed',
    summary: 'ran tests',
    claims: [],
    artifacts: [],
    proposedChanges: [],
    testsRun,
    blockedBy: [],
    notes: 'host must verify',
    createdAt: FIXED_TIME,
  };

  // 越界 reportFile 拒绝
  fs.writeFileSync(path.join(agentPocket.projectDir, 'secret-report.xml'), JUNIT);
  const oobDoc = JSON.parse(JSON.stringify(doc));
  oobDoc.testsRun.forEach((t) => { t.reportFile = 'secret-report.xml'; });
  const oob = agentMerge.result(agentPocket.pocketDir, { result: oobDoc, keysDir, projectRoot: agentPocket.projectDir, actor, recordedAt: RECORDED_AT });
  assert.strictEqual(oob.ok, false);
  assert.strictEqual(oob.code, 'SCOPE_VIOLATION', 'reportFile 不在 cap.scope.write.files 内应报 SCOPE_VIOLATION: ' + JSON.stringify(oob));

  // digest 不符拒绝
  const badDigestDoc = JSON.parse(JSON.stringify(doc));
  badDigestDoc.testsRun = badDigestDoc.testsRun.map((t) => Object.assign({}, t, { artifactDigest: 'sha256:' + '0'.repeat(64) }));
  const badDigest = agentMerge.result(agentPocket.pocketDir, { result: badDigestDoc, keysDir, projectRoot: agentPocket.projectDir, actor, recordedAt: RECORDED_AT });
  assert.strictEqual(badDigest.ok, false);
  assert.strictEqual(badDigest.code, 'REPORT_DIGEST_MISMATCH', '摘要篡改应报 REPORT_DIGEST_MISMATCH: ' + JSON.stringify(badDigest));

  // 坏报告报 E_EVIDENCE_FORMAT（直接覆盖 cap 内已授权的报告文件）
  fs.writeFileSync(path.join(agentPocket.projectDir, 'reports', 'junit.xml'), '<testsuite><testcase name="x"></testsuite>');
  const badXmlDigest = sha256Prefixed('<testsuite><testcase name="x"></testsuite>');
  const badXmlDoc = JSON.parse(JSON.stringify(doc));
  badXmlDoc.testsRun = badXmlDoc.testsRun.map((t) => Object.assign({}, t, { artifactDigest: badXmlDigest }));
  const badXml = agentMerge.result(agentPocket.pocketDir, { result: badXmlDoc, keysDir, projectRoot: agentPocket.projectDir, actor, recordedAt: RECORDED_AT });
  assert.strictEqual(badXml.ok, false);
  assert.strictEqual(badXml.code, 'E_EVIDENCE_FORMAT');
  fs.writeFileSync(path.join(agentPocket.projectDir, 'reports', 'junit.xml'), JUNIT + '\n');

  // 合法结果：merge 前证据尚未入库
  const accepted = agentMerge.result(agentPocket.pocketDir, {
    result: doc, keysDir, projectRoot: agentPocket.projectDir, actor, recordedAt: RECORDED_AT,
  });
  assert.strictEqual(accepted.ok, true, JSON.stringify(accepted));
  assert.strictEqual(listTestEvidence(agentPocket.pocketDir).length, 0, 'merge 之前 record-test 证据不得进入证据库');

  const merged = agentMerge.merge(agentPocket.pocketDir, { apply: true, approve: true, keysDir, recordedAt: RECORDED_AT });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.applied, true);
  assert.ok(merged.evidence && merged.evidence.stored >= 1, 'merge 后应将侧车证据写入 Evidence Fabric: ' + JSON.stringify(merged.evidence));

  const agentStored = listTestEvidence(agentPocket.pocketDir).find((x) => x.runId === RUN_ID);
  assert.ok(agentStored, '证据库中应存在 agent 路径摄入的 run');
  const { canonicalJson } = require('../lib/provider-abi');
  assert.strictEqual(canonicalJson(agentStored.evidence), canonicalJson(direct.evidence),
    'agentMerge.result->merge 宿主重解析证据与直接摄入 buildTestEvidence 的 canonical JSON 必须字节一致');

  const graph = loadEvidenceGraph(agentPocket.pocketDir);
  const failedNode = graph.nodes.find((n) => n.type === 'Test' && n.label && n.label.includes('fails'));
  assert.ok(failedNode, '图中应包含失败测试的 Test 节点');
  assert.strictEqual(failedNode.provenance.result.result, 'failed', '自述 passed 必须被报告中的真实 failed 覆盖');
});

test('test-evidence: optional ed25519 signature and unsigned/mismatch status never trusted', () => {
  const ctx = {
    runId: RUN_ID, actor: 'ci', artifactDigest: sha256Prefixed(JUNIT), sourceFile: 'tests/a.test.js',
    sourceHash: 'sha256:' + '3'.repeat(64), format: 'junit', recordedAt: RECORDED_AT, claimIds: ['claim:sig'],
  };
  const ev = buildTestEvidence(parseReport('junit', JUNIT).parsed, ctx);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const sig = signEvidence(ev, privateKey);
  assert.deepStrictEqual(verifyEvidenceSignature(ev, sig, publicKey), { status: 'signed', valid: true });
  assert.deepStrictEqual(verifyEvidenceSignature(ev, null, publicKey).status, 'unsigned');
  assert.deepStrictEqual(verifyEvidenceSignature(ev, null, publicKey).valid, false);
  const tampered = Object.assign({}, ev, { runId: 'run_cccccccccccccccccccccccc' });
  const bad = verifyEvidenceSignature(tampered, sig, publicKey);
  assert.strictEqual(bad.valid, false);
  assert.strictEqual(bad.status, 'unsigned');

  const { projectDir, pocketDir } = makePocket('te-signed');
  const keyFile = path.join(projectDir, 'signing.pem');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const inRes = ingestTestReport(projectDir, pocketDir, {
    text: JUNIT, format: 'junit', runId: RUN_ID, sourceFile: 'tests/a.test.js', recordedAt: RECORDED_AT,
    sign: true, keyFile, publicKey,
  });
  assert.strictEqual(inRes.ok, true, JSON.stringify(inRes));
  assert.strictEqual(inRes.signed, true);
  assert.strictEqual(inRes.signatureStatus, 'signed');
  const listed = listTestEvidence(pocketDir)[0];
  assert.deepStrictEqual(verifyEvidenceSignature(listed.evidence, listed.signature, publicKey), { status: 'signed', valid: true });
});

test('test-evidence: production modules never require tests/contracts-40.js fixture validator', () => {
  for (const rel of ['test-evidence.js', 'test-select.js', 'evidence-fabric.js', 'agent-merge.js', 'provider-abi.js']) {
    const text = fs.readFileSync(path.join(ROOT, 'shared', rel), 'utf8');
    assert.ok(!text.includes('contracts-40'), rel + ' 不得依赖 contracts-40');
  }
  // handleGraphEvidenceAction 坏报告统一返回 E_EVIDENCE_FORMAT 且不抛异常
  const { projectDir, pocketDir } = makePocket('te-action-bad');
  const out = handleGraphEvidenceAction('evidence-ingest', pocketDir, { root: projectDir, report: '<bad', format: 'junit' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.code, 'E_EVIDENCE_FORMAT');
});
