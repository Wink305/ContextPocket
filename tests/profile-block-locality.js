#!/usr/bin/env node
'use strict';

/**
 * ContextPocket — 3.8 第 0 步：真实 derive 路径上的块局部性与字节稳定性测量
 *
 * 用法：
 *   node tests/profile-block-locality.js           打印 Markdown 表格
 *   node tests/profile-block-locality.js --json    打印 JSON
 *   node tests/profile-block-locality.js --keep    保留临时口袋（默认删掉）
 *
 * **只读**：唯一写入是 os.tmpdir() 下的临时口袋。不碰仓库、不碰 shared/、不碰门禁数字。
 *
 * 两项测量（docs/DECISIONS-3.8.md §9.3 第 0 步）：
 *
 *   ① 块局部性 —— 在**真实** derive（`buildNodeGraph()` + `createSnapshot()`）上改一个
 *      block，量出失效的派生节点集合。判断「真实 derive 是否块局部」，也就是
 *      `deps/v2` 把失效单位从文件改成块之后，收益能不能落地。
 *
 *   ② 字节稳定性 —— 真实 `buildNodeGraph()` 的产物喂给 `shared/graph-store.js`：
 *      全量 → 序列化 → 反序列化 → 再序列化必须逐字节相同；改一个 block 后走
 *      `updateState()`，结果必须与全量 `buildState()` 逐字节一致。这条以前只在
 *      `tests/graph-incremental.js` 的合成 derive 上验过（该文件头自己声明了）。
 *
 * 口径说明：
 *   - 合成口袋是**真实 Markdown 格式**（`## T<n> · gist · [tag]` + `--- WHEN: ---` +
 *     `### User/Action/...`），不是 scripts/bench-graph.js 的简化块。两者的 derive
 *     产出的节点数不同，所以本文件的绝对数字不能与 docs/BENCH.md 直接相减。
 *   - 「失效节点」= 节点 id 集合的对称差 + 同一 id 的规范化字节变化。用
 *     `canonicalNodeBytes` 比较，不用 JSON.stringify（键序不稳）。
 *   - 「每块自有节点」按 `provenance.node` / `provenance.legacyId` 归属；跨块被引用的
 *     节点（`Corrects` 血缘、`evidence:file:<源>` 的来源哈希）不计入单块自有，
 *     它们正是块局部性要额外付的那部分。
 *   - ② 里 store 的 `sources` = 口袋根下全部 `.md` + 一个 `__snapshot__` 伪源。
 *     伪源装 Git 快照身份：`evidence:git:*` 节点不属于任何 md 文件，给它一个可归因
 *     的源，比硬塞进某个文件诚实。真实接入时这一条要么并进 manifest，要么单独成源。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT = path.join(__dirname, '..');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const snapshotModule = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const store = require(path.join(ROOT, 'shared', 'graph-store'));
const primitives = require(path.join(ROOT, 'shared', 'graph-primitives'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));

const args = process.argv.slice(2);
const wantJson = args.indexOf('--json') !== -1;
const keepTemp = args.indexOf('--keep') !== -1;

const TURNS = 200;
const ADRS = 30;

const tmpDirs = [];

// ============================================================
// 夹具：真实格式的合成口袋
// ============================================================

function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateOf(turn) {
  return '2026-' + pad2(1 + (turn % 12)) + '-' + pad2(1 + (turn % 28));
}

/** 一个真实格式的 T-block。可选字段覆盖由 overrides 提供。 */
function renderBlock(turn, overrides) {
  const o = overrides || {};
  const lines = ['## T' + turn + ' · ' + (o.gist || ('第 ' + turn + ' 轮改动')) + ' · [arch]'];
  lines.push('--- WHEN: ' + dateOf(turn) + ' 10:0' + (turn % 10) + ' ---', '');
  lines.push('### User', '- 用户原话：做第 ' + turn + ' 件事', '');
  lines.push('### Action', '- 修改 ' + (o.file || ('src/mod' + turn + '.js')) + ' — 改第 ' + turn + ' 处');
  if (turn % 11 === 0) lines.push('- 新增 src/shared' + (turn % 90) + '.js — 共享文件');
  if (o.corrects) lines.push('- Corrects T' + o.corrects + ': 上一轮写错了');
  lines.push('');
  if (turn % 11 === 0) lines.push('### Decisions & Constraints', '- 决策 ' + turn + '：用方案 A', '');
  if (turn % 17 === 0) lines.push('### Uncertain', '- ❓ 不确定第 ' + turn + ' 处是否要回滚', '');
  if (turn % 29 === 0) lines.push('### Attachments', '- test:test/mod' + turn + '.test.js — 单测', '');
  return lines.join('\n');
}

