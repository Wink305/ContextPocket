'use strict';

/**
 * 图原语锁（3.8 P0 探针 · 第 2 步）
 *
 * 覆盖 shared/graph-primitives.js 里除规范化以外的部分：
 * 叶哈希、Merkle 根、包含 / 非包含证明、有界 BFS、引用解析、排序。
 *
 * 规范化本身由 tests/canonicalization.js 锁（19 组黄金向量）。
 * 这里的重点是**顺序无关性**与**证明可离线验证**：
 *   - 同一份出边集合无论以什么顺序传进来，叶哈希必须相同；
 *   - 给 root + proof + nodeId 就够验证，不需要图、不需要口袋、不需要时钟；
 *   - 预算用完时必须报 truncated，而不是把裁剪过的结果当成事实。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const p = require(path.join(ROOT, 'shared', 'graph-primitives'));

const PREFIX_NODE = 0x01;

function node(id, extra) {
  return Object.assign({ id, type: 'Event', label: id }, extra || {});
}

function edge(from, to, type, extra) {
  return Object.assign({ from, to, type: type || 'affects' }, extra || {});
}

function h(input) {
  return p.sha256Buffer(input);
}

/** 独立重算一层 Merkle：故意不复用 merkleRoot 的循环，只写「规格里的那一句」。 */
function pair(left, right) {
  return h(Buffer.concat([Buffer.from([PREFIX_NODE]), left, right]));
}

// ============================================================
// 叶哈希
// ============================================================

test('primitives: leaf hash does not depend on the order out-edges arrive in', () => {
  const turn = node('event:T1');
  const edges = [
    edge('event:T1', 'file:b.js'),
    edge('event:T1', 'file:a.js', 'supports'),
    edge('event:T1', 'file:c.js', 'affects', { evidenceStrength: 'weak' }),
  ];
  const forward = p.nodeLeafHash(turn, edges);
  const reversed = p.nodeLeafHash(turn, edges.slice().reverse());
  const rotated = p.nodeLeafHash(turn, [edges[1], edges[2], edges[0]]);
  assert.strictEqual(forward, reversed);
  assert.strictEqual(forward, rotated);
});

test('primitives: leaf hash changes when the node or any of its out-edges changes', () => {
  const turn = node('event:T1');
  const edges = [edge('event:T1', 'file:a.js')];
  const base = p.nodeLeafHash(turn, edges);

  assert.notStrictEqual(p.nodeLeafHash(node('event:T1', { label: 'different' }), edges), base,
    'label change must change the leaf');
  assert.notStrictEqual(p.nodeLeafHash(node('event:T1', { status: 'ended' }), edges), base,
    'status change must change the leaf');
  assert.notStrictEqual(p.nodeLeafHash(turn, [edge('event:T1', 'file:a.js', 'supports')]), base,
    'edge type change must change the leaf');
  assert.notStrictEqual(
    p.nodeLeafHash(turn, [edge('event:T1', 'file:a.js', 'affects', { evidenceStrength: 'weak' })]),
    base, 'edge evidence change must change the leaf');
  assert.notStrictEqual(p.nodeLeafHash(turn, []), base, 'dropping an out-edge must change the leaf');
  assert.notStrictEqual(p.nodeLeafHash(turn, edges.concat([edge('event:T1', 'file:b.js')])), base,
    'adding an out-edge must change the leaf');
});

test('primitives: in-edges do not affect a leaf — a node is identified by itself plus what it points at', () => {
  const turn = node('event:T1');
  const other = node('event:T2');
  const out = [edge('event:T1', 'file:a.js')];
  const leafOf = (leaves, id) => leaves.find((leaf) => leaf.id === id).hash;

  // buildLeaves 按 edge.from 分组，所以别的节点指过来的边永远不会落进 event:T1 的出边表。
  const withoutIncoming = p.buildLeaves([turn, other], out);
  const withIncoming = p.buildLeaves([turn, other], out.concat([edge('event:T2', 'event:T1')]));

  assert.strictEqual(leafOf(withoutIncoming, 'event:T1'), leafOf(withIncoming, 'event:T1'),
    'an incoming edge must not change this node\'s leaf');
  assert.notStrictEqual(leafOf(withoutIncoming, 'event:T2'), leafOf(withIncoming, 'event:T2'),
    'the source node\'s own leaf does change');
});

