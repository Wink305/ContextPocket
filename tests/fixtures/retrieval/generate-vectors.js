'use strict';

/**
 * `graph-retrieval/v1` 黄金向量生成器（一次性工具 + 测试可 require）。
 *
 * 用法：`node tests/fixtures/retrieval/generate-vectors.js`
 *
 * 向量按 `docs/contracts/graph-retrieval.v1.md` §5 冻结：命中 / 缺失 / 歧义 / 碰撞 /
 * 邻接字节 / 跨规模斜率。期望值由 `locator-reference.js` 算出——它只是**抄写**，
 * 不能证明实现正确；正确性由 `tests/retrieval-fixtures.js` 的结构断言与 M2 的
 * 真实实现对照负责。
 */

const fs = require('fs');
const path = require('path');
const locator = require('./locator-reference');
const fixtures = require('./generate');

const SCALES = [100, 1000, 10000];

function caseOf(name, query, result) {
  return {
    name,
    query,
    expect: {
      status: result.status,
      pageIndex: result.pageIndex,
      ordinal: result.ordinal,
      bytesRead: result.bytesRead,
    },
  };
}

function buildVectors() {
  const vector = {
    schema: 'graph-retrieval/v1',
    plan: 'A',
    locator: {
      capacity: locator.PAGE_CAPACITY,
      pageRecordBytes: locator.PAGE_RECORD_BYTES,
      entryBytes: locator.ENTRY_BYTES,
    },
    note: '期望值由 tests/fixtures/retrieval/locator-reference.js 算出。M2 的实现必须自己对上，'
      + '不许 require 参考实现——否则就是自己证明自己对。',
    scales: [],
    collision: null,
    ambiguous: null,
    slope: [],
  };

  for (const scale of SCALES) {
    const graph = fixtures.buildGraph(scale, fixtures.SEED);
    const ids = graph.nodes.map((node) => node.id);
    const index = locator.buildLocator(ids);

    const probes = [ids[0], ids[Math.floor(ids.length / 2)], ids[ids.length - 1], 'event:T999999'];
    const cases = probes.map((id, i) => caseOf(i === 3 ? 'missing' : ['first-id', 'middle-id', 'last-id'][i], id, locator.lookup(index, id)));

    vector.scales.push({
      nodeCount: scale,
      pageCount: index.pages.length,
      locatorBytes: locator.locatorBytes(index),
      cases,
      adjacency: {
        degree: fixtures.EDGE_RATIO,
        bytes: locator.adjacencyBytes(fixtures.EDGE_RATIO),
      },
    });
  }

  // 碰撞：8 字节前缀相同，页内必须靠完整 id 分辨。
  const collided = locator.buildLocator(['event:T1', 'event:T2'], { hashFn: () => 'deadbeefdeadbeef' });
  vector.collision = {
    note: '两条 id 的 8 字节前缀被人为压成同一个值；命中仍必须唯一。',
    query: 'event:T2',
    expect: (() => {
      const result = locator.lookup(collided, 'event:T2');
      return { status: result.status, pageIndex: result.pageIndex, ordinal: result.ordinal, bytesRead: result.bytesRead };
    })(),
  };

  // 歧义：同一个 id 出现在两个口袋，只能报歧义。
  const duplicated = locator.buildLocator(['event:T1', 'event:T1']);
  vector.ambiguous = {
    note: '同一 id 出现两次 = 跨口袋重名；不猜，报 AMBIGUOUS_NODE。',
    query: 'event:T1',
    expect: (() => {
      const result = locator.lookup(duplicated, 'event:T1');
      return { status: result.status, pageIndex: result.pageIndex, bytesRead: result.bytesRead };
    })(),
  };

  // 斜率：只随 log2(pageCount) 变，不随节点数线性变。
  for (const scale of [100, 1000, 10000, 100000]) {
    const pageCount = Math.ceil(scale / locator.PAGE_CAPACITY);
    const steps = Math.ceil(Math.log2(pageCount));
    vector.slope.push({
      nodeCount: scale,
      pageCount,
      steps,
      hitBytes: steps * locator.PAGE_RECORD_BYTES + locator.PAGE_CAPACITY * locator.ENTRY_BYTES,
      adjacencyBytes: locator.adjacencyBytes(fixtures.EDGE_RATIO),
    });
  }

  return vector;
}

if (require.main === module) {
  const vector = buildVectors();
  const target = path.join(__dirname, 'golden-vectors.json');
  fs.writeFileSync(target, JSON.stringify(vector, null, 2) + '\n', 'utf8');
  console.log('wrote ' + target);
  for (const scale of vector.scales) {
    console.log('  scale ' + scale.nodeCount + ': pages ' + scale.pageCount + ' / locatorBytes ' + scale.locatorBytes);
  }
  console.log('  collision -> ' + vector.collision.expect.status + ' ordinal ' + vector.collision.expect.ordinal);
  console.log('  ambiguous -> ' + vector.ambiguous.expect.status);
  for (const row of vector.slope) {
    console.log('  slope ' + row.nodeCount + ': pages ' + row.pageCount + ' steps ' + row.steps + ' hitBytes ' + row.hitBytes);
  }
}

module.exports = { SCALES, buildVectors };
