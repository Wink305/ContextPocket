'use strict';

/**
 * 图存储锁（3.8 P0 探针 · 第 3 步）
 *
 * 覆盖 shared/graph-store.js：CAS 节点记录、依赖表、增量投影、驻留表与邻接下标、
 * segment 序列化与损坏矩阵。
 *
 * 最核心的一条是「增量结果必须与全量逐字节一致」—— 这里比的是 `serializeState()`
 * 的完整输出（manifest + 全部 segment 字节），不是「解析后看起来一样」。
 *
 * ≥500 组随机增量序列与损坏 fuzz 在 tests/graph-incremental.js。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const store = require(path.join(ROOT, 'shared', 'graph-store'));
const primitives = require(path.join(ROOT, 'shared', 'graph-primitives'));

// ============================================================
// 源局部派生（探针用，不接主线）
// ============================================================

/**
 * 源局部派生：每个源产出自己的 Event 节点，加上它点到的 File 节点与边。
 *
 * `derive(sources, [a]) ∪ derive(sources, [b])` 必须等于 `derive(sources, [a, b])` ——
 * 增量存储的正确性完全建立在这条上。
 *
 * 故意让 `file:` 节点可以被多个源产出，这样「同一个 id 多个源」这条分支也被测到。
 */
function makeDerive() {
  return function derive(sources, names) {
    const nodes = [];
    const edges = [];
    for (const name of names) {
      const body = String(sources[name] === undefined ? '' : sources[name]);
      const turnId = 'event:' + name;
      nodes.push({ id: turnId, type: 'Event', label: name, source: name, recordedAt: 1 });
      for (const token of body.split(/\s+/).filter(Boolean)) {
        if (token.indexOf('file:') === 0) {
          nodes.push({ id: token, type: 'File', label: token.slice(5), source: name });
          edges.push({ from: turnId, to: token, type: 'affects', source: name });
        } else if (token.indexOf('ref:') === 0) {
          // 指向一个可能并不存在的节点 —— 悬空边必须被数出来，而不是被悄悄丢掉。
          edges.push({
            from: turnId,
            to: token.slice(4),
            type: 'depends-on',
            source: name,
            evidenceStrength: 'weak',
          });
        }
      }
    }
    return { nodes, edges };
  };
}

const derive = makeDerive();

function sourcesOf(map) {
  const out = {};
  for (const key of Object.keys(map)) out[key] = map[key];
  return out;
}

const BASE = sourcesOf({
  'log.md': 'file:a.js file:b.js',
  'decisions.md': 'file:b.js ref:missing-target',
  'requirements.md': 'file:c.js',
});

function cloneSerialized(serialized) {
  return {
    manifest: JSON.parse(JSON.stringify(serialized.manifest)),
    segments: Object.fromEntries(Object.entries(serialized.segments)
      .map(([name, buffer]) => [name, Buffer.from(buffer)])),
  };
}

// ============================================================
// crc32
// ============================================================

test('store: crc32 matches the IEEE polynomial used by zlib', () => {
  assert.strictEqual(store.crc32(Buffer.alloc(0)), 0);
  assert.strictEqual(store.crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);
  assert.strictEqual(store.crc32(Buffer.from('a', 'ascii')), 0xe8b7be43);
});

// ============================================================
// 源身份
// ============================================================

test('store: source identity is the content hash, not mtime or size', () => {
  assert.strictEqual(store.sourceHash('same'), store.sourceHash('same'));
  assert.notStrictEqual(store.sourceHash('aaa'), store.sourceHash('aab'),
    'same length, different content must differ');
  assert.notStrictEqual(store.sourceHash('a'), store.sourceHash('a '),
    'trailing whitespace is content');
  assert.strictEqual(store.sourceHash(undefined), store.sourceHash(''));
});

// ============================================================
// 全量 / 增量
// ============================================================

test('store: build then a no-op update reports fresh and does not rebuild', () => {
  const handle = store.createGraphStore({ derive });
  const built = handle.build(BASE);
  assert.strictEqual(built.status, 'rebuilt');
  assert.deepStrictEqual(built.dirtySources, ['decisions.md', 'log.md', 'requirements.md']);
  // 3 个 Event 节点 + 3 个 File 节点；5 条边里有 1 条指向不存在的目标。
  assert.strictEqual(built.nodeCount, 6);
  assert.strictEqual(built.edgeCount, 5);
  assert.strictEqual(built.danglingEdges, 1, 'ref:missing-target must be counted as dangling');

  const fresh = handle.update(BASE);
  assert.strictEqual(fresh.status, 'fresh');
  assert.deepStrictEqual(fresh.dirtySources, []);
  assert.strictEqual(fresh.graphRoot, built.graphRoot);
});

