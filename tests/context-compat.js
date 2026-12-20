'use strict';

/**
 * ContextPocket 4.0 M1 — 兼容与默认输出零变化测试。
 *
 * 默认 `pack` / `--capsule` / `--contract` 不经过编译器，字节保持不变；
 * `--compile --backend capsule` 与现行 buildCapsule 逐字节一致；
 * 旧口袋没有 profiles/ 目录也能编译。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const compiler = require(path.join(ROOT, 'shared', 'context-compiler'));
const capsuleMod = require(path.join(ROOT, 'shared', 'context-capsule'));
const { createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));

const BIN = path.join(ROOT, 'bin', 'context-pocket.js');

function makeCompatPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  const abs = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(abs, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖\n', 'utf8');
  writePocketFile(pocketDir, 'requirements.md', '# Requirements · T1 · next_id: R2\n\n## Open\n- [ ] R1 必须返回 504 (opened T1)\n\n## Done\n');
  writePocketFile(pocketDir, 'decisions.md', '# Decisions · T1\n\n## ADR-1 · 决策标题 · T1\n- Context: 背景\n- Options: A / B\n- Decision: 统一返回 504\n- Consequences: 锁定\n- Supersedes: none\n');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-m1-home-'));
  return { projectDir, pocketDir, home, env: Object.assign({}, process.env, { CONTEXTPOCKET_HOME: home, NO_COLOR: '1' }) };
}

function runCli(ctx, args) {
  const result = spawnSync(process.execPath, [BIN].concat(args), {
    cwd: ctx.projectDir, env: ctx.env, encoding: 'utf8', timeout: 30000,
  });
  if (result.error) throw result.error;
  return result;
}

function runJson(ctx, args) {
  const result = runCli(ctx, args);
  let json = null;
  try { json = JSON.parse(result.stdout); } catch (e) { /* handled below */ }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

test('compat: default pack, capsule and contract bytes stay unchanged after compile', () => {
  const ctx = makeCompatPocket('m1-compat');
  const task = '修复登录超时';
  const packBefore = runJson(ctx, ['pack', task, '--json']);
  const capsuleBefore = runJson(ctx, ['pack', task, '--capsule', '--json']);
  const contractBefore = runJson(ctx, ['pack', task, '--contract', '--json']);
  assert.strictEqual(packBefore.status, 0, packBefore.stderr);
  assert.strictEqual(capsuleBefore.status, 0, capsuleBefore.stderr);
  assert.strictEqual(contractBefore.status, 0, contractBefore.stderr);

  const compiled = runJson(ctx, ['pack', task, '--compile', '--json', '--save']);
  assert.strictEqual(compiled.status, 0, compiled.stderr);
  assert.strictEqual(compiled.json.ok, true);
  assert.strictEqual(compiled.json.verdict, 'GO');
  assert.ok(compiled.json.frame && compiled.json.certificate && compiled.json.layout);
  assert.ok(compiled.json.saved && fs.existsSync(compiled.json.saved));

  const packAfter = runJson(ctx, ['pack', task, '--json']);
  const capsuleAfter = runJson(ctx, ['pack', task, '--capsule', '--json']);
  const contractAfter = runJson(ctx, ['pack', task, '--contract', '--json']);
  assert.strictEqual(packAfter.stdout, packBefore.stdout, 'default pack bytes changed');
  assert.strictEqual(capsuleAfter.stdout, capsuleBefore.stdout, 'capsule bytes changed');
  assert.strictEqual(contractAfter.stdout, contractBefore.stdout, 'contract bytes changed');

  // capsule 后端与现行 buildCapsule 逐字节一致。
  const snapshot = createSnapshot(ctx.pocketDir, { projectDir: ctx.projectDir });
  const direct = capsuleMod.buildCapsule(ctx.pocketDir, task, {
    projectDir: ctx.projectDir, snapshot, maxTokens: 4096, maxBytes: 65536,
  });
  const viaCompiler = compiler.compile(ctx.pocketDir, task, {
    projectDir: ctx.projectDir, snapshot, backend: 'capsule', maxTokens: 4096, maxBytes: 65536,
  });
  assert.strictEqual(JSON.stringify(viaCompiler.capsule), JSON.stringify(direct));
});

test('compat: frame CLI list/show/verify/audit/certify works on saved derived artifacts', () => {
  const ctx = makeCompatPocket('m1-frame-cli');
  const task = '修复登录超时';
  const compiled = runJson(ctx, ['pack', task, '--compile', '--json', '--save']);
  assert.strictEqual(compiled.status, 0, compiled.stderr);
  const frameId = compiled.json.frame.frameId;
  const obId = compiled.json.frame.obligations[0].id;

  const list = runJson(ctx, ['frame', 'list', '--json']);
  assert.strictEqual(list.status, 0, list.stderr);
  assert.ok(list.json.frames.some((item) => item.frameId === frameId));

  const show = runJson(ctx, ['frame', 'show', frameId, '--json']);
  assert.strictEqual(show.status, 0, show.stderr);
  assert.strictEqual(show.json.artifact.frame.frameId, frameId);

  const verify = runJson(ctx, ['frame', 'verify', frameId, '--level', '3', '--json']);
  assert.strictEqual(verify.status, 0, verify.stderr);
  assert.strictEqual(verify.json.ok, true);

  const audit = runJson(ctx, ['frame', 'audit', frameId, obId, '--json']);
  assert.strictEqual(audit.status, 0, audit.stderr);
  assert.strictEqual(audit.json.status, 'included');

  const certify = runJson(ctx, ['frame', 'certify', frameId, '--json']);
  assert.strictEqual(certify.status, 0, certify.stderr);
  assert.strictEqual(certify.json.verification.ok, true);

  const missing = runJson(ctx, ['frame', 'verify', 'frame_missing', '--json']);
  assert.notStrictEqual(missing.status, 0);
});

test('compat: old pocket without profiles/ compiles with default profile; layout-plan-only works', () => {
  const ctx = makeCompatPocket('m1-old-pocket');
  assert.ok(!fs.existsSync(path.join(ctx.pocketDir, 'profiles')), 'fixture has no profiles dir');
  const compiled = runJson(ctx, ['pack', '修复登录超时', '--compile', '--json']);
  assert.strictEqual(compiled.status, 0, compiled.stderr);
  assert.strictEqual(compiled.json.profile.id, 'default');

  const layoutOnly = runJson(ctx, ['pack', '修复登录超时', '--compile', '--layout-plan-only', '--json']);
  assert.strictEqual(layoutOnly.status, 0, layoutOnly.stderr);
  assert.strictEqual(layoutOnly.json.action, 'layout-plan');
  assert.strictEqual(layoutOnly.json.layout.schema, 'layout-plan/v1');
});
