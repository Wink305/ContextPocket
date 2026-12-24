'use strict';

/**
 * ContextPocket 4.0 M5 — Frame / Session / Coverage / Receipt 全量 payload 套件（PLAN §5.5 4.0 新增）
 *
 * 验收口径：
 *   - 真实编译的 Frame + Coverage 证书（含 coveredBy 包含证明）+ Session Capsule 可作为 payload
 *     装入 proof-packet/v1 并离线验证通过；帧锚点（file/block/sourceHash）可解析到原快照；
 *   - 被删节点 id 出现在帧/覆盖证书中时，帧粒度污点升级：连带丢弃帧与 coverage 并显式报告；
 *   - 验证器对锚点失效、obligation 悬空、摘要不符、帧快照根不符、覆盖证明篡改一律拒绝；
 *   - attestations.receipts 按 v 分派：v1 与 v2 均可离线验证，v4/v2 冻结兼容 profile 回归通过；
 *     v1 携带 v2 专属字段（降级伪装）、v2 profile/kernel 非法、v2 证明被篡改、未知 v 均拒绝。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const compiler = require(path.join(ROOT, 'shared', 'context-compiler'));
const sessionKernel = require(path.join(ROOT, 'shared', 'session-kernel'));
const bridge = require(path.join(ROOT, 'shared', 'graph-store-bridge'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));

const COMPAT = require('./fixtures/receipts/v4-v2-compat.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

function fixtureNode(id, label, extra = {}) {
  return Object.assign({ id, type: 'Evidence', label, scope: 'pocket', status: 'active', evidenceStrength: 'strong', source: 'test', provenance: { origin: 'local' } }, extra);
}

function makePayloadPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  const abs = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(abs, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖\n', 'utf8');
  writePocketFile(pocketDir, 'decisions.md', '# Decisions · T1\n\n## ADR-1 · 决策标题 · T1\n- Context: 背景\n- Options: A / B\n- Decision: 统一返回 504\n- Consequences: 锁定\n- Supersedes: none\n');
  return { projectDir, pocketDir };
}

/** 编译（S0 快照）→ 取同一快照的图 → checkpoint 记录会话胶囊（写盘在编译之后）。 */
function buildRealPayload(tag) {
  const { projectDir, pocketDir } = makePayloadPocket(tag);
  const compiled = compiler.compile(pocketDir, '修复登录超时', { projectDir, backend: 'frame' });
  const graph = bridge.loadGraph(pocketDir).graph;
  const checkpoint = sessionKernel.checkpoint(pocketDir, { projectDir, goal: 'Keep the task state explicit', record: true });
  return { projectDir, pocketDir, compiled, graph, checkpoint };
}

function buildCleanPacket(ctx) {
  return proofPacket.buildProofPacket({
    graph: ctx.graph,
    roots: ['event:adr:ADR-1'],
    minimize: false,
    frames: [{ frame: ctx.compiled.frame, certificate: ctx.compiled.certificate }],
    sessions: [{ capsule: ctx.checkpoint.capsule }],
    coverage: ctx.compiled.certificate,
    createdAt: '2026-06-15T08:30:00.000Z',
  });
}