function renderLog(overrides) {
  const out = ['# ContextPocket · LOG', ''];
  for (let turn = 1; turn <= TURNS; turn++) {
    out.push('--- SESSION: ' + dateOf(turn) + ' ---', '');
    out.push(renderBlock(turn, (overrides || {})[turn]));
  }
  return out.join('\n');
}

function renderDecisions() {
  const out = ['# Decisions · T' + TURNS, ''];
  for (let a = 1; a <= ADRS; a++) {
    out.push('## ADR-' + a + ' · 结论 ' + a + ' · T' + (a * 6));
    out.push('- Context: 问题 ' + a);
    out.push('- Options: A / B');
    out.push('- Decision: 选 A');
    out.push('- Consequences: 锁定 ' + a);
    out.push('- Supersedes: none', '');
  }
  return out.join('\n');
}

function renderCodeMap() {
  const out = ['# Code Map · T' + TURNS + ' · 2026-12-01', '', '## Structure', '```', 'src/'];
  for (let turn = 1; turn <= TURNS; turn++) {
    out.push('├── mod' + turn + '.js     → 模块 ' + turn);
    out.push('│                      T' + turn + ': 改动');
  }
  out.push('```', '');
  return out.join('\n');
}

/**
 * bootstrap 一个真实口袋，再把源写成固定内容。
 *
 * `readme.md` 必须写死：bootstrap 会把**临时目录名**填进 `project:` 行，两个口袋的
 * readme 因此不同，`evidence:file:readme.md` 的 provenance 就会跟着变 —— 那是夹具
 * 噪声，不是真实依赖，会让「改一个 block」看起来多失效一个节点。
 */
function makePocket(logOverrides) {
  const projectDir = tmpDir('cp-blockloc-');
  fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture source file\n');
  const made = bootstrap(projectDir);
  const pocketDir = made.pocketDir;
  fs.writeFileSync(path.join(pocketDir, 'readme.md'), [
    '# ContextPocket · format: v2',
    '> project: fixture · block-locality probe · stack: none · type: backend · stage: dev',
    '',
    'Read `index.md` to find all files.',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'log.md'), renderLog(logOverrides), 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'decisions.md'), renderDecisions(), 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'code-map.md'), renderCodeMap(), 'utf8');
  return { projectDir, pocketDir };
}

/**
 * 同一个 log 基线的口袋只建一次，变异一律从它**复制**。
 *
 * 每个变异各建一个新口袋会让所有「随目录名/时间变化」的字节都算进失效集合里，
 * 测出来的就不是块局部性了。
 */
function makeBasePocket(logOverrides) {
  return makePocket(logOverrides);
}

function deriveReal(pocketDir) {
  return snapshotModule.createSnapshot(pocketDir).nodeGraph;
}

// ============================================================
// 图 diff
// ============================================================

function nodeFingerprint(node) {
  return primitives.canonicalNodeBytes(node).toString('hex');
}

function edgeFingerprint(edge) {
  return primitives.canonicalEdgeBytes(edge).toString('hex');
}

function edgeKeyOf(edge) {
  return edge.from + '\u0000' + edge.type + '\u0000' + edge.to;
}

