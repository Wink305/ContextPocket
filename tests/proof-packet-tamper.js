'use strict';

/**
 * ContextPocket 4.0 M5 — proof-packet/v1 逐字段篡改与离线验证套件（PLAN §5.5 行 1）
 *
 * 覆盖：
 *   - 公开 vectors.json 全部 51 条篡改向量（expect 错误码必须出现）；
 *   - contracts 黄金样本 proof-packet 2 valid + 10 invalid，与参考校验器交叉核对；
 *   - 每个顶层字段、issuer/scope/selection 子字段、14 个节点字段、13 个边字段逐个篡改；
 *   - 部分篡改在“攻击者用同一私钥重新签名”后仍必须因结构/图自洽校验失败；
 *   - graphRoot + leafCount 同时篡改、同时重算根但不改 proof 的对抗样本；
 *   - 签名域分离（错误 domain 前缀签名一律 SIGNATURE_INVALID）。
 */

const path = require('path');
const crypto = require('crypto');
const { assert, test, ROOT } = require('./harness');

const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const prim = require(path.join(ROOT, 'shared', 'graph-primitives'));
const { validateProofPacket } = require('./contracts-40');

const V = require('./fixtures/proof-packet/m5-vectors.json');
const PUBLIC = require('./fixtures/proof-packet/vectors.json');
const GOLDEN = require('./fixtures/contracts/v4.samples.json').contracts['proof-packet'];

const clone = (v) => JSON.parse(JSON.stringify(v));

function applyPath(obj, p, value, del) {
  const parts = String(p).replace(/\[(\d+)\]/g, '.$1').split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur == null || typeof cur !== 'object') return;
    cur = cur[parts[i]];
  }
  if (cur == null || typeof cur !== 'object') return;
  const last = parts[parts.length - 1];
  if (del) delete cur[last]; else cur[last] = value;
}

function codesOf(res) { return res.errors.map((e) => e.code); }
function hasCode(res, code) { return res.errors.some((e) => e.code === code); }

function resign(doc) {
  const keyObj = crypto.createPrivateKey(V.privateKeyPem);
  return proofPacket.signPacket(doc, keyObj);
}

test('M5 tamper: base vectors verify offline, canonicalBytes matches graph-primitives byte-for-byte', () => {
  const pinned = proofVerify.verifyProofPacket(V.packet, { pin: V.publicKey });
  assert.deepStrictEqual(pinned, V.expectedPinnedResult, 'library verify output must match recorded fixture JSON');
  assert.strictEqual(pinned.ok, true);
  assert.strictEqual(pinned.okForTrust, true);
  assert.strictEqual(proofVerify.exitCodeFor(pinned), 0);
  assert.deepStrictEqual(validateProofPacket(V.packet), [], 'golden packet must satisfy contracts-40 validator');

  const selfOnly = proofVerify.verifyProofPacket(V.packet);
  assert.strictEqual(selfOnly.ok, true);
  assert.strictEqual(selfOnly.trust, 'self-signed');
  assert.strictEqual(selfOnly.okForTrust, false);
  assert.strictEqual(proofVerify.exitCodeFor(selfOnly), 2);

  const samples = [
    V.packet, V.graph, V.packet.nodes[0], V.packet.proofs[0].artifact,
    { z: '中文\u0000\u001f\u2028', a: [0, -1, true, false, null, { b: 2, a: 1 }], emoji: '\u{1F600}\uE000' },
  ];
  for (const s of samples) assert.ok(proofVerify.canonicalBytes(s).equals(prim.canonicalBytes(s)), 'canonicalBytes must equal graph-primitives');
});

test('M5 tamper: all 51 published vectors fail offline with their expected error codes', () => {
  assert.strictEqual(PUBLIC.tamper.length, 51);
  for (const t of PUBLIC.tamper) {
    const doc = clone(PUBLIC.base);
    applyPath(doc, t.path, t.value, t.op === 'delete');
    const res = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(res.ok, false, t.name + ' unexpectedly verified');
    assert.ok(hasCode(res, t.expect), t.name + ' expected ' + t.expect + ', got ' + codesOf(res).join(','));
    assert.strictEqual(proofVerify.exitCodeFor(res), 1, t.name + ' exit code must be 1');
    // JSON 序列化往返后仍拒绝
    const round = proofVerify.verifyProofPacket(proofPacket.parsePacketText(JSON.stringify(doc)));
    assert.strictEqual(round.ok, false, t.name + ' round-trip unexpectedly verified');
  }
});

