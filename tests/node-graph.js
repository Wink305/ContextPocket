'use strict';

/**
 * 3.7 Node Graph v2：节点/边形状、3.6 legacy 映射、确定性与可重建。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, makeLinkedPocket, ROOT } = require('./harness');
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildNodeGraph, digestGraph, NODE_FIELDS, EDGE_FIELDS } = require(path.join(ROOT, 'lib', 'node-graph'));
const { deriveLinks } = require(path.join(ROOT, 'lib', 'links-core'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

function graphOf(pocketDir) {
  return buildNodeGraph(pocketDir, { snapshot: createSnapshot(pocketDir) });
}

function nodeById(graph, id) {
  return graph.nodes.find((node) => node.id === id);
}

test('node graph: every node carries the standard fields and a legacy id where one exists', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-shape');
  const graph = graphOf(pocketDir);

  assert.strictEqual(graph.schema, 'node-graph/v2');
  assert.ok(graph.nodes.length > 0);
  for (const node of graph.nodes) {
    for (const field of NODE_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(node, field), `${node.id} 缺字段 ${field}`);
    }
    assert.match(node.contentHash, /^sha256:[0-9a-f]{64}$/, `${node.id} 的 contentHash 形状不对`);
  }

  // Event 保留 legacyId：旧图 ID 不能被替换，否则 recall / why / graph 全断。
  const t1 = nodeById(graph, 'event:T1');
  assert.ok(t1, 'Event:T1 必须存在');
  assert.strictEqual(t1.type, 'Event');
  assert.strictEqual(t1.legacyId, 'T1');
  assert.strictEqual(t1.provenance.legacyId, 'T1');

  const adr = nodeById(graph, 'event:adr:ADR-1');
  assert.ok(adr);
  assert.strictEqual(adr.legacyId, 'adr:ADR-1');

  // File 节点直接沿用旧 ID，方便既有查询继续按 file: 前缀定位。
  assert.ok(nodeById(graph, 'file:src/a.ts'));
  assert.strictEqual(nodeById(graph, 'file:src/a.ts').legacyId, 'file:src/a.ts');

  // Claim 复用 memory-ir 的 claim ID。
  const claims = graph.nodes.filter((node) => node.type === 'Claim');
  assert.ok(claims.length > 0);
  const irClaimIds = new Set(createSnapshot(pocketDir).ir.assertions.map((item) => item.id));
  for (const claim of claims) assert.ok(irClaimIds.has(claim.id), `${claim.id} 不是 IR 的 claim ID`);
});

test('node graph: edges carry source, evidence strength and scope, and cover the required types', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-edges');
  const graph = graphOf(pocketDir);

  for (const edge of graph.edges) {
    for (const field of EDGE_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(edge, field), `${edge.type} 缺字段 ${field}`);
    }
    assert.ok(edge.source, `${edge.type} ${edge.from}→${edge.to} 缺 source`);
    assert.ok(['strong', 'weak', 'inferred', 'verified'].includes(edge.evidenceStrength),
      `${edge.type} 的 evidenceStrength 不在枚举内: ${edge.evidenceStrength}`);
    assert.ok(edge.scope, `${edge.type} ${edge.from}→${edge.to} 缺 scope`);
  }

  const types = new Set(graph.edges.map((edge) => edge.type));
  assert.ok(types.has('supports'), 'Event → Claim 的 supports 边必须存在');
  assert.ok(types.has('affects'), 'Event → File 的 affects 边必须存在');
  assert.ok(types.has('corrects'), 'T2 Corrects T1 必须投影成 corrects 边');
  assert.ok(types.has('supersedes'), 'ADR-2 Supersedes ADR-1 必须投影成 supersedes 边');

  // corrects 的方向：更正者 → 被更正者。
  const correction = graph.edges.find((edge) =>
    edge.type === 'corrects' && edge.from === 'event:T2' && edge.to === 'event:T1');
  assert.ok(correction, JSON.stringify(graph.edges.filter((e) => e.type === 'corrects')));
  assert.strictEqual(correction.source, 'log.md');
});

test('node graph: refutes comes from explicit contradiction and weak evidence stays weak', () => {
  const { pocketDir } = makePocket('node-graph-refutes');
  fs.writeFileSync(path.join(pocketDir, 'knowledge.md'), [
    '# Knowledge',
    '',
    '## K1 · 缓存策略 · [arch]',
    '- Sources: T1',
    '- Status: active',
    '- Confidence: normal',
    '',
    '### Facts',
    '- 进程内缓存足够',
    '',
    '## K2 · 缓存策略反例 · [arch]',
    '- Sources: T1',
    '- Status: active',
    '- Confidence: normal',
    '- Conflicts: K1',
    '',
    '### Facts',
    '- 多实例下进程内缓存不一致',
    '',
  ].join('\n'));
  writer.appendLogBlock(pocketDir, {
    gist: '初版',
    tags: ['arch'],
    user: ['先做缓存'],
    action: ['修改 src/cache.js — 进程内缓存'],
    conflictCheck: false,
  });

  const graph = graphOf(pocketDir);
  const refute = graph.edges.find((edge) => edge.type === 'refutes');
  assert.ok(refute, JSON.stringify(graph.edges.filter((edge) => edge.type === 'refutes')));
  assert.strictEqual(refute.evidenceStrength, 'weak', '矛盾是弱证据，不能当成证明');
});

test('node graph: deterministic bytes and rebuildable after deleting every cache', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-determinism');
  const first = graphOf(pocketDir);
  const second = graphOf(pocketDir);
  assert.strictEqual(digestGraph(first), digestGraph(second));

  // 删掉所有派生缓存后重建：结果必须逐字节相同（图是纯派生投影）。
  const assets = path.join(pocketDir, 'assets');
  if (fs.existsSync(assets)) {
    for (const entry of fs.readdirSync(assets)) {
      fs.unlinkSync(path.join(assets, entry));
    }
  }
  const rebuilt = graphOf(pocketDir);
  assert.strictEqual(digestGraph(rebuilt), digestGraph(first));
  assert.strictEqual(JSON.stringify(rebuilt.nodes), JSON.stringify(first.nodes));
  assert.strictEqual(JSON.stringify(rebuilt.edges), JSON.stringify(first.edges));
});

test('node graph: legacy graph is unchanged by the projection', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-legacy');
  const before = deriveLinks(pocketDir);
  graphOf(pocketDir);
  const after = deriveLinks(pocketDir);
  assert.strictEqual(JSON.stringify(after.nodes), JSON.stringify(before.nodes));
  assert.strictEqual(JSON.stringify(after.edges), JSON.stringify(before.edges));
});

test('node graph: a contract adds a Contract node and explicit veto violations only', () => {
  const { pocketDir } = makePocket('node-graph-contract');
  writer.appendLogBlock(pocketDir, {
    gist: '禁止写密钥',
    tags: ['veto'],
    user: ['不要记录密钥'],
    action: ['修改 src/a.js — 脱敏'],
    conflictCheck: false,
  });
  const snapshot = createSnapshot(pocketDir);
  const contract = {
    task: '改认证',
    snapshotId: snapshot.snapshotId,
    verdict: 'GO',
    reasonCodes: [],
    hardConstraints: [{
      claimId: 'T1:veto', kind: 'veto', source: 'log.md#T1', eventId: 'T1',
    }],
  };
  const graph = buildNodeGraph(pocketDir, { snapshot, contract });
  const contractNode = graph.nodes.find((node) => node.type === 'Contract');
  assert.ok(contractNode, '带契约时必须出现 Contract 节点');
  assert.strictEqual(contractNode.scope, 'task');

  const violations = graph.edges.filter((edge) => edge.type === 'violates');
  assert.strictEqual(violations.length, 1);
  assert.strictEqual(violations[0].from, 'event:T1');
  assert.strictEqual(violations[0].to, contractNode.id);

  // 没有显式验证证据时，verifies 边一条都不该凭空出现。
  assert.strictEqual(graph.edges.filter((edge) => edge.type === 'verifies').length, 0);
});

test('node graph: node fields are ordered and stable for JSON consumers', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-order');
  const graph = graphOf(pocketDir);
  const first = graph.nodes[0];
  assert.deepStrictEqual(Object.keys(first), NODE_FIELDS);
  const edge = graph.edges[0];
  assert.deepStrictEqual(Object.keys(edge), EDGE_FIELDS);
  // 排序契约：节点按 id，边按 type/from/to。
  const ids = graph.nodes.map((node) => node.id);
  assert.deepStrictEqual(ids, ids.slice().sort());
});