test('store: only the changed source is rebuilt and the result matches a full rebuild', () => {
  const handle = store.createGraphStore({ derive });
  handle.build(BASE);

  const next = sourcesOf(Object.assign({}, BASE, { 'log.md': 'file:a.js file:z.js' }));
  const partial = handle.update(next);
  assert.strictEqual(partial.status, 'partial');
  assert.deepStrictEqual(partial.dirtySources, ['log.md']);
  assert.ok(partial.tombstones.indexOf('file:b.js') === -1,
    'file:b.js is still produced by decisions.md, so it must not be tombstoned');

  const full = store.buildState(next, derive);
  assert.strictEqual(partial.graphRoot, full.graphRoot);
  assert.deepStrictEqual(store.graphOf(handle.state()), store.graphOf(full));
});

test('store: a removed source tombstones exactly the nodes it alone produced', () => {
  const handle = store.createGraphStore({ derive });
  handle.build(BASE);

  const next = sourcesOf({ 'log.md': BASE['log.md'], 'decisions.md': BASE['decisions.md'] });
  const partial = handle.update(next);
  assert.deepStrictEqual(partial.dirtySources, ['requirements.md']);
  // requirements.md 独占的两个节点都该进 tombstone：它自己的 Event 与 file:c.js。
  // file:b.js 由 decisions.md 也产出，所以必须留下。
  assert.deepStrictEqual(partial.tombstones, ['event:requirements.md', 'file:c.js']);
  assert.strictEqual(partial.graphRoot, store.buildState(next, derive).graphRoot);
});

test('store: an added source is picked up incrementally', () => {
  const handle = store.createGraphStore({ derive });
  handle.build(BASE);

  const next = sourcesOf(Object.assign({}, BASE, { 'code-map.md': 'file:d.js' }));
  const partial = handle.update(next);
  assert.deepStrictEqual(partial.dirtySources, ['code-map.md']);
  // 6 + event:code-map.md + file:d.js
  assert.strictEqual(partial.nodeCount, 8);
  assert.strictEqual(partial.graphRoot, store.buildState(next, derive).graphRoot);
});

test('store: a node id produced by two sources has one deterministic owner', () => {
  const handle = store.createGraphStore({ derive });
  // 两个源都产出 file:shared —— 赢家必须是源名码点序最大的那个（requirements.md）。
  const shared = sourcesOf({ 'log.md': 'file:shared', 'requirements.md': 'file:shared' });
  const built = handle.build(shared);
  const graph = store.graphOf(handle.state());
  const node = graph.nodes.find((item) => item.id === 'file:shared');
  assert.strictEqual(node.source, 'requirements.md', 'owner must be the max source name');

  // 只改 log.md：赢家没变，但 log.md 仍然是脏源 —— 结果必须仍然等于全量。
  const next = sourcesOf({ 'log.md': 'file:shared file:extra.js', 'requirements.md': 'file:shared' });
  const partial = handle.update(next);
  assert.strictEqual(partial.graphRoot, store.buildState(next, derive).graphRoot);
  assert.strictEqual(store.graphOf(handle.state()).nodes.find((i) => i.id === 'file:shared').source,
    'requirements.md');
  assert.strictEqual(built.graphRoot, store.buildState(shared, derive).graphRoot);
});

test('store: a canonicalization or schema change forces a full rebuild', () => {
  const handle = store.createGraphStore({ derive });
  handle.build(BASE);
  const stale = handle.state();
  stale.canonicalization = 'canonicalization/v0';
  const forced = store.updateState(BASE, derive, stale);
  assert.strictEqual(forced.rebuild.status, 'rebuilt');
  assert.strictEqual(forced.graphRoot, store.buildState(BASE, derive).graphRoot);
});

test('store: deps records which unit affects what, and the reverse index agrees', () => {
  const state = store.buildState(BASE, derive);
  assert.strictEqual(state.deps.schema, 'deps/v2');
  // 没有 derive.blocks 的源退化成整文件一个单元，'' 是保留 key。
  assert.deepStrictEqual(state.deps.units.map((unit) => unit.source + '/' + unit.blockKey),
    ['decisions.md/', 'log.md/', 'requirements.md/']);
  const logUnit = state.deps.units.find((unit) => unit.source === 'log.md');
  assert.deepStrictEqual(logUnit.nodeIds, ['event:log.md', 'file:a.js', 'file:b.js']);
  assert.deepStrictEqual(state.deps.nodeToSources['file:b.js'], ['decisions.md', 'log.md']);
  for (const unit of state.deps.units) {
    assert.strictEqual(unit.blockHash, store.sourceHash(BASE[unit.source]));
  }
});