test('M5 payload: real Frame + Coverage certificate + Session capsule pack and verify offline', () => {
  const ctx = buildRealPayload('m5-payload-real-');
  const { compiled, graph, checkpoint, pocketDir } = ctx;
  const frame = compiled.frame;
  const certificate = compiled.certificate;
  const capsule = checkpoint.capsule;

  assert.strictEqual(frame.snapshot.graphRoot, certificate.snapshot.graphRoot, 'frame and certificate share one snapshot root');
  assert.strictEqual(certificate.frameId, frame.frameId);
  assert.ok(frame.pages.some((page) => page.kind === 'pinned' && page.anchor && page.anchor.file === 'absolute.md'), 'pinned redline page present');
  assert.ok(certificate.coveredBy.length > 0, 'coverage rows present');

  const built = buildCleanPacket(ctx);
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  const packet = built.packet;
  assert.strictEqual(packet.packetVersion, 'proof-packet/v1');
  assert.strictEqual(built.status, 'experimental');
  assert.strictEqual(packet.sourceGraphRoot, frame.snapshot.graphRoot);
  assert.strictEqual(packet.sourceLeafCount, frame.snapshot.leafCount);

  // 帧 wrapper：schema/digest/body 与真实编译产物一致，锚点可解析到原快照文件。
  assert.strictEqual(packet.frames.length, 1);
  const fw = packet.frames[0];
  assert.strictEqual(fw.frameId, frame.frameId);
  assert.strictEqual(fw.schema, 'context-frame/v1');
  assert.strictEqual(fw.digest, proofPacket.bytesDigest(frame));
  assert.deepStrictEqual(fw.body, frame);
  const obligationIds = new Set(frame.obligations.map((ob) => ob.id));
  for (const page of fw.body.pages) {
    if (!page.anchor) continue;
    assert.strictEqual(typeof page.anchor.file, 'string');
    const filePath = path.join(pocketDir, page.anchor.file);
    assert.ok(fs.existsSync(filePath), 'anchor file exists: ' + page.anchor.file);
    const fileHash = 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    assert.strictEqual(page.anchor.sourceHash, fileHash, 'anchor sourceHash resolves to original snapshot file: ' + page.anchor.file);
    for (const oid of page.obligationIds || []) assert.ok(obligationIds.has(oid), 'page obligation resolved: ' + oid);
  }

  // 会话 wrapper：taskId/schema/digest 与 checkpoint 胶囊一致。
  assert.strictEqual(packet.sessions.length, 1);
  const sw = packet.sessions[0];
  assert.strictEqual(sw.taskId, checkpoint.taskId);
  assert.strictEqual(sw.taskId, capsule.taskId);
  assert.strictEqual(sw.schema, 'session-capsule/v1');
  assert.strictEqual(sw.digest, proofPacket.bytesDigest(capsule));
  assert.strictEqual(sw.body.schema, 'ctxsession/v1');
  assert.strictEqual(sw.body.taskId, checkpoint.taskId);

  // Coverage 证书：snapshot 根与 sourceGraphRoot 一致，coveredBy 内层包含证明可独立用 merkle 验证。
  const cov = packet.attestations.coverage;
  assert.ok(cov, 'coverage certificate packed');
  assert.strictEqual(cov.frameId, frame.frameId);
  assert.strictEqual(cov.snapshot.graphRoot, packet.sourceGraphRoot);
  assert.deepStrictEqual(cov, certificate);
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  for (const row of cov.coveredBy) {
    assert.ok(nodeIds.has(row.proof.nodeId), 'coveredBy proof node is in the source graph: ' + row.proof.nodeId);
    const artifact = Object.assign({
      schema: 'graph-proof/v1',
      canonicalization: 'canonicalization/v3',
      graphSchema: 'node-graph/v5',
      root: cov.snapshot.graphRoot,
    }, row.proof);
    const checked = merkle.verifyProofArtifact(artifact, cov.snapshot.graphRoot, row.proof.nodeId, { leafCount: cov.snapshot.leafCount });
    assert.strictEqual(checked.ok, true, 'coveredBy inclusion proof verifies: ' + JSON.stringify(checked));
  }

  // 离线验证：unsigned 明确报告未签名，payload 检查通过；签名 + 钉住密钥才 pinned。
  const unsigned = proofVerify.verifyProofPacket(packet);
  assert.strictEqual(unsigned.ok, true, JSON.stringify(unsigned.errors));
  assert.ok(unsigned.checks.includes('payload'));
  assert.ok(unsigned.checks.includes('graph') && unsigned.checks.includes('inclusion') && unsigned.checks.includes('exclusion'));
  assert.strictEqual(unsigned.signed, false);
  assert.strictEqual(unsigned.trust, 'unsigned');
  assert.strictEqual(unsigned.okForTrust, false);

  const signed = proofPacket.buildProofPacket({
    graph,
    roots: ['event:adr:ADR-1'],
    minimize: false,
    frames: [{ frame, certificate }],
    sessions: [{ capsule }],
    coverage: certificate,
    createdAt: '2026-06-15T08:30:00.000Z',
    sign: true,
    privateKey: require('./fixtures/proof-packet/m5-vectors.json').privateKeyPem,
  });
  assert.strictEqual(signed.ok, true, JSON.stringify(signed));
  const pin = require('./fixtures/proof-packet/m5-vectors.json').publicKey;
  const pinned = proofVerify.verifyProofPacket(signed.packet, { pin });
  assert.strictEqual(pinned.ok, true, JSON.stringify(pinned.errors));
  assert.strictEqual(pinned.trust, 'pinned');
  assert.strictEqual(pinned.okForTrust, true);
  assert.strictEqual(proofVerify.exitCodeFor(pinned), 0);

  // 人读封装与解析往返保持同一字节/同一对象。
  const parsed = proofPacket.parsePacketText(signed.markdown);
  assert.deepStrictEqual(parsed, signed.packet);
  assert.strictEqual(signed.text, proofPacket.serializePacket(signed.packet));
});