test('primitives: node CAS key is the content hash and differs from the leaf hash', () => {
  const turn = node('event:T1');
  assert.strictEqual(p.nodeCasKey(turn), p.nodeCasKey(node('event:T1')));
  assert.notStrictEqual(p.nodeCasKey(turn), p.nodeLeafHash(turn, []));
  assert.notStrictEqual(p.nodeCasKey(turn), p.nodeCasKey(node('event:T1', { label: 'other' })));
});

// ============================================================
// Merkle 根
// ============================================================

test('primitives: a single leaf is its own root', () => {
  const leaf = p.nodeLeafHash(node('event:T1'), []);
  assert.strictEqual(p.merkleRoot([leaf]), leaf);
});

test('primitives: the root follows the documented pairing, including odd leaf counts', () => {
  const leaves = ['event:T1', 'event:T2', 'event:T3'].map((id) => p.nodeLeafHash(node(id), []));
  const l0 = p.fromDigest(leaves[0]);
  const l1 = p.fromDigest(leaves[1]);
  const l2 = p.fromDigest(leaves[2]);

  assert.strictEqual(p.merkleRoot(leaves.slice(0, 2)), p.toDigest(pair(l0, l1)));
  // 奇数：最后一个叶子与自己配对
  assert.strictEqual(p.merkleRoot(leaves), p.toDigest(pair(pair(l0, l1), pair(l2, l2))));
  // 4 个：完全二叉
  const l3 = p.fromDigest(p.nodeLeafHash(node('event:T4'), []));
  const four = leaves.concat([p.toDigest(l3)]);
  assert.strictEqual(p.merkleRoot(four), p.toDigest(pair(pair(l0, l1), pair(l2, l3))));
});

test('primitives: the empty graph has a root, and it is the frozen one', () => {
  assert.strictEqual(p.merkleRoot([]), p.toDigest(h(Buffer.from([0x00]))));
  assert.strictEqual(p.merkleRoot([]), 'sha256:6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d');
});

test('primitives: leaf order is by node id, so buildLeaves output does not depend on input order', () => {
  const nodes = [node('event:T3'), node('event:T1'), node('event:T2')];
  const edges = [edge('event:T1', 'event:T2'), edge('event:T2', 'event:T3')];
  const forward = p.buildLeaves(nodes, edges);
  const shuffled = p.buildLeaves(nodes.slice().reverse(), edges.slice().reverse());
  assert.deepStrictEqual(forward, shuffled);
  assert.deepStrictEqual(forward.map((leaf) => leaf.id), ['event:T1', 'event:T2', 'event:T3']);
  assert.strictEqual(p.graphRootOf(nodes, edges), p.graphRootOf(nodes.slice().reverse(), edges.slice().reverse()));
});

// ============================================================
// 证明
// ============================================================

function sampleGraph() {
  const nodes = ['event:T1', 'event:T2', 'event:T3', 'file:a.js', 'file:b.js']
    .map((id) => node(id, id.startsWith('file:') ? { type: 'File' } : null));
  const edges = [
    edge('event:T1', 'file:a.js'),
    edge('event:T1', 'file:b.js', 'supports'),
    edge('event:T2', 'event:T1', 'supersedes'),
  ];
  return { nodes, edges, leaves: p.buildLeaves(nodes, edges) };
}

test('primitives: every inclusion proof verifies against the graph root', () => {
  const { leaves } = sampleGraph();
  const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));
  for (let i = 0; i < leaves.length; i++) {
    const proof = p.inclusionProof(leaves, leaves[i].id);
    assert.strictEqual(proof.kind, 'inclusion');
    assert.strictEqual(proof.index, i);
    assert.strictEqual(proof.root, root);
    assert.strictEqual(p.verifyProof(proof, root), true, 'proof for ' + leaves[i].id + ' must verify');
  }
});

