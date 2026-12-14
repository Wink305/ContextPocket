'use strict';

/**
 * graph-retrieval/v1 差分与黄金向量（3.9 M2 后半）
 *
 * 这一层要回答两个问题，缺一不可：
 *   1. 快档自己算得对不对 —— 黄金向量逐条对齐（命中 / 缺失 / 歧义 / 碰撞 / 邻接字节）；
 *   2. 快档有没有**悄悄换答案** —— 同一张图上，快档与全量真值路径的七查询业务载荷
 *      必须逐字相同，只有审计字段（plan.mode / stats.retrievalBytes / fallback）不同。
 *
 * 期望值只从 `tests/fixtures/retrieval/golden-vectors.json` 读，生产实现不许 require
 * `locator-reference.js` —— 否则就是自己证明自己对。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makeLinkedPocket, ROOT } = require('./harness');

const fixtures = require(path.join(__dirname, 'fixtures', 'retrieval', 'generate.js'));
const retrieval = require(path.join(ROOT, 'lib', 'graph-retrieval'));
const bridge = require(path.join(ROOT, 'lib', 'graph-store-bridge'));
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));
const { snapshotIdentity } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

const GOLDEN = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'retrieval', 'golden-vectors.json'), 'utf8'));

/** 快档与真值共有的业务载荷：这些字段必须逐字相同，否则就不是优化而是换了答案。 */
const PAYLOAD_FIELDS = ['nodes', 'edges', 'complete', 'truncated', 'reason', 'covered', 'omissions', 'path', 'pathEdges'];

function payloadOf(result) {
  const out = {};
  for (const field of PAYLOAD_FIELDS) {
    if (result[field] !== undefined) out[field] = result[field];
  }
  return out;
}

/** 真实口袋的 retrieval 绑定：与 CLI / MCP 取绑定值的方式完全一致。 */
function bindingsOf(pocketDir, graph) {
  const read = bridge.readStore(pocketDir);
  assert.strictEqual(read.status, 'fresh', 'store 必须先写出且是 fresh，才能绑定快档');
  return {
    baseGraphRoot: read.manifest.graphRoot,
    baseStoreManifestHash: bridge.storeManifestHashOf(read.manifest),
    sourceSnapshotHash: snapshotIdentity(pocketDir).memoryDigest,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
  };
}

test('graph-retrieval: frozen golden vectors match the production locator', () => {
  assert.strictEqual(GOLDEN.schema, 'graph-retrieval/v1');
  assert.strictEqual(GOLDEN.locator.capacity, retrieval.PAGE_CAPACITY);
  assert.strictEqual(GOLDEN.locator.pageRecordBytes, retrieval.PAGE_RECORD_BYTES);
  assert.strictEqual(GOLDEN.locator.entryBytes, retrieval.ENTRY_BYTES);

  for (const scale of GOLDEN.scales) {
    const graph = fixtures.buildGraph(scale.nodeCount, fixtures.SEED);
    const ids = graph.nodes.map((node) => node.id);
    const buffer = retrieval.encodeLocator(ids);

    // 布局：8B 文件头 + 每页 24B 记录 + 每页容量 × 12B 条目（末页按满页预留）。
    assert.strictEqual(buffer.length, 8 + scale.pageCount * (retrieval.PAGE_RECORD_BYTES + retrieval.PAGE_CAPACITY * retrieval.ENTRY_BYTES),
      'scale ' + scale.nodeCount + ': locator.bin 长度与冻结布局不符');
    assert.strictEqual(scale.locatorBytes, buffer.length - 8,
      'scale ' + scale.nodeCount + ': 黄金向量的 locatorBytes 不含 8B 文件头，这里必须与生产 buffer 差 8');

    for (const probe of scale.cases) {
      const got = retrieval.lookupOrdinal(buffer, probe.query, ids);
      assert.deepStrictEqual(
        { status: got.status, pageIndex: got.pageIndex, ordinal: got.ordinal, bytesRead: got.bytesRead },
        probe.expect,
        'scale ' + scale.nodeCount + ' / ' + probe.name + ' (' + probe.query + ') 与黄金向量不符');
    }
    assert.strictEqual(retrieval.adjacencyBytes(scale.adjacency.degree), scale.adjacency.bytes,
      'scale ' + scale.nodeCount + ': 邻接字节数必须只随度数变');
  }
});