test('M5 payload: redacting a node referenced by a frame anchor drops frame and coverage (taint escalation)', () => {
  const ctx = buildRealPayload('m5-payload-taint-');
  const { compiled, graph } = ctx;
  const claimNode = graph.nodes.find((n) => n.type === 'Claim');
  assert.ok(claimNode, 'claim node present');

  // 真实帧副本：在页锚点写入将被删节点 id（帧正文即引用被删内容）。
  const taintedFrame = clone(compiled.frame);
  taintedFrame.pages[0].anchor = Object.assign({}, taintedFrame.pages[0].anchor, { nodeId: 'event:adr:ADR-1' });
  const built = proofPacket.buildProofPacket({
    graph,
    roots: [claimNode.id],
    minimize: false,
    frames: [{ frame: taintedFrame, certificate: compiled.certificate }],
    sessions: [{ capsule: ctx.checkpoint.capsule }],
    coverage: compiled.certificate,
    redactions: [{ nodeId: 'event:adr:ADR-1', reason: 'third-party' }],
    createdAt: '2026-06-15T08:30:00.000Z',
  });
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  const report = built.redactionReport;
  assert.strictEqual(report.frameTaintEscalated, true);
  assert.deepStrictEqual(report.droppedFrames, [taintedFrame.frameId]);
  assert.strictEqual(report.droppedCoverage, true);
  assert.deepStrictEqual(built.packet.frames, []);
  assert.strictEqual(built.packet.attestations.coverage, null);
  assert.strictEqual(built.packet.redactions.length, 1);
  assert.strictEqual(built.packet.redactions[0].nodeId, 'event:adr:ADR-1');
  assert.ok(!built.packet.nodes.some((n) => n.id === 'event:adr:ADR-1'));
  assert.ok(built.packet.sessions.length === 1, 'unrelated session capsule survives');
  const verified = proofVerify.verifyProofPacket(built.packet);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified.errors));
  assert.ok(verified.checks.includes('payload'));
});

