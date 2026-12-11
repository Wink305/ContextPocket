#!/usr/bin/env node
'use strict';

/**
 * ContextPocket — 3.8 门禁诊断剖析（**不属于测试套件**，不挂 tests/run.js）
 *
 * 用法：
 *   node tests/profile-graph.js            人读的 Markdown
 *   node tests/profile-graph.js --json     JSON
 *   node tests/profile-graph.js --scale=10 换规模（默认 1 = 约 1k 节点）
 *   node tests/profile-graph.js --samples=40
 *
 * 两件事：
 *
 *   A. **热查询五段剖析** —— 把「读缓存 + 查询 + 出结果」拆成
 *      加载 / 校验 / 解析 / 遍历 / 序列化，各自计时（默认 25 次采样，报 p50 / p95）。
 *      另外单独量一次**内存内热查询**（bench-graph.js 的口径：不读盘、不解析、不校验），
 *      用来核对 docs/BENCH.md 里那个 22.9ms 到底花在哪一段。
 *
 *   B. **增量失效面剖析** —— 统计改一个源之后：重新派生了多少节点、重算了多少叶子、
 *      合并与索引那一段占多少。四个场景：
 *        A 改 log.md（基准现状，78% 派生节点）
 *        B 改 adr-001.md（小源，5 个节点）—— 代表「按块失效」的粒度上限
 *        C 改 log.md 里的**一轮**（仍然整文件脏，用来证明文件粒度下省不掉）
 *        D 加一个**零节点**的新源（dirty=1、派生 0）—— 量当前设计的纯固定成本
 *
 * 夹具直接 require scripts/bench-graph.js，保证与 docs/BENCH.md 同一份合成口袋、
 * 同一个 derive。任何一处不同，数字就没法对照。
 *
 * 只读：不写 docs/、不写包内文件，唯一的写是 os.tmpdir() 下的临时缓存目录。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT = path.join(__dirname, '..');

const args = process.argv.slice(2);
const wantJson = args.indexOf('--json') !== -1;
const scaleArg = args.find((a) => a.indexOf('--scale=') === 0);
const samplesArg = args.find((a) => a.indexOf('--samples=') === 0);
const SCALE = scaleArg ? Number(scaleArg.split('=')[1]) : 1;
const SAMPLES = samplesArg ? Number(samplesArg.split('=')[1]) : 25;

// ============================================================
// 计数器：在 require graph-store **之前**包住原语
// ============================================================
//
// graph-store.js 在模块加载时把原语解构进局部变量，所以必须先包、后 require。
// 包装只累加时间与次数，不改返回值。

const primitives = require(path.join(ROOT, 'shared', 'graph-primitives'));

const counters = {
  leafCalls: 0, leafMs: 0,
  merkleCalls: 0, merkleMs: 0,
  projectNodeCalls: 0, projectNodeMs: 0,
  projectEdgeCalls: 0, projectEdgeMs: 0,
  canonicalNodeBytesCalls: 0, canonicalNodeBytesMs: 0,
  canonicalEdgeBytesCalls: 0, canonicalEdgeBytesMs: 0,
};

function instrument(target, name, key) {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function instrumented() {
    const start = performance.now();
    const value = original.apply(this, arguments);
    counters[key + 'Ms'] += performance.now() - start;
    counters[key + 'Calls'] += 1;
    return value;
  };
}

instrument(primitives, 'nodeLeafHash', 'leaf');
instrument(primitives, 'merkleRoot', 'merkle');
instrument(primitives, 'projectNode', 'projectNode');
instrument(primitives, 'projectEdge', 'projectEdge');
instrument(primitives, 'canonicalNodeBytes', 'canonicalNodeBytes');
instrument(primitives, 'canonicalEdgeBytes', 'canonicalEdgeBytes');

function resetCounters() {
  for (const key of Object.keys(counters)) counters[key] = 0;
}

// 包完之后才 require 存储层。
const store = require(path.join(ROOT, 'shared', 'graph-store'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));
const bench = require(path.join(ROOT, 'scripts', 'bench-graph'));

// ============================================================
// 采样
// ============================================================

function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return {
    n: sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
  };
}

/** 对 `fn(i)` 采样 n 次，返回 {ms, value} 的统计。 */
function sample(n, fn) {
  const ms = [];
  let value = null;
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    value = fn(i);
    ms.push(performance.now() - start);
  }
  return { stats: stats(ms), value };
}

// ============================================================
// A. 热查询剖析
// ============================================================

/** 把序列化后的状态写到临时目录，模拟真实缓存落盘。 */
function writeCache(serialized) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-profile-'));
  for (const name of store.SEGMENT_NAMES) {
    fs.writeFileSync(path.join(dir, name), serialized.segments[name]);
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(serialized.manifest));
  return dir;
}

