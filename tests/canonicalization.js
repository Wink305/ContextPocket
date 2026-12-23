'use strict';

/**
 * 规范化锁（3.8 P0 探针 · 第 1 步）
 *
 * 规范件：docs/CANONICALIZATION.md
 * 黄金向量：tests/fixtures/canonicalization/golden-vectors.json
 *
 * 这条锁只保证一件事：**同一份逻辑内容在任意机器上算出同一串字节**。
 * 任何一条编码规则（标签、分隔符、长度前缀、键序、NFC、整数格式）被改动，
 * 冻结的 hex 就会对不上 —— 而图根、CAS 键、增量一致性全都建立在这串字节上。
 *
 * 黄金向量锁的是「跨机器一致」，不是「符合规范」：期望值是用实现生成后冻结的。
 * 规范符合性由下面手写的结构断言与拒绝清单负责（标签字节、键序、缺省字段、
 * 拒绝浮点 / undefined / 未知字段 ……）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, ROOT } = require('./harness');

const p = require(path.join(ROOT, 'shared', 'graph-primitives'));

const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'canonicalization', 'golden-vectors.json');
const FIXTURE = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

function sha256Of(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

function encode(kind, input) {
  if (kind === 'value') return Buffer.from(p.canonicalBytes(input));
  if (kind === 'node') return Buffer.from(p.canonicalNodeBytes(input));
  if (kind === 'edge') return Buffer.from(p.canonicalEdgeBytes(input));
  throw new Error('unknown vector kind ' + kind);
}

function inputOf(vector) {
  if (vector.inputRepeat) return vector.inputRepeat.unit.repeat(vector.inputRepeat.count);
  return vector.input;
}

// ============================================================
// 黄金向量
// ============================================================

test('canonicalization: mainline speaks v5/v3 while the frozen v4/v2 fixture still applies', () => {
  assert.strictEqual(p.CANONICALIZATION_VERSION, 'canonicalization/v3');
  assert.strictEqual(p.GRAPH_SCHEMA, 'node-graph/v5');
  // golden-vectors.json 是 v4/v2 时期冻结的 19 组向量；v5 只追加枚举，值编码不变，
  // 所以下面「逐字节复现」的断言仍用主线编码器直接跑这份冻结夹具。
  assert.strictEqual(FIXTURE.canonicalization, 'canonicalization/v2');
  assert.strictEqual(FIXTURE.graphSchema, 'node-graph/v4');
  assert.ok(FIXTURE.vectors.length >= 12,
    'ROADMAP §6.4 requires at least 12 golden vectors, found ' + FIXTURE.vectors.length);
});

test('canonicalization: every golden vector reproduces byte-for-byte', () => {
  for (const vector of FIXTURE.vectors) {
    const buffer = encode(vector.kind, inputOf(vector));
    assert.strictEqual(buffer.length, vector.expectedLength,
      vector.name + ': length drifted — encoding changed?');
    assert.strictEqual(sha256Of(buffer), vector.expectedSha256,
      vector.name + ': bytes drifted — encoding changed?');
    if (vector.expectedHex !== undefined) {
      assert.strictEqual(buffer.toString('hex'), vector.expectedHex,
        vector.name + ': hex drifted — encoding changed?');
    }
  }
});

test('canonicalization: the pairs that must collide actually collide', () => {
  const byName = new Map(FIXTURE.vectors.map((vector) => [vector.name, vector]));
  const same = (a, b) => {
    const left = encode(byName.get(a).kind, inputOf(byName.get(a)));
    const right = encode(byName.get(b).kind, inputOf(byName.get(b)));
    assert.ok(left.equals(right), a + ' and ' + b + ' must canonicalize identically');
    assert.strictEqual(sha256Of(left), byName.get(a).expectedSha256);
  };
  same('object-key-order-a', 'object-key-order-b');
  same('node-timezone-a', 'node-timezone-b');
  same('unicode-nfc', 'unicode-nfd');
});

test('canonicalization: derived identities match the frozen fixture', () => {
  const node = { id: 'event:T1', type: 'Event', label: 'x' };
  const edge = { from: 'event:T1', to: 'file:src/a.js', type: 'affects' };
  assert.strictEqual(p.nodeCasKey(node), FIXTURE.derived.nodeCasKey);
  assert.strictEqual(p.edgeDigest(edge), FIXTURE.derived.edgeDigest);
  assert.strictEqual(p.nodeLeafHash(node, [edge]), FIXTURE.derived.nodeLeafHash);
  assert.strictEqual(p.graphRootOf([node], [edge]), FIXTURE.derived.graphRoot);
  assert.strictEqual(p.merkleRoot([]), FIXTURE.derived.emptyGraphRoot);
});

// ============================================================
// 编码形状（规范符合性，手写断言）
// ============================================================

test('canonicalization: type tags, separators and length prefixes follow the spec', () => {
  // 标签与分隔符
  assert.strictEqual(Buffer.from(p.canonicalBytes(null)).toString('hex'), '00');
  assert.strictEqual(Buffer.from(p.canonicalBytes(false)).toString('hex'), '01');
  assert.strictEqual(Buffer.from(p.canonicalBytes(true)).toString('hex'), '02');
  assert.strictEqual(Buffer.from(p.canonicalBytes(0)).toString('hex'), '031f30');
  assert.strictEqual(Buffer.from(p.canonicalBytes(-7)).toString('hex'), '031f2d37');
  // 字符串：0x04 0x1f <uint32LE 字节长> 0x1f <utf8>
  assert.strictEqual(Buffer.from(p.canonicalBytes('ab')).toString('hex'), '041f020000001f6162');
  // 数组：0x05 0x1f <uint32LE 元素数> 0x1f <元素>
  assert.strictEqual(Buffer.from(p.canonicalBytes([1])).toString('hex'), '051f010000001f031f31');
  // 对象：0x06 0x1f <uint32LE 键数> 0x1f <键><值>
  assert.strictEqual(Buffer.from(p.canonicalBytes({})).toString('hex'), '061f000000001f');
});

test('canonicalization: length prefixes keep 0x1f and NUL in content unambiguous', () => {
  // 内容里出现分隔符本身：长度前缀已经定界，解码不会错位。
  const withSep = Buffer.from(p.canonicalBytes('a\u001fb'));
  assert.strictEqual(withSep.toString('hex'), '041f030000001f611f62');
  const withNul = Buffer.from(p.canonicalBytes('a\u0000b'));
  assert.strictEqual(withNul.toString('hex'), '041f030000001f610062');
  // 同样的两个值作为数组元素时，长度前缀依然各自定界。
  const both = Buffer.from(p.canonicalBytes(['a\u001fb', 'a\u0000b']));
  assert.strictEqual(both.toString('hex'),
    '051f020000001f041f030000001f611f62041f030000001f610062');
});

test('canonicalization: object keys sort by UTF-16 code unit, never by locale', () => {
  // `a` vs `B`：localeCompare（不区分大小写的字母序）认为 a < B，
  // 码元序是 B(0x42) < a(0x61)。
  const buffer = Buffer.from(p.canonicalBytes({ a: 1, B: 2 }));
  const hex = buffer.toString('hex');
  assert.ok(hex.indexOf('041f010000001f42') < hex.indexOf('041f010000001f61'),
    'B must be encoded before a: ' + hex);
});

test('canonicalization: integers never use scientific notation and fold -0 to 0', () => {
  assert.strictEqual(Buffer.from(p.canonicalBytes(1e21)).toString('hex'),
    '031f' + Buffer.from('1000000000000000000000', 'ascii').toString('hex'));
  assert.strictEqual(Buffer.from(p.canonicalBytes(-0)).toString('hex'),
    Buffer.from(p.canonicalBytes(0)).toString('hex'));
  // 无前导零
  assert.strictEqual(Buffer.from(p.canonicalBytes(7)).toString('hex'), '031f37');
});

test('canonicalization: strings are NFC-normalized and never case-folded', () => {
  assert.ok(Buffer.from(p.canonicalBytes('e\u0301')).equals(
    Buffer.from(p.canonicalBytes('\u00e9'))), 'NFD and NFC of the same text must collide');
  assert.ok(!Buffer.from(p.canonicalBytes('ADR-1')).equals(
    Buffer.from(p.canonicalBytes('adr-1'))), 'case must not be folded');
  assert.ok(!Buffer.from(p.canonicalBytes('a')).equals(
    Buffer.from(p.canonicalBytes('a '))), 'whitespace must not be folded');
});

test('canonicalization: arrays keep their order, objects do not depend on it', () => {
  assert.ok(!Buffer.from(p.canonicalBytes([1, 2])).equals(Buffer.from(p.canonicalBytes([2, 1]))),
    'array order is caller semantics and must survive');
  assert.ok(Buffer.from(p.canonicalBytes({ a: 1, b: 2 })).equals(
    Buffer.from(p.canonicalBytes({ b: 2, a: 1 }))), 'object key order must not matter');
});

// ============================================================
// 节点 / 边记录
// ============================================================

test('canonicalization: node records write all 14 fields explicitly, null included', () => {
  const bytes = Buffer.from(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', label: 'x' }));
  const hex = bytes.toString('hex');
  // 0x06 0x1f <uint32LE 14> 0x1f
  assert.ok(hex.startsWith('061f0e0000001f'), 'must declare 14 keys: ' + hex.slice(0, 20));
  // 缺省值：contentHash ''、source/recordedAt/occurredAt/validFrom/validTo/provenance/legacyId null
  for (const key of ['contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo', 'provenance', 'legacyId']) {
    assert.ok(hex.indexOf(Buffer.from(key, 'utf8').toString('hex')) !== -1, key + ' must be present');
  }
  // key 序：contentHash < evidenceStrength < id < label < legacyId < occurredAt < provenance
  //        < recordedAt < scope < source < status < type < validFrom < validTo
  const order = ['contentHash', 'evidenceStrength', 'id', 'label', 'legacyId', 'occurredAt',
    'provenance', 'recordedAt', 'scope', 'source', 'status', 'type', 'validFrom', 'validTo'];
  let previous = -1;
  for (const key of order) {
    const at = hex.indexOf(keyEncoding(key));
    assert.ok(at !== -1, key + ' must be encoded as a key');
    assert.ok(at > previous, key + ' is out of order in the encoded record');
    previous = at;
  }
});

/** 键的完整编码：`0x04 0x1f <uint32LE 字节长> 0x1f <utf8>`。 */
function keyEncoding(key) {
  const bytes = Buffer.from(key, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length, 0);
  return '041f' + length.toString('hex') + '1f' + bytes.toString('hex');
}

