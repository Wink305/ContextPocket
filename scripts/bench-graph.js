#!/usr/bin/env node
'use strict';

/**
 * ContextPocket — 图存储基准（3.8 P0 探针 · 第 6 步）
 *
 * 用法：
 *   node scripts/bench-graph.js            打印 Markdown 表格到 stdout
 *   node scripts/bench-graph.js --json     打印 JSON
 *   node scripts/bench-graph.js --write    写入 docs/BENCH.md（**默认不写盘**）
 *   node scripts/bench-graph.js --quick    少跑几轮（CI 冒烟用）
 *   node scripts/bench-graph.js --samples=200  1k 档采样次数（默认 20；10k 档固定 5）
 *
 * 每个场景在计时前先跑一次**预热**（不计入采样）。门禁写的是 p95，而这台机器上
 * 同一段 p95 能在 1.4–2.3 倍之间跳（docs/DECISIONS-3.8.md §8.5），所以热查询这类
 * 毫秒级场景必须用 ≥200 次采样 + 预热才谈得上「p95 ≤ 5ms」。
 *
 * 四个场景（ROADMAP §P1）：
 *   - 冷重建：没有任何缓存，从 sources 全量构建；
 *   - 热查询：同进程第二次，取图 + 建邻接下标 + 一次有界 BFS；
 *   - 单文件增量：只往 log.md 追加一轮，走 updateState；
 *   - 全量对照：同一份 sources 全量重建，并断言与增量**逐字节一致**。
 *
 * 口径说明：
 *   - 合成口袋，不是真实口袋：log 约 200 轮 + 30 ADR + 40 R，另有 10k 档。
 *   - 「访问的源文件数」量的是**被读正文算哈希 / 被派生**的源数；真实系统里它对应
 *     实际 open 的文件数，这里是内存里的等价物。
 *   - 「派生的节点数」量的是 derive() 产出的节点条数（不是去重后的图节点数）。
 *   - p50 / p95 / max 取自重复采样；内存峰值取采样期间 process.memoryUsage().heapUsed 的最大值。
 *
 * 探针阶段不接主线：这里的 derive 与 tests/graph-incremental.js 的合成 derive 同形但
 * 各自独立（bench 随包发布，tests/ 不在 npm files 白名单里）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const store = require('../shared/graph-store');
const primitives = require('../shared/graph-primitives');
const merkle = require('../shared/merkle');

const args = process.argv.slice(2);
const wantJson = args.indexOf('--json') !== -1;
const wantWrite = args.indexOf('--write') !== -1;
const quick = args.indexOf('--quick') !== -1;

const samplesArg = args.filter((arg) => arg.indexOf('--samples=') === 0)[0];
const SAMPLES = samplesArg ? Math.max(2, parseInt(samplesArg.slice('--samples='.length), 10) || 0) : 0;

const REPEATS = SAMPLES || (quick ? 5 : 20);
// 10k 档单轮就要 1 秒上下，跟 1k 同比例采样会把基准跑成十分钟。扩展档固定 5 次。
const REPEATS_LARGE = quick ? 2 : 5;

// ============================================================
// 合成口袋
// ============================================================

const TAG_POOL = ['arch', 'veto', 'pref', 'adr', 'inferred', 'bug', 'perf', 'sec', 'api', 'db', 'ui', 'ops'];

function makeBlock(turn, gist, extra) {
  return Object.assign({
    turn,
    gist,
    tags: [],
    when: null,
    affects: [],
    action: '',
    decision: null,
    correction: null,
    corrects: null,
    ref: null,
    archived: false,
  }, extra || {});
}

function renderBlock(block) {
  const lines = ['## ' + block.turn + ' · ' + block.gist];
  if (block.tags.length > 0) lines.push('tags: ' + block.tags.join(' '));
  if (block.when) lines.push('when: ' + block.when);
  if (block.affects.length > 0) lines.push('affects: ' + block.affects.join(' '));
  if (block.action) lines.push('action: ' + block.action);
  if (block.decision) lines.push('decision: ' + block.decision);
  if (block.correction) lines.push('correction: ' + block.correction);
  if (block.corrects) lines.push('corrects: ' + block.corrects);
  if (block.ref) lines.push('ref: ' + block.ref);
  if (block.archived) lines.push('archived');
  return lines.join('\n');
}

function renderSource(blocks) {
  return blocks.map(renderBlock).join('\n\n') + '\n';
}

/**
 * 解析块清单。
 *
 * 按**源文本**缓存最近几份解析结果：一次增量里 `derive.blocks`（脏检查）与
 * `derive`（真派生）读的是同一份文本，没必要解析两遍。返回的数组是副本，
 * 块对象共享 —— 调用方要改块就先复制（`mutateTurn` 就是这么做的）。
 */