function diffGraph(before, after) {
  const beforeNodes = new Map();
  for (const node of before.nodes) beforeNodes.set(node.id, node);
  const afterNodes = new Map();
  for (const node of after.nodes) afterNodes.set(node.id, node);

  const added = [];
  const changed = [];
  const removed = [];
  for (const [id, node] of afterNodes) {
    if (!beforeNodes.has(id)) added.push(id);
    else if (nodeFingerprint(beforeNodes.get(id)) !== nodeFingerprint(node)) changed.push(id);
  }
  for (const id of beforeNodes.keys()) if (!afterNodes.has(id)) removed.push(id);

  const beforeEdges = new Map();
  for (const edge of before.edges) beforeEdges.set(edgeKeyOf(edge), edge);
  const afterEdges = new Map();
  for (const edge of after.edges) afterEdges.set(edgeKeyOf(edge), edge);

  const edgeAdded = [];
  const edgeChanged = [];
  const edgeRemoved = [];
  for (const [key, edge] of afterEdges) {
    if (!beforeEdges.has(key)) edgeAdded.push(key);
    else if (edgeFingerprint(beforeEdges.get(key)) !== edgeFingerprint(edge)) edgeChanged.push(key);
  }
  for (const key of beforeEdges.keys()) if (!afterEdges.has(key)) edgeRemoved.push(key);

  return {
    added: added.sort(),
    changed: changed.sort(),
    removed: removed.sort(),
    edgeAdded: edgeAdded.sort(),
    edgeChanged: edgeChanged.sort(),
    edgeRemoved: edgeRemoved.sort(),
    invalidatedNodes: added.length + changed.length + removed.length,
    invalidatedEdges: edgeAdded.length + edgeChanged.length + edgeRemoved.length,
  };
}

// ============================================================
// ① 块局部性
// ============================================================

/**
 * 每种变异都是「改一个 block 的某一面」，覆盖 v3 投影里的各条派生通道。
 * `mutate(pocketDir)` 必须真的改到文件 —— 没改到就抛错，否则量的是「什么都没变」。
 */
function mutationCases() {
  return [
    {
      id: 'gist',
      label: '改 gist（Event.label）',
      overrides: {},
      mutate(pocketDir) {
        const o = {};
        o[100] = { gist: '第 100 轮改动（改写）' };
        fs.writeFileSync(path.join(pocketDir, 'log.md'), renderLog(o), 'utf8');
      },
    },
    {
      id: 'action-file',
      label: '改 Action 的文件路径',
      overrides: {},
      mutate(pocketDir) {
        const o = {};
        o[100] = { file: 'src/other100.js' };
        fs.writeFileSync(path.join(pocketDir, 'log.md'), renderLog(o), 'utf8');
      },
    },
    {
      id: 'tag',
      label: '标题加一个 tag',
      overrides: {},
      mutate(pocketDir) {
        replaceIn(pocketDir, 'log.md',
          '## T100 · 第 100 轮改动 · [arch]',
          '## T100 · 第 100 轮改动 · [arch] [perf]');
      },
    },
    {
      id: 'when',
      label: '改 WHEN 日期',
      overrides: {},
      mutate(pocketDir) {
        replaceIn(pocketDir, 'log.md',
          '--- WHEN: ' + dateOf(100) + ' 10:00 ---',
          '--- WHEN: 2026-09-09 23:59 ---');
      },
    },
    {
      id: 'claim-text',
      label: '改 Decisions 段（Claim 文本）',
      overrides: {},
      mutate(pocketDir) {
        replaceIn(pocketDir, 'log.md', '- 决策 110：用方案 A', '- 决策 110：改用方案 B');
      },
    },
    {
      id: 'attachment',
      label: '改 Attachments 的 test: 绑定',
      overrides: {},
      mutate(pocketDir) {
        replaceIn(pocketDir, 'log.md',
          '- test:test/mod116.test.js — 单测',
          '- test:test/mod116b.test.js — 单测');
      },
    },
    {
      id: 'append',
      label: '追加一轮（T201）',
      overrides: {},
      mutate(pocketDir) {
        const text = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
        fs.writeFileSync(path.join(pocketDir, 'log.md'),
          text + '\n' + renderBlock(TURNS + 1, { gist: '追加的一轮' }) + '\n', 'utf8');
      },
    },
    {
      id: 'archive',
      label: '把 T100 搬到 log-archive.md',
      overrides: {},
      mutate(pocketDir) {
        const text = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
        const parts = text.split('\n--- SESSION: ');
        const kept = parts.filter((part, index) => index === 0 || part.indexOf('## T100 ·') === -1);
        fs.writeFileSync(path.join(pocketDir, 'log.md'), kept.join('\n--- SESSION: '), 'utf8');
        fs.writeFileSync(path.join(pocketDir, 'log-archive.md'),
          '# ContextPocket · LOG (archive)\n\n' + renderBlock(100) + '\n', 'utf8');
      },
    },
    {
      // 跨块引用：T100 声明 Corrects T99 时，T99 的 claim 血缘与边 validTo 会跟着变。
      // 这是块局部性唯一需要额外付的「相邻块」代价 —— 基线必须是**没有**这条引用的
      // 口袋，否则改的是一个已经存在的引用，量不到「新增引用」的跨块传播。
      id: 'corrects-ref',
      label: 'T100 新增 Corrects T99（跨块引用）',
      overrides: {},
      mutate(pocketDir) {
        const o = {};
        o[100] = { corrects: 99 };
        fs.writeFileSync(path.join(pocketDir, 'log.md'), renderLog(o), 'utf8');
      },
    },
    {
      // 反向：基线里已经有 Corrects，改**被指向**的那一块，看引用方要不要跟着动。
      id: 'corrected-block',
      label: '改被 Corrects 指向的 T99',
      overrides: (function () { const o = {}; o[100] = { corrects: 99 }; return o; })(),
      mutate(pocketDir) {
        replaceIn(pocketDir, 'log.md', '## T99 · 第 99 轮改动 · [arch]', '## T99 · 第 99 轮改动（改写） · [arch]');
      },
    },
  ];
}

