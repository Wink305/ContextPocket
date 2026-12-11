'use strict';

/**
 * 证明工件锁（3.8 P0 探针 · 第 4 步）
 *
 * 覆盖 shared/merkle.js：工件构造、离线验证、拒绝清单。
 *
 * 重点是**离线**：验证方只有 `graphRoot` + 工件 + `nodeId`，
 * 没有图、没有口袋、没有时钟，工件里也没有任何正文。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const merkle = require(path.join(ROOT, 'shared', 'merkle'));
const primitives = require(path.join(ROOT, 'shared', 'graph-primitives'));

function node(id, extra) {
  return Object.assign({ id, type: 'Event', label: id }, extra || {});
}

function graph() {
  return {
    nodes: ['event:T1', 'event:T2', 'event:T3', 'file:a.js', 'file:b.js']
      .map((id) => node(id, id.indexOf('file:') === 0 ? { type: 'File' } : null)),
    edges: [
      { from: 'event:T1', to: 'file:a.js', type: 'affects' },
      { from: 'event:T1', to: 'file:b.js', type: 'supports' },
      { from: 'event:T2', to: 'event:T1', type: 'supersedes' },
    ],
  };
}

function mutate(artifact) {
  return JSON.parse(JSON.stringify(artifact));
}

// ============================================================
// 构造
// ============================================================

test('proof: inclusion artifacts carry schema, versions, root and leaf count', () => {
  const g = graph();
  const artifact = merkle.buildInclusionProof(g, 'event:T2');
  assert.strictEqual(artifact.schema, 'graph-proof/v1');
  assert.strictEqual(artifact.canonicalization, primitives.CANONICALIZATION_VERSION);
  assert.strictEqual(artifact.graphSchema, primitives.GRAPH_SCHEMA);
  assert.strictEqual(artifact.kind, 'inclusion');
  assert.strictEqual(artifact.nodeId, 'event:T2');
  assert.strictEqual(artifact.leafCount, 5);
  assert.strictEqual(artifact.root, merkle.graphRootOf(g).root);
  assert.ok(Array.isArray(artifact.siblings));
});

test('proof: exclusion artifacts carry the bracketing neighbours', () => {
  const artifact = merkle.buildExclusionProof(graph(), 'event:T1a');
  assert.strictEqual(artifact.kind, 'exclusion');
  assert.strictEqual(artifact.predecessor.nodeId, 'event:T1');
  assert.strictEqual(artifact.successor.nodeId, 'event:T2');
  assert.strictEqual(artifact.successor.index, artifact.predecessor.index + 1);
});

test('proof: artifacts never carry node content', () => {
  const g = graph();
  const inclusion = merkle.buildInclusionProof(g, 'event:T1');
  const exclusion = merkle.buildExclusionProof(g, 'event:T9');
  const text = JSON.stringify([inclusion, exclusion]);
  assert.ok(text.indexOf('"label"') === -1, 'labels must not travel with a proof');
  assert.ok(text.indexOf('"source"') === -1, 'sources must not travel with a proof');
  assert.ok(text.indexOf('"provenance"') === -1, 'provenance must not travel with a proof');
});

// ============================================================
// 离线验证
// ============================================================

test('proof: every inclusion artifact verifies offline against the graph root', () => {
  const g = graph();
  const root = merkle.graphRootOf(g).root;
  for (const item of g.nodes) {
    const artifact = merkle.buildInclusionProof(g, item.id);
    const result = merkle.verifyProofArtifact(artifact, root, item.id);
    assert.strictEqual(result.ok, true, item.id + ': ' + (result.reason || ''));
  }
});

test('proof: exclusion artifacts verify for absent ids, including both ends of the order', () => {
  const g = graph();
  const root = merkle.graphRootOf(g).root;
  for (const absent of ['event:T0', 'event:T1a', 'event:T2a', 'file:c.js', 'zzz', 'A']) {
    const artifact = merkle.buildExclusionProof(g, absent);
    const result = merkle.verifyProofArtifact(artifact, root, absent);
    assert.strictEqual(result.ok, true, absent + ': ' + (result.reason || ''));
  }
});

test('proof: verification survives a JSON round trip', () => {
  const g = graph();
  const root = merkle.graphRootOf(g).root;
  const artifact = JSON.parse(JSON.stringify(merkle.buildInclusionProof(g, 'file:b.js')));
  assert.strictEqual(merkle.verifyProofArtifact(artifact, root).ok, true);
});

test('proof: a batch mixes inclusion and exclusion artifacts for one root', () => {
  const g = graph();
  const batch = merkle.buildProofBatch(g, ['event:T1', 'file:a.js', 'event:T99']);
  assert.strictEqual(batch.root, merkle.graphRootOf(g).root);
  assert.strictEqual(batch.leafCount, 5);
  assert.deepStrictEqual(batch.proofs.map((proof) => proof.kind),
    ['inclusion', 'inclusion', 'exclusion']);
  for (const proof of batch.proofs) {
    assert.strictEqual(merkle.verifyProofArtifact(proof, batch.root, proof.nodeId).ok, true);
  }
});

// ============================================================
// 拒绝清单
// ============================================================

test('proof: a foreign root, node id or schema is refused', () => {
  const g = graph();
  const root = merkle.graphRootOf(g).root;
  const artifact = merkle.buildInclusionProof(g, 'event:T1');

  const foreignRoot = 'sha256:' + '0'.repeat(64);
  assert.strictEqual(merkle.verifyProofArtifact(artifact, foreignRoot).code, 'E_PROOF_ROOT_MISMATCH');

  assert.strictEqual(merkle.verifyProofArtifact(artifact, root, 'event:T2').code, 'E_PROOF_NODE_MISMATCH');

  const oldSchema = mutate(artifact);
  oldSchema.schema = 'graph-proof/v0';
  assert.strictEqual(merkle.verifyProofArtifact(oldSchema, root).code, 'E_PROOF_VERSION');

  const oldCanon = mutate(artifact);
  oldCanon.canonicalization = 'canonicalization/v0';
  assert.strictEqual(merkle.verifyProofArtifact(oldCanon, root).code, 'E_PROOF_VERSION');

  const oldGraph = mutate(artifact);
  oldGraph.graphSchema = 'node-graph/v2';
  assert.strictEqual(merkle.verifyProofArtifact(oldGraph, root).code, 'E_PROOF_VERSION');

  assert.strictEqual(merkle.verifyProofArtifact(null, root).code, 'E_PROOF_MALFORMED');
  assert.strictEqual(merkle.verifyProofArtifact(mutate(Object.assign({}, artifact, { kind: 'nope' })), root).code,
    'E_PROOF_MALFORMED');
});

test('proof: tampering with any part of the artifact is caught', () => {
  const g = graph();
  const info = merkle.graphRootOf(g);
  const root = info.root;
  const good = merkle.buildInclusionProof(g, 'event:T2');
  assert.strictEqual(merkle.verifyProofArtifact(good, root, 'event:T2', { leafCount: info.leafCount }).ok, true);

  const tamperings = [
    (a) => { a.leafHash = 'sha256:' + '1'.repeat(64); },
    (a) => { a.siblings[0] = 'sha256:' + '2'.repeat(64); },
    (a) => { a.index = a.index + 1; },
    (a) => { a.siblings = a.siblings.slice(1); },
    (a) => { a.siblings = a.siblings.concat(['sha256:' + '3'.repeat(64)]); },
    // leafCount 是元数据，证明本身不绑定它：必须由调用方给出期望值来比对。
    (a) => { a.leafCount = a.leafCount + 1; },
  ];
  for (const tamper of tamperings) {
    const broken = mutate(good);
    tamper(broken);
    const result = merkle.verifyProofArtifact(broken, root, 'event:T2', { leafCount: info.leafCount });
    assert.strictEqual(result.ok, false, 'tampering must be caught: ' + JSON.stringify(broken));
  }
});

test('proof: a path longer or shorter than the tree height is refused', () => {
  const g = graph();
  const root = merkle.graphRootOf(g).root;
  const artifact = merkle.buildInclusionProof(g, 'event:T1');
  const tooLong = mutate(artifact);
  tooLong.siblings = tooLong.siblings.concat(['sha256:' + '4'.repeat(64)]);
  assert.strictEqual(merkle.verifyProofArtifact(tooLong, root).code, 'E_PROOF_MALFORMED');

  const tooShort = mutate(artifact);
  tooShort.siblings = tooShort.siblings.slice(1);
  assert.strictEqual(merkle.verifyProofArtifact(tooShort, root).code, 'E_PROOF_MALFORMED');

  const badIndex = mutate(artifact);
  badIndex.index = 99;
  assert.strictEqual(merkle.verifyProofArtifact(badIndex, root).code, 'E_PROOF_MALFORMED');
});

test('proof: a single-leaf and an empty graph still produce verifiable artifacts', () => {
  const single = { nodes: [node('event:T1')], edges: [] };
  const singleRoot = merkle.graphRootOf(single).root;
  const singleProof = merkle.buildInclusionProof(single, 'event:T1');
  assert.strictEqual(singleProof.siblings.length, 0);
  assert.strictEqual(merkle.verifyProofArtifact(singleProof, singleRoot).ok, true);

  const empty = { nodes: [], edges: [] };
  const emptyRoot = merkle.graphRootOf(empty).root;
  const emptyProof = merkle.buildExclusionProof(empty, 'event:T1');
  assert.strictEqual(emptyProof.predecessor, null);
  assert.strictEqual(emptyProof.successor, null);
  // 空图上的非包含证明没有邻居可夹逼 —— 只能由 root 一致来支撑，这里明确拒绝。
  assert.strictEqual(merkle.verifyProofArtifact(emptyProof, emptyRoot).ok, false);
});

test('proof: asking for an exclusion proof for a present id is an error, not a silent lie', () => {
  assert.throws(() => merkle.buildExclusionProof(graph(), 'event:T1'),
    (e) => e.code === 'E_CANON_UNSUPPORTED');
  assert.throws(() => merkle.buildInclusionProof(graph(), 'event:T99'),
    (e) => e.code === 'E_CANON_NOT_FOUND');
});