const PARSE_CACHE_LIMIT = 4;
const parseCache = new Map();

function parseBlocks(body) {
  const text = String(body);
  const cached = parseCache.get(text);
  if (cached) {
    parseCache.delete(text);
    parseCache.set(text, cached);
    return cached.slice();
  }
  const blocks = [];
  let current = null;
  let raw = null;
  const flush = () => {
    if (current) current.raw = raw.join('\n').replace(/\s+$/, '');
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.indexOf('## ') === 0) {
      flush();
      const match = /^##\s+([A-Z]+\d+)\s+·\s*(.*)$/.exec(line);
      current = match ? makeBlock(match[1], match[2]) : null;
      raw = [line];
      if (current) blocks.push(current);
      continue;
    }
    if (!current) continue;
    raw.push(line);
    if (line.indexOf('tags:') === 0) current.tags = line.slice(5).trim().split(/\s+/).filter(Boolean);
    else if (line.indexOf('when:') === 0) current.when = line.slice(5).trim();
    else if (line.indexOf('affects:') === 0) current.affects = line.slice(8).trim().split(/\s+/).filter(Boolean);
    else if (line.indexOf('action:') === 0) current.action = line.slice(7).trim();
    else if (line.indexOf('decision:') === 0) current.decision = line.slice(9).trim();
    else if (line.indexOf('correction:') === 0) current.correction = line.slice(11).trim();
    else if (line.indexOf('corrects:') === 0) current.corrects = line.slice(9).trim();
    else if (line.indexOf('ref:') === 0) current.ref = line.slice(4).trim();
    else if (line.indexOf('archived') === 0) current.archived = true;
  }
  flush();
  parseCache.set(text, blocks);
  while (parseCache.size > PARSE_CACHE_LIMIT) {
    parseCache.delete(parseCache.keys().next().value);
  }
  return blocks.slice();
}

let derivedNodeCount = 0;
let derivedSourceCount = 0;

function turnNumberOf(turn) {
  return Number(String(turn).replace(/^[A-Z]+/, ''));
}

/**
 * 全局更正表：target turn → { corrector, source }。
 *
 * `corrects: T99` 是**跨块**依赖：更正块的内容会改到被更正块的 Event.status /
 * validTo 与它全部出边的 validTo。它正是块契约必须报进「影响集合」的那部分。
 */
const correctionCache = new WeakMap(); // sources -> Map(scopeKey -> Map)

/**
 * 谁更正了谁。只扫**本次要派生的源**：store 的增量一次只派一个脏源，扫全表
 * 会让「改一块」的固定成本变成 O(所有源) —— 10k 档就是 701 个文件各解析一遍。
 * 作用域进缓存键，同一份 sources 的不同作用域各存一份。
 */
function correctionMap(sources, names) {
  const scope = (names && names.length ? names.slice() : Object.keys(sources)).sort();
  const scopeKey = scope.join('\u0000');
  let byScope = correctionCache.get(sources);
  if (!byScope) {
    byScope = new Map();
    correctionCache.set(sources, byScope);
  }
  const cached = byScope.get(scopeKey);
  if (cached) return cached;
  const map = new Map();
  for (const name of scope) {
    for (const block of parseBlocks(sources[name] === undefined ? '' : sources[name])) {
      if (block.corrects) map.set(block.corrects, { corrector: block, source: name });
    }
  }
  byScope.set(scopeKey, map);
  return map;
}