function replaceIn(pocketDir, file, from, to) {
  const full = path.join(pocketDir, file);
  const text = fs.readFileSync(full, 'utf8');
  if (text.indexOf(from) === -1) throw new Error('fixture does not contain ' + JSON.stringify(from));
  fs.writeFileSync(full, text.replace(from, to), 'utf8');
}

/** 每块自有节点数：按 provenance.node / provenance.legacyId 归属。 */
function perBlockOwnership(graph) {
  const counts = {};
  for (const node of graph.nodes) {
    const provenance = node.provenance || {};
    let turn = null;
    if (provenance.node !== undefined && provenance.node !== null && /^T\d+$/.test(String(provenance.node))) {
      turn = String(provenance.node);
    } else if (provenance.legacyId !== undefined && provenance.legacyId !== null
      && /^T\d+$/.test(String(provenance.legacyId))) {
      turn = String(provenance.legacyId);
    }
    if (turn === null) continue;
    counts[turn] = (counts[turn] || 0) + 1;
  }
  const values = Object.keys(counts).map((key) => counts[key]).sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    blocks: values.length,
    min: values.length ? values[0] : 0,
    p50: values.length ? values[Math.floor(values.length / 2)] : 0,
    p95: values.length ? values[Math.floor(values.length * 0.95)] : 0,
    max: values.length ? values[values.length - 1] : 0,
    sum,
  };
}

function measureBlockLocality() {
  // 基线与变异必须来自**同一个**口袋的副本：两边各自 bootstrap 会带进目录名/时间等
  // 夹具噪声，那些字节变化会被误算成「块改动导致的失效」。
  const bases = new Map();
  const graphs = new Map();
  const baseOf = (overrides) => {
    const key = JSON.stringify(overrides || {});
    if (!bases.has(key)) {
      const made = makePocket(overrides);
      bases.set(key, made);
      graphs.set(key, deriveReal(made.pocketDir));
    }
    return bases.get(key);
  };

  baseOf({});
  const before = graphs.get('{}');
  const totalNodes = before.nodes.length;
  const totalEdges = before.edges.length;
  const logNodes = before.nodes.filter((node) => String(node.source || '').indexOf('log.md') === 0).length;

  const results = [];
  for (const item of mutationCases()) {
    const made = baseOf(item.overrides);
    const baseline = graphs.get(JSON.stringify(item.overrides || {}));
    const dir = tmpDir('cp-blockloc-mut-');
    const pocketDir = path.join(dir, 'ContextPocket');
    copyDir(made.pocketDir, pocketDir);
    const sourcesBefore = {};
    for (const name of fs.readdirSync(pocketDir)) {
      if (/\.md$/i.test(name)) sourcesBefore[name] = fs.readFileSync(path.join(pocketDir, name), 'utf8');
    }
    item.mutate(pocketDir);
    let mutated = false;
    for (const name of Object.keys(sourcesBefore)) {
      if (fs.readFileSync(path.join(pocketDir, name), 'utf8') !== sourcesBefore[name]) mutated = true;
    }
    if (!mutated) throw new Error('mutation ' + item.id + ' did not change any source file');
    const after = deriveReal(pocketDir);
    const diff = diffGraph(baseline, after);
    results.push({
      id: item.id,
      label: item.label,
      nodes: diff.invalidatedNodes,
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
      edges: diff.invalidatedEdges,
      edgeAdded: diff.edgeAdded,
      edgeRemoved: diff.edgeRemoved,
      edgeChanged: diff.edgeChanged,
      ratioOfAll: diff.invalidatedNodes / totalNodes,
      ratioOfLog: diff.invalidatedNodes / (logNodes || 1),
    });
  }

  return {
    totalNodes,
    totalEdges,
    logNodes,
    logShare: logNodes / totalNodes,
    perBlock: perBlockOwnership(before),
    cases: results,
    stats: {
      min: Math.min.apply(null, results.map((r) => r.nodes)),
      max: Math.max.apply(null, results.map((r) => r.nodes)),
      p50: results.map((r) => r.nodes).sort((a, b) => a - b)[Math.floor(results.length / 2)],
    },
  };
}