test('M5 payload: verifier rejects tampered anchors, obligations, digests, snapshot roots and coverage proofs', () => {
  const ctx = buildRealPayload('m5-payload-tamper-');
  const built = buildCleanPacket(ctx);
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  const base = built.packet;
  assert.strictEqual(proofVerify.verifyProofPacket(base).ok, true);

  const expectError = (mutate, code, messagePart) => {
    const packet = clone(base);
    mutate(packet);
    const res = proofVerify.verifyProofPacket(packet);
    assert.strictEqual(res.ok, false, 'tampered packet must fail: ' + messagePart);
    assert.ok(res.errors.some((e) => e.code === code && (!messagePart || e.message.indexOf(messagePart) !== -1)),
      'expected ' + code + ' / ' + messagePart + ', got ' + JSON.stringify(res.errors));
  };

  expectError((p) => {
    p.frames[0].body.pages[0].anchor.nodeId = 'claim:missing-anchor';
    p.frames[0].digest = proofPacket.bytesDigest(p.frames[0].body);
  }, 'PAYLOAD_DIGEST', 'page anchor unresolved');

  expectError((p) => {
    p.frames[0].body.pages[0].obligationIds = (p.frames[0].body.pages[0].obligationIds || []).concat(['ob_missing']);
    p.frames[0].digest = proofPacket.bytesDigest(p.frames[0].body);
  }, 'PAYLOAD_DIGEST', 'page obligation unresolved');

  expectError((p) => {
    p.frames[0].body.pages[0].contentHash = 'sha256:' + '0'.repeat(64);
  }, 'PAYLOAD_DIGEST', 'digest does not match body');

  expectError((p) => {
    p.frames[0].body.snapshot.graphRoot = 'sha256:' + '9'.repeat(64);
    p.frames[0].digest = proofPacket.bytesDigest(p.frames[0].body);
  }, 'PAYLOAD_DIGEST', 'frame snapshot root differs from sourceGraphRoot');

  expectError((p) => {
    p.frames[0].schema = 'context-frame/v2';
  }, 'SCHEMA_MISMATCH', '.schema invalid');

  expectError((p) => {
    p.sessions[0].body.taskId = 'task_' + 'f'.repeat(12);
    p.sessions[0].digest = proofPacket.bytesDigest(p.sessions[0].body);
  }, 'PAYLOAD_DIGEST', 'body.taskId mismatch');

  expectError((p) => {
    p.attestations.coverage.snapshot.graphRoot = 'sha256:' + '8'.repeat(64);
  }, 'PAYLOAD_DIGEST', 'coverage bound to different sourceGraphRoot');

  expectError((p) => {
    const row = p.attestations.coverage.coveredBy[0];
    row.proof.siblings[0] = 'sha256:' + '7'.repeat(64);
  }, 'PROOF_INVALID', 'coverage coveredBy proof failed');

  expectError((p) => {
    p.attestations.coverage = 'not-an-object';
  }, 'FIELD_TYPE', 'attestations.coverage must be null or object');
});