test('M5 tamper: golden proof-packet samples pass/fail and agree with reference validator', () => {
  for (const item of GOLDEN.valid) {
    const res = proofVerify.verifyProofPacket(item.doc);
    assert.strictEqual(res.ok, true, item.name + ': ' + JSON.stringify(res.errors));
    assert.deepStrictEqual(validateProofPacket(item.doc), []);
    if (item.name === 'unsigned-packet') {
      assert.strictEqual(res.signed, false);
      assert.strictEqual(res.trust, 'unsigned');
      assert.strictEqual(res.okForTrust, false);
      assert.strictEqual(proofVerify.exitCodeFor(res), 2);
    }
  }
  for (const item of GOLDEN.invalid) {
    const res = proofVerify.verifyProofPacket(item.doc);
    assert.strictEqual(res.ok, false, item.name + ' unexpectedly ok');
    assert.ok(hasCode(res, item.expect), item.name + ' expected ' + item.expect + ' got ' + codesOf(res).join(','));
    assert.ok(validateProofPacket(item.doc).length > 0, item.name + ' reference validator also rejects');
  }
});

test('M5 tamper: every top-level field mutated individually fails offline verification', () => {
  const badValues = {
    packetVersion: 'proof-packet/v0',
    graphSchema: 'node-graph/v4',
    workspaceSchema: 'workspace-graph/v5',
    canonicalization: 'canonicalization/v2',
    graphRoot: 'sha256:' + '0'.repeat(64),
    leafCount: 999,
    sourceGraphRoot: 'not-a-hash',
    sourceLeafCount: -3,
    createdAt: 'not-a-timestamp',
    issuer: 'not-an-object',
    scope: 'not-an-object',
    selection: 'not-an-object',
    externalRefs: 'not-an-array',
    nodes: 'not-an-array',
    edges: 'not-an-array',
    proofs: 'not-an-array',
    redactions: 'not-an-array',
    frames: 'not-an-array',
    sessions: 'not-an-array',
    attestations: 'not-an-object',
  };
  for (const field of Object.keys(badValues)) {
    const doc = clone(V.packet);
    doc[field] = badValues[field];
    const plain = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(plain.ok, false, 'plain mutation of ' + field + ' must fail');
    if (field !== 'signature') {
      const re = proofVerify.verifyProofPacket(resign(proofPacket.unsignedOf(doc)), { pin: V.publicKey });
      assert.strictEqual(re.ok, false, 're-signed mutation of ' + field + ' must still fail');
    }
  }
  // 删掉 signature：必须明确报告 unsigned（ok:true 但 okForTrust:false、exit 2），而不是 trusted。
  const unsigned = clone(V.packet);
  delete unsigned.signature;
  const ures = proofVerify.verifyProofPacket(unsigned);
  assert.strictEqual(ures.ok, true);
  assert.strictEqual(ures.signed, false);
  assert.strictEqual(ures.trust, 'unsigned');
  assert.strictEqual(ures.okForTrust, false);
  assert.strictEqual(proofVerify.exitCodeFor(ures), 2);
});

test('M5 tamper: issuer/scope/selection nested fields each rejected when invalid', () => {
  const nested = [
    ['issuer.actorId', '', 'BAD_ISSUER'],
    ['issuer.displayName', '', 'BAD_ISSUER'],
    ['issuer.workspace', '', 'BAD_ISSUER'],
    ['issuer.pockets', [], 'BAD_ISSUER'],
    ['issuer.extra', 1, 'UNKNOWN_FIELD'],
    ['scope.pockets', [], 'BAD_SCOPE'],
    ['scope.asOf', '2026-02-30', 'BAD_SCOPE'],
    ['scope.asOf', '06/01/2026', 'BAD_SCOPE'],
    ['scope.includeDerived', 'yes', 'BAD_SCOPE'],
    ['scope.trustDomains', 'td:x', 'BAD_SCOPE'],
    ['selection.policy', 'everything/v1', 'BAD_SELECTION'],
    ['selection.roots', [], 'BAD_SELECTION'],
    ['selection.queryDigest', 'sha256:bad', 'BAD_SELECTION'],
    ['selection.maxHops', 1.5, 'BAD_SELECTION'],
    ['selection.budget.maxNodes', -1, 'BAD_SELECTION'],
    ['selection.budget.maxEdges', 'many', 'BAD_SELECTION'],
  ];
  for (const [p, val, expect] of nested) {
    const doc = clone(V.packet);
    applyPath(doc, p, val, false);
    const plain = proofVerify.verifyProofPacket(doc);
    assert.ok(hasCode(plain, expect), p + ' expected ' + expect + ' got ' + codesOf(plain).join(','));
    let reSigned = null;
    try { reSigned = resign(proofPacket.unsignedOf(doc)); } catch (e) { continue; } // 非规范值编码阶段即拒绝
    const res = proofVerify.verifyProofPacket(reSigned, { pin: V.publicKey });
    assert.strictEqual(res.ok, false, p + ' must fail even when re-signed');
    assert.ok(hasCode(res, expect), p + ' expected ' + expect + ' got ' + codesOf(res).join(','));
  }
});