/**
 * 叶子与图根复算：`deserializeState` 末尾做的那件事。
 * 单独量一次，用来从「校验」里把它和 crc32 分开。
 */
function leafVerifyCost(state) {
  const start = performance.now();
  const outByNode = new Map();
  for (const edge of state.edges.values()) {
    if (!outByNode.has(edge.from)) outByNode.set(edge.from, []);
    outByNode.get(edge.from).push(edge);
  }
  const ids = Array.from(state.nodes.keys()).sort();
  for (const id of ids) primitives.nodeLeafHash(state.nodes.get(id), outByNode.get(id) || []);
  primitives.merkleRoot(ids.map((id) => primitives.toDigest(state.leaves.get(id))));
  return performance.now() - start;
}

/**
 * `verifyDepsAgainstTables` 的等价复算：依赖表 ↔ 节点/边表自洽 + 反向索引逐条比对。
 * 逐条抄自 graph-store.js 的同名逻辑，只用来计时。
 */
function depsVerifyCost(state) {
  const start = performance.now();
  const declaredNodes = new Map();
  const declaredEdges = new Map();
  for (const unit of state.deps.units) {
    for (const nodeId of unit.nodeIds) {
      if (!state.nodes.has(nodeId)) throw new Error('deps says ' + nodeId + ' exists');
      if (!declaredNodes.has(nodeId)) declaredNodes.set(nodeId, []);
      if (declaredNodes.get(nodeId).indexOf(unit.source) === -1) declaredNodes.get(nodeId).push(unit.source);
    }
    for (const key of unit.edgeIds) {
      if (!state.edges.has(key)) throw new Error('deps says edge exists');
      if (!declaredEdges.has(key)) declaredEdges.set(key, []);
      if (declaredEdges.get(key).indexOf(unit.source) === -1) declaredEdges.get(key).push(unit.source);
    }
  }
  let acc = 0;
  for (const nodeId of state.nodes.keys()) if (!declaredNodes.has(nodeId)) acc++;
  for (const key of state.edges.keys()) if (!declaredEdges.has(key)) acc++;
  const reverseKeys = Object.keys(state.deps.nodeToSources);
  acc += reverseKeys.length === declaredNodes.size ? 0 : 1;
  for (const nodeId of reverseKeys) {
    const declared = declaredNodes.get(nodeId);
    if (!declared) continue;
    const expected = declared.slice().sort();
    const actual = state.deps.nodeToSources[nodeId];
    if (actual.length !== expected.length) acc++;
    else for (let i = 0; i < expected.length; i++) if (actual[i] !== expected[i]) acc++;
  }
  return { ms: performance.now() - start, mismatches: acc };
}

/** 从 CSR 段直接取视图（零拷贝，前提是 Buffer 的 byteOffset 4 字节对齐）。 */
function csrView(segments, nodeCount) {
  const buffer = segments['adjacency.bin'];
  const aligned = buffer.byteOffset % 4 === 0;
  const base = buffer.byteOffset + 8;
  const outOffsets = aligned
    ? new Uint32Array(buffer.buffer, base, nodeCount + 1)
    : new Uint32Array(buffer.slice(8, 8 + (nodeCount + 1) * 4).buffer);
  return { aligned, outOffsets };
}