/** 一个 block 的直接产出。derive 与 units 共用同一份 id 逻辑，不许两套。 */
function emitBlock(block, name, corrections) {
  const nodes = [];
  const edges = [];
  const eventId = 'event:' + block.turn;
  const turnNumber = turnNumberOf(block.turn);
  const correction = corrections.get(block.turn) || null;
  const correctedAt = correction ? turnNumberOf(correction.corrector.turn) : null;
  nodes.push({
    id: eventId,
    type: 'Event',
    label: block.gist,
    source: name,
    recordedAt: turnNumber,
    status: correction ? 'corrected' : (block.archived ? 'ended' : 'active'),
    validTo: correctedAt,
    evidenceStrength: block.tags.indexOf('inferred') === -1 ? 'strong' : 'inferred',
  });
  for (const tag of block.tags) {
    nodes.push({ id: 'tag:' + tag, type: 'Rule', label: tag, source: name, provenance: { by: name } });
    edges.push({ from: eventId, to: 'tag:' + tag, type: 'declared', source: name, validTo: correctedAt });
  }
  for (const file of block.affects) {
    nodes.push({ id: 'file:' + file, type: 'File', label: file, source: name, provenance: { by: name } });
    edges.push({ from: eventId, to: 'file:' + file, type: 'affects', source: name, recordedAt: turnNumber, validTo: correctedAt });
  }
  if (block.decision) {
    const decisionId = 'decision:' + block.turn;
    nodes.push({ id: decisionId, type: 'Decision', label: block.decision, source: name, recordedAt: turnNumber });
    edges.push({ from: eventId, to: decisionId, type: 'implements', source: name, validTo: correctedAt });
  }
  if (block.correction) {
    const correctionId = 'correction:' + block.turn;
    nodes.push({ id: correctionId, type: 'Claim', label: block.correction, source: name, recordedAt: turnNumber, status: 'corrected' });
    edges.push({ from: correctionId, to: eventId, type: 'corrects', source: name });
  }
  if (block.corrects) {
    edges.push({
      from: eventId,
      to: 'event:' + block.corrects,
      type: 'corrects',
      source: name,
      recordedAt: turnNumber,
    });
  }
  if (block.ref) {
    edges.push({ from: eventId, to: block.ref, type: 'depends-on', source: name, evidenceStrength: 'weak' });
  }
  return { nodes, edges };
}

/**
 * 派生一个或多个源，同时报出这些源的 units。
 *
 * `hint.blocks` 是 store 传来的**脏块**（Map<source, Set<key>>）：给了就只产出
 * 这些块的记录 —— 干净块的字节按单元契约不可能变，旧状态里已经有了。
 * 唯一要额外带上的是跨块闭包的目标块：更正块的 `corrects` 会改到它的
 * status/validTo 与出边 validTo，即使目标块自己没脏。
 *
 * 单元是**影响集合**：块内直接产出是基线；跨块的 `corrects` 闭包把被更正块的
 * Claim 与全部出边并进更正块的单元。
 */
function derive(sources, names, hint) {
  const nodes = [];
  const edges = [];
  const units = [];
  const corrections = correctionMap(sources, names);
  const emittedByBlock = new Map(); // name \u0000 turn -> emitted

  for (const name of names) {
    derivedSourceCount++;
    const text = sources[name] === undefined ? '' : sources[name];
    const blocks = parseBlocks(text);
    const only = hint && hint.blocks ? hint.blocks.get(name) : null;
    const byTurn = new Map(blocks.map((block) => [block.turn, block]));

    const emit = (block) => {
      const cacheKey = name + '\u0000' + block.turn;
      if (emittedByBlock.has(cacheKey)) return;
      const emitted = emitBlock(block, name, corrections);
      emittedByBlock.set(cacheKey, emitted);
      for (const node of emitted.nodes) nodes.push(node);
      for (const edge of emitted.edges) edges.push(edge);
      units.push({
        source: name,
        blockKey: block.turn,
        blockHash: blockHash(block),
        nodeIds: emitted.nodes.map((node) => node.id).sort(),
        edgeIds: emitted.edges.map(edgeKeyOf).sort(),
      });
    };

    if (only) {
      for (const block of blocks) if (only.has(block.turn)) emit(block);
      // 闭包目标：被更正的块自己没脏，但它的记录字节会变。
      for (const block of blocks) {
        if (!only.has(block.turn) || !block.corrects) continue;
        const target = byTurn.get(block.corrects);
        if (target) emit(target);
      }
    } else {
      for (const block of blocks) emit(block);
    }

    // 整文件单元：`''` 脏了才报（块外字节变了）。没有块契约时总是报。
    if (!only || only.has('')) {
      units.push({
        source: name,
        blockKey: '',
        blockHash: hashText(String(text || '')),
        nodeIds: [],
        edgeIds: [],
      });
    }
  }

  // 跨块闭包：更正块吞下被更正块（同一次调用里已派生）的 Claim 与全部出边。
  for (const name of names) {
    for (const block of parseBlocks(sources[name] === undefined ? '' : sources[name])) {
      if (!block.corrects) continue;
      const corrector = units.find((unit) => unit.source === name && unit.blockKey === block.turn);
      const target = emittedByBlock.get(name + '\u0000' + block.corrects);
      if (!corrector || !target) continue;
      for (const node of target.nodes) {
        if (node.id.indexOf('event:') !== 0) continue;
        if (corrector.nodeIds.indexOf(node.id) === -1) corrector.nodeIds.push(node.id);
      }
      for (const edge of target.edges) {
        const key = edgeKeyOf(edge);
        if (corrector.edgeIds.indexOf(key) === -1) corrector.edgeIds.push(key);
      }
      corrector.nodeIds.sort();
      corrector.edgeIds.sort();
    }
  }

  derivedNodeCount += nodes.length;
  return { nodes, edges, units };
}