test('graph-retrieval: a hash collision still resolves to one exact id, and a duplicate id is ambiguous', () => {
  const hashFn = () => 'deadbeefdeadbeef';
  const collided = retrieval.encodeLocator(['event:T1', 'event:T2'], { hashFn });
  const hit = retrieval.lookupOrdinal(collided, 'event:T2', ['event:T1', 'event:T2'], { hashFn });
  assert.deepStrictEqual(
    { status: hit.status, pageIndex: hit.pageIndex, ordinal: hit.ordinal, bytesRead: hit.bytesRead },
    GOLDEN.collision.expect,
    '8 字节前缀相同时必须靠完整 id 逐字比对，不许猜第一个');

  const duplicated = retrieval.encodeLocator(['event:T1', 'event:T1']);
  const ambiguous = retrieval.lookupOrdinal(duplicated, 'event:T1', ['event:T1', 'event:T1']);
  assert.strictEqual(ambiguous.status, GOLDEN.ambiguous.expect.status);
  assert.strictEqual(ambiguous.pageIndex, GOLDEN.ambiguous.expect.pageIndex);
  assert.strictEqual(ambiguous.bytesRead, GOLDEN.ambiguous.expect.bytesRead);
});

test('graph-retrieval: byte cost follows log2(pageCount), never the node count', () => {
  for (const row of GOLDEN.slope) {
    const steps = Math.ceil(Math.log2(Math.ceil(row.nodeCount / retrieval.PAGE_CAPACITY)));
    assert.strictEqual(row.steps, steps, 'slope ' + row.nodeCount + ': 步数口径变了');
    assert.strictEqual(row.hitBytes, steps * retrieval.PAGE_RECORD_BYTES + retrieval.PAGE_CAPACITY * retrieval.ENTRY_BYTES,
      'slope ' + row.nodeCount + ': 命中字节数必须只随 log2(页数) 变');
    assert.strictEqual(row.adjacencyBytes, retrieval.adjacencyBytes(fixtures.EDGE_RATIO));
  }
});

test('graph-retrieval: stale, corrupt and missing indexes are reported, never silently used', () => {
  const { pocketDir } = makeLinkedPocket('retrieval-stale');
  bridge.writeStore(pocketDir);
  const loaded = bridge.loadGraph(pocketDir);
  const bindings = bindingsOf(pocketDir, loaded.graph);

  const handle = bridge.loadRetrieval(pocketDir, bindings);
  assert.ok(handle.locatorBuffer && handle.filterOrdinals, '绑定正确时必须拿到快档句柄');
  assert.deepStrictEqual(handle.filterOrdinals([{ field: 'type', op: '=', value: 'Claim' }]).ordinals,
    loaded.graph.nodes.map((node, index) => [node, index]).filter(([node]) => node.type === 'Claim').map(([, index]) => index),
    'filterOrdinals 必须给出与全量扫描一致的候选序号');
  assert.strictEqual(handle.filterOrdinals([{ field: 'type', op: '!=', value: 'Claim' }]), null,
    '非等值条件必须回退全量候选（返回 null），不许装作有名单');

  // 1) 绑定不符 → STALE
  const stale = () => bridge.loadRetrieval(pocketDir, Object.assign({}, bindings, {
    sourceSnapshotHash: 'sha256:' + '0'.repeat(64),
  }));
  assert.throws(stale, (error) => error.code === 'STALE_RETRIEVAL_INDEX',
    '源快照变了还拿旧快档用，必须报 STALE_RETRIEVAL_INDEX');

  // 2) 段损坏 → CORRUPT，且指名 segment
  const locatorPath = path.join(bridge.retrievalDir(pocketDir), 'locator.bin');
  const original = fs.readFileSync(locatorPath);
  const flipped = Buffer.from(original);
  flipped[12] = flipped[12] ^ 0xff;
  fs.writeFileSync(locatorPath, flipped);
  assert.throws(() => bridge.loadRetrieval(pocketDir, bindings), (error) => {
    assert.strictEqual(error.code, 'RETRIEVAL_INDEX_CORRUPT');
    assert.strictEqual(error.detail && error.detail.segment, 'locator.bin', '损坏必须指名到段');
    return true;
  }, '翻转一个字节必须被 CRC 抓住');

  // 3) 恢复后重新可用：损坏是事实，不是永久状态
  fs.writeFileSync(locatorPath, original);
  assert.ok(bridge.loadRetrieval(pocketDir, bindings).locatorBuffer);

  // 4) 删 manifest → STALE（缓存缺失不等于索引可用）
  const manifestPath = bridge.retrievalManifestPath(pocketDir);
  const manifestRaw = fs.readFileSync(manifestPath);
  fs.unlinkSync(manifestPath);
  assert.throws(() => bridge.loadRetrieval(pocketDir, bindings),
    (error) => error.code === 'STALE_RETRIEVAL_INDEX',
    '没有 retrieval/manifest.json 时必须回退真值路径');
  fs.writeFileSync(manifestPath, manifestRaw);
  assert.ok(bridge.loadRetrieval(pocketDir, bindings).locatorBuffer);
});