// ============================================================
// 驻留表与邻接下标
// ============================================================

test('store: the index interns strings once and stores adjacency as indices', () => {
  const state = store.buildState(BASE, derive);
  const index = store.indexOf(state);
  const graph = store.graphOf(state);

  assert.strictEqual(index.strings.length, index.stringIds.size, 'no duplicate interned strings');
  assert.strictEqual(index.outOffsets.length, graph.nodes.length + 1);
  assert.strictEqual(index.outOffsets[graph.nodes.length], index.outTargets.length);
  assert.strictEqual(index.outTypes.length, index.outTargets.length);
  assert.strictEqual(index.outSummaries.length, index.outTargets.length);
  assert.strictEqual(index.inOffsets.length, graph.nodes.length + 1);

  // 悬空边进不了下标邻接，但仍然留在 edges 里（叶哈希照算）。
  const indexed = index.outTargets.length;
  assert.strictEqual(indexed, graph.edges.length - state.danglingEdges);

  for (let i = 0; i < graph.nodes.length; i++) {
    const from = index.outOffsets[i];
    const to = index.outOffsets[i + 1];
    for (let j = from; j < to; j++) {
      const target = graph.nodes[index.outTargets[j]].id;
      const edge = graph.edges.find((item) => item.from === graph.nodes[i].id && item.to === target);
      assert.ok(edge, 'adjacency must point at a real edge');
      assert.strictEqual(index.strings[index.outTypes[j]], edge.type);
      assert.ok(Buffer.from(index.outSummaries[j]).equals(store.outEdgeSummary(edge)),
        'out-edge summary must match the reduced digest');
    }
  }
});

test('store: the reverse adjacency mirrors the forward one', () => {
  const state = store.buildState(BASE, derive);
  const index = store.indexOf(state);
  const graph = store.graphOf(state);
  for (let i = 0; i < graph.nodes.length; i++) {
    for (let j = index.inOffsets[i]; j < index.inOffsets[i + 1]; j++) {
      const source = graph.nodes[index.inSources[j]].id;
      const outFrom = index.outOffsets[index.inSources[j]];
      const outTo = index.outOffsets[index.inSources[j] + 1];
      let found = false;
      for (let k = outFrom; k < outTo; k++) {
        if (graph.nodes[index.outTargets[k]].id === graph.nodes[i].id) found = true;
      }
      assert.ok(found, source + ' must have an out-edge to ' + graph.nodes[i].id);
    }
  }
});

// ============================================================
// 序列化往返
// ============================================================

test('store: serialize → deserialize is byte-identical and self-consistent', () => {
  const state = store.buildState(BASE, derive);
  const serialized = store.serializeState(state);
  assert.strictEqual(serialized.manifest.schema, 'graph-store/v1');
  assert.strictEqual(serialized.manifest.graphRoot, state.graphRoot);
  for (const name of store.SEGMENT_NAMES) {
    assert.ok(Buffer.isBuffer(serialized.segments[name]), name + ' must be a segment');
    assert.strictEqual(serialized.manifest.segments[name].length, serialized.segments[name].length);
  }

  const back = store.deserializeState(cloneSerialized(serialized));
  assert.strictEqual(back.graphRoot, state.graphRoot);
  assert.strictEqual(back.nodes.size, state.nodes.size);
  assert.strictEqual(back.edges.size, state.edges.size);
  assert.deepStrictEqual(store.graphOf(back), store.graphOf(state));

  // 再序列化一次：字节必须完全相同（状态里没有时间戳、没有主机名）。
  const again = store.serializeState(back);
  for (const name of store.SEGMENT_NAMES) {
    assert.ok(again.segments[name].equals(serialized.segments[name]), name + ' drifted on roundtrip');
  }
  assert.strictEqual(JSON.stringify(again.manifest), JSON.stringify(serialized.manifest));
});

test('store: an empty graph serializes and reloads', () => {
  const state = store.buildState({}, derive);
  assert.strictEqual(state.leafCount, 0);
  const back = store.deserializeState(cloneSerialized(store.serializeState(state)));
  assert.strictEqual(back.graphRoot, state.graphRoot);
  assert.strictEqual(back.nodes.size, 0);
});

// ============================================================
// 损坏矩阵
// ============================================================