test('M5 payload: receipts v1/v2 dispatch and frozen v4/v2 compatibility profile', () => {
  const graph = {
    nodes: [
      fixtureNode('claim:root', 'root claim', { type: 'Claim' }),
      fixtureNode('ev:a', 'evidence a'),
    ],
    edges: [{ from: 'ev:a', to: 'claim:root', type: 'supports', source: 'test' }],
  };
  const v1 = { schema: 'contextpocket-receipt/v1', bodySha256: 'sha256:' + 'a'.repeat(64), snapshotId: 'snap_1', memoryDigest: 'mem_1', verdict: 'GO' };
  const v2 = clone(COMPAT.receipt);
  assert.strictEqual(COMPAT.graphSchema, 'node-graph/v4');
  assert.strictEqual(COMPAT.canonicalization, 'canonicalization/v2');
  assert.strictEqual(v2.v, 2);

  const built = proofPacket.buildProofPacket({
    graph,
    roots: ['claim:root'],
    minimize: false,
    receipts: [v1, v2],
    createdAt: '2026-06-15T08:30:00.000Z',
  });
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  assert.strictEqual(built.packet.attestations.receipts.length, 2);
  const okRes = proofVerify.verifyProofPacket(built.packet);
  assert.strictEqual(okRes.ok, true, JSON.stringify(okRes.errors));
  assert.ok(okRes.checks.includes('payload'));
  const storedV2 = built.packet.attestations.receipts.find((r) => r.v === 2);
  assert.ok(storedV2, 'v2 receipt stored');
  assert.strictEqual(storedV2.graphSchema, 'node-graph/v4');
  assert.strictEqual(storedV2.canonicalization, 'canonicalization/v2');

  const verifyWithReceipts = (receipts) => {
    const b = proofPacket.buildProofPacket({ graph, roots: ['claim:root'], minimize: false, receipts, createdAt: '2026-06-15T08:30:00.000Z' });
    assert.strictEqual(b.ok, true, JSON.stringify(b));
    return proofVerify.verifyProofPacket(b.packet);
  };
  const expectBad = (receipt, code, part) => {
    const res = verifyWithReceipts([receipt]);
    assert.strictEqual(res.ok, false, 'bad receipt must fail: ' + part);
    assert.ok(res.errors.some((e) => e.code === code && e.message.indexOf(part) !== -1),
      'expected ' + code + ' / ' + part + ', got ' + JSON.stringify(res.errors));
  };

  // v1 降级伪装：携带 v2 专属字段必须拒绝。
  expectBad(Object.assign({}, v1, { graphRoot: v2.graphRoot }), 'PROOF_INVALID', 'v1 receipt carries v2-only field graphRoot');
  expectBad(Object.assign({}, v1, { kernel: 'v2' }), 'PROOF_INVALID', 'v1 receipt carries v2-only field kernel');
  expectBad(Object.assign({}, v1, { verdict: 'MAYBE' }), 'FIELD_TYPE', 'receipt v1 fields invalid');
  expectBad(Object.assign({}, v1, { schema: 'contextpocket-receipt/v2' }), 'SCHEMA_MISMATCH', 'receipt.schema invalid');

  // v2 分派：profile/kernel/projectionVersion/graphRoot/leafCount/proofs 逐项校验。
  expectBad(Object.assign({}, v2, { canonicalization: 'canonicalization/v3' }), 'SCHEMA_MISMATCH', 'receipt v2 profile/kernel invalid');
  expectBad(Object.assign({}, v2, { graphSchema: 'node-graph/v3' }), 'SCHEMA_MISMATCH', 'receipt v2 profile/kernel invalid');
  expectBad(Object.assign({}, v2, { kernel: 'v1' }), 'SCHEMA_MISMATCH', 'receipt v2 profile/kernel invalid');
  expectBad(Object.assign({}, v2, { projectionVersion: 'node-graph/v5' }), 'SCHEMA_MISMATCH', 'receipt v2 profile/kernel invalid');
  expectBad(Object.assign({}, v2, { v: 3 }), 'SCHEMA_MISMATCH', 'unknown receipt v 3');
  expectBad(Object.assign({}, v2, { leafCount: -1 }), 'FIELD_TYPE', 'receipt v2 graph fields invalid');
  const tamperedProof = clone(v2);
  tamperedProof.proofs[0].siblings[0] = 'sha256:' + '0'.repeat(64);
  expectBad(tamperedProof, 'PROOF_INVALID', 'receipt proof failed against receipt.graphRoot');
  const tamperedExclusion = clone(v2);
  const exProof = tamperedExclusion.proofs.find((p) => p.kind === 'exclusion');
  exProof.successor = null;
  exProof.predecessor = null;
  expectBad(tamperedExclusion, 'PROOF_INVALID', 'receipt proof failed against receipt.graphRoot');

  // 引用被删节点的回执在脱敏时连带丢弃并计数。
  const redacted = proofPacket.buildProofPacket({
    graph,
    roots: ['claim:root'],
    minimize: false,
    receipts: [v1, v2],
    redactions: [{ nodeId: v2.proofs[0].nodeId, reason: 'third-party' }],
    createdAt: '2026-06-15T08:30:00.000Z',
  });
  assert.strictEqual(redacted.ok, true, JSON.stringify(redacted));
  assert.strictEqual(redacted.redactionReport.droppedReceipts, 1);
  assert.strictEqual(redacted.packet.attestations.receipts.length, 1);
  assert.strictEqual(redacted.packet.attestations.receipts[0].v, undefined);
  assert.strictEqual(proofVerify.verifyProofPacket(redacted.packet).ok, true);
});