function blockHash(block) {
  const text = block.raw === undefined ? JSON.stringify(block) : block.raw;
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * derive.blocks：只报块清单。key 就是块标题里的 turn（T100 / A3 / R5），
 * '' 留给 store 的整文件单元。
 */
function blocksOf(sources, name) {
  return parseBlocks(sources[name] === undefined ? '' : sources[name])
    .map((block) => ({ key: block.turn, hash: blockHash(block) }));
}

/** 全表 units：只在测试/探针里用。全量构建走逐源 derive + store 合并。 */
function unitsFor(sources) {
  return derive(sources, Object.keys(sources).sort()).units;
}

derive.blocks = blocksOf;

function edgeKeyOf(edge) {
  return edge.from + '\u0000' + edge.type + '\u0000' + edge.to;
}

function hashText(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 合成口袋：scale=1 → 约 1k 节点；scale=10 → 约 10k 节点。 */
function syntheticPocket(scale) {
  const logTurns = 200 * scale;
  const adrCount = 30 * scale;
  const rCount = 40 * scale;
  const sources = {};

  const logBlocks = [];
  for (let i = 1; i <= logTurns; i++) {
    const turn = 'T' + i;
    const tags = [TAG_POOL[i % TAG_POOL.length]];
    if (i % 7 === 0) tags.push(TAG_POOL[(i + 3) % TAG_POOL.length]);
    if (i % 23 === 0) tags.push('inferred');
    logBlocks.push(makeBlock(turn, '第 ' + i + ' 轮改动', {
      tags,
      when: '2026-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'),
      // 一个共享文件（多源共产出，考验 owner 解析）+ 三个本轮独有文件（撑起节点数）。
      affects: [
        'src/shared' + (i % 90) + '.js',
        'src/mod' + i + '.js',
        'src/mod' + i + 'b.js',
        'src/mod' + i + 'c.js',
      ],
      action: '修改 src/mod' + i + '.js',
      decision: i % 11 === 0 ? '决策 ' + i : null,
      correction: i % 17 === 0 ? '更正 ' + i : null,
      ref: i % 29 === 0 ? 'file:src/absent' + i + '.js' : null,
      archived: i % 13 === 0,
    }));
  }
  sources['log.md'] = renderSource(logBlocks);

  for (let a = 1; a <= adrCount; a++) {
    const name = 'adr-' + String(a).padStart(3, '0') + '.md';
    sources[name] = renderSource([makeBlock('A' + a, 'ADR ' + a, {
      tags: ['adr'],
      when: '2026-10-' + String(1 + (a % 28)).padStart(2, '0'),
      affects: ['src/shared' + (a % 90) + '.js', 'src/adr' + a + '.js'],
      decision: 'ADR 结论 ' + a,
    })]);
  }

  for (let r = 1; r <= rCount; r++) {
    const name = 'r-' + String(r).padStart(3, '0') + '.md';
    sources[name] = renderSource([makeBlock('R' + r, '需求 ' + r, {
      tags: ['pref', TAG_POOL[(r + 5) % TAG_POOL.length]],
      affects: ['src/shared' + (r % 90) + '.js', 'src/req' + r + '.js'],
    })]);
  }

  return sources;
}

function appendOneTurn(sources, scale) {
  const next = Object.assign({}, sources);
  const blocks = parseBlocks(next['log.md']);
  const turnNumber = 200 * scale + 1;
  blocks.push(makeBlock('T' + turnNumber, '追加的一轮', {
    tags: ['arch'],
    when: '2026-12-01',
    affects: ['src/mod0.js'],
    action: '追加改动',
  }));
  next['log.md'] = renderSource(blocks);
  return next;
}

/** 改 log.md 里的某一块（只改这一块，别处不动）。 */
function mutateTurn(sources, turn, patch) {
  const next = Object.assign({}, sources);
  const blocks = parseBlocks(next['log.md']);
  const index = blocks.findIndex((block) => block.turn === turn);
  if (index === -1) throw new Error('mutateTurn: log.md has no block ' + turn);
  // 解析结果按文本缓存、块对象共享 —— 改之前先复制，别污染缓存。
  blocks[index] = Object.assign({}, blocks[index], patch);
  next['log.md'] = renderSource(blocks);
  return next;
}

// ============================================================
// 采样
// ============================================================

function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1], min: sorted[0] };
}