test('canonicalization: two nodes differing only in an unknown field do not collide', () => {
  const base = { id: 'event:T1', type: 'Event' };
  assert.throws(() => p.canonicalNodeBytes(Object.assign({}, base, { pocket: 'api' })),
    (e) => e.code === 'E_CANON_UNKNOWN_FIELD');
});

test('canonicalization: node records reject a missing identity field', () => {
  assert.throws(() => p.canonicalNodeBytes({ type: 'Event' }),
    (e) => e.code === 'E_CANON_REQUIRED');
  assert.throws(() => p.canonicalNodeBytes({ id: 'event:T1' }),
    (e) => e.code === 'E_CANON_REQUIRED');
  assert.throws(() => p.canonicalNodeBytes({ id: '', type: 'Event' }),
    (e) => e.code === 'E_CANON_KEY_FIELD');
});

test('canonicalization: node records reject values outside the declared enums', () => {
  assert.throws(() => p.canonicalNodeBytes({ id: 'x', type: 'NotAType' }),
    (e) => e.code === 'E_CANON_ENUM');
  assert.throws(() => p.canonicalNodeBytes({ id: 'x', type: 'Event', status: 'nope' }),
    (e) => e.code === 'E_CANON_ENUM');
  assert.throws(() => p.canonicalNodeBytes({ id: 'x', type: 'Event', evidenceStrength: 'maybe' }),
    (e) => e.code === 'E_CANON_ENUM');
  // 大小写不折叠：'event' 不是合法类型，不能被悄悄修成 'Event'。
  assert.throws(() => p.canonicalNodeBytes({ id: 'x', type: 'event' }),
    (e) => e.code === 'E_CANON_ENUM');
});