test('primitives: inclusion proofs verify for odd and even leaf counts', () => {
  for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const leaves = [];
    for (let i = 0; i < count; i++) {
      leaves.push({ id: 'event:T' + (i + 1), hash: p.nodeLeafHash(node('event:T' + (i + 1)), []) });
    }
    const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));
    for (const leaf of leaves) {
      assert.strictEqual(p.verifyProof(p.inclusionProof(leaves, leaf.id), root), true,
        'count=' + count + ' id=' + leaf.id);
    }
  }
});

test('primitives: a tampered inclusion proof never verifies', () => {
  const { leaves } = sampleGraph();
  const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));
  const good = p.inclusionProof(leaves, 'event:T2');
  assert.strictEqual(p.verifyProof(good, root), true);

  const wrongRoot = p.merkleRoot([p.nodeLeafHash(node('event:T1'), []), p.nodeLeafHash(node('x'), [])]);
  assert.strictEqual(p.verifyProof(good, wrongRoot), false, 'a foreign root must not verify');

  const badLeaf = Object.assign({}, good, { leafHash: p.nodeLeafHash(node('other'), []) });
  assert.strictEqual(p.verifyProof(badLeaf, root), false, 'a swapped leaf must not verify');

  const badSibling = Object.assign({}, good, {
    siblings: good.siblings.map((digest, i) => (i === 0 ? p.nodeLeafHash(node('zzz'), []) : digest)),
  });
  assert.strictEqual(p.verifyProof(badSibling, root), false, 'a swapped sibling must not verify');

  const badIndex = Object.assign({}, good, { index: good.index + 1 });
  assert.strictEqual(p.verifyProof(badIndex, root), false, 'a shifted index must not verify');

  const truncated = Object.assign({}, good, { siblings: good.siblings.slice(1) });
  assert.strictEqual(p.verifyProof(truncated, root), false, 'a shortened path must not verify');
});

test('primitives: exclusion proofs verify for absent ids and refuse present ones', () => {
  const { leaves } = sampleGraph();
  const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));

  for (const absent of ['event:T0', 'event:T1a', 'event:T2a', 'file:c.js', 'zzz']) {
    const proof = p.exclusionProof(leaves, absent);
    assert.strictEqual(proof.kind, 'exclusion');
    assert.strictEqual(proof.root, root);
    assert.strictEqual(p.verifyProof(proof, root), true, 'exclusion of ' + absent + ' must verify');
  }

  assert.throws(() => p.exclusionProof(leaves, 'event:T1'), (e) => e.code === 'E_CANON_UNSUPPORTED');
});

test('primitives: an exclusion proof fails when the neighbours are not adjacent', () => {
  const leaves = [
    { id: 'event:T1', hash: p.nodeLeafHash(node('event:T1'), []) },
    { id: 'event:T2', hash: p.nodeLeafHash(node('event:T2'), []) },
    { id: 'event:T4', hash: p.nodeLeafHash(node('event:T4'), []) },
  ];
  const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));
  const genuine = p.exclusionProof(leaves, 'event:T3');
  assert.strictEqual(p.verifyProof(genuine, root), true);

  // 把前驱换成 T1、保留后继 T4：中间藏着 T2，夹逼就不成立了。
  const forged = Object.assign({}, genuine, {
    predecessor: p.inclusionProof(leaves, 'event:T1'),
  });
  assert.strictEqual(p.verifyProof(forged, root), false, 'non-adjacent neighbours must not verify');
});

test('primitives: proof verification is offline — it needs nothing but root and proof', () => {
  const { leaves } = sampleGraph();
  const root = p.merkleRoot(leaves.map((leaf) => leaf.hash));
  const proof = JSON.parse(JSON.stringify(p.inclusionProof(leaves, 'file:a.js')));
  // 证明是可序列化的：过一遍 JSON 之后依然验得过。
  assert.strictEqual(p.verifyProof(proof, root), true);
  assert.strictEqual(p.verifyProof(proof, root), true);
});