test('store: a single flipped byte is reported with the segment it happened in', () => {
  const serialized = store.serializeState(store.buildState(BASE, derive));
  for (const name of store.SEGMENT_NAMES) {
    if (serialized.segments[name].length === 0) continue;
    const broken = cloneSerialized(serialized);
    broken.segments[name][Math.floor(broken.segments[name].length / 2)] ^= 0xff;
    assert.throws(() => store.deserializeState(broken), (e) => {
      assert.strictEqual(e.code, 'E_CACHE_CORRUPT', name + ': ' + e.message);
      assert.strictEqual(e.detail.segment, name);
      return true;
    }, name + ' must be detected');
  }
});

test('store: a truncated segment is reported as truncated, not corrupt', () => {
  const serialized = store.serializeState(store.buildState(BASE, derive));
  const broken = cloneSerialized(serialized);
  broken.segments['edges.bin'] = broken.segments['edges.bin'].slice(0, 5);
  assert.throws(() => store.deserializeState(broken), (e) => {
    assert.strictEqual(e.code, 'E_CACHE_TRUNCATED');
    assert.strictEqual(e.detail.segment, 'edges.bin');
    return true;
  });
});

test('store: a missing segment or manifest is reported as missing', () => {
  const serialized = store.serializeState(store.buildState(BASE, derive));

  const noSegment = cloneSerialized(serialized);
  delete noSegment.segments['leaves.bin'];
  assert.throws(() => store.deserializeState(noSegment), (e) => {
    assert.strictEqual(e.code, 'E_CACHE_MISSING');
    assert.strictEqual(e.detail.segment, 'leaves.bin');
    return true;
  });

  assert.throws(() => store.deserializeState(null), (e) => e.code === 'E_CACHE_MISSING');
  assert.throws(() => store.deserializeState({ manifest: {} }), (e) => e.code === 'E_CACHE_MISSING');
});

test('store: a foreign schema version is refused rather than misread', () => {
  const serialized = store.serializeState(store.buildState(BASE, derive));
  const broken = cloneSerialized(serialized);
  broken.manifest.schema = 'graph-store/v0';
  assert.throws(() => store.deserializeState(broken), (e) => {
    assert.strictEqual(e.code, 'E_CACHE_VERSION');
    assert.strictEqual(e.detail.found, 'graph-store/v0');
    return true;
  });

  const oldCanon = cloneSerialized(serialized);
  oldCanon.manifest.canonicalization = 'canonicalization/v0';
  assert.throws(() => store.deserializeState(oldCanon), (e) => e.code === 'E_CACHE_VERSION');
});

test('store: a leaf that no longer matches the manifest root is caught even when crc32 passes', () => {
  const serialized = store.serializeState(store.buildState(BASE, derive));
  const broken = cloneSerialized(serialized);
  // 换掉一片叶子的字节，再把 manifest 里的 crc32 更新成新值 —— crc32 通过了，
  // 但叶表重算出来的根与 manifest 里记的根对不上。
  //
  // a 档之后，读路径不再逐节点复算叶子，所以「叶 vs 节点」这一层只有 `graph verify --deep`
  // 才查（见本文件末尾那两条）。「叶表 vs 根」这一层仍然在读路径上，且只要一片叶子被改
  // 就会红 —— 根是整棵树的摘要，改一片叶子必然改根。
  broken.segments['leaves.bin'][0] ^= 0xff;
  broken.manifest.segments['leaves.bin'].crc32 = store.crc32(broken.segments['leaves.bin']);
  assert.throws(() => store.deserializeState(broken), (e) => {
    assert.strictEqual(e.code, 'E_CACHE_CORRUPT');
    assert.strictEqual(e.detail.segment, 'manifest.json');
    return true;
  });
});

test('store: createGraphStore requires a derive function', () => {
  assert.throws(() => store.createGraphStore({}), (e) => e.code === 'E_STORE_DERIVE');
  assert.throws(() => store.createGraphStore(null), (e) => e.code === 'E_STORE_DERIVE');
});

test('store: node CAS keys agree with the primitives', () => {
  const state = store.buildState(BASE, derive);
  for (const node of state.nodes.values()) {
    assert.strictEqual(store.nodeCasKey(node), primitives.nodeCasKey(node));
  }
});

// ============================================================
// b 档：摘要移出查询路径（第 2 步的锁）
// ============================================================

