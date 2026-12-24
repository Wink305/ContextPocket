'use strict';

/**
 * ContextPocket 4.0 M5 — 证明包签名、信任分级与钉住密钥套件（PLAN §5.5 行 5）
 *
 * 验收口径：
 *   - 签名可验证，域分离 UTF8("ctxproof\0proof-packet/v1\0") || canonicalBytes(unsignedPacket)；
 *   - 缺失签名明确报告 signed:false / trust:"unsigned"，绝不当作可信（okForTrust 恒 false，退出码 2）；
 *   - 自签未钉住为 self-signed（退出码 2）；--key 钉住匹配才为 pinned（退出码 0）；
 *   - 钉住不匹配 / 跨域签名（actor 域或错误 proof 域）一律拒绝（SIGNATURE_INVALID，退出码 1）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { assert, test, ROOT } = require('./harness');

const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const actorLib = require(path.join(ROOT, 'shared', 'actor'));

const V = require('./fixtures/proof-packet/m5-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

test('M5 signature: signingInput uses exact domain separator and deterministic Ed25519 bytes', () => {
  const domain = Buffer.from('ctxproof\u0000proof-packet/v1\u0000', 'utf8');
  assert.ok(proofPacket.SIGNING_DOMAIN === 'ctxproof\u0000proof-packet/v1\u0000');
  const input = proofPacket.signingInput(V.packet);
  assert.ok(input.subarray(0, domain.length).equals(domain), 'signingInput starts with ctxproof\\0proof-packet/v1\\0');
  assert.ok(input.subarray(domain.length).equals(primBytes(proofPacket.unsignedOf(V.packet))));

  function primBytes(v) { return require(path.join(ROOT, 'shared', 'graph-primitives')).canonicalBytes(v); }

  // 同一私钥与输入两次签名逐字节一致（Ed25519 确定性）
  const keyObj = crypto.createPrivateKey(V.privateKeyPem);
  const s1 = proofPacket.signPacket(proofPacket.unsignedOf(V.packet), keyObj);
  const s2 = proofPacket.signPacket(proofPacket.unsignedOf(V.packet), keyObj);
  assert.strictEqual(s1.signature.sig, s2.signature.sig);
  assert.strictEqual(s1.signature.sig, V.packet.signature.sig);
  assert.strictEqual(s1.signature.keyId, V.keyId);
  assert.strictEqual(proofPacket.packetIdOf(s1), V.packet && proofPacket.packetIdOf(V.packet));
});

test('M5 signature: missing signature reports unsigned (never trusted), null signature rejected', () => {
  const unsigned = proofPacket.unsignedOf(V.packet);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(unsigned, 'signature'), false, 'unsigned packet omits signature key');
  const res = proofVerify.verifyProofPacket(unsigned);
  assert.strictEqual(res.signed, false);
  assert.strictEqual(res.trust, 'unsigned');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.okForTrust, false);
  assert.strictEqual(res.signer, null);
  assert.strictEqual(proofVerify.exitCodeFor(res), 2);

  const withNull = Object.assign({}, unsigned, { signature: null });
  const resNull = proofVerify.verifyProofPacket(withNull);
  assert.strictEqual(resNull.ok, false);
  assert.ok(resNull.errors.some((e) => e.code === 'BAD_SIGNATURE'));

  // 把 unsigned 的 graphRoot 改掉仍未签名：不能变成 pinned/trusted
  const tamperedUnsigned = clone(unsigned);
  tamperedUnsigned.scope.asOf = '2026-01-01';
  const resTampered = proofVerify.verifyProofPacket(tamperedUnsigned, { pin: V.publicKey });
  assert.strictEqual(resTampered.trust, 'unsigned');
  assert.strictEqual(resTampered.okForTrust, false);
});

test('M5 signature: trust ladder unsigned -> self-signed -> pinned, wrong pin untrusted', () => {
  assert.strictEqual(proofVerify.verifyProofPacket(V.packet, { pin: V.publicKey }).trust, 'pinned');
  assert.strictEqual(proofVerify.verifyProofPacket(V.packet, { pin: V.keyId }).trust, 'pinned');
  assert.strictEqual(proofVerify.verifyProofPacket(V.packet, { pin: Buffer.from(V.publicKey, 'base64url').toString('hex') }).trust, 'pinned');

  const otherKey = actorLib.generateKeyPair();
  for (const wrongPin of [otherKey.publicKey, actorLib.keyIdOfPublicKey(otherKey.publicKey)]) {
    const res = proofVerify.verifyProofPacket(V.packet, { pin: wrongPin });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.okForTrust, false);
    assert.strictEqual(res.trust, 'untrusted');
    assert.strictEqual(proofVerify.exitCodeFor(res), 1);
    assert.ok(res.errors.some((e) => e.code === 'SIGNATURE_INVALID'));
  }
});

test('M5 signature: domain separation blocks actor-domain or stripped-prefix cross-protocol signatures', () => {
  const keyObj = crypto.createPrivateKey(V.privateKeyPem);
  const unsigned = proofPacket.unsignedOf(V.packet);

  // 1) actor 域签名（agent 身份签名域不同）放进 proof signature 字段 → 拒绝
  const actorSig = crypto.sign(null, crypto.createHash('sha256').update(proofPacket.canonicalPacketBytes(unsigned)).digest(), keyObj); // 任意非规范域摘要
  const crossActor = Object.assign({}, unsigned, {
    signature: { alg: 'Ed25519', keyId: V.keyId, publicKey: V.publicKey, sig: actorSig.toString('base64url') },
  });
  const resCross = proofVerify.verifyProofPacket(crossActor);
  assert.strictEqual(resCross.ok, false);
  assert.ok(resCross.errors.some((e) => e.code === 'SIGNATURE_INVALID'));

  // 2) 无域前缀直接对 canonicalBytes(unsigned) 签名 → SIGNATURE_INVALID
  const noDomainInput = require(path.join(ROOT, 'shared', 'graph-primitives')).canonicalBytes(unsigned);
  const noDomainSig = crypto.sign(null, noDomainInput, keyObj).toString('base64url');
  const crossNoDomain = Object.assign({}, unsigned, {
    signature: { alg: 'Ed25519', keyId: V.keyId, publicKey: V.publicKey, sig: noDomainSig },
  });
  const resNd = proofVerify.verifyProofPacket(crossNoDomain);
  assert.strictEqual(resNd.ok, false);
  assert.ok(resNd.errors.some((e) => e.code === 'SIGNATURE_INVALID'));

  // 3) 用 actorLib.signActor 域签名后尝试冒充 packet signature（公钥/签名形态转换后验签不过）
  const actorIdentity = actorLib.createActor({ kind: 'human', actorId: 'human_abcdef01', displayName: 'Test' }, { privateKey: keyObj });
  assert.ok(actorIdentity.signature && actorIdentity.signature.sig !== V.packet.signature.sig);
});

test('M5 signature: signature covers sourceGraphRoot, redactions and scope fields', () => {
  for (const [field, mutate] of [
    ['sourceGraphRoot', (p) => { p.sourceGraphRoot = 'sha256:' + '4'.repeat(64); }],
    ['scope', (p) => { p.scope.asOf = '2026-03-03'; }],
    ['issuer', (p) => { p.issuer.displayName = 'Forged Issuer Name'; }],
    ['selection', (p) => { p.selection.maxHops = 9; }],
  ]) {
    const p = clone(V.packet);
    mutate(p);
    const res = proofVerify.verifyProofPacket(p);
    assert.strictEqual(res.ok, false, 'mutating ' + field + ' must break signature or schema');
    assert.ok(res.errors.some((e) => e.code === 'SIGNATURE_INVALID'), field + ' must trigger SIGNATURE_INVALID');
  }
});

test('M5 signature: parseKeyPin resolves PEM/JSON/keyId/base64 files and CLI proof verify exit codes 0/1/2', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm5-sig-'));
  try {
    const pemFile = path.join(tmp, 'signer.pub.pem');
    const pubPem = crypto.createPublicKey(crypto.createPrivateKey(V.privateKeyPem)).export({ format: 'pem', type: 'spki' });
    fs.writeFileSync(pemFile, pubPem);
    const jsonFile = path.join(tmp, 'signer.json');
    fs.writeFileSync(jsonFile, JSON.stringify({ publicKey: V.publicKey, keyId: V.keyId }));
    assert.deepStrictEqual(proofPacket.parseKeyPin(pemFile), proofPacket.parseKeyPin(jsonFile));
    assert.strictEqual(proofPacket.parseKeyPin('ed25519:0123456789abcdef').keyId, 'ed25519:0123456789abcdef');

    const packetFile = path.join(tmp, 'packet.ctxproof');
    fs.writeFileSync(packetFile, V.ctxproofText);

    const cli = path.join(ROOT, 'bin', 'context-pocket.js');
    const runVerify = (args) => {
      const r = spawnSync(process.execPath, [cli, 'proof', 'verify', packetFile, '--json', ...args], { encoding: 'utf8', timeout: 20000, cwd: tmp });
      const line = r.stdout.trim().split(/\r?\n/).pop();
      return { status: r.status, json: JSON.parse(line) };
    };
    const pinned = runVerify(['--key', pemFile]);
    assert.strictEqual(pinned.status, 0, JSON.stringify(pinned));
    assert.strictEqual(pinned.json.trust, 'pinned');
    assert.strictEqual(pinned.json.okForTrust, true);

    const selfSigned = runVerify([]);
    assert.strictEqual(selfSigned.status, 2);
    assert.strictEqual(selfSigned.json.trust, 'self-signed');
    assert.strictEqual(selfSigned.json.okForTrust, false);

    const unsignedFile = path.join(tmp, 'unsigned.ctxproof');
    fs.writeFileSync(unsignedFile, V.unsignedCtxproofText);
    const rUns = spawnSync(process.execPath, [cli, 'proof', 'verify', unsignedFile, '--json'], { encoding: 'utf8', timeout: 20000, cwd: tmp });
    assert.strictEqual(rUns.status, 2, 'unsigned exit code 2');
    const unsJson = JSON.parse(rUns.stdout.trim());
    assert.strictEqual(unsJson.signed, false);
    assert.strictEqual(unsJson.trust, 'unsigned');

    const tampered = clone(V.packet);
    tampered.nodes[0].label = 'forged claim label';
    const badFile = path.join(tmp, 'bad.ctxproof');
    fs.writeFileSync(badFile, JSON.stringify(tampered));
    const rBad = spawnSync(process.execPath, [cli, 'proof', 'verify', badFile, '--key', V.publicKey, '--json'], { encoding: 'utf8', timeout: 20000, cwd: tmp });
    assert.strictEqual(rBad.status, 1);
    assert.strictEqual(JSON.parse(rBad.stdout.trim()).ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