function profileHotQuery(scale, samples) {
  const sources = bench.syntheticPocket(scale);
  const built = store.buildState(sources, bench.derive);
  const serialized = store.serializeState(built);
  const dir = writeCache(serialized);
  const graph = store.graphOf(built);
  const nodeCount = graph.nodes.length;
  const edgeCount = graph.edges.length;

  // 每段一条采样序列。
  const phases = {
    load: [],        // 读 7 个文件（manifest + 6 段）
    checksum: [],    // crc32 × 6 + 长度核对
    parse: [],       // 字节 → JS 对象（deserialize 减去校验）
    traverse: [],    // graphOf + indexOf + 邻接 + BFS
    serialize: [],   // 查询结果 → JSON
    deserializeTotal: [],
    leafVerify: [],
    depsVerify: [],
    graphOf: [],
    indexOf: [],
    adjacency: [],
    bfs: [],
    serializeFull: [],
    verify: [],
    endToEnd: [],
  };

  const first = store.deserializeState({
    manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')),
    segments: Object.fromEntries(store.SEGMENT_NAMES.map((n) => [n, fs.readFileSync(path.join(dir, n))])),
  });
  const startId = first.nodes.size > 0 ? Array.from(first.nodes.keys()).sort()[0] : null;

  // 单循环：五段都在这一个循环里测，端到端 = 五段之和（不含归因用的重复工作）。
  // 拆开成两个循环会让两次测量之间的机器漂移进到占比里，占比就不可信了。
  const parseMs = [];
  for (let i = 0; i < samples; i++) {
    let t = performance.now();
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const segments = {};
    for (const name of store.SEGMENT_NAMES) segments[name] = fs.readFileSync(path.join(dir, name));
    const loadMs = performance.now() - t;
    phases.load.push(loadMs);

    t = performance.now();
    for (const name of store.SEGMENT_NAMES) {
      const expected = manifest.segments[name];
      if (segments[name].length !== expected.length) throw new Error('length mismatch');
      if (store.crc32(segments[name]) !== expected.crc32) throw new Error('crc mismatch');
    }
    const crcMs = performance.now() - t;
    phases.checksum.push(crcMs);

    // deserializeState 内部**又做一遍** crc32 与叶子复算 —— 那是真实路径，照实计。
    t = performance.now();
    const state = store.deserializeState({ manifest, segments });
    const deserializeMs = performance.now() - t;
    phases.deserializeTotal.push(deserializeMs);

    // 归因：把 deserialize 里的两件大事单独再量一遍（重复工作，只进「其中」行，不进端到端）。
    const leafMs = leafVerifyCost(state);
    const depsMs = depsVerifyCost(state).ms;
    phases.leafVerify.push(leafMs);
    phases.depsVerify.push(depsMs);
    const parse = Math.max(0, deserializeMs - crcMs - leafMs - depsMs);
    parseMs.push(parse);
    // 校验 = deserialize 里除「解码成对象」以外的全部：crc32 + 叶子/根复算 + deps 自洽
    phases.verify.push(crcMs + leafMs + depsMs);

    t = performance.now();
    const g = store.graphOf(state);
    phases.graphOf.push(performance.now() - t);

    t = performance.now();
    const index = store.indexOf(state);
    phases.indexOf.push(performance.now() - t);

    t = performance.now();
    const adjacency = new Map();
    for (let k = 0; k < index.outOffsets.length - 1; k++) {
      const targets = [];
      for (let j = index.outOffsets[k]; j < index.outOffsets[k + 1]; j++) targets.push(index.strings[index.outTargets[j]]);
      adjacency.set(index.strings[k], targets);
    }
    phases.adjacency.push(performance.now() - t);

    t = performance.now();
    const walked = startId === null ? null
      : primitives.bfs(adjacency, startId, { maxDepth: 3, maxNodes: 200, maxEdges: 400 });
    phases.bfs.push(performance.now() - t);

    t = performance.now();
    const order = walked && walked.order ? walked.order : [];
    JSON.stringify({
      nodes: order.map((id) => state.nodes.get(id)).filter(Boolean),
      truncated: walked ? walked.truncated : true,
      visitedNodes: walked ? walked.visitedNodes : 0,
      visitedEdges: walked ? walked.visitedEdges : 0,
    });
    phases.serialize.push(performance.now() - t);

    const traverse = phases.graphOf[phases.graphOf.length - 1]
      + phases.indexOf[phases.indexOf.length - 1]
      + phases.adjacency[phases.adjacency.length - 1]
      + phases.bfs[phases.bfs.length - 1];
    phases.traverse.push(traverse);

    // 端到端 = 真实路径各段之和：读盘 + deserializeState（内含 crc/叶子/deps 校验 + 解码）+ 查询 + 出结果。
    // 单独的 crcMs 只用于归因，不能再加一遍。
    phases.endToEnd.push(loadMs + deserializeMs + traverse + phases.serialize[phases.serialize.length - 1]);

    t = performance.now();
    JSON.stringify(g);
    phases.serializeFull.push(performance.now() - t);
  }
  phases.parse = parseMs;

  // ---- 内存内热查询（bench-graph.js 的口径：不读盘、不解析、不校验）----
  const inMemory = sample(samples, () => {
    const g = store.graphOf(built);
    const index = store.indexOf(built);
    const start = g.nodes.length > 0 ? g.nodes[0].id : null;
    if (start !== null) {
      const adjacency = new Map();
      for (let i = 0; i < index.outOffsets.length - 1; i++) {
        const targets = [];
        for (let k = index.outOffsets[i]; k < index.outOffsets[i + 1]; k++) targets.push(index.strings[index.outTargets[k]]);
        adjacency.set(index.strings[i], targets);
      }
      primitives.bfs(adjacency, start, { maxDepth: 3, maxNodes: 200, maxEdges: 400 });
    }
    return null;
  });

  // ---- 索引重建的归因：出边摘要（每条边一次 sha256）----
  const summaryCost = sample(samples, () => {
    let bytes = 0;
    for (const edge of graph.edges) bytes += store.outEdgeSummary(edge).length;
    return bytes;
  });

  // ---- CSR 段直接取视图 vs 重建索引 ----
  const csr = sample(samples, () => {
    const view = csrView(serialized.segments, nodeCount);
    return view.outOffsets.length;
  });

  // ---- 段体积 ----
  const segmentBytes = {};
  for (const name of store.SEGMENT_NAMES) segmentBytes[name] = serialized.segments[name].length;
  segmentBytes.total = Object.values(segmentBytes).reduce((a, b) => a + b, 0);

  return {
    scale,
    nodeCount,
    edgeCount,
    sourceCount: Object.keys(sources).length,
    serializedBytes: bench.bytesOf(serialized).length,
    segmentBytes,
    graphRoot: merkle.graphRootOf(graph).root,
    phases: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, stats(v)])),
    inMemory: inMemory.stats,
    outEdgeSummary: summaryCost.stats,
    csrView: csr.stats,
    csrAligned: csrView(serialized.segments, nodeCount).aligned,
    cacheDir: dir,
  };
}

