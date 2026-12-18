#!/usr/bin/env node
'use strict';

/**
 * RetrievalBench（3.9 M5 可复现基准，手工脚本，不进 npm test）
 *
 * 用法：
 *   node tests/profile-retrieval.js            100 / 1k / 10k（默认）
 *   node tests/profile-retrieval.js --large    追加 100k 节点 / 1M 边
 *   node tests/profile-retrieval.js --json     额外打印机器可读 JSON
 *
 * 回答两件事，同页呈现：
 *   1. 规模斜率：locator.bin / filters.bin 的构建字节，命中读取字节，与全量扫描对照
 *      （ordinal 必须与 ids.indexOf 完全一致，错节点 0）。
 *   2. 业务载荷：同一张图上，快档句柄与全量真值路径的 Query IR 结果必须逐字相同，
 *      只允许审计字段（plan.mode / stats.retrievalBytes / scannedNodes）不同。
 *   3. 上下文成本：同一口袋上默认 pack 与 --capsule 的序列化字节对照（合成夹具，
 *      只证明机制；真实项目数字见 docs/BENCH-3.9.md 的真实脱敏项目一节）。
 *
 * 计时是单进程现测，只作同机对照，不冒充跨机基准。字节数是确定性的，与机器无关。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, makeLinkedPocket, cleanup, ROOT } = require('./harness');

const fixtures = require(path.join(__dirname, 'fixtures', 'retrieval', 'generate.js'));
const retrieval = require(path.join(ROOT, 'lib', 'graph-retrieval'));
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));
const capsuleMod = require(path.join(ROOT, 'lib', 'context-capsule'));
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));

const ARGV = process.argv.slice(2);
const LARGE = ARGV.includes('--large');
const JSON_OUT = ARGV.includes('--json');

const SCALES = [100, 1000, 10000].concat(LARGE ? [100000] : []);
const PAYLOAD_FIELDS = ['nodes', 'edges', 'complete', 'truncated', 'reason', 'covered', 'omissions', 'path', 'pathEdges'];

function payloadOf(result) {
  const out = {};
  for (const field of PAYLOAD_FIELDS) {
    if (result[field] !== undefined) out[field] = result[field];
  }
  return out;
}

function msOf(ns) {
  return Math.round(Number(ns) / 1e4) / 100;
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function timeNs(fn) {
  const t0 = process.hrtime.bigint();
  const result = fn();
  const t1 = process.hrtime.bigint();
  return { ns: Number(t1 - t0), result: result };
}

function compareCodePoint(a, b) {
  const left = String(a);
  const right = String(b);
  if (left === right) return 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const cpLeft = left.codePointAt(i);
    const cpRight = right.codePointAt(j);
    if (cpLeft !== cpRight) return cpLeft < cpRight ? -1 : 1;
    i += cpLeft > 0xffff ? 2 : 1;
    j += cpRight > 0xffff ? 2 : 1;
  }
  return i >= left.length ? -1 : 1;
}

/** 把合成图整理成 graph-store 的规范序（节点按 id、边按 from/type/to 码点序）。 */
function canonicalizeGraph(graph) {
  graph.nodes.sort((a, b) => compareCodePoint(a.id, b.id));
  graph.edges.sort((a, b) => compareCodePoint(a.from, b.from)
    || compareCodePoint(a.type, b.type)
    || compareCodePoint(a.to, b.to));
  return graph;
}

