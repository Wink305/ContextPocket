'use strict';

/**
 * ContextPocket 4.0 M5 — 证明包选择与脱敏 / canary 0 命中套件（PLAN §5.5 行 3）
 *
 * 验收口径：
 *   - canary（label / provenance / 正文注入的唯一随机串）与被删 contentHash 在 .ctxproof 全字节 0 命中；
 *   - 每个被移除 ID 都有对交付根的非包含证明，且证明可通过独立 Merkle 与离线 verifier 校验；
 *   - 污点闭包（provenance 引用被删 hash/id）连带删除并报告；帧粒度连带丢弃显式上报；
 *   - 边界排除证明（被删 id 小于/大于全部交付叶）同样验证通过；
 *   - canary 扫描命中时导出 fail-closed（拒绝产出包）。
 */

const crypto = require('crypto');
const path = require('path');
const { assert, test, ROOT } = require('./harness');

const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const { selectSubgraph, SELECTION_SCHEMA, SELECTION_POLICY } = require(path.join(ROOT, 'shared', 'proof-select'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));
const { validateProofSelection } = require('./contracts-40');

const clone = (v) => JSON.parse(JSON.stringify(v));
const canary = (tag) => 'CANARY_' + tag + '_' + crypto.randomBytes(12).toString('hex');

function fixtureNode(id, label, extra = {}) {
  return Object.assign({ id, type: 'Evidence', label, scope: 'pocket', status: 'active', evidenceStrength: 'strong', source: 'test', provenance: { origin: 'local' } }, extra);
}

function makeGraph(extraNodes = [], extraEdges = []) {
  const nodes = [
    fixtureNode('claim:root-cve', 'CVE fixed claim', { type: 'Claim', evidenceStrength: 'strong' }),
    fixtureNode('ev:support-a', 'clean evidence alpha'),
    fixtureNode('ev:support-b', 'clean evidence beta'),
    fixtureNode('constraint:pinned-redline', 'must keep public API', { type: 'Constraint', evidenceStrength: 'verified' }),
  ];
  const edges = [
    { from: 'ev:support-a', to: 'claim:root-cve', type: 'supports', source: 'test' },
    { from: 'ev:support-b', to: 'claim:root-cve', type: 'supports', source: 'test' },
    { from: 'claim:root-cve', to: 'constraint:pinned-redline', type: 'depends-on', source: 'test' },
  ];
  return { nodes: nodes.concat(extraNodes), edges: edges.concat(extraEdges) };
}

test('M5 selection: minimal-sufficient-subgraph/v1 contract, determinism and pinned preservation', () => {
  const graph = makeGraph([
    fixtureNode('ev:side-unrelated-1', 'side branch note', { evidenceStrength: 'weak' }),
    fixtureNode('ev:side-unrelated-2', 'side branch note 2', { evidenceStrength: 'weak' }),
  ], [
    { from: 'ev:support-a', to: 'ev:side-unrelated-1', type: 'depends-on' },
  ]);
  const r1 = selectSubgraph(graph, { roots: ['claim:root-cve'], maxHops: 2 });
  const r2 = selectSubgraph(graph, { roots: ['claim:root-cve'], maxHops: 2 });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.record.schema, SELECTION_SCHEMA);
  assert.strictEqual(r1.record.policy, SELECTION_POLICY);
  assert.deepStrictEqual(r1.record, r2.record, 'selection must be deterministic');
  assert.deepStrictEqual(validateProofSelection(r1.record), [], 'selection record must pass proof-selection/v1 validator');
  assert.ok(r1.nodeIds.length <= 20, 'minimal support slice stays small');
  assert.ok(r1.nodeIds.includes('claim:root-cve'));
  assert.ok(r1.nodeIds.includes('constraint:pinned-redline'), 'pinned constraint retained');

  // 极小预算也不裁 pinned；若 pinned 本身超预算则显式拒绝而不是静默丢红线。
  const tiny = selectSubgraph(graph, { roots: ['claim:root-cve'], budget: { maxNodes: 2, maxEdges: 2 } });
  assert.strictEqual(tiny.ok, true);
  for (const id of tiny.pinnedIds) assert.ok(tiny.nodeIds.includes(id), 'pinned retained under tiny budget: ' + id);
  assert.ok(!tiny.record.trimmed.some((t) => tiny.pinnedIds.includes(t.nodeId)));
  const over = selectSubgraph(graph, { roots: ['claim:root-cve'], pinnedIds: r1.nodeIds, budget: { maxNodes: 1, maxEdges: 1 } });
  assert.strictEqual(over.ok, false);
  assert.strictEqual(over.code, 'PINNED_OVER_BUDGET');
});