// ============================================================
// B. 增量失效面剖析
// ============================================================

/** 每个源产出多少节点 —— 直接解释「为什么一个源能牵动 78%」。 */
function nodesPerSource(sources) {
  const rows = [];
  const ownerOf = new Map(); // nodeId -> Set(源名)
  let total = 0;
  for (const name of Object.keys(sources)) {
    const produced = bench.derive(sources, [name]) || { nodes: [], edges: [] };
    const unique = new Set();
    for (const node of produced.nodes) {
      unique.add(node.id);
      if (!ownerOf.has(node.id)) ownerOf.set(node.id, new Set());
      ownerOf.get(node.id).add(name);
    }
    rows.push({ name, nodes: produced.nodes.length, unique: unique.size, edges: produced.edges.length });
    total += produced.nodes.length;
  }
  rows.sort((a, b) => b.nodes - a.nodes);
  return { rows, total, ownerOf };
}

/** log.md 里每轮产出的节点数分布 —— 「按块失效」的粒度上限。 */
function nodesPerBlock(sources) {
  const blocks = bench.parseBlocks(sources['log.md']);
  const counts = [];
  for (const block of blocks) {
    const single = bench.renderSource([block]);
    const produced = bench.derive({ 'log.md': single }, ['log.md']) || { nodes: [] };
    counts.push({ turn: block.turn, nodes: produced.nodes.length });
  }
  const total = counts.reduce((sum, c) => sum + c.nodes, 0);
  const sorted = counts.map((c) => c.nodes).sort((a, b) => a - b);
  return {
    blockCount: counts.length,
    totalNodes: total,
    min: sorted[0],
    median: sorted[Math.floor(sorted.length / 2)],
    max: sorted[sorted.length - 1],
    sample: counts.slice(0, 5),
  };
}