test('M5 tamper: all 14 node fields and 13 edge fields individually tampered fail offline', () => {
  const nodeBad = {
    id: 'zzzz:renamed', type: 'UnknownType', contentHash: 'sha256:' + 'f'.repeat(64),
    source: { bad: 'type' }, recordedAt: 'yesterday', occurredAt: 'not-a-date', validFrom: 'also-bad',
    validTo: 3.14, scope: 'cross', status: 'not-a-status', evidenceStrength: 'bogus-strength',
    provenance: { injected: 'ref ' + 'secret:customer-token' }, legacyId: 12345, label: 'tampered label',
  };
  const nodeFields = Object.keys(nodeBad);
  assert.strictEqual(nodeFields.length, 14);
  for (const f of nodeFields) {
    const doc = clone(V.packet);
    doc.nodes[1][f] = nodeBad[f];
    assert.strictEqual(proofVerify.verifyProofPacket(doc).ok, false, 'node.' + f + ' tamper must fail');
    // 未重算根/证明时即使重新签名也必须失败（叶哈希绑定交付内容；非规范值连签名编码都拒绝）。
    try {
      const re = proofVerify.verifyProofPacket(resign(proofPacket.unsignedOf(doc)), { pin: V.publicKey });
      assert.strictEqual(re.ok, false, 'node.' + f + ' re-signed without proof rebuild must fail');
    } catch (e) { assert.ok(e.code === 'E_CANON_FLOAT' || /canon|unsupported/i.test(e.message)); }
  }

  assert.ok(V.packet.edges.length > 0, 'fixture packet has edges to tamper');
  const edgeBad = {
    from: 'missing:node', to: 'missing:node-2', type: 'teleports-to', source: 42, evidenceStrength: 'impossible',
    scope: { bad: 1 }, recordedAt: 'bad-date', occurredAt: 1.25, span: 'diagonal', basis: ['not-string'],
    validFrom: 'nope', validTo: 'nope-2', provenance: { tamper: true },
  };
  // basis 是字符串字段但 edgeDigest 参与叶哈希；逐项保证覆盖全部 13 字段。
  const edgeFields = Object.keys(edgeBad);
  assert.strictEqual(edgeFields.length, 13);
  for (const f of edgeFields) {
    const doc = clone(V.packet);
    doc.edges[0][f] = edgeBad[f];
    const res = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(res.ok, false, 'edge.' + f + ' tamper must fail');
  }
});