function time(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: performance.now() - start, value };
}

function bytesOf(serialized) {
  const parts = [Buffer.from(JSON.stringify(serialized.manifest), 'utf8')];
  for (const name of store.SEGMENT_NAMES) {
    parts.push(Buffer.from(name, 'utf8'));
    parts.push(Buffer.from(serialized.segments[name]));
  }
  return Buffer.concat(parts);
}

function runScenario(label, repeats, body) {
  // 预热：第一次调用会把 JIT、字符串驻留表、OS 页缓存都带起来。不计入采样 ——
  // 否则第一次的冷启动会污染 p95，而门禁看的是稳定态。
  body(0);
  const samples = [];
  let peakHeap = 0;
  let last = null;
  for (let i = 0; i < repeats; i++) {
    derivedNodeCount = 0;
    derivedSourceCount = 0;
    const { ms, value } = time(() => body(i));
    samples.push(ms);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    last = { value, derivedNodes: derivedNodeCount, sourcesTouched: derivedSourceCount };
  }
  return Object.assign({ label, repeats, peakHeapBytes: peakHeap }, stats(samples), last);
}

function benchScale(scale, repeats) {
  const sources = syntheticPocket(scale);
  const sourceCount = Object.keys(sources).length;

  // 1) 冷重建
  const cold = runScenario('冷重建', repeats, () => store.buildState(sources, derive));

  const state = store.buildState(sources, derive);
  const graph = store.graphOf(state);
  const nodeCount = graph.nodes.length;
  const edgeCount = graph.edges.length;

  // 2) 热查询：取图 + 建邻接下标 + 一次有界 BFS
  const hot = runScenario('热查询', repeats, () => {
    const g = store.graphOf(state);
    const index = store.indexOf(state);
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
    return { nodeCount: g.nodes.length, edgeCount: g.edges.length };
  });

  // 3) 单文件增量：只追加一轮 log。
  // 基线状态在计时区**外面**建一次，之后每个采样复用：`updateState` 不修改入参
  // （cloneState 之后只动新状态），而 10k 档每份状态上百 MB，逐采样各建一份会把
  // 基准跑成 GC 抖动 —— 量的就不是 updateState 了。
  const baseline = store.buildState(sources, derive);
  const nextSources = appendOneTurn(sources, scale);
  const incremental = runScenario('单文件增量', repeats, () =>
    store.updateState(nextSources, derive, baseline));

  // 4) 单块增量：改 T100 的 gist。影响集合只有这一块自己的记录。
  const gistSources = mutateTurn(sources, 'T100', { gist: '第 100 轮改动（改写）' });
  const singleBlock = runScenario('单块增量', repeats, () =>
    store.updateState(gistSources, derive, baseline));

  // 5) 单块增量 + 跨块 Corrects 闭包：T100 新增 `corrects: T99`。
  // 被更正块的 Event 与全部出边会跟着变，必须被 T100 的影响集合吞进去。
  const closureSources = mutateTurn(sources, 'T100', { corrects: 'T99' });
  const closureBlock = runScenario('单块增量+闭包', repeats, () =>
    store.updateState(closureSources, derive, baseline));

  // 6) 全量对照
  const full = runScenario('全量对照', repeats, () => store.buildState(nextSources, derive));

  // 硬约束：增量必须与全量逐字节一致。基准不许在这条上让步。
  for (const [label, mutated] of [['追加一轮', nextSources], ['单块 gist', gistSources], ['单块 corrects', closureSources]]) {
    const incrementalState = store.updateState(mutated, derive, baseline);
    const fullState = store.buildState(mutated, derive);
    if (!bytesOf(store.serializeState(incrementalState)).equals(bytesOf(store.serializeState(fullState)))) {
      throw new Error(label + '：增量与全量的序列化字节不一致 —— 基准不能在这条上让步');
    }
  }

  const rootInfo = merkle.graphRootOf(store.graphOf(full.value));
  const serialized = store.serializeState(full.value);
  const serializedBytes = bytesOf(serialized).length;

  return {
    scale,
    label: scale === 1 ? '约 1k 节点' : '约 ' + scale + 'k 节点',
    sourceCount,
    nodeCount,
    edgeCount,
    graphRoot: rootInfo.root,
    leafCount: rootInfo.leafCount,
    serializedBytes,
    incrementalEqualsFull: true,
    scenarios: [cold, hot, incremental, singleBlock, closureBlock, full].map((s) => ({
      label: s.label,
      repeats: s.repeats,
      p50: s.p50,
      p95: s.p95,
      max: s.max,
      min: s.min,
      peakHeapMb: s.peakHeapBytes / (1024 * 1024),
      derivedNodes: s.derivedNodes,
      sourcesTouched: s.sourcesTouched,
      rebuiltNodes: s.value && s.value.rebuild ? s.value.rebuild.rebuiltNodeIds.length : null,
    })),
  };
}