test('canonicalization: edge records write all 13 fields and require from/to/type', () => {
  const bytes = Buffer.from(p.canonicalEdgeBytes({ from: 'a', to: 'b', type: 'affects' }));
  assert.ok(bytes.toString('hex').startsWith('061f0d0000001f'), 'must declare 13 keys');
  assert.throws(() => p.canonicalEdgeBytes({ from: 'a', type: 'affects' }),
    (e) => e.code === 'E_CANON_REQUIRED');
  assert.throws(() => p.canonicalEdgeBytes({ from: 'a', to: 'b', type: 'tagged' }),
    (e) => e.code === 'E_CANON_ENUM');
  assert.throws(() => p.canonicalNodeBytes({ id: 'x', type: 'Event', scope: 'cross' }),
    (e) => e.code === 'E_CANON_ENUM');
  assert.throws(() => p.canonicalEdgeBytes({ from: 'a', to: 'b', type: 'affects', scope: 'intra' }),
    (e) => e.code === 'E_CANON_ENUM');
  assert.throws(() => p.canonicalEdgeBytes({ from: 'a', to: 'b', type: 'affects', span: 'pocket' }),
    (e) => e.code === 'E_CANON_ENUM');
});

// ============================================================
// 时间字段
// ============================================================

test('canonicalization: the same instant in different zones collapses to one epoch day', () => {
  assert.strictEqual(p.toEpochDay('2026-11-02T00:00:00+08:00'), 20758);
  assert.strictEqual(p.toEpochDay('2026-11-01T16:00:00Z'), 20758);
  assert.strictEqual(p.toEpochDay('2026-11-01'), 20758);
  assert.strictEqual(p.toEpochDay('2026-11-01T16:00:00.000Z'), 20758);
  // 跨日边界：UTC 23:59 与次日 00:00 差一天
  assert.strictEqual(p.toEpochDay('2026-11-01T23:59:59Z') + 1, p.toEpochDay('2026-11-02T00:00:00Z'));
});