test('M5 tamper: proofs, exclusionProofs, payloads and signature subfields tamper matrix', () => {
  const p0 = V.packet.proofs[0].artifact;
  const proofMutations = [
    ['proofs.0.artifact.siblings.0', 'sha256:' + '1'.repeat(64), 'PROOF_INVALID'],
    ['proofs.0.artifact.siblings', p0.siblings.slice(1), 'PROOF_INVALID'],
    ['proofs.0.artifact.siblings', p0.siblings.concat(['sha256:' + '2'.repeat(64)]), 'PROOF_INVALID'],
    ['proofs.0.artifact.index', (p0.index + 1) % V.packet.leafCount, 'PROOF_INVALID'],
    ['proofs.0.artifact.index', -1, 'PROOF_INVALID'],
    ['proofs.0.artifact.leafHash', 'sha256:' + '3'.repeat(64), 'PROOF_INVALID'],
    ['proofs.0.nodeId', 'claim:not-present', 'PROOF_MISMATCH'],
    ['proofs.0.artifact.root', V.packet.graphRoot.replace(/^sha256:./, (m) => m === 'a' ? 'b' : 'a'), 'PROOF_INVALID'],
    ['proofs.0.artifact.graphSchema', 'node-graph/v4', 'PROOF_INVALID'],
  ];
  for (const [p, val, expect] of proofMutations) {
    const doc = clone(V.packet);
    applyPath(doc, p, val, false);
    const res = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(res.ok, false, p + ' must fail');
    assert.ok(hasCode(res, expect), p + ' expected ' + expect + ' got ' + codesOf(res).join(','));
  }
  // 删除任一条 inclusion proof → PROOF_MISSING
  const missing = clone(V.packet);
  missing.proofs.pop();
  assert.ok(hasCode(proofVerify.verifyProofPacket(missing), 'PROOF_MISSING'));

  const exMutations = [
    ['redactions.0.reason', 'because-i-said-so', 'FIELD_TYPE'],
    ['redactions.0.nodeId', V.packet.nodes[0].id, 'REDACTION_LEAK'],
    ['redactions.0.exclusionProof.root', 'sha256:' + '9'.repeat(64), 'EXCLUSION_INVALID'],
    ['redactions.0.exclusionProof.kind', 'inclusion', 'EXCLUSION_INVALID'],
  ];
  for (const [p, val, expect] of exMutations) {
    const doc = clone(V.packet);
    applyPath(doc, p, val, false);
    const res = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(res.ok, false, p + ' must fail');
    assert.ok(hasCode(res, expect), p + ' expected ' + expect + ' got ' + codesOf(res).join(','));
  }

  const sigMutations = [
    ['signature.alg', 'RSA', 'BAD_SIGNATURE'],
    ['signature.keyId', 'ed25519:0000000000000000', 'BAD_SIGNATURE'],
    ['signature.publicKey', 'short', 'BAD_SIGNATURE'],
    ['signature.sig', 'short', 'BAD_SIGNATURE'],
  ];
  for (const [p, val, expect] of sigMutations) {
    const doc = clone(V.packet);
    applyPath(doc, p, val, false);
    const res = proofVerify.verifyProofPacket(doc);
    assert.strictEqual(res.ok, false);
    assert.ok(hasCode(res, expect), p + ' expected ' + expect);
  }
  // 把 sig 换成用错误 domain 前缀算出的合法 Ed25519 签名 → SIGNATURE_INVALID
  const wrongDomain = clone(V.packet);
  const keyObj = crypto.createPrivateKey(V.privateKeyPem);
  const wrongInput = Buffer.concat([Buffer.from('ctxproof\u0000other-domain/v1\u0000', 'utf8'), proofVerify.canonicalBytes(proofPacket.unsignedOf(wrongDomain))]);
  wrongDomain.signature.sig = crypto.sign(null, wrongInput, keyObj).toString('base64url');
  const wd = proofVerify.verifyProofPacket(wrongDomain, { pin: V.publicKey });
  assert.strictEqual(wd.ok, false);
  assert.strictEqual(wd.trust, 'untrusted');
  assert.ok(hasCode(wd, 'SIGNATURE_INVALID'));
});

test('M5 tamper: adversarial graphRoot + leafCount changed together and root-recomputed-but-stale-proofs fail', () => {
  const both = clone(V.packet);
  both.graphRoot = proofVerify.merkleRootOf([]);
  both.leafCount = 0;
  const r1 = proofVerify.verifyProofPacket(both);
  assert.strictEqual(r1.ok, false);
  assert.ok(hasCode(r1, 'PROOF_INVALID'));

  // 攻击者篡改节点后重算 graphRoot 与 leafCount，但保留原 inclusion proofs → 必然失败。
  const recomputed = clone(V.packet);
  recomputed.nodes[0].label = 'adversarially replaced claim';
  const leaves = proofVerify.computeLeaves(recomputed.nodes, recomputed.edges);
  recomputed.graphRoot = proofVerify.merkleRootOf(leaves.map((l) => l.hash));
  recomputed.leafCount = leaves.length;
  const reSigned = resign(proofPacket.unsignedOf(recomputed));
  const r2 = proofVerify.verifyProofPacket(reSigned, { pin: V.publicKey });
  assert.strictEqual(r2.ok, false, 'stale inclusion proofs cannot pass a recomputed root');
  assert.strictEqual(r2.trust, 'untrusted');
  assert.ok(hasCode(r2, 'PROOF_INVALID'));
});

test('M5 tamper: verifier is total (never throws) on garbage, floats and malformed structures', () => {
  const garbage = [null, undefined, 42, 'ctxproof', [], {}, { nodes: [{}] }, { nodes: [], edges: [], proofs: [], redactions: [] }];
  for (const g of garbage) {
    const res = proofVerify.verifyProofPacket(g);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(proofVerify.exitCodeFor(res), 1);
  }
  const withFloat = clone(V.packet);
  withFloat.nodes[0].provenance.ratio = 0.5;
  assert.ok(hasCode(proofVerify.verifyProofPacket(withFloat), 'FIELD_TYPE'));
  const cyclic = clone(V.packet);
  cyclic.extraCycle = cyclic;
  const resC = proofVerify.verifyProofPacket(cyclic);
  assert.strictEqual(resC.ok, false);
});