/** 按 graph-store adjacency.bin 的冻结布局给合成图编码一份 CSR（测试侧夹具）。 */
function buildAdjacencyBuffer(graph) {
  const n = graph.nodes.length;
  const m = graph.edges.length;
  const ordinalOf = new Map();
  for (let i = 0; i < n; i++) ordinalOf.set(graph.nodes[i].id, i);
  const outOffsets = new Uint32Array(n + 1);
  const inOffsets = new Uint32Array(n + 1);
  for (const edge of graph.edges) {
    outOffsets[ordinalOf.get(edge.from) + 1]++;
    inOffsets[ordinalOf.get(edge.to) + 1]++;
  }
  for (let i = 0; i < n; i++) {
    outOffsets[i + 1] += outOffsets[i];
    inOffsets[i + 1] += inOffsets[i];
  }
  const outTargets = new Uint32Array(m);
  const outTypes = new Uint32Array(m);
  const inSources = new Uint32Array(m);
  const typeIds = new Map();
  const inCursor = inOffsets.slice(0, n);
  // graph.edges 已按 from/type/to 规范序：全局顺序即每个 from 的出边顺序，
  // 扫描全局边填充每个 to 的入边也天然按 source 有序。
  for (let ei = 0; ei < m; ei++) {
    const edge = graph.edges[ei];
    const fromOrd = ordinalOf.get(edge.from);
    const toOrd = ordinalOf.get(edge.to);
    if (!typeIds.has(edge.type)) typeIds.set(edge.type, typeIds.size);
    outTargets[ei] = toOrd;
    outTypes[ei] = typeIds.get(edge.type);
    inSources[inCursor[toOrd]++] = fromOrd;
  }
  const offsetsBytes = (n + 1) * 4;
  const buffer = Buffer.alloc(8 + offsetsBytes * 2 + m * 44);
  buffer.writeUInt32LE(n, 0);
  buffer.writeUInt32LE(m, 4);
  let pos = 8;
  for (let i = 0; i <= n; i++) buffer.writeUInt32LE(outOffsets[i], pos + i * 4);
  pos += offsetsBytes;
  for (let i = 0; i < m; i++) buffer.writeUInt32LE(outTargets[i], pos + i * 4);
  pos += m * 4;
  for (let i = 0; i < m; i++) buffer.writeUInt32LE(outTypes[i], pos + i * 4);
  pos += m * 4;
  for (let i = 0; i <= n; i++) buffer.writeUInt32LE(inOffsets[i], pos + i * 4);
  pos += offsetsBytes;
  for (let i = 0; i < m; i++) buffer.writeUInt32LE(inSources[i], pos + i * 4);
  return buffer;
}

/** 与 lib/graph-store-bridge.js 的 loadRetrieval().filterOrdinals 同一口径（快档句柄的内存版）。 */
function handleOf(locatorBuffer, filtersBuffer, adjacencyBuffer) {
  const groups = retrieval.decodeFilters(filtersBuffer);
  return {
    locator: retrieval,
    locatorBuffer: locatorBuffer,
    adjacencyBuffer: adjacencyBuffer,
    canonicalGraph: true,
    filterOrdinals(where) {
      if (!where || where.length === 0) return null;
      let acc = null;
      let bytesRead = 0;
      for (const cond of where) {
        if (cond.op !== '=') return null;
        const value = cond.value === null || cond.value === undefined ? '' : String(cond.value);
        const ordinals = groups.get(cond.field + '\u0000' + value);
        if (!ordinals) return { ordinals: [], bytesRead: 0 };
        const set = new Set(ordinals);
        bytesRead += ordinals.length * 4;
        if (acc === null) acc = set;
        else acc = new Set(Array.from(acc).filter((o) => set.has(o)));
      }
      return { ordinals: Array.from(acc || []).sort((a, b) => a - b), bytesRead: bytesRead };
    },
  };
}