function profileIncremental(scale, samples) {
  const sources = bench.syntheticPocket(scale);
  const baseline = store.buildState(sources, bench.derive);
  const fullGraph = store.graphOf(baseline);
  const totalNodes = fullGraph.nodes.length;
  const totalLeaves = fullGraph.nodes.length;

  // 全量基准（同一份源，重新全量构建一次的时间）
  const full = sample(samples, () => store.buildState(sources, bench.derive));

  const perSource = nodesPerSource(sources);
  const perBlock = nodesPerBlock(sources);

  // log.md 的理论失效面：所有以它为产源之一的节点。这就是「改一个源为什么牵动 78%」。
  let logOwned = 0;
  let logShared = 0;
  for (const set of perSource.ownerOf.values()) {
    if (!set.has('log.md')) continue;
    logOwned++;
    if (set.size > 1) logShared++;
  }
  const logSurface = {
    ownedNodes: logOwned,
    sharedNodes: logShared,
    totalNodes,
    share: totalNodes > 0 ? logOwned / totalNodes : 0,
    unique: perSource.rows.length > 0 ? perSource.rows[0].unique : 0,
  };

  /** 一个场景：给定新 sources，量 updateState，并拆开 derive / 叶子 / 根 / 其余。 */
  function scenario(label, mutate) {
    const next = mutate(sources);
    // 基线在计时区外建好（与 bench-graph.js 同口径），否则会把一次全量构建的 GC 压力算进来。
    const baselines = [];
    for (let i = 0; i < samples; i++) baselines.push(store.buildState(sources, bench.derive));
    const runs = [];
    const ratios = [];
    const fulls = [];
    for (let i = 0; i < samples; i++) {
      let deriveCalls = 0;
      let derivedNodes = 0;
      let derivedSources = 0;
      // 提示要原样透传：丢掉第三个参数，store 拿不到脏块，派生又会变成整源，
      // 量到的就不是块增量了（这个坑和 `blocks()` 是同一个）。
      const countedDerive = (allSources, names, hint) => {
        deriveCalls++;
        derivedSources += names.length;
        const produced = bench.derive(allSources, names, hint);
        derivedNodes += produced.nodes.length;
        return produced;
      };
      // 计数包装不能把块清单吞掉：没有 `blocks()`，store 会退回整文件粒度，
      // 量到的就不是块增量了（这个坑踩过一次：C 场景 77%）。
      countedDerive.blocks = bench.derive.blocks;

      // 同一次采样内交替测全量与增量：机器降频时两边一起慢，比值才稳。
      const fullStart = performance.now();
      store.buildState(next, bench.derive);
      const fullMs = performance.now() - fullStart;
      fulls.push(fullMs);

      // 计数器必须在全量构建**之后**清，否则会把全量那次叶子哈希算进增量。
      resetCounters();
      const start = performance.now();
      const result = store.updateState(next, countedDerive, baselines[i]);
      const total = performance.now() - start;
      if (fullMs > 0) ratios.push(total / fullMs);

      runs.push({
        total,
        leafMs: counters.leafMs,
        leafCalls: counters.leafCalls,
        merkleMs: counters.merkleMs,
        merkleCalls: counters.merkleCalls,
        projectNodeMs: counters.projectNodeMs,
        projectNodeCalls: counters.projectNodeCalls,
        projectEdgeMs: counters.projectEdgeMs,
        projectEdgeCalls: counters.projectEdgeCalls,
        derivedNodes,
        derivedSources,
        deriveCalls,
        rebuiltNodeIds: result.rebuild.rebuiltNodeIds.length,
        status: result.rebuild.status,
        dirtySources: result.rebuild.dirtySources.length,
      });
    }

    // derive 单独量：同样的脏源，只跑派生，不含合并。
    const dirtyNames = runs[0].dirtySources === 0 ? [] : null;
    let deriveOnly = { stats: stats([0]), derivedNodes: 0 };
    if (dirtyNames === null) {
      const mutateOnce = mutate(sources);
      const dirty = Object.keys(mutateOnce).filter((name) => !sources[name] || sources[name] !== mutateOnce[name]);
      // derive 单独量与 store 同口径：先按块 hash 算出脏块，再带 hint 派生。
      const hint = { blocks: new Map() };
      for (const name of dirty) {
        const before = new Map((bench.derive.blocks(sources, name) || []).map((b) => [b.key, b.hash]));
        const after = bench.derive.blocks(mutateOnce, name) || [];
        const keys = new Set();
        for (const b of after) if (before.get(b.key) !== b.hash) keys.add(b.key);
        const seen = new Set(after.map((b) => b.key));
        for (const key of before.keys()) if (!seen.has(key)) keys.add(key);
        hint.blocks.set(name, keys);
      }
      deriveOnly = sample(samples, () => {
        let nodes = 0;
        for (const name of dirty) nodes += (bench.derive(mutateOnce, [name], hint) || { nodes: [] }).nodes.length;
        return nodes;
      });
      deriveOnly.derivedNodes = deriveOnly.value;
    }

    const pick = (key) => stats(runs.map((r) => r[key]));
    return {
      label,
      status: runs[0].status,
      dirtySources: runs[0].dirtySources,
      derivedNodes: runs[0].derivedNodes,
      derivedSources: runs[0].derivedSources,
      deriveCalls: runs[0].deriveCalls,
      rebuiltNodeIds: runs[0].rebuiltNodeIds,
      total: pick('total'),
      full: stats(fulls),
      ratio: stats(ratios),
      deriveOnly: deriveOnly.stats,
      deriveOnlyNodes: deriveOnly.derivedNodes,
      leaf: pick('leafMs'),
      leafCalls: pick('leafCalls'),
      merkle: pick('merkleMs'),
      merkleCalls: pick('merkleCalls'),
      projectNode: pick('projectNodeMs'),
      projectEdge: pick('projectEdgeMs'),
      // 其余 = 总量 − derive − 叶子 − 根 − 投影（赢家表、cloneState、deps 重建、排序）
      residual: stats(runs.map((r) => Math.max(0, r.total - r.leafMs - r.merkleMs - r.projectNodeMs - r.projectEdgeMs))),
      // 更保守的「其余」：再减掉单独量的 derive
      residualAfterDerive: stats(runs.map((r) => Math.max(0,
        r.total - r.leafMs - r.merkleMs - r.projectNodeMs - r.projectEdgeMs
        - (deriveOnly.stats.p50 || 0)))),
    };
  }

  const scenarios = [];

  // A：改 log.md（基准现状）
  scenarios.push(scenario('A 改 log.md（现状）', (src) => bench.appendOneTurn(src, scale)));

  // B：改 adr-001.md —— 小源，5 个节点，代表「按块失效」的粒度
  scenarios.push(scenario('B 改 adr-001.md（小源）', (src) => {
    const next = Object.assign({}, src);
    next['adr-001.md'] = String(src['adr-001.md']).replace('ADR 结论 1', 'ADR 结论 1（改）');
    return next;
  }));

  // C：只改 log.md 里的一轮 —— 文件粒度下仍然整文件脏
  scenarios.push(scenario('C 改 log.md 的一轮', (src) => {
    const next = Object.assign({}, src);
    next['log.md'] = String(src['log.md']).replace('第 100 轮改动', '第 100 轮改动（改）');
    return next;
  }));

  // D：加一个零节点新源 —— 纯固定成本（dirty=1、派生 0、touch 0）
  scenarios.push(scenario('D 加零节点新源（固定成本）', (src) => {
    const next = Object.assign({}, src);
    next['zz-noop.md'] = '这一行不产生任何块\n';
    return next;
  }));

  // 固定成本的可归因部分：全图排序、全图 merkle。
  const sortCost = sample(samples, () => store.graphOf(baseline).nodes.length);
  const merkleCost = sample(samples, () => {
    const ids = Array.from(baseline.nodes.keys()).sort();
    return primitives.merkleRoot(ids.map((id) => primitives.toDigest(baseline.leaves.get(id))));
  });

  return {
    scale,
    totalNodes,
    totalLeaves,
    edgeCount: fullGraph.edges.length,
    full: full.stats,
    perSource,
    perBlock,
    logSurface,
    scenarios,
    fixedCostParts: { graphOfSort: sortCost.stats, merkleRoot: merkleCost.stats },
  };
}

