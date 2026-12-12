'use strict';

/**
 * 检索夹具的可复跑性测试（3.9 M0）
 *
 * M0 的退出条件是「夹具与黄金样本可复跑；生产路径行为零变化」。这里只负责前半句：
 * 同一 seed、同一规模必须得到同一份字节；边界夹具里那些**故意违规的字节**
 * （CRLF / BOM / 非法 UTF-8 截断）必须原样保留，否则 M1 的快路径会对着一个
 * 被编辑器"修好"的假夹具做验证。
 *
 * 100k 节点 / 1M 边的复算默认跳过（约 15 秒、128 MB）：设 `CP_RETRIEVAL_LARGE=1` 才跑，
 * M2 压测时用它确认大夹具也没漂。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, test } = require('./harness');
const fixtures = require(path.join(__dirname, 'fixtures', 'retrieval', 'generate.js'));
const locator = require(path.join(__dirname, 'fixtures', 'retrieval', 'locator-reference.js'));
const vectors = require(path.join(__dirname, 'fixtures', 'retrieval', 'generate-vectors.js'));

const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'retrieval', 'manifest.json'), 'utf8'));
const GOLDEN = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'retrieval', 'golden-vectors.json'), 'utf8'));

function scaleEntry(nodeCount) {
  return MANIFEST.scales.filter((entry) => entry.nodeCount === nodeCount)[0];
}

test('retrieval fixtures: same seed and scale reproduce byte-identical graphs', () => {
  for (const scale of fixtures.DEFAULT_SCALES) {
    const first = fixtures.digestGraph(fixtures.buildGraph(scale, fixtures.SEED));
    const second = fixtures.digestGraph(fixtures.buildGraph(scale, fixtures.SEED));
    assert.strictEqual(first.sha256, second.sha256, 'scale ' + scale + ' is not deterministic across two builds');
    assert.strictEqual(first.bytes, second.bytes, 'scale ' + scale + ' byte length drifted between two builds');

    const frozen = scaleEntry(scale);
    assert.ok(frozen, 'manifest is missing scale ' + scale);
    assert.strictEqual(first.sha256, frozen.sha256,
      'scale ' + scale + ' drifted from fixtures/retrieval/manifest.json — regenerate with '
      + '`node tests/fixtures/retrieval/generate.js` and say why the fixture changed');
  }
});

test('retrieval fixtures: the manifest keeps the edge ratio and covers 100k / 1M', () => {
  assert.deepStrictEqual(MANIFEST.scales.map((entry) => entry.nodeCount), [100, 1000, 10000, 100000],
    'manifest must cover 100 / 1k / 10k / 100k so M2 can compare across scales');
  for (const entry of MANIFEST.scales) {
    assert.strictEqual(entry.nodes, entry.nodeCount, 'scale ' + entry.nodeCount + ' node count mismatch');
    assert.strictEqual(entry.edges, entry.nodeCount * MANIFEST.edgeRatio,
      'scale ' + entry.nodeCount + ' must keep the ' + MANIFEST.edgeRatio + 'x edge ratio, '
      + 'otherwise cross-scale density comparisons are meaningless');
  }
  assert.strictEqual(MANIFEST.edgeRatio, fixtures.EDGE_RATIO);
  assert.strictEqual(MANIFEST.seed, fixtures.SEED);
});

test('retrieval fixtures: the streaming writer emits exactly the digest it promises', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-retrieval-write-'));
  const graph = fixtures.buildGraph(100, fixtures.SEED);
  const expected = fixtures.digestGraph(graph);
  return fixtures.writeGraphJsonl(dir, graph).then((written) => {
    assert.strictEqual(written.sha256, expected.sha256, 'streaming writer and pure digest disagree');
    assert.strictEqual(written.bytes, expected.bytes, 'streaming writer byte length disagrees');
    const onDisk = fs.readFileSync(written.target);
    assert.strictEqual(onDisk.length, expected.bytes, 'written file length disagrees with the digest');
    assert.strictEqual(onDisk.indexOf(13), -1, 'JSONL fixture must stay LF-only');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

test('retrieval fixtures: boundary cases keep the hostile bytes they exist for', () => {
  const cases = fixtures.buildBoundaryCases();
  const byName = {};
  for (const item of cases) byName[item.name] = item;

  for (const required of ['empty-log', 'single-block', 'cross-day', 'duplicate-numbering', 'fix-block',
    'crlf', 'bom', 'large-field', 'truncated-utf8', 'archived']) {
    assert.ok(byName[required], 'boundary case "' + required + '" is missing');
  }

  const crlf = byName.crlf.files['log.md'];
  assert.ok(crlf.indexOf('\r\n') !== -1, 'the CRLF case must actually contain CRLF');

  const bom = byName.bom.files['log.md'];
  assert.strictEqual(bom.charCodeAt(0), 0xfeff, 'the BOM case must actually start with U+FEFF');

  const truncated = byName['truncated-utf8'].files['log.md'];
  assert.ok(Buffer.isBuffer(truncated), 'the truncated UTF-8 case must be raw bytes, not a string');
  const tail = truncated.subarray(truncated.length - 2);
  assert.deepStrictEqual(Array.from(tail), [0xe4, 0xb8], 'the truncated UTF-8 case must end mid-character');
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(truncated),
    'the truncated UTF-8 case must be genuinely undecodable with fatal decoding');

  const large = byName['large-field'].files['log.md'];
  const longest = large.split('\n').reduce((max, line) => Math.max(max, line.length), 0);
  assert.ok(longest >= 200000, 'the large-field case must carry a single line of at least 200k chars, got ' + longest);

  assert.strictEqual(byName['empty-log'].files['log.md'], '', 'the empty-log case must be a zero-byte file');
});

test('retrieval fixtures: boundary digests are stable and frozen', () => {
  const first = fixtures.digestCases(fixtures.buildBoundaryCases());
  const second = fixtures.digestCases(fixtures.buildBoundaryCases());
  assert.strictEqual(first.sha256, second.sha256, 'boundary cases are not deterministic across two builds');
  assert.strictEqual(first.sha256, MANIFEST.boundary.sha256,
    'boundary fixture drifted from manifest.json — regenerate and say why the bytes changed');
  assert.strictEqual(first.bytes, MANIFEST.boundary.bytes, 'boundary byte total drifted');
  assert.strictEqual(MANIFEST.boundary.cases.length, 10, 'manifest must describe all 10 boundary cases');
});

// 默认不注册：一条永远打印 "ok" 的空断言比没有更糟。要跑就显式 opt-in。
if (process.env.CP_RETRIEVAL_LARGE) {  test('retrieval fixtures: the 100k / 1M scale still reproduces', () => {
    const entry = scaleEntry(fixtures.LARGE_SCALE);
    assert.ok(entry, 'manifest is missing the 100k scale');
    const live = fixtures.digestGraph(fixtures.buildGraph(fixtures.LARGE_SCALE, fixtures.SEED));
    assert.strictEqual(live.sha256, entry.sha256, 'the 100k / 1M fixture drifted from the manifest');
    assert.strictEqual(live.bytes, entry.bytes, 'the 100k / 1M fixture byte length drifted');
  });
}

// ── graph-retrieval/v1 黄金向量（方案 A 已冻结）──────────────────────────────

test('retrieval vectors: the frozen expectations still reproduce exactly', () => {
  assert.deepStrictEqual(vectors.buildVectors(), GOLDEN,
    'golden-vectors.json drifted — regenerate with `node tests/fixtures/retrieval/generate-vectors.js` '
    + 'and say whether the contract or the reference changed');
});

test('retrieval vectors: a hit lands on the same ordinal the full scan would give', () => {
  for (const scale of GOLDEN.scales) {
    const graph = fixtures.buildGraph(scale.nodeCount, fixtures.SEED);
    const ids = graph.nodes.map((node) => node.id);
    const index = locator.buildLocator(ids);
    for (const item of scale.cases) {
      const live = locator.lookup(index, item.query);
      assert.strictEqual(live.status, item.expect.status, scale.nodeCount + ' / ' + item.name + ': status drifted');
      if (live.status === 'hit') {
        assert.strictEqual(live.ordinal, item.expect.ordinal, scale.nodeCount + ' / ' + item.name + ': ordinal drifted');
        assert.strictEqual(ids[live.ordinal], item.query, 'the ordinal must point back at the queried id — a wrong node is worse than a miss');
      }
      assert.strictEqual(live.bytesRead, item.expect.bytesRead, scale.nodeCount + ' / ' + item.name + ': byte cost drifted');
    }
  }
});

test('retrieval vectors: byte cost follows log2(pages), not the node count', () => {
  const slope = GOLDEN.slope;
  assert.deepStrictEqual(slope.map((row) => row.nodeCount), [100, 1000, 10000, 100000],
    'the slope table must cover 100 / 1k / 10k / 100k');
  for (let i = 1; i < slope.length; i++) {
    assert.ok(slope[i].hitBytes > slope[i - 1].hitBytes, 'byte cost should grow with page count, however slowly');
  }
  const small = slope[slope.length - 2];
  const large = slope[slope.length - 1];
  const growth = (large.hitBytes - small.hitBytes) / small.hitBytes;
  assert.ok(growth < 0.2,
    '10k → 100k grew ' + (growth * 100).toFixed(1) + '% — over the 20% line means the locator is not O(log pages)');

  // 邻接字节只看度数：同一度数在四个规模上必须完全一致。
  const adjacency = slope.map((row) => row.adjacencyBytes);
  for (const value of adjacency) {
    assert.strictEqual(value, adjacency[0],
      'adjacency bytes must depend on degree only — that is the whole point of reusing the CSR');
  }
  assert.strictEqual(adjacency[0], locator.adjacencyBytes(GOLDEN.scales[0].adjacency.degree),
    'adjacency byte formula drifted from the reference');
});

test('retrieval vectors: a hash collision and a cross-pocket duplicate never yield a wrong node', () => {
  assert.strictEqual(GOLDEN.collision.expect.status, 'hit',
    'two ids sharing an 8-byte prefix must still resolve by full id, not collide into a miss');
  assert.strictEqual(GOLDEN.collision.expect.ordinal, 1, 'the collision case must resolve to the second id, not the first');
  assert.strictEqual(GOLDEN.ambiguous.expect.status, 'ambiguous',
    'the same id twice means two pockets — report AMBIGUOUS_NODE instead of picking one');

  // 现场复算一遍，避免只信 fixture。
  const collided = locator.buildLocator(['event:T1', 'event:T2'], { hashFn: () => 'deadbeefdeadbeef' });
  assert.strictEqual(locator.lookup(collided, 'event:T2').ordinal, 1);
  const duplicated = locator.buildLocator(['event:T1', 'event:T1']);
  assert.strictEqual(locator.lookup(duplicated, 'event:T1').status, 'ambiguous');
});