function benchScale(scale) {
  const graph = canonicalizeGraph(fixtures.buildGraph(scale, fixtures.SEED));
  const ids = graph.nodes.map((node) => node.id);

  const locatorBuild = timeNs(() => retrieval.encodeLocator(ids));
  const locatorBuffer = locatorBuild.result;
  const filtersBuild = timeNs(() => retrieval.encodeFilters(graph));
  const filtersBuffer = filtersBuild.result;
  const adjacencyBuffer = buildAdjacencyBuffer(graph);

  // ---- 定位命中：样本取确定的 5 个位置 + 1 个不存在的 id ----
  const sampleIdx = [0, Math.floor(scale / 4), Math.floor(scale / 2), Math.floor((3 * scale) / 4), scale - 1];
  const hitTimes = [];
  let hitBytes = null;
  let wrong = 0;
  for (const idx of sampleIdx) {
    const id = ids[idx];
    const expected = ids.indexOf(id); // 全量扫描真值
    for (let round = 0; round < 5; round++) {
      const run = timeNs(() => retrieval.lookupOrdinal(locatorBuffer, id, ids));
      hitTimes.push(run.ns);
      const hit = run.result;
      if (hit.status !== 'hit' || hit.ordinal !== expected || ids[hit.ordinal] !== id) wrong++;
      hitBytes = hit.bytesRead;
    }
  }
  const missingId = 'event:__retrieval_bench_missing__';
  const missing = retrieval.lookupOrdinal(locatorBuffer, missingId, ids);
  assert.strictEqual(missing.status, 'missing', 'a missing id must report missing');
  assert.strictEqual(ids.indexOf(missingId), -1, 'the missing sample must really be absent');
  assert.strictEqual(wrong, 0, 'locator hit must equal the full-scan ordinal on every sample');

  // ---- filters.bin 名单：type=Claim 的序号集合必须与全量扫描逐项一致 ----
  const decoded = retrieval.decodeFilters(filtersBuffer);
  const claimOrdinals = decoded.get('type\u0000Claim') || [];
  const claimFullScan = [];
  for (let i = 0; i < graph.nodes.length; i++) {
    if (graph.nodes[i].type === 'Claim') claimFullScan.push(i);
  }
  assert.deepStrictEqual(claimOrdinals, claimFullScan, 'filters postings must equal the full-scan ordinal list');

  // ---- 查询业务载荷：快档句柄 vs 全量真值路径，逐字相同 ----
  const handle = handleOf(locatorBuffer, filtersBuffer, adjacencyBuffer);
  const irs = [
    {
      name: 'filter-claim',
      expectedMode: 'exact-locator+filters',
      ir: {
        from: 'ALL',
        where: [{ field: 'type', op: '=', value: 'Claim' }],
        expand: { maxHops: 0 },
        budget: { limit: 20 },
      },
    },
  ];
  const supportsEdge = graph.edges.find((edge) => edge.type === 'supports');
  if (supportsEdge) {
    irs.push({
      name: 'evidence-for',
      expectedMode: 'exact-locator+adjacency-range',
      ir: {
        from: supportsEdge.to,
        edge: { types: ['supports', 'refutes'], direction: 'in' },
        expand: { maxHops: 1 },
        budget: { limit: 20 },
      },
    });
  }
  const queryRows = [];
  for (const item of irs) {
    // 快慢交替各跑 5 次取中位：单次毫秒级读数受 JIT / GC 影响太大，不拿噪声冒充差距。
    const fastTimes = [];
    const slowTimes = [];
    let fast = null;
    let slow = null;
    for (let round = 0; round < 5; round++) {
      const fastRun = timeNs(() => graphQuery.runQuery(graph, item.ir, handle));
      fast = fastRun.result;
      fastTimes.push(fastRun.ns);
      const slowRun = timeNs(() => graphQuery.runQuery(graph, item.ir));
      slow = slowRun.result;
      slowTimes.push(slowRun.ns);
    }
    assert.deepStrictEqual(payloadOf(fast), payloadOf(slow), item.name + ': fast payload must equal full-scan payload');
    assert.strictEqual(fast.plan.mode, item.expectedMode, item.name + ': fast path must report its mode');
    assert.strictEqual(slow.plan.mode, 'full-scan-reference', item.name + ': reference path must report its mode');
    assert.ok(fast.stats.scannedNodes <= slow.stats.scannedNodes, item.name + ': fast path may not scan more nodes');
    queryRows.push({
      name: item.name,
      mode: fast.plan.mode,
      fastMs: msOf(median(fastTimes)),
      slowMs: msOf(median(slowTimes)),
      fastScanned: fast.stats.scannedNodes,
      slowScanned: slow.stats.scannedNodes,
      fastRetrievalBytes: fast.stats.retrievalBytes,
      adjacencyRanges: fast.plan.stages.expand.adjacencyRanges,
      loadedSegments: fast.stats.loadedSegments,
      returned: fast.stats.returned,
      parity: true,
    });
  }

  return {
    scale: scale,
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    locatorBytes: locatorBuffer.length,
    locatorBuildMs: msOf(locatorBuild.ns),
    filtersBytes: filtersBuffer.length,
    adjacencySegmentBytes: adjacencyBuffer.length,
    filtersBuildMs: msOf(filtersBuild.ns),
    pageCount: retrieval.readLocatorHeader(locatorBuffer).pageCount,
    hitBytes: hitBytes,
    hitMedianMs: msOf(median(hitTimes)),
    hitSamples: hitTimes.length,
    claimPostings: claimOrdinals.length,
    wrong: wrong,
    queries: queryRows,
  };
}