// ============================================================
// ② 真实 derive 走新存储的字节稳定性
// ============================================================

function readSources(pocketDir, snapshot) {
  const sources = {};
  for (const name of fs.readdirSync(pocketDir)) {
    if (!/\.md$/i.test(name)) continue;
    sources[name] = fs.readFileSync(path.join(pocketDir, name), 'utf8');
  }
  // Git 快照不是文件，但它派生出 evidence:git:* 节点；给它一个可归因的伪源。
  sources['__snapshot__'] = snapshotModule.canonicalJson({
    head: snapshot.git.head,
    changedFilesHash: snapshot.git.changedFilesHash,
  });
  return sources;
}

/**
 * 真实 derive 的存储适配器：把 sources 物化成一个口袋目录，跑 `createSnapshot()`，
 * 再用 `shared/derive-blocks.js` 把每条记录归到 `(source, blockKey)` 的单元。
 *
 * 单元语义是**影响集合**：一条记录被几个块影响，就出现在几个单元里。所以按源切片
 * 时取的是「该源全部单元的并集」，而不是「record.source 等于该源」—— 跨块 Corrects
 * 把被更正块的记录并进更正块单元，正是块局部性要额外付的那部分。
 *
 * `units` 只报本次请求的源；store 会把它与旧表里干净的源合并成全表。
 */
function makeRealDerive() {
  const scratch = tmpDir('cp-blockloc-mat-');
  const blocks = require(path.join(ROOT, 'shared', 'derive-blocks'));
  let seq = 0;
  const cache = new WeakMap();

  const materialize = (srcs) => {
    const projectDir = path.join(scratch, 'p' + (seq++));
    const pocketDir = path.join(projectDir, 'ContextPocket');
    fs.mkdirSync(pocketDir, { recursive: true });
    for (const name of Object.keys(srcs)) {
      if (!/\.md$/i.test(name)) continue;
      fs.writeFileSync(path.join(pocketDir, name), srcs[name], 'utf8');
    }
    return pocketDir;
  };

  const analyze = (srcs) => {
    let full = cache.get(srcs);
    if (!full) {
      const graph = snapshotModule.createSnapshot(materialize(srcs)).nodeGraph;
      const units = blocks.attribute(srcs, graph);
      blocks.assertComplete(graph, units);
      full = {
        units: units,
        byId: new Map(graph.nodes.map((node) => [node.id, node])),
        byEdge: new Map(graph.edges.map((edge) => [edgeKeyOf(edge), edge])),
      };
      cache.set(srcs, full);
    }
    return full;
  };

  const derive = (srcs, names) => {
    const full = analyze(srcs);
    const want = new Set(names);
    const units = full.units.filter((unit) => want.has(unit.source));
    const nodeIds = new Set();
    const edgeIds = new Set();
    for (const unit of units) {
      for (const id of unit.nodeIds) nodeIds.add(id);
      for (const key of unit.edgeIds) edgeIds.add(key);
    }
    const nodes = [];
    for (const id of nodeIds) {
      const node = full.byId.get(id);
      if (node) nodes.push(node);
    }
    const edges = [];
    for (const key of edgeIds) {
      const edge = full.byEdge.get(key);
      if (edge) edges.push(edge);
    }
    return { nodes, edges, units };
  };
  derive.blocks = blocks.blocksOf;

  return { derive, materialize, unowned: { nodes: [], edges: [] } };
}