test('canonicalization: time fields keep integers as-is and reject non-integers', () => {
  // node-graph/v4 的 recordedAt 仍是轮次序号；只有 occurredAt 是 epoch day。
  const withTurn = Buffer.from(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: 12 }));
  const withDay = Buffer.from(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: '2026-11-01' }));
  assert.ok(!withTurn.equals(withDay), 'a turn ordinal and an epoch day must not collide');
  assert.strictEqual(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', occurredAt: '2026-11-01' })
    .equals(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', occurredAt: 20758 })), true);
  assert.strictEqual(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: 12 })
    .equals(p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: 12 })), true);
  assert.throws(() => p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: 1.5 }),
    (e) => e.code === 'E_CANON_TIME');
  assert.throws(() => p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: 'yesterday' }),
    (e) => e.code === 'E_CANON_TIME');
  assert.throws(() => p.canonicalNodeBytes({ id: 'event:T1', type: 'Event', recordedAt: '2026-11-01T00:00:00' }),
    (e) => e.code === 'E_CANON_TIME');
});

// ============================================================
// 拒绝清单
// ============================================================

test('canonicalization: floats, NaN, Infinity, undefined and exotic values are refused', () => {
  const rejects = (value, code) => {
    assert.throws(() => p.canonicalBytes(value), (e) => {
      assert.strictEqual(e.code, code, 'expected ' + code + ' for ' + String(value) + ', got ' + e.code);
      return true;
    });
  };
  rejects(1.5, 'E_CANON_FLOAT');
  rejects(-0.0001, 'E_CANON_FLOAT');
  rejects(NaN, 'E_CANON_NUMBER');
  rejects(Infinity, 'E_CANON_NUMBER');
  rejects(-Infinity, 'E_CANON_NUMBER');
  rejects(undefined, 'E_CANON_UNDEFINED');
  rejects({ k: undefined }, 'E_CANON_UNDEFINED');
  rejects(BigInt(1), 'E_CANON_UNSUPPORTED');
  rejects(Symbol('x'), 'E_CANON_UNSUPPORTED');
  rejects(() => {}, 'E_CANON_UNSUPPORTED');
  rejects(new Date(), 'E_CANON_UNSUPPORTED');
  rejects(new Map(), 'E_CANON_UNSUPPORTED');
  rejects(new Set(), 'E_CANON_UNSUPPORTED');
  rejects(/re/, 'E_CANON_UNSUPPORTED');
});