/**
 * 「写出的缓存仍含正确摘要」。
 *
 * 摘要在 3.8 之前是 `indexOf()` 里算的：1347 条边 × 一次 sha256，占内存内热查询的一半，
 * 而它只服务 `encodeAdjacency`（写缓存）。现在改成惰性 —— 查询路径一次都不碰。
 * 这条测试锁的是**结果**而不是实现：直接解析写出的 `adjacency.bin`，逐条比对摘要。
 *
 * 摘要段的位置由段头自己算出来，不写死偏移：
 * `[nodeCount u32][edgeCount u32]` + outOffsets + outTargets + outTypes + inOffsets + inSources
 * + `edgeCount × 32` 字节摘要。
 */
test('store: the written adjacency segment carries the correct out-edge summaries', () => {
  const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));
  const graph = store.graphOf(store.buildState(bench.syntheticPocket(1), bench.derive));
  const state = store.buildState(bench.syntheticPocket(1), bench.derive);
  const serialized = store.serializeState(state);
  const buffer = serialized.segments['adjacency.bin'];

  const nodeCount = buffer.readUInt32LE(0);
  const edgeCount = buffer.readUInt32LE(4);
  assert.strictEqual(nodeCount, graph.nodes.length, 'adjacency.bin header must agree with the node table');

  const summaryOffset = 8 + 4 * (nodeCount + 1) + 4 * edgeCount + 4 * edgeCount
    + 4 * (nodeCount + 1) + 4 * edgeCount;
  assert.strictEqual(buffer.length, summaryOffset + 32 * edgeCount,
    'adjacency.bin layout drifted — the summary block is not where it used to be');

  const outOffsets = new Uint32Array(buffer.buffer, buffer.byteOffset + 8, nodeCount + 1);
  const outTargets = new Uint32Array(buffer.buffer, buffer.byteOffset + 8 + 4 * (nodeCount + 1), edgeCount);

  const edgeByKey = new Map();
  for (const edge of graph.edges) edgeByKey.set(edge.from + '\u0000' + edge.type + '\u0000' + edge.to, edge);

  const index = store.indexOf(state);
  let checked = 0;
  for (let i = 0; i < nodeCount; i++) {
    for (let j = outOffsets[i]; j < outOffsets[i + 1]; j++) {
      const from = graph.nodes[i].id;
      const to = graph.nodes[outTargets[j]].id;
      const type = index.strings[index.outTypes[j]];
      const edge = edgeByKey.get(from + '\u0000' + type + '\u0000' + to);
      assert.ok(edge, 'adjacency points at an edge that is not in the edge table');
      const written = buffer.slice(summaryOffset + 32 * j, summaryOffset + 32 * (j + 1));
      assert.ok(written.equals(store.outEdgeSummary(edge)),
        'written out-edge summary for ' + from + ' -> ' + to + ' is wrong');
      checked++;
    }
  }
  assert.strictEqual(checked, edgeCount, 'every indexed edge must have been checked');
});

/**
 * 冻结的序列化总字节，**按图 schema 版本分档**。
 *
 * 这是格式漂移的锁，不是性能指标：改编码器、段布局、字段规格或 deps 单元形状
 * 都必须让这条测试失败，再由人决定「这是有意的格式变更」还是「改坏了」。
 * 键取自 manifest 的 `graphSchema`，所以再升一版（v5）时这里查不到 → 直接红，
 * 不会拿旧常数蒙混过关。
 *
 * | 版本 | 总字节 | 相对上一版 |
 * |---|---|---|
 * | node-graph/v3 | 1110277 | —（3.7 基线，deps/v2 块单元） |
 * | node-graph/v4 | 1202975 | +92698 |
 * | node-graph/v5 | 1202975 | 0（只扩枚举；夹具不含 Conflict 节点） |
 *
 * v3 的 1110277 是 deps/v2 **块单元**形状下的实测值（deps/v1 是 1056037，
 * 整文件单元的 deps/v2 是 1053674）；1110278 → 1110277 是 `nodeToSources`
 * 改按 id 排序后 manifest 里某个 CRC 少一位十进制数。
 *
 * v4 的 +92698 逐字节可归因，见下一条测试：1k 夹具里没有一个节点/边带真实日期，
 * 所以差值纯粹是新增字段的**键与缺省值**开销（节点 +18 B、边 +54 B）。
 *
 * 交叉核对：1202975 与 `docs/BENCH.md` 的「序列化总字节」是同一个数
 * （`scripts/bench-graph.js` 量的是同一份 `appendOneTurn` 状态），图根则由
 * `tests/canonicalization.js` 对同一份 BENCH 逐字符锁死。
 *
 * v5 只追加 Conflict / conflicts-with / open,resolved,dismissed / unknown 枚举，
 * 记录字段表没变；合成 1k 夹具不含冲突节点，因此序列化总字节与 v4 相同（1202975）。
 * 一旦夹具开始产出 Conflict 节点，这个常数会变化，必须重新冻结。
 */