function bytesOf(serialized) {
  const parts = [Buffer.from(JSON.stringify(serialized.manifest), 'utf8')];
  for (const name of store.SEGMENT_NAMES) {
    parts.push(Buffer.from(name, 'utf8'));
    parts.push(Buffer.from(serialized.segments[name]));
  }
  return Buffer.concat(parts);
}

function firstDifference(a, b) {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : limit;
}

function measureByteStability() {
  const base = makePocket({});
  const baseSnapshot = snapshotModule.createSnapshot(base.pocketDir);
  const baseGraph = baseSnapshot.nodeGraph;
  const sources = readSources(base.pocketDir, baseSnapshot);

  const adapter = makeRealDerive();
  const materialized = snapshotModule.createSnapshot(adapter.materialize(sources)).nodeGraph;
  const materializedMatches = primitives.canonicalBytes(materialized.nodes)
    .equals(primitives.canonicalBytes(baseGraph.nodes))
    && primitives.canonicalBytes(materialized.edges)
      .equals(primitives.canonicalBytes(baseGraph.edges));

  const tBuild = performance.now();
  const state = store.buildState(sources, adapter.derive);
  const buildMs = performance.now() - tBuild;

  const serialized = store.serializeState(state);
  const bytes = bytesOf(serialized);
  const tLoad = performance.now();
  const reloaded = store.deserializeState(serialized);
  const loadMs = performance.now() - tLoad;
  const roundTripBytes = bytesOf(store.serializeState(reloaded));

  const primitivesRoot = merkle.graphRootOf(store.graphOf(state)).root;

  // 改一个 block，走真实 updateState。
  const nextSources = Object.assign({}, sources);
  nextSources['log.md'] = sources['log.md'].replace(
    '## T100 · 第 100 轮改动 · [arch]',
    '## T100 · 第 100 轮改动（改写） · [arch]');
  if (nextSources['log.md'] === sources['log.md']) throw new Error('mutation did not apply');

  const tInc = performance.now();
  const incremental = store.updateState(nextSources, adapter.derive, state);
  const incrementalMs = performance.now() - tInc;
  const full = store.buildState(nextSources, adapter.derive);

  const incrementalBytes = bytesOf(store.serializeState(incremental));
  const fullBytes = bytesOf(store.serializeState(full));
  const sameBytes = incrementalBytes.equals(fullBytes);

  const segmentsDiffer = [];
  if (!sameBytes) {
    const incSegments = store.serializeState(incremental).segments;
    const fullSegments = store.serializeState(full).segments;
    for (const name of store.SEGMENT_NAMES) {
      if (!incSegments[name].equals(fullSegments[name])) segmentsDiffer.push(name);
    }
  }

  let depsSelfConsistent = true;
  let depsError = null;
  try {
    store.deserializeState(store.serializeState(incremental));
  } catch (e) {
    depsSelfConsistent = false;
    depsError = (e && e.code ? e.code + ': ' : '') + ((e && e.message) || String(e));
  }

  return {
    nodes: baseGraph.nodes.length,
    edges: baseGraph.edges.length,
    sources: Object.keys(sources).length,
    materializedMatches,
    unowned: adapter.unowned,
    buildMs,
    loadMs,
    incrementalMs,
    serializedBytes: bytes.length,
    roundTripBytesEqual: bytes.equals(roundTripBytes),
    storeRoot: state.graphRoot,
    primitivesRoot,
    rootMatches: state.graphRoot === primitivesRoot,
    touchedNodes: incremental.rebuild.rebuiltNodeIds.length,
    dirtySources: incremental.rebuild.dirtySources,
    incrementalEqualsFull: sameBytes,
    firstDifference: sameBytes ? -1 : firstDifference(incrementalBytes, fullBytes),
    segmentsDiffer,
    depsSelfConsistent,
    depsError,
  };
}