test('canonicalization: cycles are refused instead of blowing the stack', () => {
  const cyclic = { id: 'x' };
  cyclic.self = cyclic;
  assert.throws(() => p.canonicalBytes(cyclic), (e) => e.code === 'E_CANON_CYCLE');
  const cyclicArray = [1];
  cyclicArray.push(cyclicArray);
  assert.throws(() => p.canonicalBytes(cyclicArray), (e) => e.code === 'E_CANON_CYCLE');
});

// ============================================================
// 排序与解析
// ============================================================

test('canonicalization: node ids sort by code point, not by locale', () => {
  const ids = ['tag:alpha', 'tag:Zeta', 'event:T10', 'event:T2', 'file:src/a.js'];
  const sorted = p.stableSortById(ids.map((id) => ({ id }))).map((item) => item.id);
  assert.deepStrictEqual(sorted,
    ['event:T10', 'event:T2', 'file:src/a.js', 'tag:Zeta', 'tag:alpha']);
  assert.strictEqual(p.compareNodeId('tag:Zeta', 'tag:alpha'), -1);
  assert.strictEqual(p.compareNodeId('tag:alpha', 'tag:Zeta'), 1);
  assert.strictEqual(p.compareNodeId('a', 'a'), 0);
});

test('canonicalization: stableSortById is stable and does not mutate its input', () => {
  const input = [{ id: 'b', n: 1 }, { id: 'a', n: 2 }, { id: 'b', n: 3 }];
  const snapshot = JSON.stringify(input);
  const sorted = p.stableSortById(input);
  assert.strictEqual(JSON.stringify(input), snapshot, 'input must not be mutated');
  assert.deepStrictEqual(sorted.map((item) => item.n), [2, 1, 3]);
});

test('canonicalization: resolveNodeId maps T12 / pocket:T12 / full ids and guesses nothing', () => {
  const graph = { nodes: [{ id: 'event:T12' }, { id: 'api:event:T12' }, { id: 'file:src/a.js' }] };
  assert.strictEqual(p.resolveNodeId(graph, 'event:T12'), 'event:T12');
  assert.strictEqual(p.resolveNodeId(graph, 'T12'), 'event:T12');
  assert.strictEqual(p.resolveNodeId(graph, 'api:T12'), 'api:event:T12');
  assert.strictEqual(p.resolveNodeId(graph, 'file:src/a.js'), 'file:src/a.js');
  assert.strictEqual(p.resolveNodeId(graph, 'T99'), null);
  assert.strictEqual(p.resolveNodeId(graph, 'web:T12'), null);
  assert.strictEqual(p.resolveNodeId(graph, ''), null);
  assert.strictEqual(p.resolveNodeId(graph, null), null);
});

// ============================================================
// 纯函数性
// ============================================================

