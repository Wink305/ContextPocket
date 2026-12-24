'use strict';

/**
 * ContextPocket 4.0 M5 — 单文件离线验证器 tools/verify-proof.js 套件（PLAN §5.5 4.0 新增）
 *
 * 验收口径：
 *   - 把 tools/verify-proof.js 单独拷进没有 ContextPocket/package.json/node_modules 的干净目录，
 *     只用 Node 内置模块即可运行：钉住密钥退出 0、自签/未签名退出 2、篡改/IO 错误退出 1；
 *   - 公开测试向量逐字节一致（--json 输出与 m5-vectors.json 的 expectedPinnedJson 完全相同）；
 *   - 单文件版与 shared/proof-verify.js 同源：build --check 同步、总行数 ≤ 400、
 *     仅 require fs/crypto、无相对 require、导出 verifyProofPacket/exitCodeFor；
 *   - 无签名（unsigned）明确报告 signed:false / trust:"unsigned" / okForTrust:false，不当作可信。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');

const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const buildScript = require(path.join(ROOT, 'scripts', 'build-verify-proof.js'));
const V = require('./fixtures/proof-packet/m5-vectors.json');

const SINGLE = path.join(ROOT, 'tools', 'verify-proof.js');
const clone = (v) => JSON.parse(JSON.stringify(v));

function runSingle(cwd, args, options = {}) {
  const res = spawnSync(process.execPath, [path.join(cwd, 'verify-proof.js'), ...args], {
    cwd, encoding: 'utf8', timeout: 20000, env: options.env || process.env,
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

test('M5 verify-proof: standalone single file runs in a clean directory, vector bytes identical, exit codes 0/1/2', () => {
  const dir = tmpProject('m5-verify-clean-');
  fs.copyFileSync(SINGLE, path.join(dir, 'verify-proof.js'));
  fs.writeFileSync(path.join(dir, 'signed.ctxproof'), V.ctxproofText, 'utf8');
  fs.writeFileSync(path.join(dir, 'unsigned.ctxproof.md'), proofPacket.renderProofMarkdown(V.unsignedPacket), 'utf8');
  fs.writeFileSync(path.join(dir, 'pub.b64'), V.publicKey + '\n', 'utf8');
  const tampered = clone(V.packet);
  tampered.nodes[0].label = 'forged claim label';
  fs.writeFileSync(path.join(dir, 'tampered.ctxproof'), JSON.stringify(tampered), 'utf8');
  const tamperedUnsigned = clone(V.unsignedPacket);
  tamperedUnsigned.nodes[0].label = 'forged claim label';
  fs.writeFileSync(path.join(dir, 'tampered-unsigned.ctxproof'), JSON.stringify(tamperedUnsigned), 'utf8');
  // 干净目录：没有 ContextPocket 口袋、没有 package.json、没有 node_modules。
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), [
    'pub.b64', 'signed.ctxproof', 'tampered-unsigned.ctxproof', 'tampered.ctxproof', 'unsigned.ctxproof.md', 'verify-proof.js',
  ]);
  assert.strictEqual(fs.existsSync(path.join(dir, 'package.json')), false);
  assert.strictEqual(fs.existsSync(path.join(dir, 'node_modules')), false);

  // 1) 钉住公钥（--key 直接传 base64url）：退出 0，输出与公开向量逐字节一致。
  const pinned = runSingle(dir, ['signed.ctxproof', '--key', V.publicKey, '--json']);
  assert.strictEqual(pinned.status, 0, pinned.stdout + pinned.stderr);
  assert.strictEqual(pinned.stdout.trim(), V.expectedPinnedJson, 'pinned --json output must be byte-identical to fixture');
  assert.deepStrictEqual(JSON.parse(pinned.stdout), V.expectedPinnedResult);
  assert.deepStrictEqual(JSON.parse(pinned.stdout), proofVerify.verifyProofPacket(V.packet, { pin: V.publicKey }));
  const pinnedResult = JSON.parse(pinned.stdout);
  assert.strictEqual(pinnedResult.ok, true);
  assert.strictEqual(pinnedResult.signed, true);
  assert.strictEqual(pinnedResult.trust, 'pinned');
  assert.strictEqual(pinnedResult.okForTrust, true);
  assert.strictEqual(pinnedResult.signer, V.keyId);
  assert.deepStrictEqual(pinnedResult.errors, []);
  for (const check of ['format', 'graph', 'inclusion', 'exclusion', 'payload', 'signature']) {
    assert.ok(pinnedResult.checks.includes(check), 'checks includes ' + check);
  }

  // 2) 钉住密钥文件与 keyId 形态同样 pinned 退出 0。
  for (const pinArg of ['pub.b64', V.keyId]) {
    const res = runSingle(dir, ['signed.ctxproof', '--key', pinArg, '--json']);
    assert.strictEqual(res.status, 0, pinArg + ': ' + res.stdout + res.stderr);
    assert.strictEqual(res.stdout.trim(), V.expectedPinnedJson, 'pin form ' + pinArg + ' must match vector bytes');
  }

  // 3) 自签未钉住：退出 2（有效但不可信），trust=self-signed。
  const selfSigned = runSingle(dir, ['signed.ctxproof', '--json']);
  assert.strictEqual(selfSigned.status, 2, selfSigned.stdout + selfSigned.stderr);
  const ssResult = JSON.parse(selfSigned.stdout);
  assert.deepStrictEqual(ssResult, proofVerify.verifyProofPacket(V.packet));
  assert.strictEqual(ssResult.ok, true);
  assert.strictEqual(ssResult.signed, true);
  assert.strictEqual(ssResult.trust, 'self-signed');
  assert.strictEqual(ssResult.okForTrust, false);
  assert.strictEqual(ssResult.signer, V.keyId);

  // 4) 未签名 .ctxproof.md（json fence）：退出 2，明确 signed:false / trust=unsigned，永不当作可信。
  const unsigned = runSingle(dir, ['unsigned.ctxproof.md', '--json']);
  assert.strictEqual(unsigned.status, 2, unsigned.stdout + unsigned.stderr);
  assert.strictEqual(unsigned.stdout.trim(), V.expectedUnsignedJson, 'unsigned output must match fixture bytes');
  const usResult = JSON.parse(unsigned.stdout);
  assert.strictEqual(usResult.ok, true);
  assert.strictEqual(usResult.signed, false);
  assert.strictEqual(usResult.trust, 'unsigned');
  assert.strictEqual(usResult.okForTrust, false);
  assert.strictEqual(usResult.signer, null);
  assert.strictEqual(proofVerify.exitCodeFor(usResult), 2);

  // 5) 篡改已签名包：退出 1（ok:false，trust:untrusted）。
  const bad = runSingle(dir, ['tampered.ctxproof', '--key', V.publicKey, '--json']);
  assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
  const badResult = JSON.parse(bad.stdout);
  assert.strictEqual(badResult.ok, false);
  assert.strictEqual(badResult.trust, 'untrusted');
  assert.strictEqual(badResult.okForTrust, false);
  assert.ok(badResult.errors.length > 0);
  assert.ok(badResult.errors.some((e) => e.code === 'SIGNATURE_INVALID' || e.code === 'PROOF_INVALID'));

  // 6) 篡改未签名包：退出 1，但 trust 仍如实为 unsigned（不能变成可信）。
  const badUnsigned = runSingle(dir, ['tampered-unsigned.ctxproof', '--json']);
  assert.strictEqual(badUnsigned.status, 1, badUnsigned.stdout + badUnsigned.stderr);
  const buResult = JSON.parse(badUnsigned.stdout);
  assert.strictEqual(buResult.ok, false);
  assert.strictEqual(buResult.signed, false);
  assert.strictEqual(buResult.trust, 'unsigned');
  assert.strictEqual(buResult.okForTrust, false);

  // 7) 人读输出 / 帮助 / 无参数 / 未知选项 / 缺失文件。
  const human = runSingle(dir, ['signed.ctxproof', '--key', V.publicKey]);
  assert.strictEqual(human.status, 0);
  assert.ok(human.stdout.includes('OK trust=pinned okForTrust=true signer=' + V.keyId));
  const help = runSingle(dir, ['--help']);
  assert.strictEqual(help.status, 0);
  assert.ok(help.stdout.includes('Usage: node verify-proof.js <packet.ctxproof>'));
  assert.ok(help.stdout.includes('Exit codes: 0 valid+pinned, 1 invalid, 2 valid but unsigned or unpinned'));
  const noArgs = runSingle(dir, []);
  assert.strictEqual(noArgs.status, 1);
  const unknown = runSingle(dir, ['signed.ctxproof', '--bogus']);
  assert.strictEqual(unknown.status, 1);
  assert.ok(unknown.stderr.includes('unknown option --bogus'));
  const missing = runSingle(dir, ['does-not-exist.ctxproof', '--json']);
  assert.strictEqual(missing.status, 1);
  const missingResult = JSON.parse(missing.stdout);
  assert.strictEqual(missingResult.ok, false);
  assert.strictEqual(missingResult.errors[0].code, 'IO_ERROR');
});

test('M5 verify-proof: single file stays synced with shared verifier, <= 400 lines, builtin deps only', () => {
  const content = fs.readFileSync(SINGLE, 'utf8');
  assert.strictEqual(content.indexOf('\r'), -1, 'tools/verify-proof.js must be LF-only');
  assert.ok(content.startsWith('#!/usr/bin/env node\n'), 'shebang required');
  const lineCount = content.split('\n').length - 1;
  assert.ok(lineCount <= 400, 'single-file verifier must stay <= 400 lines, got ' + lineCount);
  assert.strictEqual(buildScript.MAX_LINES, 400);
  assert.strictEqual(content, buildScript.buildSingleFile(), 'tools/verify-proof.js must equal buildSingleFile() output');

  const requires = Array.from(content.matchAll(/require\((['"])([^'"]+)\1\)/g)).map((m) => m[2]);
  assert.deepStrictEqual(Array.from(new Set(requires)).sort(), ['crypto', 'fs'], 'only Node builtin crypto/fs may be required');
  assert.ok(!/require\(['"]\.{1,2}\//.test(content), 'no relative require allowed in single-file verifier');
  assert.ok(content.indexOf('contracts-40') === -1, 'production verifier must not reference test contracts');
  assert.ok(content.indexOf('node_modules') === -1);
  assert.ok(content.indexOf('verifyProofPacket') !== -1 && content.indexOf('exitCodeFor') !== -1);
  assert.ok(content.indexOf('ctxproof\\u0000proof-packet/v1\\u0000') !== -1 || content.indexOf('ctxproof\u0000proof-packet/v1\u0000') !== -1, 'signing domain present');

  const check = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-verify-proof.js'), '--check'], { encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(check.status, 0, check.stdout + check.stderr);
  assert.ok(check.stdout.includes('verify-proof sync ok (' + lineCount + ' lines)'), check.stdout);

  // 单文件导出的 verifyProofPacket 与库内实现同源同结果。
  const single = require(SINGLE);
  assert.strictEqual(typeof single.verifyProofPacket, 'function');
  assert.strictEqual(typeof single.exitCodeFor, 'function');
  assert.deepStrictEqual(single.verifyProofPacket(V.packet, { pin: V.publicKey }), proofVerify.verifyProofPacket(V.packet, { pin: V.publicKey }));
  assert.deepStrictEqual(single.verifyProofPacket(V.packet), proofVerify.verifyProofPacket(V.packet));
  assert.strictEqual(single.exitCodeFor(single.verifyProofPacket(V.packet, { pin: V.publicKey })), 0);
  assert.strictEqual(single.exitCodeFor(single.verifyProofPacket(V.packet)), 2);
  assert.strictEqual(single.exitCodeFor(single.verifyProofPacket(proofPacket.unsignedOf(V.packet))), 2);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('tools/verify-proof.js'), 'tools/verify-proof.js must ship in npm package files');
});