const FROZEN_TOTAL_BYTES = {
  'node-graph/v3': 1110277,
  'node-graph/v4': 1202975,
  'node-graph/v5': 1202975,
};

test('store: moving the summary off the query path did not change a single serialized byte', () => {
  const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));
  const state = store.buildState(bench.appendOneTurn(bench.syntheticPocket(1), 1), bench.derive);
  const serialized = store.serializeState(state);
  const schema = serialized.manifest.graphSchema;
  const frozen = FROZEN_TOTAL_BYTES[schema];
  assert.ok(frozen !== undefined,
    'no frozen byte baseline for graph schema ' + schema
    + ' — add one deliberately after confirming the new bytes are intended');
  const bytes = bench.bytesOf(serialized);
  assert.strictEqual(bytes.length, frozen,
    'serialized size for ' + schema + ' drifted: ' + bytes.length + ' vs frozen ' + frozen
    + ' — either the format changed on purpose (update the baseline in this file)'
    + ' or a field/segment layout moved by accident');
  assert.ok(bytes.equals(bench.bytesOf(store.serializeState(state))),
    'serializing twice must produce identical bytes — the lazy summary must be deterministic');
});

/**
 * v4 相对 v3 记录形状的字节差必须**全部**来自三个新字段。
 *
 * 做法是把每条 v4 记录投影回 v3 的字段表，逐条量出规范字节的差：
 *
 * - 节点：`occurredAt` 键 17 B（tag + sep + u32 长度 + sep + 10 字符）+ null 值 1 B = 18 B；
 * - 边：`occurredAt` 18 B + `span` 键 11 B + `'intra'` 值 12 B + `basis` 键 12 B + null 1 B = 54 B。
 *
 * 夹具（`scripts/bench-graph.js` 的合成 1k 口袋）没有 WHEN / CP-EVENT，所以
 * 1,103 个节点全部 `occurredAt: null`、1,349 条边全部 `span: 'intra'` 且 `basis: null`
 * —— 这正是上面 18/54 的由来。若哪天夹具开始产出真实日期，或 schema 又多/少一个字段，
 * 这条会连同冻结总数一起红，逼着重新算一遍，而不是悄悄改数字。
 */
test('store: the v4 byte delta over the v3 record shape comes only from occurredAt / span / basis', () => {
  const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));
  const state = store.buildState(bench.appendOneTurn(bench.syntheticPocket(1), 1), bench.derive);
  const graph = store.graphOf(state);

  const v3NodeFields = ['id', 'type', 'contentHash', 'source', 'recordedAt', 'validFrom', 'validTo',
    'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label'];
  const v3EdgeFields = ['from', 'to', 'type', 'source', 'evidenceStrength', 'scope',
    'recordedAt', 'validFrom', 'validTo', 'provenance'];

  const projectBack = (record, fields, spec) => {
    const out = {};
    for (const field of fields) {
      out[field] = record[field] === undefined ? spec[field].default : record[field];
    }
    return out;
  };

  let nodeDelta = 0;
  let datedNodes = 0;
  for (const node of graph.nodes) {
    nodeDelta += primitives.canonicalNodeBytes(node).length
      - primitives.canonicalBytes(projectBack(node, v3NodeFields, primitives.NODE_FIELD_SPEC)).length;
    if (node.occurredAt !== null && node.occurredAt !== undefined) datedNodes++;
  }

  let edgeDelta = 0;
  let nonDefaultEdges = 0;
  for (const edge of graph.edges) {
    edgeDelta += primitives.canonicalEdgeBytes(edge).length
      - primitives.canonicalBytes(projectBack(edge, v3EdgeFields, primitives.EDGE_FIELD_SPEC)).length;
    if ((edge.span !== 'intra') || (edge.basis !== null && edge.basis !== undefined)) nonDefaultEdges++;
  }

  assert.strictEqual(datedNodes, 0,
    'the synthetic fixture must not carry real occurredAt values — if it now does, recompute the frozen total');
  assert.strictEqual(nonDefaultEdges, 0,
    'the synthetic fixture must keep every edge at span=intra / basis=null — otherwise recompute the frozen total');
  assert.strictEqual(nodeDelta, 18 * graph.nodes.length,
    'per-node v4 overhead changed — a field was added, removed or re-defaulted in NODE_FIELD_SPEC');
  assert.strictEqual(edgeDelta, 54 * graph.edges.length,
    'per-edge v4 overhead changed — a field was added, removed or re-defaulted in EDGE_FIELD_SPEC');
});