// ============================================================
// C. 单位成本（抗噪归因）
// ============================================================
//
// 这台机器上整段计时抖动很大（同一段 p50 能差 2 倍），但**单位成本 × 次数**很稳。
// 热查询的开销几乎全是「每个节点一次叶哈希」「每条边一次摘要」「每次查询一次重建」，
// 所以用计数乘单位成本来交叉核对分段时间。

function unitCosts(scale) {
  const sources = bench.syntheticPocket(scale);
  const state = store.buildState(sources, bench.derive);
  const graph = store.graphOf(state);
  const node = graph.nodes[Math.floor(graph.nodes.length / 2)];
  const edge = graph.edges[Math.floor(graph.edges.length / 2)];
  const digests = graph.nodes.map((n) => primitives.toDigest(state.leaves.get(n.id)));
  const segments = store.serializeState(state).segments;

  function measure(n, fn) {
    for (let i = 0; i < Math.min(500, n); i++) fn(i);
    const samples = [];
    for (let r = 0; r < 7; r++) {
      const start = performance.now();
      for (let i = 0; i < n; i++) fn(i);
      samples.push((performance.now() - start) * 1e6 / n);
    }
    samples.sort((a, b) => a - b);
    return { minNs: samples[0], p50Ns: samples[3] };
  }

  return {
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    sha256_65b: measure(20000, () => require('crypto').createHash('sha256').update(Buffer.alloc(65, 7)).digest()),
    canonicalNode: measure(20000, () => primitives.canonicalNodeBytes(node)),
    canonicalEdge: measure(20000, () => primitives.canonicalEdgeBytes(edge)),
    nodeLeafHash: measure(20000, () => primitives.nodeLeafHash(node, [])),
    outEdgeSummary: measure(20000, () => store.outEdgeSummary(edge)),
    merkleRoot: measure(Math.max(1, Math.floor(2000 / Math.max(1, digests.length))), () => primitives.merkleRoot(digests)),
    csrView: measure(20000, () => new Uint32Array(segments['adjacency.bin'].buffer, segments['adjacency.bin'].byteOffset + 8, graph.nodes.length + 1)),
  };
}

// ============================================================
// 输出
// ============================================================

function ms(value) {
  return value === undefined || value === null ? '-' : value.toFixed(2);
}

function us(ns) {
  return ns === undefined || ns === null ? '-' : (ns / 1000).toFixed(1);
}