// ============================================================
// 输出
// ============================================================

function fmtMs(value) {
  return value.toFixed(2);
}

function renderMarkdown(results) {
  const lines = [];
  lines.push('# 图存储基准（3.8 P0 探针）');
  lines.push('');
  lines.push('> 由 `node scripts/bench-graph.js --write` 生成。合成口袋，不是真实口袋。');
  lines.push('> 数字随机器与 Node 版本浮动，只看量级与相对关系。');
  lines.push('');
  for (const result of results) {
    lines.push('## ' + result.label);
    lines.push('');
    lines.push('- 源文件数：' + result.sourceCount);
    lines.push('- 图节点数：' + result.nodeCount + '，边数：' + result.edgeCount);
    lines.push('- 叶子数：' + result.leafCount);
    lines.push('- 图根：`' + result.graphRoot + '`');
    lines.push('- 序列化总字节：' + result.serializedBytes);
    lines.push('- 增量与全量逐字节一致：' + (result.incrementalEqualsFull ? '是' : '否'));
    lines.push('');
    lines.push('| 场景 | 采样 | p50 (ms) | p95 (ms) | max (ms) | 内存峰值 (MB) | 访问源文件 | 派生节点 | 重落地节点 |');
    lines.push('|---|---|---|---|---|---|---|---|---|');
    for (const s of result.scenarios) {
      lines.push('| ' + s.label + ' | ' + s.repeats + ' | ' + fmtMs(s.p50) + ' | ' + fmtMs(s.p95) + ' | '
        + fmtMs(s.max) + ' | ' + s.peakHeapMb.toFixed(1) + ' | ' + s.sourcesTouched + ' | ' + s.derivedNodes
        + ' | ' + (s.rebuiltNodes === null ? '-' : s.rebuiltNodes) + ' |');
    }
    const pick = (label) => result.scenarios.filter((s) => s.label === label)[0];
    const coldMs = pick('冷重建').p50;
    const blockMs = pick('单块增量').p50;
    const fileMs = pick('单文件增量').p50;
    lines.push('');
    lines.push('- 单块增量 / 冷重建：' + (blockMs / coldMs * 100).toFixed(1)
      + '%（门禁 ≤10% / 10k ≤5%；影响节点见「重落地节点」列）');
    lines.push('- 单文件增量 / 冷重建：' + (fileMs / coldMs * 100).toFixed(1)
      + '%（**记录基准，不作门禁** —— 2026-12-06 场景变更，见 ROADMAP §13.1）');
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function main() {
  const results = [benchScale(1, REPEATS), benchScale(10, REPEATS_LARGE)];

  if (wantJson) {
    process.stdout.write(JSON.stringify(results, null, 2) + '\n');
  } else {
    process.stdout.write(renderMarkdown(results));
  }

  if (wantWrite) {
    const target = path.join(__dirname, '..', 'docs', 'BENCH.md');
    fs.writeFileSync(target, renderMarkdown(results), 'utf8');
    process.stderr.write('wrote ' + target + '\n');
  }
}

// 夹具导出给诊断脚本用：剖析必须与基准跑**同一份**合成口袋，否则两边的数字对不上。
// 主流程只在被直接执行时跑，require 它不产生任何副作用。
if (require.main === module) main();

module.exports = {
  syntheticPocket,
  appendOneTurn,
  mutateTurn,
  derive,
  blocksOf,
  unitsFor,
  parseBlocks,
  renderSource,
  makeBlock,
  bytesOf,
  stats,
  benchScale,
};
