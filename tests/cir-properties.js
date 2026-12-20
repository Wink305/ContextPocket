'use strict';

/**
 * ContextPocket 4.0 M1 — CIR / Compiler 性质测试（P1–P10 对应项）。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const compiler = require(path.join(ROOT, 'shared', 'context-compiler'));
const coverMod = require(path.join(ROOT, 'shared', 'context-cover'));
const frameMod = require(path.join(ROOT, 'shared', 'context-frame'));
const layoutMod = require(path.join(ROOT, 'shared', 'context-layout'));
const profileMod = require(path.join(ROOT, 'shared', 'model-profile'));
const cacheMod = require(path.join(ROOT, 'shared', 'context-cache'));
const contracts = require('./contracts-40');

function makePocketForProperties(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  const abs = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(abs, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖\n', 'utf8');
  writePocketFile(pocketDir, 'requirements.md', '# Requirements · T1 · next_id: R2\n\n## Open\n- [ ] R1 必须返回 504 (opened T1)\n\n## Done\n');
  writePocketFile(pocketDir, 'decisions.md', '# Decisions · T1\n\n## ADR-1 · 决策标题 · T1\n- Context: 背景\n- Options: A / B\n- Decision: 统一返回 504\n- Consequences: 锁定\n- Supersedes: none\n');
  return { projectDir, pocketDir };
}

test('P1/P2: compile is byte-deterministic and never reads wall clock or randomness', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p1');
  const a = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const origRandom = Math.random;
  const origNow = Date.now;
  Math.random = () => { throw new Error('Math.random must not be called'); };
  Date.now = () => { throw new Error('Date.now must not be called'); };
  let b;
  try {
    b = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  } finally {
    Math.random = origRandom;
    Date.now = origNow;
  }
  assert.strictEqual(JSON.stringify(b), JSON.stringify(a));
  assert.strictEqual(a.contextDigest, b.contextDigest);
});

test('P3: budget never drops pinned hard constraints; included + omitted stay consistent', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p3');
  const base = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const pinnedTokens = base.frame.pages.filter((page) => page.kind === 'pinned').reduce((sum, page) => sum + page.tokens, 0);
  const tight = compiler.compile(pocketDir, '修复登录超时', { projectDir, maxTokens: pinnedTokens });
  assert.strictEqual(tight.frame.pages.filter((page) => page.kind === 'pinned').length,
    base.frame.pages.filter((page) => page.kind === 'pinned').length, 'pinned pages must survive tight budget');
  assert.strictEqual(tight.frame.omissions.length > 0, true);
  assert.deepStrictEqual(contracts.validateContextFrame(tight.frame), []);
  const covered = tight.frame.obligations.filter((ob) => ob.status === 'covered').length;
  assert.strictEqual(tight.frame.coverage.covered, covered);
  assert.strictEqual(tight.frame.coverage.missing, tight.certificate.missing.length);
  assert.strictEqual(tight.frame.coverage.covered + tight.frame.coverage.missing, tight.frame.obligations.length);
});

test('P4/P9: profile changes layout only; coverage and layout obligation sets stay intact', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p4');
  const a = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const profile = profileMod.loadProfile('default');
  profile.id = 'alt';
  profile.layout.stablePrefix = false;
  const b = compiler.compile(pocketDir, '修复登录超时', { projectDir, profile });
  assert.deepStrictEqual(
    a.cir.obligations.map((ob) => ({ id: ob.id, status: ob.status })),
    b.cir.obligations.map((ob) => ({ id: ob.id, status: ob.status }))
  );
  assert.strictEqual(a.certificate.coveredBy.length, b.certificate.coveredBy.length);
  assert.deepStrictEqual(a.layout.obligations, b.layout.obligations);
  assert.deepStrictEqual(a.layout.obligations.slice().sort(), a.frame.obligations.map((ob) => ob.id).sort());
  assert.deepStrictEqual(contracts.validateLayoutPlan(b.layout), []);
});

test('P5/P6: every citable CIR node is anchored and every obligation is discharged', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p5');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const cir = result.cir;
  for (const node of cir.nodes) {
    if (['question', 'note', 'hypothesis'].indexOf(node.kind) !== -1) continue;
    assert.ok(Array.isArray(node.anchors) && node.anchors.length > 0, 'unanchored node ' + node.id);
  }
  assert.strictEqual(cir.discharges.length, cir.obligations.length, 'every obligation needs a discharge');
  const byOb = new Map(cir.obligations.map((ob) => [ob.id, ob]));
  for (const d of cir.discharges) {
    assert.ok(byOb.has(d.obligation), 'discharge references unknown obligation');
    if (d.proof === 'direct' || d.proof === 'weak') assert.ok(d.by.length > 0);
    else assert.strictEqual(d.by.length, 0);
  }
  assert.deepStrictEqual(contracts.validateCir(cir), []);
});

test('P7: CIR edges never dangle and node ids are unique', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p7');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const ids = new Set();
  for (const node of result.cir.nodes) {
    assert.ok(!ids.has(node.id), 'duplicate node id ' + node.id);
    ids.add(node.id);
  }
  for (const edge of result.cir.edges) {
    if (edge.type === 'discharges') {
      assert.ok(edge.from.indexOf('ob_') === 0);
      assert.ok(ids.has(edge.to), 'dangling edge target ' + edge.to);
    } else {
      assert.ok(ids.has(edge.from) && ids.has(edge.to), 'dangling node edge');
    }
  }
  assert.deepStrictEqual(contracts.validateCir(result.cir), []);
});

test('P8: CIR cache cold == hot, tampered cache is discarded, deleting cache loses nothing', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p8');
  cacheMod.clearCirCache(pocketDir);
  const cold = compiler.compile(pocketDir, '修复登录超时', { projectDir, cache: true });
  const key = cacheMod.cirCacheKey({
    snapshotId: cold.cir.snapshot.snapshotId,
    intentDigest: cold.intent.intentDigest,
    profileDigest: cold.profile.profileDigest,
    backend: cold.backend,
  });
  const file = cacheMod.cacheFile(pocketDir, key);
  assert.ok(fs.existsSync(file), 'cache file should be written');
  const hot = compiler.compile(pocketDir, '修复登录超时', { projectDir, cache: true });
  assert.strictEqual(JSON.stringify(hot), JSON.stringify(cold), 'hot cache must reproduce cold bytes');

  // 篡改缓存：读取时摘要不符即丢弃并重算，不污染结果。
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  entry.output.cir.nodes[0].text = 'TAMPERED';
  fs.writeFileSync(file, JSON.stringify(entry, null, 2) + '\n', 'utf8');
  const repaired = compiler.compile(pocketDir, '修复登录超时', { projectDir, cache: true });
  assert.strictEqual(JSON.stringify(repaired), JSON.stringify(cold), 'tampered cache must be rebuilt');

  // 删除缓存后重算结果不变（派生缓存可删）。
  cacheMod.clearCirCache(pocketDir);
  const noCache = compiler.compile(pocketDir, '修复登录超时', { projectDir, cache: true });
  assert.strictEqual(JSON.stringify(noCache), JSON.stringify(cold));
  assert.ok(!fs.existsSync(cacheMod.cacheDir(pocketDir)) || fs.readdirSync(cacheMod.cacheDir(pocketDir)).length > 0);
});

test('P10: frame verify levels and audit are read-only and stable', () => {
  const { projectDir, pocketDir } = makePocketForProperties('m1-p10');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const snapshot = require(path.join(ROOT, 'shared', 'memory-snapshot')).createSnapshot(pocketDir, { projectDir });
  assert.strictEqual(frameMod.verifyFrame(result.frame, { level: 1 }).ok, true);
  assert.strictEqual(frameMod.verifyFrame(result.frame, { level: 2, snapshot }).ok, true);
  assert.strictEqual(frameMod.verifyFrame(result.frame, { level: 3, snapshot, certificate: result.certificate }).ok, true);
  assert.strictEqual(frameMod.verifyFrame(result.frame, { level: 3 }).code, 'CERTIFICATE_REQUIRED');
  const tampered = JSON.parse(JSON.stringify(result.frame));
  tampered.pages[0].contentHash = 'sha256:' + '0'.repeat(64);
  assert.strictEqual(frameMod.verifyFrame(tampered, { level: 1 }).code, 'DIGEST_MISMATCH');
  for (const ob of result.frame.obligations) {
    const audit = frameMod.auditFrame(result.frame, ob.id);
    assert.ok(['included', 'omitted-budget', 'omitted-policy', 'not-selected'].indexOf(audit.status) !== -1);
  }
  assert.strictEqual(coverMod.verifyCertificate(result.certificate, { frame: result.frame, snapshot }).ok, true);
});