test('M5 redaction: canary 0-hit on bytes + removed contentHash, exclusion proofs for every removed id', () => {
  const canaryA = canary('SECRET_A');
  const canaryB = canary('PII_B');
  const removedSeed = [
    fixtureNode('m:secret-mid', 'node with ' + canaryA, { provenance: { tokenNote: canaryA } }),
    fixtureNode('m:pii-mid', 'user phone holder', { provenance: { piiRef: canaryB } }),
  ];
  const base = makeGraph();
  const allNodes = base.nodes.concat(removedSeed).map((n, i) => Object.assign({}, n, { provenance: Object.assign({}, n.provenance, { idx: i }) }));
  // 让一个干净选入节点在被删节点 provenance 中引用其 id，触发污点闭包连带删除。
  allNodes.push(fixtureNode('zz:referencing-node', 'derived note', { provenance: { references: 'm:secret-mid' } }));
  const graph = { nodes: allNodes, edges: base.edges.concat([{ from: 'zz:referencing-node', to: 'claim:root-cve', type: 'supports', source: 'test' }]) };

  const built = proofPacket.buildProofPacket({
    graph,
    roots: ['claim:root-cve'],
    minimize: false,
    maxHops: 4,
    redactions: [
      { nodeId: 'm:secret-mid', reason: 'secret' },
      { nodeId: 'm:pii-mid', reason: 'pii' },
      { nodeId: 'aaa:below-all', reason: 'third-party' },
      { nodeId: 'zzz:above-all', reason: 'policy' },
    ],
    redactReason: 'policy',
    canaries: [canaryA, canaryB],
    createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  const p = built.packet;
  const bytes = Buffer.from(built.text, 'utf8');
  const allText = bytes.toString('utf8');

  for (const c of [canaryA, canaryB]) assert.strictEqual(allText.indexOf(c), -1, 'canary must have 0 hits in .ctxproof bytes');
  assert.deepStrictEqual(proofPacket.scanForLeaks(bytes, [canaryA, canaryB]), []);

  const removedIds = new Set(built.redactionReport.removedNodes);
  for (const id of ['m:secret-mid', 'm:pii-mid', 'aaa:below-all', 'zzz:above-all']) removedIds.add(id);
  assert.ok(removedIds.has('zz:referencing-node'), 'taint closure removes node referencing removed canary provenance');
  assert.ok(built.redactionReport.taintedCascadeIds.includes('zz:referencing-node'));

  const redactedById = new Map(p.redactions.map((r) => [r.nodeId, r]));
  const srcById = new Map(graph.nodes.map((n) => [n.id, proofPacket.normalizeNode(n)]));
  for (const id of removedIds) {
    const entry = redactedById.get(id);
    assert.ok(entry, 'every removed id has a redactions entry: ' + id);
    assert.ok(!p.nodes.some((n) => n.id === id), 'removed id not in packet.nodes');
    assert.ok(!p.edges.some((e) => e.from === id || e.to === id), 'removed id not in any delivered edge endpoint');
    // contentHash 不泄露
    const sourceNode = srcById.get(id);
    if (sourceNode) assert.strictEqual(allText.indexOf(sourceNode.contentHash), -1, 'removed contentHash must not appear');
    // 非包含证明经独立 merkle 模块验证通过
    const artRes = merkle.verifyProofArtifact(entry.exclusionProof, p.graphRoot, id, { leafCount: p.leafCount });
    assert.strictEqual(artRes.ok, true, id + ' merkle non-inclusion proof: ' + (artRes.reason || ''));
    assert.strictEqual(entry.exclusionProof.root, p.graphRoot);
    assert.strictEqual(entry.exclusionProof.leafCount, p.leafCount);
    // 未在 redactions 清单中公开声明内容的污点连带 ID 正文不泄漏（声明清单仅含 nodeId/reason/证明）
    if (!['m:secret-mid', 'm:pii-mid'].includes(id)) {
      assert.ok(!JSON.stringify({ nodes: p.nodes, edges: p.edges, frames: p.frames, sessions: p.sessions }).includes(id));
    }
  }

  // 整个包离线验证通过且 exclusion 检查在 checks 中
  const verified = proofVerify.verifyProofPacket(p);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified.errors));
  assert.ok(verified.checks.includes('exclusion') && verified.checks.includes('inclusion'));

  // 每个排除证明自身被篡改时离线验证失败
  const badEx = clone(p);
  badEx.redactions[0].exclusionProof.predecessor = null;
  badEx.redactions[0].exclusionProof.successor = null;
  const badRes = proofVerify.verifyProofPacket(badEx);
  assert.strictEqual(badRes.ok, false);
  assert.ok(badRes.errors.some((e) => e.code === 'EXCLUSION_INVALID'));

  // 交换 predecessor 与 successor（顺序倒置 / 不邻接）也必须拒绝
  const swapEx = clone(p);
  const redWithBoth = swapEx.redactions.find((r) => r.exclusionProof.predecessor && r.exclusionProof.successor);
  if (redWithBoth) {
    const ex = redWithBoth.exclusionProof;
    const tmpP = ex.predecessor; ex.predecessor = ex.successor; ex.successor = tmpP;
    assert.strictEqual(proofVerify.verifyProofPacket(swapEx).ok, false);
  }

  // 高敏模式：sourceGraphRoot / sourceLeafCount 置 null，包仍可完整离线验证
  const hidden = proofPacket.buildProofPacket({
    graph: makeGraph(), roots: ['claim:root-cve'], minimize: false,
    redactions: [{ nodeId: 'ev:support-b', reason: 'policy' }], hideSourceRoot: true, createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(hidden.ok, true);
  assert.strictEqual(hidden.packet.sourceGraphRoot, null);
  assert.strictEqual(hidden.packet.sourceLeafCount, null);
  assert.strictEqual(proofVerify.verifyProofPacket(hidden.packet).ok, true);
});

test('M5 redaction: frame/session/coverage/receipt taint escalates and is reported; canary hit blocks export', () => {
  const canaryF = canary('FRAME_BODY');
  const graph = makeGraph([
    fixtureNode('secret:db-password', 'db password note ' + canaryF, { evidenceStrength: 'weak' }),
    fixtureNode('ev:keep-me', 'clean support evidence'),
  ], [{ from: 'ev:keep-me', to: 'claim:root-cve', type: 'supports' }]);

  const cleanFrameId = 'frame_' + 'c'.repeat(24);
  const dirtyFrameId = 'frame_' + 'd'.repeat(24);
  const frames = [
    { body: { frameId: cleanFrameId, schema: 'context-frame/v1', pages: [{ pageId: 'pg_clean', kind: 'pinned', contentHash: 'sha256:' + 'a'.repeat(64) }] } },
    { body: { frameId: dirtyFrameId, schema: 'context-frame/v1', pages: [{ pageId: 'pg_dirty', kind: 'normal', text: 'leaked secret:db-password ' + canaryF }] } },
  ];
  const sessions = [
    { body: { taskId: 'task_' + '1'.repeat(12), schema: 'ctxsession/v1', note: 'clean session summary' } },
    { body: { taskId: 'task_' + '2'.repeat(12), schema: 'ctxsession/v1', note: 'mentions secret:db-password node id' } },
  ];
  // 让被删节点 id 也出现在 session 污点文本中：直接验证 bodyMentionsRemoved 的 id 边界匹配。
  const sessionWithId = { body: { taskId: 'task_' + '3'.repeat(12), schema: 'ctxsession/v1', note: 'ref secret:db-password here' } };
  const coverage = { schema: 'coverage-certificate/v1', frameId: dirtyFrameId, coveredBy: [] };
  const receipt = { schema: 'contextpocket-receipt/v1', bodySha256: 'sha256:' + 'b'.repeat(64), snapshotId: 'snap_x', memoryDigest: 'mem_x', verdict: 'GO' };

  const built = proofPacket.buildProofPacket({
    graph,
    roots: ['claim:root-cve'],
    minimize: false,
    frames,
    sessions: sessions.concat([sessionWithId]),
    coverage,
    receipts: [receipt],
    redactions: [{ nodeId: 'secret:db-password', reason: 'secret' }],
    canaries: [canaryF],
    createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  assert.strictEqual(built.redactionReport.frameTaintEscalated, true);
  assert.deepStrictEqual(built.redactionReport.droppedFrames, [dirtyFrameId]);
  assert.strictEqual(built.redactionReport.droppedCoverage, true);
  assert.deepStrictEqual(built.redactionReport.droppedSessionTaskIds, ['task_' + '2'.repeat(12), 'task_' + '3'.repeat(12)]);
  assert.ok(!built.packet.frames.some((f) => f.frameId === dirtyFrameId));
  assert.ok(built.packet.frames.some((f) => f.frameId === cleanFrameId));
  assert.strictEqual(built.packet.attestations.coverage, null);
  assert.strictEqual(built.packet.redactions.find((r) => r.nodeId === 'secret:db-password').reason, 'secret');
  assert.strictEqual(built.text.indexOf(canaryF), -1);
  assert.strictEqual(proofVerify.verifyProofPacket(built.packet).ok, true);

  // fail-closed：canary 出现在保留内容中时直接拒绝导出
  const leakBuild = proofPacket.buildProofPacket({
    graph: makeGraph(), roots: ['claim:root-cve'], minimize: false,
    canaries: ['clean evidence alpha'], createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(leakBuild.ok, false);
  assert.strictEqual(leakBuild.code, 'CANARY_LEAK');

  // 非法脱敏 reason 拒绝导出
  const badReason = proofPacket.buildProofPacket({
    graph: makeGraph(), roots: ['claim:root-cve'], redactions: [{ nodeId: 'ev:support-b', reason: 'oops' }],
  });
  assert.strictEqual(badReason.ok, false);
  assert.strictEqual(badReason.code, 'BAD_REDACTION');
});

test('M5 redaction: packet redactions list cross-check against contracts-40 validator when interior', () => {
  // 用 contracts-40 的字段级契约校验确认我们生成的 redaction 项形状合规（非边界项零错误）。
  const { validateProofPacket } = require('./contracts-40');
  const built = proofPacket.buildProofPacket({
    graph: makeGraph([fixtureNode('decision:middle-node', 'middle', { type: 'Decision', evidenceStrength: 'weak' })]),
    roots: ['claim:root-cve'], minimize: false, redactions: [{ nodeId: 'decision:middle-node', reason: 'pii' }],
    createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(built.ok, true);
  const r = built.packet.redactions[0];
  assert.deepStrictEqual(Object.keys(r).sort(), ['exclusionProof', 'nodeId', 'reason']);
  assert.ok(r.exclusionProof.predecessor && r.exclusionProof.successor, 'decision:middle-node is an interior id');
  assert.deepStrictEqual(validateProofPacket(built.packet), [], 'interior packet must satisfy reference contract validator');
  assert.strictEqual(proofVerify.verifyProofPacket(built.packet).ok, true);

  // 边界排除证明（predecessor/successor 允许 null）只在参考校验器上按旧策略报 EXCLUSION_INVALID，生产验证器接受。
  const boundary = proofPacket.buildProofPacket({
    graph: makeGraph([fixtureNode('zzz:boundary-node', 'boundary', { evidenceStrength: 'weak' })]),
    roots: ['claim:root-cve'], minimize: false, redactions: [{ nodeId: 'zzz:boundary-node', reason: 'policy' }],
    createdAt: '2026-06-10T12:00:00.000Z',
  });
  assert.strictEqual(boundary.ok, true);
  assert.strictEqual(boundary.packet.redactions[0].exclusionProof.successor, null);
  assert.strictEqual(proofVerify.verifyProofPacket(boundary.packet).ok, true);
  const boundaryErrors = validateProofPacket(boundary.packet);
  assert.ok(boundaryErrors.length > 0 && boundaryErrors.every((e) => e.code === 'EXCLUSION_INVALID'));
});
