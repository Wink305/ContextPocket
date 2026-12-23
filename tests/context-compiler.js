'use strict';

/**
 * ContextPocket 4.0 M1 — Context Compiler（P1–P9）与覆盖证书/布局集成测试。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const compiler = require(path.join(ROOT, 'shared', 'context-compiler'));
const frameMod = require(path.join(ROOT, 'shared', 'context-frame'));
const coverMod = require(path.join(ROOT, 'shared', 'context-cover'));
const layoutMod = require(path.join(ROOT, 'shared', 'context-layout'));
const profileMod = require(path.join(ROOT, 'shared', 'model-profile'));
const capsuleMod = require(path.join(ROOT, 'shared', 'context-capsule'));
const { createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const { createTask, deriveTaskState } = require(path.join(ROOT, 'shared', 'task-state'));
const contracts = require('./contracts-40');

function addRedLine(pocketDir, gist, body) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(file, base + '\n\n## 🔒 T1 · ' + gist + '\n> ' + body + '\n', 'utf8');
}

function addRequirement(pocketDir, id, text, tags) {
  writePocketFile(pocketDir, 'requirements.md', [
    '# Requirements · T1 · next_id: R' + (id + 1),
    '',
    '## Open',
    '- [ ] R' + id + ' ' + text + ' [' + (tags || '') + '] (opened T1)',
    '',
    '## Done',
    '',
  ].join('\n'));
}

function addDecision(pocketDir, id, decision) {
  writePocketFile(pocketDir, 'decisions.md', [
    '# Decisions · T1',
    '',
    '## ADR-' + id + ' · 决策标题 · T1',
    '- Context: 背景',
    '- Options: A / B',
    '- Decision: ' + decision,
    '- Consequences: 锁定',
    '- Supersedes: none',
    '',
  ].join('\n'));
}

function makeCompilerPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  addRedLine(pocketDir, '零依赖', '不得引入运行时依赖');
  addRequirement(pocketDir, 1, '必须返回 504', '');
  addDecision(pocketDir, 1, '统一返回 504');
  return { projectDir, pocketDir };
}

function assertAllContracts(result) {
  assert.deepStrictEqual(contracts.validateCir(result.cir), [], 'CIR must satisfy cir/v1');
  assert.deepStrictEqual(contracts.validateContextFrame(result.frame), [], 'frame must satisfy context-frame/v1');
  assert.deepStrictEqual(contracts.validateCoverageCertificate(result.certificate), [], 'certificate must satisfy coverage-certificate/v1');
  if (result.layout && !result.layout.refused) {
    assert.deepStrictEqual(contracts.validateLayoutPlan(result.layout), [], 'layout must satisfy layout-plan/v1');
  }
}

test('compiler: GO with covered P0/P1 and contract-valid CIR/frame/certificate/layout', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-go');
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  assert.strictEqual(result.verdict, 'GO', 'all obligations covered should be GO: ' + JSON.stringify(result.diagnostics));
  assert.strictEqual(result.code, 'OK');
  assert.strictEqual(result.certificate.complete, true);
  assert.strictEqual(result.certificate.verdict, 'complete');
  assertAllContracts(result);

  const verifiedFrame = frameMod.verifyFrame(result.frame, { level: 3, snapshot: createSnapshot(pocketDir, { projectDir }), certificate: result.certificate });
  assert.strictEqual(verifiedFrame.ok, true, JSON.stringify(verifiedFrame));
  const verifiedCert = coverMod.verifyCertificate(result.certificate, { frame: result.frame });
  assert.strictEqual(verifiedCert.ok, true, JSON.stringify(verifiedCert));

  // 确定性：同输入同字节。
  const again = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  assert.strictEqual(JSON.stringify(again), JSON.stringify(result), 'compile must be deterministic');
});

test('compiler: caller-supplied task identity binds the frame without changing defaults', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-task-id-binding');
  const generated = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const bound = compiler.compile(pocketDir, '修复登录超时', {
    projectDir,
    taskId: 'task_0123456789ab',
  });
  assert.notStrictEqual(generated.taskId, 'task_0123456789ab');
  assert.strictEqual(bound.taskId, 'task_0123456789ab');
  assert.strictEqual(bound.frame.taskId, 'task_0123456789ab');
  assert.throws(() => compiler.compile(pocketDir, '修复登录超时', {
    projectDir,
    taskId: 'not-a-task',
  }), { code: 'BAD_TASK_ID' });
});

test('compiler: task-state pinned obligations remain pinned and force STOP when over budget', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m2-compiler-pinned');
  const opened = createTask(pocketDir, { goal: '修复登录超时' });
  const state = deriveTaskState(pocketDir, opened.taskId, { projectDir });
  const expectedPinned = state.obligations.filter((item) => item.pinned).map((item) => item.id);
  assert.ok(expectedPinned.length > 0, 'fixture should derive at least one pinned obligation');

  const result = compiler.compile(pocketDir, state.goal.text, {
    projectDir,
    taskId: opened.taskId,
    taskState: state,
    maxTokens: 1,
  });
  const framePinned = result.frame.obligations.filter((item) => item.priority === 'P0').map((item) => item.id);
  assert.deepStrictEqual(framePinned, expectedPinned);
  assert.strictEqual(result.verdict, 'STOP');
  assert.strictEqual(result.code, 'HARD_CONSTRAINT_OVER_BUDGET');
  for (const id of expectedPinned) {
    const page = result.frame.pages.find((item) => item.obligationIds.includes(id));
    assert.ok(page && page.kind === 'pinned' && page.truncated === false, id + ' must not be clipped');
  }
});

test('compiler: STOP on missing P0 still emits verifiable frame and certificate', () => {
  const { projectDir, pocketDir } = makePocket('m1-stop');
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
  assert.strictEqual(result.verdict, 'STOP');
  assert.strictEqual(result.code, 'MISSING_HARD_CONSTRAINT');
  assert.ok(result.certificate.missing.some((row) => row.reason === 'unknown' || row.reason === 'no-evidence'));
  assert.ok(result.frame.pages.some((page) => page.kind === 'pinned' && page.obligationIds.length > 0));
  assertAllContracts(result);
  assert.strictEqual(frameMod.verifyFrame(result.frame, { level: 3, certificate: result.certificate }).ok, true);
});

test('compiler: profile changes P7-P9 only; covered must set is profile-independent (F1)', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-f1');
  const profileA = profileMod.loadProfile('default');
  const profileB = JSON.parse(JSON.stringify(profileA));
  profileB.id = 'alt-cache';
  profileB.cache.mode = 'none';
  profileB.layout.maxRepeat = 1;
  const a = compiler.compile(pocketDir, '修复登录超时', { projectDir, profile: profileA });
  const b = compiler.compile(pocketDir, '修复登录超时', { projectDir, profile: profileB });
  assert.deepStrictEqual(
    a.cir.obligations.map((ob) => ({ id: ob.id, status: ob.status })),
    b.cir.obligations.map((ob) => ({ id: ob.id, status: ob.status })),
    'covered set must not depend on profile'
  );
  assert.notStrictEqual(a.layout.metrics.estCacheHitTokens, b.layout.metrics.estCacheHitTokens);
  assert.strictEqual(a.frame.obligations.length, b.frame.obligations.length);
  assertAllContracts(a);
  assertAllContracts(b);
});

test('compiler: ASK on P1 omitted by budget with resolvableBy', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-budget');
  const base = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const pinnedTokens = base.frame.pages.filter((page) => page.kind === 'pinned').reduce((sum, page) => sum + page.tokens, 0);
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir, maxTokens: pinnedTokens + 1 });
  assert.strictEqual(result.verdict, 'ASK');
  assert.strictEqual(result.code, 'BUDGET_INSUFFICIENT_FOR_REQUIRED_EVIDENCE');
  const row = result.certificate.missing.find((item) => item.reason === 'omitted-budget');
  assert.ok(row, 'must report omitted-budget');
  assert.ok(Array.isArray(row.resolvableBy) && row.resolvableBy.length > 0);
  assert.ok(result.frame.omissions.some((item) => item.reason === 'budget'));
  assertAllContracts(result);
});

test('compiler: accept-gap turns P1 gap into debt but never downgrades P0', () => {
  const { projectDir, pocketDir } = makePocket('m1-gap');
  addRedLine(pocketDir, '零依赖', '不得引入运行时依赖');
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
  const base = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  assert.strictEqual(base.verdict, 'ASK');
  const p1 = base.frame.obligations.find((ob) => ob.kind === 'open-question' && ob.priority === 'P1');
  assert.ok(p1, 'expected a P1 open-question');
  const accepted = compiler.compile(pocketDir, '修复登录超时', {
    projectDir,
    acceptGaps: [{ obligationId: p1.id, actor: 'human_1', reason: 'known gap' }],
  });
  const ob = accepted.frame.obligations.find((item) => item.id === p1.id);
  assert.strictEqual(ob.status, 'debt');
  assert.ok(accepted.frame.acceptGaps.some((gap) => gap.obligationId === p1.id));
  assertAllContracts(accepted);
});

test('compiler: capsule backend is byte-identical to buildCapsule', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-capsule');
  const snapshot = createSnapshot(pocketDir, { projectDir });
  const direct = capsuleMod.buildCapsule(pocketDir, '修复登录超时', { projectDir, snapshot, maxTokens: 4096, maxBytes: 65536 });
  const compiled = compiler.compile(pocketDir, '修复登录超时', {
    projectDir, snapshot, backend: 'capsule', maxTokens: 4096, maxBytes: 65536,
  });
  assert.strictEqual(JSON.stringify(compiled.capsule), JSON.stringify(direct), 'capsule backend must not change bytes');
});

test('compiler: audit explains included, omitted-budget and unknown obligations', () => {
  const { projectDir, pocketDir } = makeCompilerPocket('m1-audit');
  const base = compiler.compile(pocketDir, '修复登录超时', { projectDir });
  const pinnedTokens = base.frame.pages.filter((page) => page.kind === 'pinned').reduce((sum, page) => sum + page.tokens, 0);
  const result = compiler.compile(pocketDir, '修复登录超时', { projectDir, maxTokens: pinnedTokens + 1 });
  const ob = result.frame.obligations[0];
  const audit = frameMod.auditFrame(result.frame, ob.id);
  assert.ok(['included', 'omitted-budget'].indexOf(audit.status) !== -1);
  const unknown = frameMod.auditFrame(result.frame, 'ob_0000000000000000');
  assert.strictEqual(unknown.status, 'unknown');
});