test('graph-retrieval: all seven named queries return the same business payload as a full scan', () => {
  const { pocketDir } = makeLinkedPocket('retrieval-diff');
  bridge.writeStore(pocketDir);
  const loaded = bridge.loadGraph(pocketDir);
  const graph = loaded.graph;
  const handle = bridge.loadRetrieval(pocketDir, bindingsOf(pocketDir, graph));

  const fileNode = graph.nodes.filter((node) => node.type === 'File')[0];
  const claimNode = graph.nodes.filter((node) => node.type === 'Claim')[0];
  const eventNode = graph.nodes.filter((node) => node.id === 'event:T3')[0];
  assert.ok(fileNode && claimNode && eventNode, '夹具必须同时有 File / Claim / event:T3 节点');

  const probes = [
    ['deps-of', { node: fileNode.id }],
    ['evidence-for', { node: claimNode.id }],
    ['claims-by-file', { path: fileNode.label }],
    ['tests-for-claim', { node: claimNode.id }],
    ['active-at', { asOf: 20000 }],
    ['conflicts', {}],
    ['orphans', {}],
  ];

  for (const [name, args] of probes) {
    const fast = graphQuery.runNamedQuery(graph, name, args, {}, handle);
    const truth = graphQuery.runNamedQuery(graph, name, args, {}, null);
    assert.deepStrictEqual(payloadOf(fast), payloadOf(truth),
      name + ': 快档与真值的业务载荷必须逐字相同，否则就是悄悄换了答案');
    assert.strictEqual(fast.plan.mode, 'exact-locator+filters', name + ': 命中快档时 plan.mode 必须如实标注');
    assert.strictEqual(fast.plan.index, 'graph-retrieval/v1');
    assert.deepStrictEqual(fast.stats.loadedSegments, ['locator.bin', 'filters.bin']);
    assert.strictEqual(truth.plan.mode, 'full-scan-reference', name + ': 无快档时必须走全量真值路径');
    assert.strictEqual(truth.stats.retrievalBytes, 0);
  }

  // active-at 的 where 是等值条件，能走 filters 名单；conflicts 没有 where，不该假装读了名单。
  const activeAt = graphQuery.runNamedQuery(graph, 'active-at', { asOf: 20000 }, {}, handle);
  assert.ok(activeAt.stats.retrievalBytes > 0, 'active-at 必须真的读了 filters.bin（retrievalBytes > 0）');
  const conflicts = graphQuery.runNamedQuery(graph, 'conflicts', {}, {}, handle);
  assert.strictEqual(conflicts.stats.retrievalBytes, 0, '没有等值条件时不该有名单字节数');
});

test('graph-retrieval: a stale index falls back to the truth path with an explicit marker', () => {
  const { pocketDir } = makeLinkedPocket('retrieval-fallback');
  bridge.writeStore(pocketDir);
  const graph = bridge.loadGraph(pocketDir).graph;

  // CLI/MCP 的接线方式：拿不到句柄就构造一个带 fallback 标记的空句柄，业务照跑。
  const fallback = {
    locator: null,
    locatorBuffer: null,
    filterOrdinals: null,
    fallback: true,
    fallbackReason: 'STALE_RETRIEVAL_INDEX',
  };
  const result = graphQuery.runNamedQuery(graph, 'active-at', { asOf: 20000 }, {}, fallback);
  assert.strictEqual(result.plan.fallback, true);
  assert.strictEqual(result.plan.fallbackReason, 'STALE_RETRIEVAL_INDEX');
  assert.strictEqual(result.plan.mode, 'full-scan-reference');
  assert.strictEqual(result.stats.retrievalBytes, 0);

  const truth = graphQuery.runNamedQuery(graph, 'active-at', { asOf: 20000 }, {}, null);
  assert.deepStrictEqual(payloadOf(result), payloadOf(truth), '回退后必须与真值逐字相同');
});