// ============================================================
// 增量固定成本（第 3 步的锁）
// ============================================================

/**
 * 零失效面：加一个「什么都不产出」的源。
 *
 * 图与上一版逐字节相同，所以根、叶子、反向索引都不该动。这条锁住两件事：
 * 一是结果仍然等于全量（不能为了快而算错），二是**没有**顺手把整棵树重算一遍
 * （用叶子 Buffer 的对象身份判断：真重算过就是新 Buffer）。
 */
test('store: a source that produces nothing leaves the tree and every leaf untouched', () => {
  // 夹具里 derive 会为每个源造一个 Event；这里要的是「一个节点都不产出」的源，
  // 所以把 `# empty` 开头的源整体跳过 —— 这正是 deps/v2 里「空块」的形状。
  const skipEmpty = (sources, names) => derive(sources,
    names.filter((name) => String(sources[name] || '').indexOf('# empty') !== 0));

  const before = store.buildState(BASE, skipEmpty);
  const next = Object.assign({}, BASE, { 'zz-empty.md': '# empty\n' });
  const after = store.updateState(next, skipEmpty, before);
  const full = store.buildState(next, skipEmpty);

  assert.strictEqual(after.graphRoot, before.graphRoot, 'root must not move when no leaf changed');
  for (const [id, leaf] of before.leaves) {
    assert.strictEqual(after.leaves.get(id), leaf, 'leaf ' + id + ' was recomputed for nothing');
  }
  assert.deepStrictEqual(after.rebuild.rebuiltNodeIds, [], 'nothing should be re-landed');
  assert.deepStrictEqual(after.deps.units.map((unit) => unit.source), Object.keys(next).sort());
  const emptyUnit = after.deps.units.find((unit) => unit.source === 'zz-empty.md');
  assert.deepStrictEqual(emptyUnit.nodeIds, []);
  assert.strictEqual(emptyUnit.blockHash, store.sourceHash(next['zz-empty.md']));

  const incremental = store.serializeState(after);
  const rebuilt = store.serializeState(full);
  assert.strictEqual(JSON.stringify(incremental.manifest), JSON.stringify(rebuilt.manifest));
  for (const name of store.SEGMENT_NAMES) {
    assert.ok(incremental.segments[name].equals(rebuilt.segments[name]),
      'segment ' + name + ' drifted from the full rebuild');
  }
});

/**
 * 叶值变、集合不变：只重算脏叶到根的路径。
 *
 * 这是增量 Merkle 根真正省时间的那一档（改一个标签、改一句 gist 都属于它）。
 * 断言根与全量相同，并且**没有**被重算的叶子保持同一个 Buffer 实例。
 */
test('store: a value-only change recomputes the dirty path and matches the full root', () => {
  // 这个夹具让 Event 的 label 跟着内容走：改一句内容只换一个叶子的值，不换 id 集合。
  const labelDerive = (sources, names) => {
    const nodes = [];
    const edges = [];
    for (const name of names) {
      const text = String(sources[name] === undefined ? '' : sources[name]);
      const turnId = 'event:' + name;
      nodes.push({ id: turnId, type: 'Event', label: text.split('\n')[0], source: name, recordedAt: 1 });
      for (const token of text.split(/\s+/).filter(Boolean)) {
        if (token.indexOf('file:') !== 0) continue;
        nodes.push({ id: token, type: 'File', label: token.slice(5), source: name });
        edges.push({ from: turnId, to: token, type: 'affects', source: name });
      }
    }
    return { nodes, edges };
  };

  const before = store.buildState(BASE, labelDerive);
  const touchedId = 'event:log.md';
  const next = Object.assign({}, BASE, { 'log.md': BASE['log.md'] + ' extra' });
  const after = store.updateState(next, labelDerive, before);
  const full = store.buildState(next, labelDerive);

  assert.notStrictEqual(after.graphRoot, before.graphRoot, 'root must move when a leaf changed');
  assert.strictEqual(after.graphRoot, full.graphRoot, 'incremental root must equal the full rebuild root');
  assert.notStrictEqual(after.leaves.get(touchedId), before.leaves.get(touchedId),
    'the touched leaf must be recomputed');
  // 重算的单位是「被触碰的 id 集合」，不是「叶哈希真的变了的 id」：
  // log.md 的产出是 {event:log.md, file:a.js, file:b.js}，这三个都会重算。
  // 集合之外的叶子一个都不许动。
  const touched = new Set(['event:log.md', 'file:a.js', 'file:b.js']);
  for (const [id, leaf] of before.leaves) {
    if (touched.has(id)) continue;
    assert.strictEqual(after.leaves.get(id), leaf, 'leaf ' + id + ' was recomputed for nothing');
  }
});