test('primitives: verifyProof rejects malformed input instead of throwing', () => {
  assert.strictEqual(p.verifyProof(null, 'sha256:' + '0'.repeat(64)), false);
  assert.strictEqual(p.verifyProof({}, 'sha256:' + '0'.repeat(64)), false);
  assert.strictEqual(p.verifyProof({ kind: 'unknown' }, 'sha256:' + '0'.repeat(64)), false);
  assert.strictEqual(p.verifyProof({ kind: 'inclusion', index: 0, leafHash: 'nope', siblings: [] },
    'sha256:' + '0'.repeat(64)), false);
  assert.strictEqual(p.verifyProof({ kind: 'inclusion', index: -1, leafHash: 'sha256:' + '0'.repeat(64), siblings: [] },
    'sha256:' + '0'.repeat(64)), false);
  assert.strictEqual(p.verifyProof({ kind: 'exclusion', nodeId: 'x', predecessor: null, successor: null },
    'sha256:' + '0'.repeat(64)), false);
});

// ============================================================
// 有界 BFS
// ============================================================

test('primitives: bfs order depends only on the graph, not on adjacency insertion order', () => {
  const adjacency = {
    'event:T1': ['event:T3', 'event:T2'],
    'event:T2': ['file:b.js', 'file:a.js'],
    'event:T3': [],
  };
  const forward = p.bfs(adjacency, 'event:T1');
  const shuffled = p.bfs({
    'event:T3': [],
    'event:T2': ['file:a.js', 'file:b.js'],
    'event:T1': ['event:T2', 'event:T3'],
  }, 'event:T1');
  assert.deepStrictEqual(forward.order, shuffled.order);
  assert.deepStrictEqual(forward.order, ['event:T1', 'event:T2', 'event:T3', 'file:a.js', 'file:b.js']);
  assert.strictEqual(forward.truncated, false);
  assert.strictEqual(forward.visitedNodes, 5);
});

test('primitives: bfs honours maxDepth, maxNodes and maxEdges and reports truncation', () => {
  const adjacency = {
    'event:T1': ['event:T2', 'event:T3'],
    'event:T2': ['file:a.js'],
    'event:T3': ['file:b.js'],
  };
  const depth1 = p.bfs(adjacency, 'event:T1', { maxDepth: 1 });
  assert.deepStrictEqual(depth1.order, ['event:T1', 'event:T2', 'event:T3']);
  assert.strictEqual(depth1.truncated, false, 'a depth cap that stops cleanly is not truncation');

  const nodes2 = p.bfs(adjacency, 'event:T1', { maxNodes: 2 });
  assert.strictEqual(nodes2.order.length, 2);
  assert.strictEqual(nodes2.truncated, true, 'a node cap must report truncation');

  const edges1 = p.bfs(adjacency, 'event:T1', { maxEdges: 1 });
  assert.strictEqual(edges1.truncated, true, 'an edge cap must report truncation');
  assert.strictEqual(edges1.visitedEdges, 2, 'the edge that crossed the budget is counted');
});

test('primitives: bfs never revisits a node, even in a cyclic graph', () => {
  const cyclic = { a: ['b'], b: ['c'], c: ['a'] };
  const result = p.bfs(cyclic, 'a');
  assert.deepStrictEqual(result.order, ['a', 'b', 'c']);
  assert.strictEqual(result.truncated, false);
});

test('primitives: bfs handles an isolated start and a Map adjacency', () => {
  const isolated = p.bfs({}, 'lonely');
  assert.deepStrictEqual(isolated.order, ['lonely']);
  assert.strictEqual(isolated.truncated, false);

  const asMap = p.bfs(new Map([['a', ['b']], ['b', []]]), 'a');
  assert.deepStrictEqual(asMap.order, ['a', 'b']);
  assert.strictEqual(asMap.depthByNode.b, 1);
});
