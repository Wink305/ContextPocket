'use strict';

/**
 * ContextPocket 4.0 M1 — coverage-certificate/v1 逐字段篡改与虚假完备测试。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const compiler = require(path.join(ROOT, 'shared', 'context-compiler'));
const coverMod = require(path.join(ROOT, 'shared', 'context-cover'));
const { canonicalJson, createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const contracts = require('./contracts-40');

function sha256Of(obj) {
  return 'sha256:' + crypto.createHash('sha256').update(canonicalJson(obj), 'utf8').digest('hex');
}

function reseal(cert) {
  const copy = JSON.parse(JSON.stringify(cert));
  delete copy.certId;
  delete copy.certDigest;
  const digest = sha256Of(copy);
  copy.certId = 'cert_' + digest.slice(7, 31);
  copy.certDigest = digest;
  return copy;
}

function makePocketForCert(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  const abs = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(abs, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖\n', 'utf8');
  writePocketFile(pocketDir, 'requirements.md', '# Requirements · T1 · next_id: R2\n\n## Open\n- [ ] R1 必须返回 504 (opened T1)\n\n## Done\n');
  writePocketFile(pocketDir, 'decisions.md', '# Decisions · T1\n\n## ADR-1 · 决策标题 · T1\n- Context: 背景\n- Options: A / B\n- Decision: 统一返回 504\n- Consequences: 锁定\n- Supersedes: none\n');
  return { projectDir, pocketDir };
}

test('certificate: builds a verifiable complete certificate and every field is digest-bound', () => {
  const { projectDir, pocketDir } = makePocketForCert('m1-cert');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const cert = result.certificate;
  assert.deepStrictEqual(contracts.validateCoverageCertificate(cert), []);
  assert.strictEqual(coverMod.verifyCertificate(cert).ok, true);

  const fields = ['frameId', 'frameDigest', 'taskId', 'queryDigest', 'snapshot', 'ruleset', 'generator',
    'obligations', 'coveredBy', 'missing', 'coverage', 'verdict', 'complete', 'cgl', 'verificationLevel', 'assumptions'];
  for (const field of fields) {
    const tampered = JSON.parse(JSON.stringify(cert));
    if (field === 'verdict') tampered.verdict = 'incomplete';
    else if (field === 'complete') tampered.complete = false;
    else if (field === 'assumptions') tampered.assumptions = [];
    else if (field === 'coveredBy') tampered.coveredBy = [];
    else if (field === 'obligations') tampered.obligations = tampered.obligations.slice(0, -1);
    else if (field === 'missing') {
      tampered.missing = [{ obligationId: cert.obligations[0].id, reason: 'no-evidence', detail: 'x', resolvableBy: [], minimalSet: [] }];
    } else if (field === 'coverage') {
      tampered.coverage = Object.assign({}, tampered.coverage, { total: 999 });
    }
    else if (field === 'snapshot') tampered.snapshot.graphRoot = 'sha256:' + '0'.repeat(64);
    else if (field === 'cgl') tampered.cgl = 2;
    else if (field === 'verificationLevel') tampered.verificationLevel = 'self-contained';
    else if (field === 'ruleset') tampered.ruleset.rulesHash = 'sha256:' + '0'.repeat(64);
    else if (field === 'generator') tampered.generator.version = '9.9.9';
    else tampered[field] = typeof tampered[field] === 'string' ? tampered[field] + 'x' : tampered[field];
    const checked = coverMod.verifyCertificate(tampered);
    assert.strictEqual(checked.ok, false, 'tampering ' + field + ' must fail');
  }
});

test('certificate: semantic tampering with recomputed digest is still rejected', () => {
  const { projectDir, pocketDir } = makePocketForCert('m1-cert-sem');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const cert = result.certificate;
  const snapshot = createSnapshot(pocketDir, { projectDir });

  const rules = reseal(Object.assign({}, cert, { ruleset: Object.assign({}, cert.ruleset, { rulesHash: 'sha256:' + '0'.repeat(64) }) }));
  assert.strictEqual(coverMod.verifyCertificate(rules).code, 'CERT_RULES_DRIFT');

  const frame = reseal(Object.assign({}, cert, { frameDigest: 'sha256:' + '0'.repeat(64) }));
  assert.strictEqual(coverMod.verifyCertificate(frame, { frame: result.frame }).code, 'CERT_FRAME_MISMATCH');

  const stale = reseal(Object.assign({}, cert, {
    snapshot: Object.assign({}, cert.snapshot, { graphRoot: 'sha256:' + '0'.repeat(64) }),
  }));
  assert.strictEqual(coverMod.verifyCertificate(stale, { snapshot }).code, 'CERT_STALE');

  const proof = JSON.parse(JSON.stringify(cert));
  proof.coveredBy[0].proof.siblings[0] = 'sha256:' + '0'.repeat(64);
  assert.strictEqual(coverMod.verifyCertificate(reseal(proof)).code, 'CERT_INVALID_PROOF');

  const pageHash = JSON.parse(JSON.stringify(cert));
  pageHash.coveredBy[0].framePageHash = 'sha256:' + '0'.repeat(64);
  assert.strictEqual(coverMod.verifyCertificate(reseal(pageHash), { frame: result.frame }).code, 'CERT_INVALID_PROOF');

  const anchor = JSON.parse(JSON.stringify(cert));
  anchor.coveredBy[0].anchor.file = '../escape.md';
  assert.strictEqual(coverMod.verifyCertificate(reseal(anchor)).code, 'CERT_ANCHOR_MISMATCH');

  const assumptions = reseal(Object.assign({}, cert, { assumptions: [] }));
  assert.strictEqual(coverMod.verifyCertificate(assumptions).code, 'ASSUMPTION_MISSING');

  const ratio = JSON.parse(JSON.stringify(cert));
  ratio.coverage.ratio = { num: 99, den: 99 };
  assert.ok(coverMod.verifyCertificate(reseal(ratio)).ok === false);
});

test('certificate: false complete is always rejected (zero overclaim)', () => {
  const { projectDir, pocketDir } = makePocket('m1-cert-overclaim');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · 阻塞问题 · [架构]',
    '--- WHEN: 2026-12-19 ---',
    '',
    '### User', '- 用户原话：先别动',
    '### Action', '- 修改 app.js — 基线',
    '### Uncertain', '- [blocking] 是否需要迁移旧数据？',
    '',
  ].join('\n'));
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  assert.notStrictEqual(result.certificate.verdict, 'complete');
  assert.strictEqual(result.certificate.complete, false);

  // 直接伪造 complete/verdict 并重算摘要，必须被 COVERAGE_OVERCLAIM 拒绝。
  const forged = JSON.parse(JSON.stringify(result.certificate));
  forged.verdict = 'complete';
  forged.complete = true;
  assert.strictEqual(coverMod.verifyCertificate(reseal(forged)).code, 'COVERAGE_OVERCLAIM');

  // 保留 incomplete 但把 missing 清空并重算，计数/比例也会失配。
  const cleared = JSON.parse(JSON.stringify(result.certificate));
  cleared.missing = [];
  cleared.coverage = { total: cleared.obligations.length, covered: cleared.obligations.length, missing: 0, ratio: { num: cleared.obligations.length, den: cleared.obligations.length }, verdict: 'complete' };
  cleared.verdict = 'complete';
  cleared.complete = true;
  assert.strictEqual(coverMod.verifyCertificate(reseal(cleared)).ok, false);
});

test('certificate: incomplete certificate verifies as incomplete, never as complete', () => {
  const { projectDir, pocketDir } = makePocket('m1-cert-inc');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · 未决问题 · [架构]',
    '--- WHEN: 2026-12-19 ---',
    '',
    '### User', '- 用户原话：先做',
    '### Action', '- 修改 app.js — 基线',
    '### Uncertain', '- 是否需要配置重试次数？',
    '',
  ].join('\n'));
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  assert.strictEqual(result.verdict, 'ASK');
  assert.ok(['incomplete', 'unknown'].indexOf(result.certificate.verdict) !== -1);
  assert.strictEqual(result.certificate.complete, false);
  const verified = coverMod.verifyCertificate(result.certificate, { frame: result.frame });
  assert.strictEqual(verified.ok, true);
  assert.strictEqual(verified.complete, false);
});