function renderMarkdown(hot, inc, units) {
  const lines = [];
  lines.push('# 3.8 门禁诊断：热查询五段剖析 + 增量失效面');
  lines.push('');
  lines.push('> 由 `node tests/profile-graph.js` 生成。合成口袋（与 `docs/BENCH.md` 同一夹具），');
  lines.push('> 每段 ' + hot.phases.load.n + ' 次采样。数字随机器浮动，看量级与占比。');
  lines.push('');
  lines.push('## 规模');
  lines.push('');
  lines.push('- 源文件：' + hot.sourceCount + '；节点：' + hot.nodeCount + '；边：' + hot.edgeCount);
  lines.push('- 序列化总字节：' + hot.serializedBytes);
  lines.push('- 段体积：' + store.SEGMENT_NAMES.map((n) => n + ' ' + hot.segmentBytes[n]).join('、'));
  lines.push('');
  lines.push('## A. 热查询五段（从磁盘缓存到查询结果 JSON）');
  lines.push('');
  lines.push('| 段 | p50 (ms) | p95 (ms) | 占端到端 p50 | 含什么 |');
  lines.push('|---|---|---|---|---|');
  const total50 = hot.phases.endToEnd.p50;
  const share = (v) => total50 > 0 ? (v / total50 * 100).toFixed(1) + '%' : '-';
  const rows = [
    ['加载', hot.phases.load, '读 manifest + 6 个段文件（OS 页缓存已热）'],
    ['校验', hot.phases.verify, 'crc32 × 6 + 每个节点重算叶哈希 + 全树根 + deps 自洽'],
    ['解析', hot.phases.parse, '字节 → JS 对象（strings/nodes/edges/leaves/deps 解码）'],
    ['遍历', hot.phases.traverse, 'graphOf 排序 + indexOf 重建 + 邻接 Map + 一次 BFS'],
    ['序列化', hot.phases.serialize, '查询结果 → JSON（BFS 子图）'],
    ['**端到端**', hot.phases.endToEnd, '五段之和（= 读盘 + deserializeState + 查询 + 出结果）'],
  ];
  for (const [label, s, note] of rows) {
    lines.push('| ' + label + ' | ' + ms(s.p50) + ' | ' + ms(s.p95) + ' | ' + share(s.p50) + ' | ' + note + ' |');
  }
  lines.push('');
  lines.push('归因用的独立测量（同一批采样）：');
  lines.push('');
  lines.push('| 项 | p50 (ms) | p95 (ms) | 说明 |');
  lines.push('|---|---|---|---|');
  lines.push('| deserializeState 整体 | ' + ms(hot.phases.deserializeTotal.p50) + ' | ' + ms(hot.phases.deserializeTotal.p95) + ' | 校验 + 解析 + 叶子复算 + deps 自洽 |');
  lines.push('| 其中 crc32 × 6 | ' + ms(hot.phases.checksum.p50) + ' | ' + ms(hot.phases.checksum.p95) + ' | 段级校验和 |');
  lines.push('| 其中叶子/根复算 | ' + ms(hot.phases.leafVerify.p50) + ' | ' + ms(hot.phases.leafVerify.p95) + ' | 每个节点重算 nodeLeafHash + 全树 merkleRoot |');
  lines.push('| 其中 deps 自洽 | ' + ms(hot.phases.depsVerify.p50) + ' | ' + ms(hot.phases.depsVerify.p95) + ' | 依赖表 ↔ 节点/边表 + 反向索引 |');
  lines.push('| graphOf（一次排序） | ' + ms(hot.phases.graphOf.p50) + ' | ' + ms(hot.phases.graphOf.p95) + ' | 1101 节点 + 1347 边全排序 |');
  lines.push('| indexOf（内部又排一次） | ' + ms(hot.phases.indexOf.p50) + ' | ' + ms(hot.phases.indexOf.p95) + ' | 含 graphOf + 驻留 + 邻接 + 每条边一次 sha256 |');
  lines.push('| 其中 outEdgeSummary | ' + ms(hot.outEdgeSummary.p50) + ' | ' + ms(hot.outEdgeSummary.p95) + ' | ' + hot.edgeCount + ' 条边 × sha256 |');
  lines.push('| 邻接 Map 构建 | ' + ms(hot.phases.adjacency.p50) + ' | ' + ms(hot.phases.adjacency.p95) + ' | 由 index 摊平成 Map（bench 自己的那步） |');
  lines.push('| BFS（3 跳，≤200 节点） | ' + ms(hot.phases.bfs.p50) + ' | ' + ms(hot.phases.bfs.p95) + ' | 真正的图遍历 |');
  lines.push('| 整图 JSON（graph show 口径） | ' + ms(hot.phases.serializeFull.p50) + ' | ' + ms(hot.phases.serializeFull.p95) + ' | 1101 节点 + 1347 边 stringify |');
  lines.push('| **内存内热查询**（BENCH.md 口径） | ' + ms(hot.inMemory.p50) + ' | ' + ms(hot.inMemory.p95) + ' | 不读盘、不解析、不校验 |');
  lines.push('| CSR 段取视图（零拷贝） | ' + ms(hot.csrView.p50) + ' | ' + ms(hot.csrView.p95) + ' | 直接 new Uint32Array 看 adjacency.bin |');
  lines.push('');
  lines.push('## B. 增量失效面');
  lines.push('');
  lines.push('- 图节点 ' + inc.totalNodes + '，边 ' + inc.edgeCount + '，全量 p50 ' + ms(inc.full.p50) + 'ms / p95 ' + ms(inc.full.p95) + 'ms');
  lines.push('- 源数 ' + inc.perSource.rows.length + '，派生节点合计 ' + inc.perSource.total + '（含跨源重复）');
  lines.push('- 最大的源：' + inc.perSource.rows.slice(0, 3).map((r) => r.name + ' ' + r.nodes + ' 节点').join('、'));
  lines.push('- log.md 的失效面：唯一产出 ' + inc.logSurface.unique + ' 节点，其中 ' + inc.logSurface.sharedNodes
    + ' 个同时被别的源产出；以它为产源的节点合计 ' + inc.logSurface.ownedNodes + ' / ' + inc.logSurface.totalNodes
    + '（' + (inc.logSurface.share * 100).toFixed(1) + '%）');
  lines.push('- log.md 单轮派生节点：中位 ' + inc.perBlock.median + '、最少 ' + inc.perBlock.min + '、最多 ' + inc.perBlock.max + '（共 ' + inc.perBlock.blockCount + ' 轮）');
  lines.push('');
  lines.push('| 场景 | 脏源 | 派生节点 | 重算叶子 | 总 p50 | 占全量（同轮交替） | derive | 叶子 | 根 | 其余 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const s of inc.scenarios) {
    const pct = (s.ratio.p50 * 100).toFixed(1) + '%';
    lines.push('| ' + s.label + ' | ' + s.dirtySources + ' | ' + s.derivedNodes + ' | ' + s.leafCalls.p50
      + ' | ' + ms(s.total.p50) + ' | ' + pct + ' | ' + ms(s.deriveOnly.p50)
      + ' | ' + ms(s.leaf.p50) + ' | ' + ms(s.merkle.p50) + ' | ' + ms(s.residualAfterDerive.p50) + ' |');
  }
  lines.push('');
  lines.push('固定成本的独立测量：`graphOf` 全排序 p50 ' + ms(inc.fixedCostParts.graphOfSort.p50)
    + 'ms、全树 `merkleRoot` p50 ' + ms(inc.fixedCostParts.merkleRoot.p50) + 'ms。');
  lines.push('');
  if (units) {
    lines.push('## C. 单位成本（抗噪归因）');
    lines.push('');
    lines.push('| 操作 | 单次 (µs, min) | 单次 (µs, p50) | 每次操作次数 | 折算 (ms) |');
    lines.push('|---|---|---|---|---|');
    lines.push('| sha256(65B) | ' + us(units.sha256_65b.minNs) + ' | ' + us(units.sha256_65b.p50Ns) + ' | — | — |');
    lines.push('| canonicalNodeBytes | ' + us(units.canonicalNode.minNs) + ' | ' + us(units.canonicalNode.p50Ns) + ' | ' + units.nodeCount + ' | ' + ms(units.canonicalNode.minNs * units.nodeCount / 1e6) + ' |');
    lines.push('| canonicalEdgeBytes | ' + us(units.canonicalEdge.minNs) + ' | ' + us(units.canonicalEdge.p50Ns) + ' | ' + units.edgeCount + ' | ' + ms(units.canonicalEdge.minNs * units.edgeCount / 1e6) + ' |');
    lines.push('| nodeLeafHash（无出边） | ' + us(units.nodeLeafHash.minNs) + ' | ' + us(units.nodeLeafHash.p50Ns) + ' | ' + units.nodeCount + ' | ' + ms(units.nodeLeafHash.minNs * units.nodeCount / 1e6) + ' |');
    lines.push('| outEdgeSummary | ' + us(units.outEdgeSummary.minNs) + ' | ' + us(units.outEdgeSummary.p50Ns) + ' | ' + units.edgeCount + ' | ' + ms(units.outEdgeSummary.minNs * units.edgeCount / 1e6) + ' |');
    lines.push('| merkleRoot（整棵树） | ' + us(units.merkleRoot.minNs) + ' | ' + us(units.merkleRoot.p50Ns) + ' | 1 | ' + ms(units.merkleRoot.minNs / 1e6) + ' |');
    lines.push('| CSR 段取视图 | ' + us(units.csrView.minNs) + ' | ' + us(units.csrView.p50Ns) + ' | 1 | ' + ms(units.csrView.minNs / 1e6) + ' |');
    lines.push('');
    lines.push('「折算」= 单位成本 × 该操作在一次缓存加载 / 一次查询里的次数，用来核对上表的分段占比。');
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

const hot = profileHotQuery(SCALE, SAMPLES);
const inc = profileIncremental(SCALE, SAMPLES);
const units = unitCosts(SCALE);

if (wantJson) {
  process.stdout.write(JSON.stringify({ hot, incremental: inc, units }, null, 2) + '\n');
} else {
  process.stdout.write(renderMarkdown(hot, inc, units));
}

// 清掉临时缓存目录（唯一写盘的地方）
try {
  fs.rmSync(hot.cacheDir, { recursive: true, force: true });
} catch (e) {
  // 清理失败不影响结论
}