// ============================================================
// 输出
// ============================================================

function renderMarkdown(locality, stability) {
  const lines = [];
  lines.push('# 3.8 第 0 步：块局部性与字节稳定性（真实 derive）');
  lines.push('');
  lines.push('> 由 `node tests/profile-block-locality.js` 生成。只读：唯一写入是 `os.tmpdir()`。');
  lines.push('> 合成口袋用**真实 Markdown 格式**，derive 走 `createSnapshot()` → `buildNodeGraph()`。');
  lines.push('');
  lines.push('## ① 块局部性');
  lines.push('');
  lines.push('- 图节点数：' + locality.totalNodes + '，边数：' + locality.totalEdges);
  lines.push('- `log.md` 相关节点：' + locality.logNodes + '（' + (locality.logShare * 100).toFixed(1) + '%）');
  lines.push('- 每块自有节点数：中位 ' + locality.perBlock.p50 + '，p95 ' + locality.perBlock.p95
    + '，最大 ' + locality.perBlock.max + '，合计 ' + locality.perBlock.sum
    + '（' + locality.perBlock.blocks + ' 块）');
  lines.push('');
  lines.push('| 变异（改一个 block） | 失效节点 | 占全图 | 占 log.md 节点 | 失效边 |');
  lines.push('|---|---|---|---|---|');
  for (const item of locality.cases) {
    lines.push('| ' + item.label + ' | ' + item.nodes + ' | '
      + (item.ratioOfAll * 100).toFixed(2) + '% | '
      + (item.ratioOfLog * 100).toFixed(2) + '% | ' + item.edges + ' |');
  }
  lines.push('');
  lines.push('## ② 真实 derive 走新存储');
  lines.push('');
  lines.push('- 节点 / 边：' + stability.nodes + ' / ' + stability.edges + '，源：' + stability.sources);
  lines.push('- 物化口袋的图 == 原口袋的图：' + (stability.materializedMatches ? '是' : '**否**'));
  lines.push('- 归不到源的节点 / 边：' + stability.unowned.nodes.length + ' / ' + stability.unowned.edges.length);
  lines.push('- `buildState`：' + stability.buildMs.toFixed(0) + 'ms，`deserializeState`：'
    + stability.loadMs.toFixed(0) + 'ms，`updateState`：' + stability.incrementalMs.toFixed(0) + 'ms');
  lines.push('- 序列化总字节：' + stability.serializedBytes);
  lines.push('- 序列化 → 反序列化 → 再序列化逐字节相同：' + (stability.roundTripBytesEqual ? '是' : '**否**'));
  lines.push('- store 图根 == primitives 图根：' + (stability.rootMatches ? '是' : '**否**'));
  lines.push('- 增量与全量逐字节一致：' + (stability.incrementalEqualsFull ? '是' : '**否**'));
  lines.push('- 增量脏源：' + JSON.stringify(stability.dirtySources) + '，触碰节点：' + stability.touchedNodes);
  lines.push('- 增量结果可被 `deserializeState` 接受（deps 自洽）：'
    + (stability.depsSelfConsistent ? '是' : '否 —— ' + stability.depsError));
  if (!stability.incrementalEqualsFull) {
    lines.push('- 第一个不同字节：' + stability.firstDifference
      + '，不同段：' + JSON.stringify(stability.segmentsDiffer));
  }
  lines.push('');
  return lines.join('\n') + '\n';
}

function cleanup() {
  if (keepTemp) return;
  for (const dir of tmpDirs.splice(0)) {
    try {
      fs.rmSync ? fs.rmSync(dir, { recursive: true, force: true }) : null;
    } catch (e) { /* 临时目录交给 OS 回收 */ }
  }
}

function main() {
  const locality = measureBlockLocality();
  const stability = measureByteStability();

  if (wantJson) {
    process.stdout.write(JSON.stringify({ locality, stability }, null, 2) + '\n');
  } else {
    process.stdout.write(renderMarkdown(locality, stability));
  }
  cleanup();
}

main();
