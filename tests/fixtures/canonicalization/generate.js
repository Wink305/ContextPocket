'use strict';

/**
 * 黄金向量生成器（一次性工具，不在测试套件里跑）。
 *
 * 用法：`node tests/fixtures/canonicalization/generate.js`
 *
 * 期望值一旦冻结进 golden-vectors.json，就只能靠改 fixture 来改；改的人必须说明
 * 为什么 —— 要么是规范变了（同时 bump `canonicalization/v2`），要么是实现有 bug。
 * 这个生成器只是省掉手抄 19 组长 hex 的活，它**不能**证明实现符合规范：
 * 规范符合性由 tests/canonicalization.js 里手写的结构断言与拒绝清单负责。
 *
 * 注意 JSON 表达不了 `-0`（`JSON.stringify(-0)` 是 `"0"`），所以负零那条断言
 * 写在 tests/canonicalization.js 里，不进 fixture。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const p = require(path.join(__dirname, '..', '..', '..', 'shared', 'graph-primitives'));

function sha256Of(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

function encode(kind, input) {
  if (kind === 'value') return Buffer.from(p.canonicalBytes(input));
  if (kind === 'node') return Buffer.from(p.canonicalNodeBytes(input));
  if (kind === 'edge') return Buffer.from(p.canonicalEdgeBytes(input));
  throw new Error('unknown kind ' + kind);
}

function entry(name, covers, kind, input, extra) {
  const buffer = encode(kind, input);
  const record = Object.assign({
    name,
    covers,
    kind,
    input,
    expectedLength: buffer.length,
    expectedSha256: sha256Of(buffer),
  }, extra || {});
  if (buffer.length <= 512) record.expectedHex = buffer.toString('hex');
  return record;
}

// 组合字符 / 代理对 / 控制字符一律写成显式 \u 转义，fixture 因此是纯 ASCII，
// 读它的人不会因为编辑器编码不同而看到不同的东西。
const COMBINING_E = 'e\u0301';      // NFD
const PRECOMPOSED_E = '\u00e9';     // NFC
const EMOJI = '\ud83d\ude00';       // U+1F600，代理对

const vectors = [
  entry('empty-string', '空字符串', 'value', ''),
  entry('newline-tab', '含换行与制表符的字符串', 'value', 'a\nb\tc'),
  entry('emoji-and-combining-mark', '含 emoji 与组合字符的字符串', 'value', COMBINING_E + EMOJI),
  entry('object-key-order-a', '键顺序不同的对象（写法 A）', 'value', { b: 1, a: 2 }),
  entry('object-key-order-b', '键顺序不同的对象（写法 B）', 'value', { a: 2, b: 1 }),
  entry('node-default-fields', '缺省字段：14 个键全部显式写出，null 也写', 'node',
    { id: 'event:T1', type: 'Event', label: 'x' }),
  entry('long-string-over-64k', '超长字符串（>64KB）', 'value', 'x'.repeat(70000),
    { inputRepeat: { unit: 'x', count: 70000 } }),
  entry('nul-in-string', '含 \\u0000 的字符串', 'value', 'a\u0000b'),
  entry('negative-and-zero', '负数与零', 'value', [-1, 0, 42]),
  entry('node-timezone-a', '同一时刻的不同时区表示（写法 A）', 'node',
    { id: 'event:T1', type: 'Event', recordedAt: '2026-11-02T00:00:00+08:00' }),
  entry('node-timezone-b', '同一时刻的不同时区表示（写法 B）', 'node',
    { id: 'event:T1', type: 'Event', recordedAt: '2026-11-01T16:00:00Z' }),
  entry('unicode-nfc', 'Unicode NFC 与 NFD 的同一文本（NFC 写法）', 'value', PRECOMPOSED_E),
  entry('unicode-nfd', 'Unicode NFC 与 NFD 的同一文本（NFD 写法）', 'value', COMBINING_E),
  entry('unit-separator-in-value', '含 0x1f 的字段值', 'value', 'a\u001fb'),
  entry('empty-array', '空数组', 'value', []),
  entry('single-element-array', '单元素数组', 'value', [null]),
  entry('null-and-booleans', 'null 与小写布尔', 'value', [null, true, false]),
  entry('integer-over-1e21', '大整数不使用科学计数法', 'value', 1e21),
  entry('edge-minimal', '边记录：13 个键全部显式写出', 'edge',
    { from: 'event:T1', to: 'file:src/a.js', type: 'affects' }),
];

for (const vector of vectors) {
  if (vector.inputRepeat) vector.input = null;
  if (vector.input === null) delete vector.input;
}

const node = { id: 'event:T1', type: 'Event', label: 'x' };
const edge = { from: 'event:T1', to: 'file:src/a.js', type: 'affects' };

const fixture = {
  canonicalization: p.CANONICALIZATION_VERSION,
  graphSchema: p.GRAPH_SCHEMA,
  note: 'expectedHex 只在 <= 512 字节时给出，方便人工核对编码；长向量用 expectedLength + expectedSha256 锁死。'
    + ' JSON 表达不了 -0，负零收敛那条断言写在 tests/canonicalization.js 里。',
  vectors,
  derived: {
    nodeCasKey: p.nodeCasKey(node),
    edgeDigest: p.edgeDigest(edge),
    nodeLeafHash: p.nodeLeafHash(node, [edge]),
    graphRoot: p.graphRootOf([node], [edge]),
    emptyGraphRoot: p.merkleRoot([]),
  },
};

const target = path.join(__dirname, 'golden-vectors.json');
fs.writeFileSync(target, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
console.log('wrote ' + target + ' with ' + vectors.length + ' vectors');