// ============================================================
// a 档：读时只验段 CRC + 根，写时全量复算（第 4 步的锁）
// ============================================================

/** 让 Event 的 label 跟着内容走：同一批 id、不同 label，用来造「节点变了、叶表没变」的缓存。 */
function labelDerive(sources, names) {
  const nodes = [];
  const edges = [];
  for (const name of names) {
    const text = String(sources[name] === undefined ? '' : sources[name]);
    const turnId = 'event:' + name;
    nodes.push({ id: turnId, type: 'Event', label: text.split('\n')[0], source: name, recordedAt: 1 });
    for (const token of text.split(/\s+/).filter(Boolean)) {
      if (token.indexOf('file:') !== 0) continue;
      nodes.push({ id: token, type: 'File', label: token.slice(5), source: name });
      edges.push({ from: turnId, to: token, type: 'affects', source: name });
    }
  }
  return { nodes, edges };
}

/**
 * 读路径**不再**逐节点复算叶子 —— 这是 a 档的核心取舍。
 *
 * 这条测试造一份「段 CRC 全对、叶表与根也自洽，但节点内容与叶表不咬合」的缓存：
 * 把 B 的 `strings.bin` / `nodes.bin` 与 A 的 `leaves.bin` / manifest 拼在一起。
 *
 * 期望：
 *   - `deserializeState` **接受**它（证明读路径真的没复算叶子）；
 *   - `verifyDeep` **拒绝**它（这就是 `graph verify --deep` 的本体）；
 *   - `serializeState` **拒绝**把它写成新缓存（写时验证，否则读侧就成了洗白通道）。
 */
test('store: loading a cache does not recompute leaves, and deep verification still catches it', () => {
  const a = Object.assign({}, BASE);
  // 末尾加一个空格：只改 label，不产生新 token —— id 集合必须完全不变，
  // 否则深验报的是「多/少了一片叶子」，测不到「同一片叶子对不上」。
  const b = Object.assign({}, BASE, { 'log.md': BASE['log.md'] + ' ' });
  const stateA = store.buildState(a, labelDerive);
  const stateB = store.buildState(b, labelDerive);
  const serializedA = store.serializeState(stateA);
  const serializedB = store.serializeState(stateB);

  const spliced = {
    manifest: Object.assign({}, serializedA.manifest, {
      segments: Object.assign({}, serializedA.manifest.segments),
    }),
    segments: Object.assign({}, serializedA.segments),
  };
  for (const name of ['strings.bin', 'nodes.bin']) {
    spliced.segments[name] = serializedB.segments[name];
    spliced.manifest.segments[name] = serializedB.manifest.segments[name];
  }

  const loaded = store.deserializeState(spliced);
  assert.strictEqual(loaded.verification.level, 'segment-crc+root',
    'load must report what it actually verified');
  assert.strictEqual(loaded.verified, false, 'a loaded state must not claim to be verified');
  assert.strictEqual(loaded.graphRoot, stateA.graphRoot, 'load compares the root against the stored leaves');

  const report = store.verifyDeep(loaded);
  assert.strictEqual(report.ok, false, 'deep verification must reject nodes that disagree with the leaf table');
  assert.ok(report.issues.some((issue) => issue.kind === 'leaf-mismatch'),
    'the failure must name the mismatching leaf, got ' + JSON.stringify(report.issues.map((i) => i.kind)));

  let writeError = null;
  try {
    store.serializeState(loaded);
  } catch (e) {
    writeError = e;
  }
  assert.ok(writeError && writeError.code === 'E_CACHE_INCONSISTENT',
    'write-time verification must refuse to launder an unverified cache');
});

test('store: a self-consistent cache round-trips and is marked deep after the write', () => {
  const state = store.buildState(BASE, derive);
  const serialized = store.serializeState(state);
  const loaded = store.deserializeState(serialized);

  assert.strictEqual(loaded.verified, false);
  assert.strictEqual(store.verifyDeep(loaded).ok, true, 'a pristine cache must pass deep verification');
  assert.strictEqual(loaded.verified, true, 'deep verification flips the flag');
  assert.strictEqual(loaded.verification.level, 'deep');

  // 复算过之后再写，字节必须与第一次完全相同。
  const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));
  assert.ok(bench.bytesOf(store.serializeState(loaded)).equals(bench.bytesOf(serialized)));
});