function benchCapsule() {
  const { pocketDir } = makeLinkedPocket('profile-capsule');
  const absolutePath = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(absolutePath, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(absolutePath, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖，只用 Node 内置模块\n', 'utf8');

  const pack = buildContextPack(pocketDir, '倒排索引', {});
  const capsule = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  assert.deepStrictEqual(capsuleMod.validateCapsule(capsule), [], 'the measured capsule must pass its own validator');
  const packBytes = Buffer.byteLength(JSON.stringify(pack), 'utf8');
  const capsuleBytes = Buffer.byteLength(JSON.stringify(capsule), 'utf8');
  let rawBytes = 0;
  for (const entry of fs.readdirSync(pocketDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.md$/.test(entry.name)) {
      rawBytes += fs.statSync(path.join(pocketDir, entry.name)).size;
    }
  }
  return {
    rawBytes: rawBytes,
    packBytes: packBytes,
    capsuleBytes: capsuleBytes,
    ratio: Math.round((capsuleBytes / packBytes) * 1000) / 1000,
    capsuleComplete: capsule.complete,
    omissions: capsule.omissions.length,
    gaps: capsule.gaps.length,
  };
}

function main() {
  const report = {
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    cpu: (os.cpus()[0] && os.cpus()[0].model) || 'unknown',
    totalMemGb: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    scales: [],
    capsule: null,
  };

  console.log('RetrievalBench · node ' + report.node + ' · ' + report.platform + ' · ' + report.cpu + ' · ' + report.totalMemGb + ' GB');
  console.log('');
  console.log('| scale (nodes/edges) | locator B | pageCount | hit B | hit p50 ms | filters B | Claim postings | wrong |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const scale of SCALES) {
    const row = benchScale(scale);
    report.scales.push(row);
    console.log('| ' + row.nodes + ' / ' + row.edges + ' | ' + row.locatorBytes + ' | ' + row.pageCount
      + ' | ' + row.hitBytes + ' | ' + row.hitMedianMs + ' | ' + row.filtersBytes + ' | '
      + row.claimPostings + ' | ' + row.wrong + ' |');
  }
  console.log('');
  console.log('| scale | query | fast ms | full ms | fast scanned | full scanned | ranges | retrievalBytes | returned | parity |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const row of report.scales) {
    for (const q of row.queries) {
      console.log('| ' + row.nodes + ' | ' + q.name + ' | ' + q.fastMs + ' | ' + q.slowMs + ' | '
        + q.fastScanned + ' | ' + q.slowScanned + ' | ' + q.adjacencyRanges + ' | ' + q.fastRetrievalBytes + ' | '
        + q.returned + ' | ' + (q.parity ? 'OK' : 'DIFF') + ' |');
    }
  }
  console.log('');
  report.capsule = benchCapsule();
  console.log('| capsule fixture | pocket md B | default pack B | capsule B | ratio (capsule/pack) | complete | omissions | gaps |');
  console.log('|---|---|---|---|---|---|---|---|');
  console.log('| linked pocket | ' + report.capsule.rawBytes + ' | ' + report.capsule.packBytes + ' | '
    + report.capsule.capsuleBytes + ' | ' + report.capsule.ratio + ' | ' + report.capsule.capsuleComplete
    + ' | ' + report.capsule.omissions + ' | ' + report.capsule.gaps + ' |');

  if (JSON_OUT) {
    console.log('');
    console.log(JSON.stringify(report, null, 2));
  }
}

try {
  main();
} finally {
  cleanup();
}