test('canonicalization: encoding is a pure function of its input', () => {
  const node = { id: 'event:T1', type: 'Event', label: 'x' };
  const first = Buffer.from(p.canonicalNodeBytes(node));
  const second = Buffer.from(p.canonicalNodeBytes(node));
  assert.ok(first.equals(second), 'two calls must produce identical bytes');
  // 传入的记录不被改写
  const snapshot = JSON.stringify(node);
  p.canonicalNodeBytes(node);
  assert.strictEqual(JSON.stringify(node), snapshot);
});

// ============================================================
// 全量字节基线（第 1 步：编码器单缓冲重写的硬锁）
// ============================================================

/**
 * 19 组黄金向量锁的是「形状」；这里锁的是「整张 1k 图上的每一条记录」。
 *
 * 为什么需要第二把锁：黄金向量覆盖 19 种输入形状，而真实记录有 2448 条、
 * 字段组合远比向量多。编码器改实现（例如从「层层 concat」换成「单缓冲」）时，
 * 只要有一条记录差一个字节，图根就会变 —— 那等于所有已发出的回执、证明包、
 * 缓存栅栏同时失效。所以这里把 2448 条记录的**联合摘要**与总字节数冻住。
 *
 * 期望值冻结的是 node-graph/v4 + canonicalization/v2 的字节形状。
 * 任何一次编码规则改动都必须重新冻结，并在 CHANGELOG 里说明图根变化。
 */
const FROZEN_1K = {
  records: 2448,
  totalBytes: 798886,
  digest: 'sha256:c618d36dbb4bfc70cc534e6272370659eda6404b25566d5fed8df1a4e5e48d02',
  baseGraphRoot: 'sha256:018b62e1d8594b736aeade1bd4c6e5d4e820561de57868d99db91dcc46a4fef0',
};

function benchFixture() {
  const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));
  const store = require(path.join(ROOT, 'shared', 'graph-store'));
  const merkle = require(path.join(ROOT, 'shared', 'merkle'));
  return { bench, store, merkle };
}

test('canonicalization: the 1k fixture reproduces the frozen 2448-record byte digest', () => {
  const { bench, store, merkle } = benchFixture();
  const graph = store.graphOf(store.buildState(bench.syntheticPocket(1), bench.derive));

  assert.strictEqual(graph.nodes.length + graph.edges.length, FROZEN_1K.records,
    'fixture record count drifted — the byte lock below is meaningless if the input changed');

  const hash = crypto.createHash('sha256');
  let totalBytes = 0;
  for (const node of graph.nodes) {
    const bytes = p.canonicalNodeBytes(node);
    hash.update('n');
    hash.update(bytes);
    totalBytes += bytes.length;
  }
  for (const edge of graph.edges) {
    const bytes = p.canonicalEdgeBytes(edge);
    hash.update('e');
    hash.update(bytes);
    totalBytes += bytes.length;
  }

  assert.strictEqual(totalBytes, FROZEN_1K.totalBytes,
    'canonical byte count drifted — the encoder changed the format');
  assert.strictEqual('sha256:' + hash.digest('hex'), FROZEN_1K.digest,
    'canonical bytes drifted — the encoder changed the format');
  assert.strictEqual(merkle.graphRootOf(graph).root, FROZEN_1K.baseGraphRoot,
    'graph root drifted with the encoder');
});

test('canonicalization: the 1k graph root matches docs/BENCH.md character for character', () => {
  const { bench, store, merkle } = benchFixture();
  // docs/BENCH.md 的图根取自「追加一轮之后」的那张图（bench-graph.js 的 fullState），
  // 而同一节的节点/边计数取自追加之前的基线 —— 这是基准脚本现状，不是本测试的取舍。
  const appended = store.buildState(bench.appendOneTurn(bench.syntheticPocket(1), 1), bench.derive);
  const root = merkle.graphRootOf(store.graphOf(appended)).root;
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'BENCH.md'), 'utf8');
  assert.ok(doc.indexOf('- 图根：`' + root + '`') !== -1,
    'docs/BENCH.md no longer records this graph root — regenerate the bench or the encoder drifted');
});
