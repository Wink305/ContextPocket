'use strict';

/**
 * ContextPocket — 图存储（3.8 P0 探针 · 第 3 步）
 *
 * 规范件：docs/CANONICALIZATION.md。原语：shared/graph-primitives.js。
 *
 * 三件事：
 *   1. **节点记录（CAS）** —— 键 = `sha256(0x00 ‖ 规范化节点字节)`；记录内容 = 规范化节点
 *      字节 + 有序出边摘要列表。字符串走驻留表，邻接只存下标。
 *   2. **增量投影** —— 依赖表 `deps/v1` 记「哪个源产出哪些节点 / 边」；源内容哈希变了
 *      才重算那一个源，受影响的叶子重算到根。结果必须与全量逐字节一致（不变量 2）。
 *   3. **缓存栅栏与损坏处理** —— 每个 segment 的长度与 crc32 记在 manifest 里，读时校验；
 *      任何不一致都报出错的 segment，而不是返回一份悄悄错掉的图。
 *
 * 约束：
 *   - 零新增运行时依赖：只用 Node 内置 `crypto`（不变量 3）；
 *   - 不用 mtime 推断任何东西：栅栏是源**内容**哈希（不变量 5）；
 *   - 状态里没有时间戳、没有主机名、没有绝对路径 —— 同一份源必然得到同一份字节；
 *   - 尚未接入主线：`graph rebuild` 仍然走 3.7 的全量路径。
 *
 * **增量要求 derive 是源局部的**：`derive(sources, [a]) ∪ derive(sources, [b])` 必须等于
 * `derive(sources, [a, b])`。跨源边归属到产出它的那一个源。这条约束由属性测试锁死 ——
 * 派生函数不是源局部的时候，增量结果会与全量不一致，而那种不一致只有在真实数据上才暴露。
 */

const crypto = require('crypto');
const {
  CANONICALIZATION_VERSION,
  GRAPH_SCHEMA,
  canonicalNodeBytes,
  canonicalEdgeBytes,
  projectNode,
  projectEdge,
  nodeCasKey,
  nodeLeafHash,
  merkleRoot,
  compareByCodePoint,
  compareNodeId,
  fromDigest,
  toDigest,
  sha256Buffer,
} = require('./graph-primitives');

const STORE_SCHEMA = 'graph-store/v1';
const DEPS_SCHEMA = 'deps/v2';
const SEGMENT_NAMES = ['strings.bin', 'nodes.bin', 'edges.bin', 'adjacency.bin', 'leaves.bin', 'deps.json'];

// ============================================================
// 错误
// ============================================================

class StoreError extends Error {
  constructor(code, message, detail) {
    super(code + ': ' + message);
    this.name = 'StoreError';
    this.code = code;
    this.detail = detail || null;
  }
}

function storeError(code, message, detail) {
  throw new StoreError(code, message, detail);
}

// ============================================================
// crc32（Node 14 没有 zlib.crc32，自己实现）
// ============================================================

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

/**
 * IEEE CRC-32（与 zlib / gzip 同一个多项式）。
 *
 * @param {Buffer} buffer
 * @returns {number} 无符号 32 位
 */
function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

// ============================================================
// 身份
// ============================================================

/**
 * 源的身份：内容的 sha256。
 *
 * 不用 mtime + size —— 同一次写入内改写、工具保留 mtime、还原到相同大小这三种情况下，
 * 旧栅栏会判定「没变」并继续用旧图。
 */
function sourceHash(content) {
  return toDigest(sha256Buffer(Buffer.from(String(content === undefined || content === null ? '' : content), 'utf8')));
}

function edgeKey(edge) {
  return [edge.from, edge.type, edge.to].join('\u0000');
}

function sortedNodes(nodes) {
  return nodes.slice().sort((a, b) => compareNodeId(a.id, b.id));
}

function sortedEdges(edges) {
  return edges.slice().sort((a, b) => compareByCodePoint(a.from, b.from)
    || compareByCodePoint(a.type, b.type)
    || compareByCodePoint(a.to, b.to));
}

/**
 * 出边摘要：`sha256(to ‖ type ‖ evidenceStrength ‖ scope)`，四个字段各自规范化后用
 * `0x1f` 连接。
 *
 * 这是**存储记录**里的邻接摘要（ROADMAP §6.2「节点记录」），比叶哈希里的完整边摘要
 * 窄：它只回答「这条邻接指向谁、是什么关系、多强、在哪个作用域」，回答不了「这条边
 * 是哪个源文件记的、哪一轮记的」。身份由叶哈希负责（完整边摘要），邻接摘要只负责
 * 让存储记录紧凑。两者都在 `manifest` 里可复核。
 */
function outEdgeSummary(edge) {
  const parts = [edge.to, edge.type, edge.evidenceStrength, edge.scope].map((value) => {
    const text = String(value === undefined || value === null ? '' : value).normalize('NFC');
    return text.length + ':' + text;
  });
  return sha256Buffer(Buffer.from(parts.join('\u001f'), 'utf8'));
}

// ============================================================
// 状态
// ============================================================

function emptyState() {
  return {
    schema: STORE_SCHEMA,
    canonicalization: CANONICALIZATION_VERSION,
    graphSchema: GRAPH_SCHEMA,
    nodes: new Map(),       // id → node
    edges: new Map(),       // from\0type\0to → edge
    leaves: new Map(),      // id → 32 字节 Buffer
    deps: { schema: DEPS_SCHEMA, units: [], nodeToSources: {} },
    tombstones: [],         // 曾经存在、现在不在派生结果里的节点 id（升序）
    graphRoot: null,
    leafCount: 0,
    danglingEdges: 0,
    merkle: null,           // { order, index, levels } —— 只在内存里，不序列化
    // 叶表是不是从节点字节算出来的。构建/增量路径**是**（按构造成立，不用复算）；
    // 从缓存读出来的**不是**（读路径只验段 CRC 与根）。写缓存前必须为 true。
    verified: true,
    verification: { level: 'constructed', nodeLeavesChecked: true },
    rebuild: null,
  };
}

function recomputeLeaves(state, affectedIds) {
  const ids = affectedIds ? Array.from(affectedIds) : Array.from(state.nodes.keys());
  // 全量：每个节点的出边都要按 from 归一次。增量：只有被触及的节点会重算叶子，
  // 其余 1 万条边的分组纯属白做 —— 只收 from 在 affected 里的边。
  const outByNode = new Map();
  for (const edge of state.edges.values()) {
    if (affectedIds && !affectedIds.has(edge.from)) continue;
    if (!outByNode.has(edge.from)) outByNode.set(edge.from, []);
    outByNode.get(edge.from).push(edge);
  }
  for (const id of ids) {
    const node = state.nodes.get(id);
    if (!node) {
      state.leaves.delete(id);
      continue;
    }
    state.leaves.set(id, fromDigest(nodeLeafHash(node, outByNode.get(id) || [])));
  }
  // 全量构建要清掉已经不存在的叶子；增量只删被触及的，别扫全表。
  if (!affectedIds) {
    for (const id of Array.from(state.leaves.keys())) {
      if (!state.nodes.has(id)) state.leaves.delete(id);
    }
  }
}

/**
 * Merkle 树的层缓存。
 *
 * `levels[0]` 是按 nodeId 升序排好的叶子哈希，`levels[k+1][i] = H(levels[k][2i] ‖ levels[k][2i+1])`
 * （奇数时最后一叶与自身配对，与 `merkleRoot()` 完全同一规则）。
 *
 * 为什么要有它：整棵树重算在 1k 图上是 4–6ms，而「改一个源」通常只动几个叶子 ——
 * 只重算脏叶到根的路径是 O(脏叶 × log n)。零失效面（加一个零节点的新源）连一条路径
 * 都不用重算，根可以直接沿用。
 */
function buildLevels(order, leaves) {
  const index = new Map();
  for (let i = 0; i < order.length; i++) index.set(order[i], i);
  const levels = [leaves.slice()];
  let level = levels[0];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(sha256Buffer(Buffer.concat([Buffer.from([0x01]), left, right])));
    }
    levels.push(next);
    level = next;
  }
  return { order: order.slice(), index, levels };
}

function rootOf(state) {
  const ordered = sortedNodes(Array.from(state.nodes.values()));
  const order = ordered.map((node) => node.id);
  const leaves = order.map((id) => state.leaves.get(id));
  state.graphRoot = merkleRoot(leaves.map((leaf) => toDigest(leaf)));
  state.leafCount = ordered.length;
  state.danglingEdges = Array.from(state.edges.values())
    .filter((edge) => !state.nodes.has(edge.from) || !state.nodes.has(edge.to)).length;
  state.merkle = order.length === 0 ? null : buildLevels(order, leaves);
}

/**
 * 只重算脏叶到根的路径。
 *
 * 前置：节点集合没变（没有增删），只有某些叶子的值变了。集合一变，叶子的**位置**
 * 就整体平移，路径全废 —— 那种情况直接 `rootOf()` 全量重建，不做半吊子优化。
 *
 * @param {object} state
 * @param {Set<string>|null} changedIds 叶哈希变了的节点 id
 */
function refreshRoot(state, changedIds) {
  const merkle = state.merkle;
  if (!merkle || merkle.order.length !== state.nodes.size) {
    rootOf(state);
    return;
  }
  state.leafCount = state.nodes.size;
  if (!changedIds || changedIds.size === 0) return; // 根没变，直接沿用

  const levels = merkle.levels.map((level) => level.slice());
  let dirty = new Set();
  for (const id of changedIds) {
    const position = merkle.index.get(id);
    if (position === undefined) { rootOf(state); return; }
    const leaf = state.leaves.get(id);
    if (!leaf) { rootOf(state); return; }
    levels[0][position] = leaf;
    dirty.add(position);
  }

  for (let depth = 0; depth + 1 < levels.length; depth++) {
    const level = levels[depth];
    const next = levels[depth + 1];
    const parents = new Set();
    for (const position of dirty) {
      const parent = position >> 1;
      if (parents.has(parent)) continue;
      parents.add(parent);
      const left = level[parent * 2];
      const right = parent * 2 + 1 < level.length ? level[parent * 2 + 1] : left;
      next[parent] = sha256Buffer(Buffer.concat([Buffer.from([0x01]), left, right]));
    }
    dirty = parents;
  }

  state.merkle = { order: merkle.order, index: merkle.index, levels };
  state.graphRoot = toDigest(levels[levels.length - 1][0]);
}

// ============================================================
// 依赖表 deps/v2：失效单位从「文件」降到「块」
// ============================================================

/**
 * 一个源的块清单。
 *
 * `''` 恒在，代表「整文件」那一块（哈希 = 整文件内容哈希）：
 * 块外的字节（文件头、SESSION 分隔行、注释）不属于任何块，改它们必须能被发现。
 * 它通常只承载「归不到任何块的产出」（例如 `evidence:file:<源>`），所以即便每次
 * 改动都把它判脏，也不会有节点被重算。
 *
 * `derive.blocks` 是**可选**能力：不提供就退化成「整文件一块」，也就是 deps/v1 的行为。
 * 这样没有块结构的源、以及还没块化的 derive，都不用改。
 */
function blockProbe(derive, sources, name) {
  const probe = [{ key: '', hash: sourceHash(sources[name]) }];
  if (typeof derive.blocks !== 'function') return probe;
  const list = derive.blocks(sources, name) || [];
  for (const item of list) {
    const key = String(item.key === undefined || item.key === null ? '' : item.key);
    if (key === '') continue; // `''` 已经被「整文件」占用
    probe.push({ key, hash: String(item.hash) });
  }
  return probe;
}

/**
 * 把一次 derive 的产出拆成单元：`(source, blockKey) → nodeIds / edgeIds`。
 *
 * 归属规则是「**影响**」而不是「产出」：一个节点只要被某个块的内容影响过，就出现在
 * 那个块的单元里（多个块影响同一节点 → 出现在多个单元里）。失效判定因此可以保持
 * deps/v1 那条最简单的规则：**任一相关块脏，节点就重算**。
 *
 * 这条规则是块局部性能成立的前提。第 0 步实测到的那个例外正好说明为什么：
 * 给 T100 加一条 `Corrects T99` 会改到 T99 的 claim 血缘与出边 `validTo`，
 * 所以 T99 的 claim 必须同时挂在 T100 的单元下 —— 否则改 T100 不会重算它，
 * 增量就与全量不一致了。
 *
 * `derive.units` 是可选能力。没给、或给了块清单里不存在的 key，就退化成整文件一个单元
 * （正确性优先：宁可多算，也不能让节点没有归属）。
 */
function unitsOf(derive, sources, name, produced, probe) {
  const ids = (produced.nodes || []).map((node) => node.id);
  const keys = (produced.edges || []).map(edgeKey);
  const hashByKey = new Map(probe.map((item) => [item.key, item.hash]));
  const emitted = Array.isArray(produced.units)
    ? produced.units.filter((unit) => unit.source === name)
    : null;
  const usable = emitted !== null && emitted.every((unit) => hashByKey.has(String(unit.blockKey)));

  if (!usable) {
    return [{
      source: name,
      blockKey: '',
      blockHash: hashByKey.get(''),
      nodeIds: ids,
      edgeIds: keys,
    }];
  }

  const units = new Map();
  for (const item of probe) {
    units.set(item.key, {
      source: name,
      blockKey: item.key,
      blockHash: item.hash,
      nodeIds: [],
      edgeIds: [],
    });
  }
  const claimedNodes = new Set();
  const claimedEdges = new Set();
  for (const unit of emitted) {
    const target = units.get(String(unit.blockKey));
    for (const id of unit.nodeIds || []) {
      if (target.nodeIds.indexOf(id) === -1) target.nodeIds.push(id);
      claimedNodes.add(id);
    }
    for (const key of unit.edgeIds || []) {
      if (target.edgeIds.indexOf(key) === -1) target.edgeIds.push(key);
      claimedEdges.add(key);
    }
  }

  // 没被任何块认领的产出归到整文件单元。漏一个，缓存就会在下次读的时候被
  // verifyDepsAgainstTables 判成「这个节点没有任何源声称产出它」。
  const whole = units.get('');
  for (const id of ids) {
    if (!claimedNodes.has(id) && whole.nodeIds.indexOf(id) === -1) whole.nodeIds.push(id);
  }
  for (const key of keys) {
    if (!claimedEdges.has(key) && whole.edgeIds.indexOf(key) === -1) whole.edgeIds.push(key);
  }
  return Array.from(units.values());
}

/** 单元 → 落盘的形状：按 (source, blockKey) 码点序，id 列表也排序。 */
function normalizeUnits(units) {
  return units
    .slice()
    .sort((a, b) => compareByCodePoint(a.source, b.source) || compareByCodePoint(a.blockKey, b.blockKey))
    .map((unit) => ({
      source: unit.source,
      blockKey: unit.blockKey,
      blockHash: unit.blockHash,
      nodeIds: unit.nodeIds.slice().sort(compareByCodePoint),
      edgeIds: unit.edgeIds.slice().sort(compareByCodePoint),
    }));
}

function unitKeyOf(unit) {
  return unit.source + '\u0000' + unit.blockKey;
}

/**
 * 两张**已规范化**（按 source、blockKey 升序）的单元表做归并。
 *
 * 增量的表 = 旧表里没被替换的单元 + 本次派生重算的单元。两边都排好序，
 * 线性归并即可 —— 不必每次对全表再排一遍（10k 档这是 3400 个单元）。
 */
function mergeSortedUnits(base, added) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < base.length && j < added.length) {
    const cmp = compareByCodePoint(base[i].source, added[j].source)
      || compareByCodePoint(base[i].blockKey, added[j].blockKey);
    out.push(cmp <= 0 ? base[i++] : added[j++]);
  }
  while (i < base.length) out.push(base[i++]);
  while (j < added.length) out.push(added[j++]);
  return out;
}

function reverseIndex(units) {
  const map = {};
  for (const unit of units) {
    for (const nodeId of unit.nodeIds) {
      if (!map[nodeId]) map[nodeId] = [];
      if (map[nodeId].indexOf(unit.source) === -1) map[nodeId].push(unit.source);
    }
  }
  for (const nodeId of Object.keys(map)) map[nodeId].sort(compareByCodePoint);
  return map;
}

/**
 * 依赖对象，`nodeToSources` 是**惰性**的：只有读它（校验、写盘、外部查询）才
 * 从 units 反推一次并缓存。
 *
 * 这是增量路径上最贵的一笔固定成本 —— 10k 档全量拷贝 10765 个键约 6ms，而
 * 一次单块更新只碰 6 条记录。反向索引在增量里根本用不到：认领关系的补丁走
 * 旧单元扫描（见 `updateState`），新旧赢家都能从表里直接得到。
 */
function depsWithLazyReverse(units) {
  const deps = { schema: DEPS_SCHEMA, units: units };
  Object.defineProperty(deps, 'nodeToSources', {
    enumerable: true,
    configurable: true,
    get() {
      const value = reverseIndex(units);
      Object.defineProperty(deps, 'nodeToSources', {
        value: value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      return value;
    },
  });
  return deps;
}

/**
 * 依赖表的**增量**版本：表已经是新旧归并好的全表。
 *
 * `reverse === true` 时立即重建反向索引（全量/诊断）；否则挂一个惰性索引，
 * 真的有人读（deep verify、写盘、外部查询）才从 units 反推一次。
 *
 * 增量不维护索引不是偷懒：一次单块更新只碰个位数记录，为它把 1 万条键拷一遍
 * 要 6ms（10k 档），而反向索引的语义完全由 units 决定，随时可以重建。
 */
function patchDeps(state, table, reverse) {
  if (reverse === true) {
    state.deps = { schema: DEPS_SCHEMA, units: table, nodeToSources: reverseIndex(table) };
    return;
  }
  state.deps = depsWithLazyReverse(table);
}

/** 写盘形态：`nodeToSources` 的键按 id 排序。
 *
 * 增量补丁会在对象尾部追加新键，全量重建的键序是「第一次被认领的顺序」——
 * 两者在内存里不必相同，但写出来的字节必须相同，所以在序列化这一层统一排序。
 * 代价只在写缓存时付（一次 O(n log n)），查询与增量都不碰它。
 */
function depsForDisk(deps) {
  const keys = Object.keys(deps.nodeToSources).sort(compareByCodePoint);
  const nodeToSources = {};
  for (const key of keys) nodeToSources[key] = deps.nodeToSources[key];
  return { schema: deps.schema, units: deps.units, nodeToSources: nodeToSources };
}

function reportOf(state, extra) {
  return Object.assign({
    schema: state.schema,
    graphSchema: state.graphSchema,
    graphRoot: state.graphRoot,
    leafCount: state.leafCount,
    nodeCount: state.nodes.size,
    edgeCount: state.edges.size,
    danglingEdges: state.danglingEdges,
    tombstones: state.tombstones.slice(),
  }, state.rebuild || {}, extra || {});
}

// ============================================================
// 全量 / 增量
// ============================================================

/**
 * 全量构建：丢掉一切，从 sources 重建。
 *
 * 依赖表有两种来源：
 *   - `derive` 结果里带 `units`（**全表**，覆盖所有源）→ 直接采用。这是块契约的
 *     完整形态：单元是 (source, blockKey) 的「影响集合」，表由纯函数算出，增量
 *     与全量拿到的是同一张表，不需要补丁式相等。
 *   - 没有 units → 按源拆（`unitsOf`），整文件一个单元，等价于 deps/v1 的粒度。
 *
 * @param {Object<string,string>} sources
 * @param {function(Object<string,string>, string[]): {nodes: object[], edges: object[], units?: object[]}} derive
 */
function buildState(sources, derive) {
  const state = emptyState();
  const names = Object.keys(sources).sort(compareByCodePoint);
  const units = [];
  const probes = new Map();
  const probeFor = (name) => {
    if (!probes.has(name)) probes.set(name, blockProbe(derive, sources, name));
    return probes.get(name);
  };
  const hashFor = (name, key) => {
    const probe = probeFor(name);
    for (const item of probe) if (item.key === key) return item.hash;
    return '';
  };
  let table = null;
  const collected = [];

  for (const name of names) {
    const produced = derive(sources, [name]) || { nodes: [], edges: [] };
    if (Array.isArray(produced.units)) {
      for (const unit of produced.units) collected.push(unit);
    } else {
      for (const unit of unitsOf(derive, sources, name, produced, probeFor(name))) units.push(unit);
    }
    // 存的是**投影后**的记录：字段数与顺序固定，缺省值显式写出。
    // 这样「全量构建」与「读缓存」两条路径得到的对象完全一样，
    // 「增量必须与全量逐字节一致」才不只在字节层面成立。
    for (const node of produced.nodes || []) state.nodes.set(node.id, projectNode(node));
    for (const edge of produced.edges || []) state.edges.set(edgeKey(edge), projectEdge(edge));
  }
  recomputeLeaves(state, null);
  rootOf(state);
  // units 允许只报本次请求的源，按源合并：这里每个源都被请求过，合起来就是全表。
  const resolved = collected.length > 0
    ? normalizeTable(collected.concat(units), hashFor)
    : normalizeUnits(units);
  assertUnitsCover(state, resolved);
  state.deps = { schema: DEPS_SCHEMA, units: resolved, nodeToSources: reverseIndex(resolved) };
  state.rebuild = { status: 'rebuilt', dirtySources: names, rebuiltNodeIds: names.length ? Array.from(state.nodes.keys()).sort(compareByCodePoint) : [] };
  return state;
}

/** units 数组 → Map<source, Map<blockKey, unit>>。 */
function unitMapOf(units) {
  const map = new Map();
  for (const unit of units || []) {
    let byKey = map.get(unit.source);
    if (!byKey) {
      byKey = new Map();
      map.set(unit.source, byKey);
    }
    byKey.set(unit.blockKey, unit);
  }
  return map;
}

function normalizeTable(units, hashFor) {
  return normalizeUnits((units || []).map((unit) => ({
    source: String(unit.source),
    blockKey: String(unit.blockKey === undefined || unit.blockKey === null ? '' : unit.blockKey),
    blockHash: String(unit.blockHash || (hashFor ? hashFor(unit.source, unit.blockKey) : '')),
    nodeIds: unit.nodeIds || [],
    edgeIds: unit.edgeIds || [],
  })));
}

/**
 * 覆盖检查：表里的每条记录都要有单元认领，每个被认领的 id 都要在表里。
 * 少一条，缓存读回时会被 `verifyDepsAgainstTables` 拒绝；多一条，增量会
 * 去删一个不存在的记录。两种都在这里当场报错，不留给读路径。
 */
function assertUnitsCover(state, units) {
  const nodes = new Set();
  const edges = new Set();
  for (const unit of units) {
    for (const nodeId of unit.nodeIds) nodes.add(nodeId);
    for (const key of unit.edgeIds) edges.add(key);
  }
  for (const nodeId of state.nodes.keys()) {
    if (!nodes.has(nodeId)) {
      storeError('E_STORE_UNITS', 'node ' + nodeId + ' is in the node table but no unit claims it', { nodeId });
    }
  }
  for (const key of state.edges.keys()) {
    if (!edges.has(key)) {
      storeError('E_STORE_UNITS', 'edge ' + key + ' is in the edge table but no unit claims it', { edgeKey: key });
    }
  }
  for (const nodeId of nodes) {
    if (!state.nodes.has(nodeId)) {
      storeError('E_STORE_UNITS', 'unit claims node ' + nodeId + ', which is not in the node table', { nodeId });
    }
  }
  for (const key of edges) {
    if (!state.edges.has(key)) {
      storeError('E_STORE_UNITS', 'unit claims edge ' + key + ', which is not in the edge table', { edgeKey: key });
    }
  }
}

/**
 * 增量更新：只重算内容哈希变了的源，再把受影响的叶子重算到根。
 *
 * 结果必须与 `buildState(sameSources, derive)` 逐字节一致 —— 探针的属性测试就是拿这条
 * 当断言的。
 *
 * v2 的失效单位是 `(source, blockKey)`：
 *   1. 先按块 hash 找出脏单元（整文件 `''` 也一个单元，所以任何字节变化至少脏一个）；
 *   2. 脏单元**旧/新**影响集合的并集 = 要重新落地的记录；
 *   3. 脏源重新派生一次，从它的产出里落地；新表里没人认领的记录删除。
 *
 * @param {Object<string,string>} sources
 * @param {function} derive
 * @param {object} state 上一版状态
 */
function updateState(sources, derive, state) {
  if (!state || state.schema !== STORE_SCHEMA) {
    return buildState(sources, derive);
  }
  if (state.canonicalization !== CANONICALIZATION_VERSION || state.graphSchema !== GRAPH_SCHEMA
    || !state.deps || state.deps.schema !== DEPS_SCHEMA) {
    // 规范化版本、图 schema 或依赖表 schema 变了：旧字节不可比，只能全量重建。
    return buildState(sources, derive);
  }

  const names = Object.keys(sources).sort(compareByCodePoint);
  const hashes = {};
  for (const name of names) hashes[name] = sourceHash(sources[name]);

  const previous = unitMapOf(state.deps.units);
  const previousNames = Array.from(previous.keys()).sort(compareByCodePoint);
  const probes = new Map();
  const probeFor = (name) => {
    if (!probes.has(name)) probes.set(name, blockProbe(derive, sources, name));
    return probes.get(name);
  };
  const hashFor = (name, key) => {
    const probe = probeFor(name);
    for (const item of probe) if (item.key === key) return item.hash;
    return '';
  };

  // ---- 1) 脏单元 ----
  // 内容哈希没变的源直接跳过块清单：块 hash 必然不变（块是内容的切片）。
  const dirtySources = new Set();
  const dirtyUnits = [];
  for (const name of names) {
    const prevByKey = previous.get(name);
    const prevWhole = prevByKey ? prevByKey.get('') : undefined;
    if (prevWhole && prevWhole.blockHash === hashes[name]) continue;
    const probe = probeFor(name);
    const newByKey = new Map(probe.map((item) => [item.key, item]));
    const keys = new Set(prevByKey ? Array.from(prevByKey.keys()) : []);
    for (const key of newByKey.keys()) keys.add(key);
    for (const key of keys) {
      const oldUnit = prevByKey ? prevByKey.get(key) : undefined;
      const item = newByKey.get(key);
      if (!oldUnit || !item || oldUnit.blockHash !== item.hash) dirtyUnits.push({ source: name, key });
    }
    dirtySources.add(name);
  }
  for (const name of previousNames) {
    if (Object.prototype.hasOwnProperty.call(sources, name)) continue;
    dirtySources.add(name);
    for (const key of previous.get(name).keys()) dirtyUnits.push({ source: name, key });
  }

  if (dirtySources.size === 0) {
    const fresh = cloneState(state);
    fresh.rebuild = { status: 'fresh', dirtySources: [], rebuiltNodeIds: [] };
    return fresh;
  }

  // ---- 2) 脏源重新派生 ----
  // 把脏块告诉 derive：它只需要产出这些块的记录（干净块的记录在旧状态里，
  // 按单元契约不可能变）。没有声明 `units` 的 derive 会忽略这个提示，照旧全量。
  const dirtyKeysBySource = new Map();
  for (const item of dirtyUnits) {
    if (!dirtyKeysBySource.has(item.source)) dirtyKeysBySource.set(item.source, new Set());
    dirtyKeysBySource.get(item.source).add(item.key);
  }
  const hint = { blocks: dirtyKeysBySource };
  const producedBySource = new Map();
  for (const name of Array.from(dirtySources).sort(compareByCodePoint)) {
    if (!Object.prototype.hasOwnProperty.call(sources, name)) continue;
    producedBySource.set(name, derive(sources, [name], hint) || { nodes: [], edges: [] });
  }

  // ---- 3) 新依赖表 ----
  // derive 可以只报脏块的 units；其余单元（含同一个源里干净块的单元）沿用旧表。
  // 按 (source, blockKey) 归并，而不是按源整段替换 —— 否则拿不到干净块的单元。
  const removedSources = new Set(previousNames.filter(
    (name) => !Object.prototype.hasOwnProperty.call(sources, name)));
  let table = null;
  let partial = null;
  for (const produced of producedBySource.values()) {
    if (Array.isArray(produced.units)) {
      partial = produced.units;
      break;
    }
  }
  if (partial === null) {
    const merged = [];
    for (const unit of state.deps.units) {
      if (!dirtySources.has(unit.source) && !removedSources.has(unit.source)) merged.push(unit);
    }
    for (const [name, produced] of producedBySource) {
      for (const unit of unitsOf(derive, sources, name, produced, probeFor(name))) merged.push(unit);
    }
    table = normalizeUnits(merged);
  } else {
    const addedUnits = normalizeTable(partial, hashFor);
    const addedKeys = new Set(addedUnits.map(unitKeyOf));
    for (const item of dirtyUnits) {
      if (removedSources.has(item.source)) continue; // 源没了，旧的单元应当消失
      if (!addedKeys.has(item.source + '\u0000' + item.key)) {
        storeError('E_STORE_UNITS',
          'derive result for ' + item.source + ' did not report a unit for dirty block ' + JSON.stringify(item.key),
          { source: item.source, blockKey: item.key });
      }
    }
    const kept = state.deps.units.filter((unit) => !addedKeys.has(unitKeyOf(unit))
      && !removedSources.has(unit.source));
    table = mergeSortedUnits(kept, addedUnits);
  }
  const nextBySource = unitMapOf(table);

  // ---- 4) 脏单元的影响集合并集 ----
  const touchNodeIds = new Set();
  const touchEdgeKeys = new Set();
  const addUnitIds = (unit) => {
    if (!unit) return;
    for (const nodeId of unit.nodeIds) touchNodeIds.add(nodeId);
    for (const key of unit.edgeIds) touchEdgeKeys.add(key);
  };
  for (const item of dirtyUnits) {
    const prevByKey = previous.get(item.source);
    addUnitIds(prevByKey ? prevByKey.get(item.key) : undefined);
    const nextByKey = nextBySource.get(item.source);
    addUnitIds(nextByKey ? nextByKey.get(item.key) : undefined);
  }

  const touchedAnything = touchNodeIds.size > 0 || touchEdgeKeys.size > 0;
  const next = cloneState(state, {
    nodes: touchNodeIds.size === 0,
    edges: touchEdgeKeys.size === 0,
    leaves: !touchedAnything,
  });
  next.tombstones = [];

  // 零失效面：脏源既没产出新东西、也没让旧东西消失 —— 图与上一版逐字节相同。
  // 只把依赖表里那几个源条目换掉；反向索引只在有节点认领变化时重建。
  if (touchNodeIds.size === 0 && touchEdgeKeys.size === 0) {
    patchDeps(next, table);
    next.rebuild = {
      status: 'partial',
      dirtySources: Array.from(dirtySources).sort(compareByCodePoint),
      rebuiltNodeIds: [],
    };
    return next;
  }

  // ---- 5) 落地 ----
  // 新表的认领关系：id → 源名升序。最后一个就是全量构建里最后写入的那个源
  // （全量按源名码点序 set，后写覆盖先写）。
  //
  // 只扫**被触碰**的记录：干净源的单元里，除了这些 id 之外都不必看。反过来
  // 一次单块更新要扫 3400 个单元的 id，20k 次集合判断，比拷一遍反向索引便宜。
  const claimOfNode = new Map();
  const claimOfEdge = new Map();
  const previousNodeOwner = new Map();
  const previousEdgeOwner = new Map();
  const addClaim = (map, id, source) => {
    const list = map.get(id);
    if (!list) map.set(id, [source]);
    else if (list.indexOf(source) === -1) list.push(source);
  };
  for (const unit of state.deps.units) {
    const clean = !dirtySources.has(unit.source);
    for (const nodeId of unit.nodeIds) {
      if (!touchNodeIds.has(nodeId)) continue;
      // 旧赢家要在**所有**旧单元里找（含脏源）：脏源改完后如果赢家换成干净源，
      // 记录还停在脏源的字节上，必须重落地。认领表则只收干净源，脏源只认新单元。
      const current = previousNodeOwner.get(nodeId);
      if (current === undefined || compareByCodePoint(unit.source, current) > 0) {
        previousNodeOwner.set(nodeId, unit.source);
      }
      if (clean) addClaim(claimOfNode, nodeId, unit.source);
    }
    for (const key of unit.edgeIds) {
      if (!touchEdgeKeys.has(key)) continue;
      const current = previousEdgeOwner.get(key);
      if (current === undefined || compareByCodePoint(unit.source, current) > 0) {
        previousEdgeOwner.set(key, unit.source);
      }
      if (clean) addClaim(claimOfEdge, key, unit.source);
    }
  }
  // 脏源的旧认领作废，只认它这次派生报出的新单元。
  for (const unit of table) {
    if (!dirtySources.has(unit.source)) continue;
    for (const nodeId of unit.nodeIds) {
      if (touchNodeIds.has(nodeId)) addClaim(claimOfNode, nodeId, unit.source);
    }
    for (const key of unit.edgeIds) {
      if (touchEdgeKeys.has(key)) addClaim(claimOfEdge, key, unit.source);
    }
  }
  for (const list of claimOfNode.values()) list.sort(compareByCodePoint);
  for (const list of claimOfEdge.values()) list.sort(compareByCodePoint);

  // 旧的边赢家：同样从旧单元的认领里现算，只覆盖被触碰的边。
  const previousOwnerOfEdge = (key) => previousEdgeOwner.get(key);
  const previousOwnerOfNode = (id) => previousNodeOwner.get(id);

  // 干净源被点到时按需派生一次：只在「赢家换了、但新赢家本身没脏」时发生。
  const nodeIndexCache = new Map();
  const edgeIndexCache = new Map();
  const deriveOne = (name) => {
    if (!producedBySource.has(name)) {
      producedBySource.set(name, derive(sources, [name]) || { nodes: [], edges: [] });
    }
    return producedBySource.get(name);
  };
  const nodeIndexFor = (name) => {
    if (!nodeIndexCache.has(name)) {
      const map = new Map();
      for (const node of deriveOne(name).nodes || []) map.set(node.id, node);
      nodeIndexCache.set(name, map);
    }
    return nodeIndexCache.get(name);
  };
  const edgeIndexFor = (name) => {
    if (!edgeIndexCache.has(name)) {
      const map = new Map();
      for (const edge of deriveOne(name).edges || []) map.set(edgeKey(edge), edge);
      edgeIndexCache.set(name, map);
    }
    return edgeIndexCache.get(name);
  };

  // 契约检查：**脏块**的单元声称的影响集合必须都在派生结果里。缺记录说明
  // derive 只报了「直接产出」没报闭包，必须当场失败，不能悄悄放过。
  // 干净块的单元沿用旧表，不在本次派生结果里，不查。
  for (const item of dirtyUnits) {
    const produced = producedBySource.get(item.source);
    if (!produced) continue;
    const byKey = nextBySource.get(item.source);
    const unit = byKey ? byKey.get(item.key) : undefined;
    if (!unit) continue;
    const nodeIds = new Set((produced.nodes || []).map((node) => node.id));
    const edgeKeys = new Set((produced.edges || []).map(edgeKey));
    for (const nodeId of unit.nodeIds) {
      if (!nodeIds.has(nodeId)) {
        storeError('E_STORE_UNITS',
          'derive result for ' + item.source + ' does not contain node ' + nodeId
            + ', which its unit ' + unit.blockKey + ' claims to affect',
          { source: item.source, blockKey: unit.blockKey, nodeId });
      }
    }
    for (const key of unit.edgeIds) {
      if (!edgeKeys.has(key)) {
        storeError('E_STORE_UNITS',
          'derive result for ' + item.source + ' does not contain edge ' + key
            + ', which its unit ' + unit.blockKey + ' claims to affect',
          { source: item.source, blockKey: unit.blockKey, edgeKey: key });
      }
    }
  }

  const affected = new Set(touchNodeIds);
  const pickNodeFromOwner = (id, owner) => {
    const node = nodeIndexFor(owner).get(id);
    if (!node) {
      storeError('E_STORE_UNITS', 'source ' + owner + ' is the owner of node ' + id + ' but does not produce it', { source: owner, nodeId: id });
    }
    next.nodes.set(id, projectNode(node));
    affected.add(id);
  };
  for (const id of touchNodeIds) {
    const claimants = claimOfNode.get(id) || [];
    if (claimants.length === 0) {
      if (next.nodes.delete(id)) next.tombstones.push(id);
      continue;
    }
    const owner = claimants[claimants.length - 1];
    // 赢家规则与全量一致：认领源里源名码点序最大的写最后。它脏就重新落地；
    // 它没换、旧记录还在，就沿用 —— 字节必然与全量相同。
    if (!dirtySources.has(owner) && previousOwnerOfNode(id) === owner && next.nodes.has(id)) continue;
    pickNodeFromOwner(id, owner);
  }
  const pickEdgeFromOwner = (key, owner) => {
    const edge = edgeIndexFor(owner).get(key);
    if (!edge) {
      storeError('E_STORE_UNITS', 'source ' + owner + ' is the owner of edge ' + key + ' but does not produce it', { source: owner, edgeKey: key });
    }
    const projected = projectEdge(edge);
    next.edges.set(key, projected);
    affected.add(projected.from);
  };
  for (const key of touchEdgeKeys) {
    const oldEdge = state.edges.get(key);
    if (oldEdge) affected.add(oldEdge.from);
    const claimants = claimOfEdge.get(key) || [];
    if (claimants.length === 0) {
      next.edges.delete(key);
      continue;
    }
    const owner = claimants[claimants.length - 1];
    if (!dirtySources.has(owner) && previousOwnerOfEdge(key) === owner && next.edges.has(key)) continue;
    pickEdgeFromOwner(key, owner);
  }

  next.tombstones.sort(compareByCodePoint);

  recomputeLeaves(next, affected);
  // 悬空边只与边表有关；`refreshRoot()` 不走全量重建时不会重算它。
  next.danglingEdges = Array.from(next.edges.values())
    .filter((edge) => !next.nodes.has(edge.from) || !next.nodes.has(edge.to)).length;
  refreshRoot(next, affected);
  patchDeps(next, table);
  next.rebuild = {
    status: 'partial',
    dirtySources: Array.from(dirtySources).sort(compareByCodePoint),
    rebuiltNodeIds: Array.from(touchNodeIds).sort(compareByCodePoint),
  };
  return next;
}

function cloneState(state, keep) {
  const share = keep || {};
  return {
    schema: state.schema,
    canonicalization: state.canonicalization,
    graphSchema: state.graphSchema,
    // 复制是大头（10k 档三张 Map 约 4ms）。本次没碰的记录表直接共享上一版：
    // 调用方只会写被触碰的键，而下次更新会先复制再写，不会污染旧状态。
    nodes: share.nodes ? state.nodes : new Map(state.nodes),
    edges: share.edges ? state.edges : new Map(state.edges),
    leaves: share.leaves ? state.leaves : new Map(state.leaves),
    // 依赖表是不可变的：patchDeps 换的是整个对象，不会就地改。共享而不是重建，
    // 否则读一下惰性的 nodeToSources 就把反向索引又建了一遍。
    deps: state.deps,
    tombstones: state.tombstones.slice(),
    graphRoot: state.graphRoot,
    leafCount: state.leafCount,
    danglingEdges: state.danglingEdges,
    // 层缓存是不可变的：变更时 `refreshRoot()` 会造一份新的，旧状态那份不能被就地改。
    merkle: state.merkle,
    // 增量只重算脏叶，其余叶子的「节点 ↔ 叶」对应关系沿用上一版的结论 ——
    // 所以上一版没证明过的（从缓存读出来的），这一版也没证明。
    verified: state.verified,
    verification: state.verification,
    rebuild: null,
  };
}

/** 状态 → `{ nodes, edges }`，顺序规范（节点按 id，边按 (from, type, to)）。 */
function graphOf(state) {
  return {
    nodes: sortedNodes(Array.from(state.nodes.values())),
    edges: sortedEdges(Array.from(state.edges.values())),
  };
}

// ============================================================
// 驻留表与邻接下标
// ============================================================

/**
 * 字符串驻留表 + 邻接下标。
 *
 * 节点字段里存 stringId 而不是重复的字节；邻接只存下标：
 * `outOffsets[n+1]` / `outTargets[m]` / `outTypes[m]`，反向邻接同构。
 * 遍历因此只碰连续数组，不再跳对象图。
 *
 * **出边摘要不在这里算。** 摘要（`outEdgeSummary`，每条边一次 sha256）只服务
 * `encodeAdjacency`（写缓存），查询路径一次都用不到 —— 3.8 的 1k 图上它是 1347 次
 * sha256、约 5ms，占内存内热查询的一半。这里只留边引用，`outSummaries` 是**惰性**
 * getter：写缓存时才第一次真正计算，之后缓存在下标对象上。
 *
 * 下标按状态缓存：同一个 state 反复查询只建一次下标。状态在 `buildState` /
 * `updateState` / `deserializeState` 之后被视为**不可变**，缓存因此不会过期。
 *
 * 缓存只留**一格**（最后用过的那个 state），不是 `WeakMap`。一格就够：查询路径永远
 * 只对着一个当前状态。而 `WeakMap` 会为调用方**同时持有**的每个 state 各留一份下标，
 * 内存随状态数线性上涨 —— 基准脚本一次持有 200 个基线状态，那种持有方式是脚本自己的
 * 采样需要，不该由存储层跟着放大。宁可偶发重建，也不让内存随调用方的持有方式膨胀。
 */
let cachedState = null;
let cachedIndex = null;

function indexOf(state) {
  if (state === cachedState && cachedIndex !== null) return cachedIndex;

  const graph = graphOf(state);
  const strings = [];
  const stringIds = new Map();
  const intern = (value) => {
    const text = String(value === undefined || value === null ? '' : value);
    if (!stringIds.has(text)) {
      stringIds.set(text, strings.length);
      strings.push(text);
    }
    return stringIds.get(text);
  };

  const nodeIndexById = new Map();
  graph.nodes.forEach((node, i) => nodeIndexById.set(node.id, i));

  // 驻留表必须覆盖**每一条边**的 from / to / type，包括悬空边 ——
  // 悬空边进不了下标邻接，但它们仍然在 edges.bin 里，缺了字符串就会指错。
  for (const edge of graph.edges) {
    intern(edge.from);
    intern(edge.to);
    intern(edge.type);
  }
  const nodeStringIds = graph.nodes.map((node) => intern(node.id));

  const outOffsets = new Uint32Array(graph.nodes.length + 1);
  const outTargets = [];
  const outTypes = [];
  const outEdgeRecords = [];
  const inOffsets = new Uint32Array(graph.nodes.length + 1);
  const inSources = [];

  const byFrom = new Map();
  for (const edge of graph.edges) {
    if (!byFrom.has(edge.from)) byFrom.set(edge.from, []);
    byFrom.get(edge.from).push(edge);
  }

  for (let i = 0; i < graph.nodes.length; i++) {
    outOffsets[i] = outTargets.length;
    const edges = byFrom.get(graph.nodes[i].id) || [];
    for (const edge of edges) {
      // 端点不存在的边留在 edges 里（叶哈希照算），但进不了下标邻接。
      if (!nodeIndexById.has(edge.to)) continue;
      outTargets.push(nodeIndexById.get(edge.to));
      outTypes.push(intern(edge.type));
      outEdgeRecords.push(edge);
    }
  }
  outOffsets[graph.nodes.length] = outTargets.length;

  const inCount = new Uint32Array(graph.nodes.length + 1);
  for (const edge of graph.edges) {
    const target = nodeIndexById.get(edge.to);
    if (target === undefined) continue;
    if (!nodeIndexById.has(edge.from)) continue;
    inCount[target + 1]++;
  }
  for (let i = 0; i < graph.nodes.length; i++) inCount[i + 1] += inCount[i];
  const cursor = inCount.slice(0, graph.nodes.length);
  for (const edge of graph.edges) {
    const target = nodeIndexById.get(edge.to);
    const source = nodeIndexById.get(edge.from);
    if (target === undefined || source === undefined) continue;
    inSources[cursor[target]++] = source;
  }
  for (let i = 0; i <= graph.nodes.length; i++) inOffsets[i] = inCount[i];

  let summaries = null;
  const index = {
    strings,
    stringIds,
    nodeIndexById,
    nodeStringIds,
    outOffsets,
    outTargets: Uint32Array.from(outTargets),
    outTypes: Uint32Array.from(outTypes),
    outEdgeRecords,
    inOffsets,
    inSources: Uint32Array.from(inSources),
  };
  // 惰性摘要：查询路径永远不读它；`encodeAdjacency` 读一次，之后走缓存。
  Object.defineProperty(index, 'outSummaries', {
    enumerable: true,
    get() {
      if (summaries === null) summaries = outEdgeRecords.map((edge) => outEdgeSummary(edge));
      return summaries;
    },
  });

  cachedState = state;
  cachedIndex = index;
  return index;
}

// ============================================================
// 序列化
// ============================================================

function uint32le(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

function encodeStrings(strings) {
  const parts = [uint32le(strings.length)];
  for (const text of strings) {
    const bytes = Buffer.from(text, 'utf8');
    parts.push(uint32le(bytes.length), bytes);
  }
  return Buffer.concat(parts);
}

function encodeNodes(graph, index) {
  const parts = [uint32le(graph.nodes.length)];
  for (let i = 0; i < graph.nodes.length; i++) {
    const bytes = Buffer.from(canonicalNodeBytes(graph.nodes[i]));
    parts.push(uint32le(index.nodeStringIds[i]), uint32le(bytes.length), bytes);
  }
  return Buffer.concat(parts);
}

function encodeEdges(graph, index) {
  const parts = [uint32le(graph.edges.length)];
  for (const edge of graph.edges) {
    const bytes = Buffer.from(canonicalEdgeBytes(edge));
    parts.push(
      uint32le(index.stringIds.get(String(edge.from))),
      uint32le(index.stringIds.get(String(edge.to))),
      uint32le(index.stringIds.get(String(edge.type))),
      uint32le(bytes.length),
      bytes
    );
  }
  return Buffer.concat(parts);
}

function encodeAdjacency(index) {
  const nodeCount = index.outOffsets.length - 1;
  const edgeCount = index.outTargets.length;
  const header = Buffer.concat([uint32le(nodeCount), uint32le(edgeCount)]);
  const body = Buffer.concat([
    Buffer.from(index.outOffsets.buffer, index.outOffsets.byteOffset, index.outOffsets.byteLength),
    Buffer.from(index.outTargets.buffer, index.outTargets.byteOffset, index.outTargets.byteLength),
    Buffer.from(index.outTypes.buffer, index.outTypes.byteOffset, index.outTypes.byteLength),
    Buffer.from(index.inOffsets.buffer, index.inOffsets.byteOffset, index.inOffsets.byteLength),
    Buffer.from(index.inSources.buffer, index.inSources.byteOffset, index.inSources.byteLength),
    Buffer.concat(index.outSummaries),
  ]);
  return Buffer.concat([header, body]);
}

function encodeLeaves(state, graph) {
  return Buffer.concat(graph.nodes.map((node) => state.leaves.get(node.id)));
}

/**
 * 全量复算：每个节点的叶哈希都从**节点与边的字节**重新算一遍，再重算整棵树根。
 *
 * 这是 `graph verify --deep` 的本体，也是写缓存前的最后一道闸。它证明的是
 * 「这份缓存自洽」—— 节点内容、出边摘要、叶表、根，四者互相咬合。
 * 读路径**不**做这一步（1k 图上约 75ms，每次 CLI 调用都付不起），
 * 所以「加载即自洽」这条保证被显式放弃了，见 docs/GRAPH-VERIFICATION.md。
 *
 * @param {object} state
 * @returns {{ok: boolean, level: string, checkedNodes: number, checkedEdges: number, root: string|null, issues: object[]}}
 */
function verifyDeep(state) {
  const graph = graphOf(state);
  const issues = [];

  const outByNode = new Map();
  for (const edge of graph.edges) {
    if (!outByNode.has(edge.from)) outByNode.set(edge.from, []);
    outByNode.get(edge.from).push(edge);
  }

  let leavesComplete = true;
  for (const node of graph.nodes) {
    const stored = state.leaves.get(node.id);
    if (!stored) {
      leavesComplete = false;
      issues.push({ kind: 'missing-leaf', nodeId: node.id, message: 'no leaf hash stored for ' + node.id });
      continue;
    }
    let recomputed;
    try {
      recomputed = fromDigest(nodeLeafHash(node, outByNode.get(node.id) || []));
    } catch (e) {
      issues.push({
        kind: 'unencodable',
        nodeId: node.id,
        message: 'node ' + node.id + ' cannot be re-encoded: ' + ((e && e.message) || String(e)),
      });
      continue;
    }
    if (!recomputed.equals(stored)) {
      issues.push({
        kind: 'leaf-mismatch',
        nodeId: node.id,
        message: 'leaf hash for ' + node.id + ' does not match the stored node and edges',
      });
    }
  }
  for (const id of state.leaves.keys()) {
    if (!state.nodes.has(id)) {
      leavesComplete = false;
      issues.push({ kind: 'orphan-leaf', nodeId: id, message: 'leaf ' + id + ' has no node' });
    }
  }

  let root = null;
  if (leavesComplete) {
    root = merkleRoot(sortedNodes(graph.nodes).map((node) => toDigest(state.leaves.get(node.id))));
    if (root !== state.graphRoot) {
      issues.push({
        kind: 'root-mismatch',
        message: 'graph root does not match the stored leaves (state says ' + state.graphRoot + ', leaves give ' + root + ')',
      });
    }
  }

  const ok = issues.length === 0;
  if (ok) {
    state.verified = true;
    state.verification = { level: 'deep', nodeLeavesChecked: true };
  }
  return {
    ok,
    level: 'deep',
    checkedNodes: graph.nodes.length,
    checkedEdges: graph.edges.length,
    root,
    issues,
  };
}

/**
 * 状态 → `{ manifest, segments }`。
 *
 * manifest 记下每个 segment 的长度与 crc32；读侧据此校验，任何不一致都指名到 segment。
 * 状态里没有时间戳 —— 同一份源必然得到同一份字节，缓存因此可以被复核。
 *
 * **写时验证**：从缓存读出来、又没有做过全量复算的状态，不允许直接写成新缓存 ——
 * 否则「读侧只验段 CRC」就变成了洗白通道：改过的 `nodes.bin` 只要把 CRC 一起改掉，
 * 读侧放行，再写一次就永久留下来了。写是稀有事件（`graph rebuild`），付一次
 * 全量复算是划算的；每次读都付才是浪费。
 */
function serializeState(state) {
  if (state.verified !== true) {
    const report = verifyDeep(state);
    if (!report.ok) {
      storeError('E_CACHE_INCONSISTENT',
        'refusing to write a cache whose nodes and leaves disagree: ' + report.issues[0].message,
        { issues: report.issues });
    }
    state.verified = true;
    state.verification = { level: 'deep', nodeLeavesChecked: true };
  }
  const graph = graphOf(state);
  const index = indexOf(state);
  // `tombstones` 是**历史**，不是快照身份的一部分：全量构建永远没有墓碑，增量会有。
  // 把它写进 manifest 就等于让「同一快照」的字节依赖「上一版长什么样」，
  // 「增量必须与全量逐字节一致」当场失效。墓碑只作为报告字段（`reportOf`）给出。
  const segments = {
    'strings.bin': encodeStrings(index.strings),
    'nodes.bin': encodeNodes(graph, index),
    'edges.bin': encodeEdges(graph, index),
    'adjacency.bin': encodeAdjacency(index),
    'leaves.bin': encodeLeaves(state, graph),
    'deps.json': Buffer.from(JSON.stringify(depsForDisk(state.deps), null, 2) + '\n', 'utf8'),
  };
  const manifest = {
    schema: STORE_SCHEMA,
    canonicalization: state.canonicalization,
    graphSchema: state.graphSchema,
    graphRoot: state.graphRoot,
    leafCount: state.leafCount,
    nodeCount: state.nodes.size,
    edgeCount: state.edges.size,
    danglingEdges: state.danglingEdges,
    segments: {},
  };
  for (const name of SEGMENT_NAMES) {
    const buffer = segments[name];
    manifest.segments[name] = { length: buffer.length, crc32: crc32(buffer) };
  }
  return { manifest, segments };
}

/**
 * `{ manifest, segments }` → 状态。损坏一律抛 `StoreError`，并指名到 segment。
 *
 * | 情况 | 错误码 |
 * |---|---|
 * | manifest 缺失 / 不是对象 | `E_CACHE_MISSING` |
 * | manifest.schema 不是 `graph-store/v1` | `E_CACHE_VERSION` |
 * | segment 文件缺失 | `E_CACHE_MISSING` |
 * | segment 长度与 manifest 不符（截断） | `E_CACHE_TRUNCATED` |
 * | crc32 不符（单字节翻转等） | `E_CACHE_CORRUPT` |
 * | 图根与叶子重算结果不符 | `E_CACHE_CORRUPT` |
 */
function deserializeState(input) {
  if (!input || typeof input !== 'object' || !input.manifest || !input.segments) {
    storeError('E_CACHE_MISSING', 'cache is missing a manifest or its segments');
  }
  const { manifest, segments } = input;
  if (manifest.schema !== STORE_SCHEMA) {
    storeError('E_CACHE_VERSION',
      'cache schema is ' + JSON.stringify(manifest.schema) + ', expected ' + STORE_SCHEMA,
      { found: manifest.schema, expected: STORE_SCHEMA });
  }
  if (manifest.canonicalization !== CANONICALIZATION_VERSION || manifest.graphSchema !== GRAPH_SCHEMA) {
    storeError('E_CACHE_VERSION',
      'cache was written by canonicalization ' + manifest.canonicalization + ' / ' + manifest.graphSchema,
      { canonicalization: manifest.canonicalization, graphSchema: manifest.graphSchema });
  }

  for (const name of SEGMENT_NAMES) {
    const expected = manifest.segments && manifest.segments[name];
    if (!expected) {
      storeError('E_CACHE_MISSING', 'manifest does not describe segment ' + name, { segment: name });
    }
    const buffer = segments[name];
    if (!Buffer.isBuffer(buffer)) {
      storeError('E_CACHE_MISSING', 'segment ' + name + ' is missing', { segment: name });
    }
    if (buffer.length !== expected.length) {
      storeError('E_CACHE_TRUNCATED',
        'segment ' + name + ' is ' + buffer.length + ' bytes, manifest says ' + expected.length,
        { segment: name, expected: expected.length, actual: buffer.length });
    }
    const actual = crc32(buffer);
    if (actual !== expected.crc32) {
      storeError('E_CACHE_CORRUPT',
        'segment ' + name + ' fails crc32 (expected ' + expected.crc32 + ', got ' + actual + ')',
        { segment: name, expected: expected.crc32, actual });
    }
  }

  const state = emptyState();
  state.canonicalization = manifest.canonicalization;
  state.graphSchema = manifest.graphSchema;

  // 解码必须只以 StoreError 失败。损坏的缓存可以让 readUInt32LE 抛 RangeError、
  // 让 JSON.parse 抛 SyntaxError、让越界的 stringId 变成 undefined —— 这些都是
  // 「崩了」而不是「干净地拒绝」，调用方没法据此降级重建。
  const decodeSegment = (name, fn) => {
    try {
      return fn();
    } catch (e) {
      if (e && typeof e.code === 'string' && e.code.indexOf('E_CACHE') === 0) throw e;
      storeError('E_CACHE_CORRUPT',
        'segment ' + name + ' could not be decoded: ' + ((e && e.message) || String(e)),
        { segment: name });
    }
    return null;
  };

  const strings = decodeSegment('strings.bin', () => decodeStrings(segments['strings.bin']));
  const nodes = decodeSegment('nodes.bin', () => decodeNodes(segments['nodes.bin'], strings));
  const edges = decodeSegment('edges.bin', () => decodeEdges(segments['edges.bin'], strings));

  for (const node of nodes) state.nodes.set(node.id, node);
  for (const edge of edges) state.edges.set(edgeKey(edge), edge);

  const leafBuffers = decodeSegment('leaves.bin', () => decodeLeaves(segments['leaves.bin'], nodes.length));
  nodes.forEach((node, i) => state.leaves.set(node.id, leafBuffers[i]));

  state.deps = decodeSegment('deps.json', () => JSON.parse(segments['deps.json'].toString('utf8')));
  state.tombstones = [];

  // manifest 里的计数是**声明**，不是权威：反序列化必须拿解码出来的表去核对。
  // 少核对一项，被改过的计数就会原样活到下一次序列化里（leafCount / danglingEdges /
  // graphRoot 都是从 state 直接回写的），"损坏后不返回错误结果"就破了。
  if (manifest.nodeCount !== nodes.length) {
    storeError('E_CACHE_CORRUPT',
      'manifest claims ' + manifest.nodeCount + ' node(s) but nodes.bin holds ' + nodes.length,
      { segment: 'manifest.json' });
  }
  if (manifest.edgeCount !== edges.length) {
    storeError('E_CACHE_CORRUPT',
      'manifest claims ' + manifest.edgeCount + ' edge(s) but edges.bin holds ' + edges.length,
      { segment: 'manifest.json' });
  }
  if (manifest.leafCount !== nodes.length) {
    storeError('E_CACHE_CORRUPT',
      'manifest claims ' + manifest.leafCount + ' leaf/leaves but there are ' + nodes.length + ' node(s)',
      { segment: 'manifest.json' });
  }
  const dangling = edges.filter((edge) => !state.nodes.has(edge.from) || !state.nodes.has(edge.to)).length;
  if (manifest.danglingEdges !== dangling) {
    storeError('E_CACHE_CORRUPT',
      'manifest claims ' + manifest.danglingEdges + ' dangling edge(s) but the tables hold ' + dangling,
      { segment: 'manifest.json' });
  }

  state.graphRoot = manifest.graphRoot;
  state.leafCount = manifest.leafCount;
  state.danglingEdges = manifest.danglingEdges;

  // 依赖表必须与节点/边表自洽。deps.json 换成另一张图的依赖表时 crc32 与长度都对得上，
  // 但下一次增量会按错的脏源集合重算 —— 那正是「缓存损坏后返回错误结果」。
  verifyDepsAgainstTables(state);

  // **读路径只做三件事**：段 crc32（上面）、结构可解析（上面）、manifest 根比对（这里）。
  //
  // 根比对用的是**缓存的叶表**，不是重算出来的叶表 —— 它证明「leaves.bin 与 manifest 咬合」，
  // 不证明「nodes.bin 与 leaves.bin 咬合」。后者是 1k 图上约 75ms 的逐节点复算，
  // 已经从读路径挪到写路径（`serializeState` 的写时验证）与 `graph verify --deep`。
  //
  // 代价是显式的：「加载即自洽」不再是保证。加载成功只说明字节没坏、结构对、叶表与根一致；
  // 一份被成对改过的 nodes.bin + 修好的 CRC 能被读进来，只有在 `--deep` 或下一次写缓存时才现形。
  decodeSegment('leaves.bin', () => {
    const root = merkleRoot(sortedNodes(nodes).map((node) => toDigest(state.leaves.get(node.id))));
    if (root !== manifest.graphRoot) {
      storeError('E_CACHE_CORRUPT',
        'graph root does not match the stored leaves', { segment: 'manifest.json' });
    }
    return root;
  });

  // 读出来的状态是**未复算**的：节点与叶的对应关系没有被证明过。
  // 标成 false 之后，任何一次写缓存都会先做全量复算（见 serializeState）。
  state.verified = false;
  state.verification = { level: 'segment-crc+root', nodeLeavesChecked: false };

  state.rebuild = { status: 'loaded', dirtySources: [], rebuiltNodeIds: [] };
  return state;
}

/** 读之前先量：越界一律是 E_CACHE_CORRUPT（带段名），不许漏成 RangeError。 */
function needBytes(buffer, offset, length, segment, what) {
  if (offset < 0 || length < 0 || offset + length > buffer.length) {
    storeError('E_CACHE_CORRUPT',
      segment + ' is truncated while reading ' + what + ' (need ' + length
        + ' bytes at offset ' + offset + ', have ' + buffer.length + ')',
      { segment, offset, length, actual: buffer.length });
  }
}

function needStringId(strings, id, segment, what) {
  if (!Number.isInteger(id) || id < 0 || id >= strings.length) {
    storeError('E_CACHE_CORRUPT',
      segment + ' references string ' + id + ' for ' + what + ', but only '
        + strings.length + ' strings are interned',
      { segment, id, interned: strings.length });
  }
  return strings[id];
}

function decodeStrings(buffer) {
  const segment = 'strings.bin';
  needBytes(buffer, 0, 4, segment, 'the string count');
  let offset = 0;
  const count = buffer.readUInt32LE(offset);
  offset += 4;
  const strings = [];
  for (let i = 0; i < count; i++) {
    needBytes(buffer, offset, 4, segment, 'string ' + i + ' length');
    const length = buffer.readUInt32LE(offset);
    offset += 4;
    needBytes(buffer, offset, length, segment, 'string ' + i + ' body');
    strings.push(buffer.toString('utf8', offset, offset + length));
    offset += length;
  }
  if (offset !== buffer.length) {
    storeError('E_CACHE_CORRUPT',
      segment + ' has ' + (buffer.length - offset) + ' trailing byte(s)',
      { segment });
  }
  return strings;
}

function decodeNodes(buffer, strings) {
  const segment = 'nodes.bin';
  needBytes(buffer, 0, 4, segment, 'the node count');
  let offset = 0;
  const count = buffer.readUInt32LE(offset);
  offset += 4;
  const nodes = [];
  for (let i = 0; i < count; i++) {
    needBytes(buffer, offset, 8, segment, 'node ' + i + ' header');
    const idStringId = buffer.readUInt32LE(offset);
    offset += 4;
    const length = buffer.readUInt32LE(offset);
    offset += 4;
    needBytes(buffer, offset, length, segment, 'node ' + i + ' record');
    // 规范化字节就是权威内容：直接重建对象，避免「读回来又重新规范化一遍」的漂移。
    const bytes = buffer.slice(offset, offset + length);
    offset += length;
    nodes.push(nodeFromCanonicalBytes(bytes, needStringId(strings, idStringId, segment, 'node ' + i + ' id')));
  }
  if (offset !== buffer.length) {
    storeError('E_CACHE_CORRUPT',
      segment + ' has ' + (buffer.length - offset) + ' trailing byte(s)',
      { segment });
  }
  return nodes;
}

function decodeEdges(buffer, strings) {
  const segment = 'edges.bin';
  needBytes(buffer, 0, 4, segment, 'the edge count');
  let offset = 0;
  const count = buffer.readUInt32LE(offset);
  offset += 4;
  const edges = [];
  for (let i = 0; i < count; i++) {
    needBytes(buffer, offset, 16, segment, 'edge ' + i + ' header');
    const fromId = buffer.readUInt32LE(offset);
    const toId = buffer.readUInt32LE(offset + 4);
    const typeId = buffer.readUInt32LE(offset + 8);
    const length = buffer.readUInt32LE(offset + 12);
    offset += 16;
    needBytes(buffer, offset, length, segment, 'edge ' + i + ' record');
    const bytes = buffer.slice(offset, offset + length);
    offset += length;
    edges.push(edgeFromCanonicalBytes(
      bytes,
      needStringId(strings, fromId, segment, 'edge ' + i + ' from'),
      needStringId(strings, toId, segment, 'edge ' + i + ' to'),
      needStringId(strings, typeId, segment, 'edge ' + i + ' type')));
  }
  if (offset !== buffer.length) {
    storeError('E_CACHE_CORRUPT',
      segment + ' has ' + (buffer.length - offset) + ' trailing byte(s)',
      { segment });
  }
  return edges;
}

/**
 * 依赖表必须与节点/边表自洽。
 *
 * `deps.json` 换成另一张图的依赖表时，长度与 crc32 都对得上，图本身也没错 ——
 * 但下一次增量会按错的脏源集合重算，结果就错了。所以加载时必须把它钉住：
 *   - 依赖表里出现的节点 / 边必须真的在表里；
 *   - 表里的每个节点 / 边必须至少被一个源声明产出（否则增量会漏掉它）；
 *   - 反向索引 `nodeToSources` 必须与 `sources[*].nodeIds` 一致。
 */
function verifyDepsAgainstTables(state) {
  const segment = 'deps.json';
  const deps = state.deps;
  if (!deps || typeof deps !== 'object' || deps.schema !== DEPS_SCHEMA
    || !Array.isArray(deps.units)
    || !deps.nodeToSources || typeof deps.nodeToSources !== 'object' || Array.isArray(deps.nodeToSources)) {
    storeError('E_CACHE_CORRUPT', 'dependency table is not a ' + DEPS_SCHEMA + ' object', { segment });
  }

  const declaredNodes = new Map();
  const declaredEdges = new Map();
  const seenUnits = new Set();
  for (const unit of deps.units) {
    if (!unit || typeof unit !== 'object'
      || typeof unit.source !== 'string' || unit.source === ''
      || typeof unit.blockKey !== 'string'
      || typeof unit.blockHash !== 'string'
      || !Array.isArray(unit.nodeIds) || !Array.isArray(unit.edgeIds)) {
      storeError('E_CACHE_CORRUPT', 'dependency unit is malformed', { segment });
    }
    const token = unit.source + '\u0000' + unit.blockKey;
    if (seenUnits.has(token)) {
      storeError('E_CACHE_CORRUPT',
        'dependency unit ' + unit.source + ' / ' + (unit.blockKey || "''") + ' appears twice', { segment });
    }
    seenUnits.add(token);
    for (const nodeId of unit.nodeIds) {
      if (typeof nodeId !== 'string' || !state.nodes.has(nodeId)) {
        storeError('E_CACHE_CORRUPT',
          'dependency table says ' + unit.source + ' / ' + unit.blockKey + ' affects node ' + nodeId
            + ', which is not in the node table',
          { segment, source: unit.source, blockKey: unit.blockKey, nodeId });
      }
      if (!declaredNodes.has(nodeId)) declaredNodes.set(nodeId, []);
      if (declaredNodes.get(nodeId).indexOf(unit.source) === -1) declaredNodes.get(nodeId).push(unit.source);
    }
    for (const key of unit.edgeIds) {
      if (typeof key !== 'string' || !state.edges.has(key)) {
        storeError('E_CACHE_CORRUPT',
          'dependency table says ' + unit.source + ' / ' + unit.blockKey + ' affects edge ' + key
            + ', which is not in the edge table',
          { segment, source: unit.source, blockKey: unit.blockKey, edgeKey: key });
      }
      if (!declaredEdges.has(key)) declaredEdges.set(key, []);
      if (declaredEdges.get(key).indexOf(unit.source) === -1) declaredEdges.get(key).push(unit.source);
    }
  }

  for (const nodeId of state.nodes.keys()) {
    if (!declaredNodes.has(nodeId)) {
      storeError('E_CACHE_CORRUPT',
        'node ' + nodeId + ' is in the node table but no unit claims to affect it',
        { segment, nodeId });
    }
  }
  for (const key of state.edges.keys()) {
    if (!declaredEdges.has(key)) {
      storeError('E_CACHE_CORRUPT',
        'edge ' + key + ' is in the edge table but no unit claims to affect it',
        { segment, edgeKey: key });
    }
  }

  const reverseKeys = Object.keys(deps.nodeToSources);
  if (reverseKeys.length !== declaredNodes.size) {
    storeError('E_CACHE_CORRUPT',
      'reverse index lists ' + reverseKeys.length + ' node(s) but ' + declaredNodes.size
        + ' node(s) are declared by units',
      { segment });
  }
  for (const nodeId of reverseKeys) {
    const declared = declaredNodes.get(nodeId);
    if (!declared) {
      storeError('E_CACHE_CORRUPT',
        'reverse index lists node ' + nodeId + ', which no unit affects',
        { segment, nodeId });
    }
    const expected = declared.slice().sort(compareByCodePoint);
    const actual = deps.nodeToSources[nodeId];
    if (!Array.isArray(actual) || actual.length !== expected.length
      || actual.some((name, i) => name !== expected[i])) {
      storeError('E_CACHE_CORRUPT',
        'reverse index for ' + nodeId + ' does not match the unit declarations',
        { segment, nodeId });
    }
  }
}

function decodeLeaves(buffer, nodeCount) {
  if (buffer.length !== nodeCount * 32) {
    storeError('E_CACHE_CORRUPT',
      'leaves.bin holds ' + buffer.length + ' bytes for ' + nodeCount + ' nodes',
      { segment: 'leaves.bin' });
  }
  const leaves = [];
  for (let i = 0; i < nodeCount; i++) leaves.push(buffer.slice(i * 32, i * 32 + 32));
  return leaves;
}

/**
 * 从规范化字节还原节点对象。
 *
 * 只解码，不重新规范化：规范化字节是权威表示，反序列化必须得到与序列化前逐字段相同的
 * 对象，否则「同一快照 + 同一投影版本 → 字节相同」这条锁会在往返之后失效。
 */
function nodeFromCanonicalBytes(bytes, id) {
  const record = decodeCanonicalRecord(bytes);
  record.id = id;
  return record;
}

function edgeFromCanonicalBytes(bytes, from, to, type) {
  const record = decodeCanonicalRecord(bytes);
  record.from = from;
  record.to = to;
  record.type = type;
  return record;
}

// ---- 规范化字节的最小解码器（与 docs/CANONICALIZATION.md §2 对称） ----

const TAG_NULL = 0x00;
const TAG_FALSE = 0x01;
const TAG_TRUE = 0x02;
const TAG_INT = 0x03;
const TAG_STRING = 0x04;
const TAG_ARRAY = 0x05;
const TAG_OBJECT = 0x06;
const SEP = 0x1f;

function decodeCanonicalRecord(buffer) {
  const cursor = { offset: 0 };
  const value = decodeValue(buffer, cursor);
  if (cursor.offset !== buffer.length) {
    storeError('E_CACHE_CORRUPT', 'trailing bytes after the canonical record',
      { segment: 'nodes.bin/edges.bin' });
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    storeError('E_CACHE_CORRUPT', 'canonical record is not an object');
  }
  return value;
}

function decodeValue(buffer, cursor) {
  const tag = buffer[cursor.offset++];
  switch (tag) {
    case TAG_NULL: return null;
    case TAG_FALSE: return false;
    case TAG_TRUE: return true;
    case TAG_INT: {
      expectSep(buffer, cursor);
      // 整数编码是 `0x03 0x1f <十进制 ASCII>`，**没有**尾随分隔符；
      // 标签字节永远落在 0x00–0x06，不会与 `-` / `0`–`9` 混淆，所以扫到第一个
      // 非数字字节为止是安全的。
      const start = cursor.offset;
      while (cursor.offset < buffer.length) {
        const byte = buffer[cursor.offset];
        if ((byte >= 0x30 && byte <= 0x39) || byte === 0x2d) cursor.offset++;
        else break;
      }
      return Number(buffer.toString('ascii', start, cursor.offset));
    }
    case TAG_STRING: {
      expectSep(buffer, cursor);
      const length = buffer.readUInt32LE(cursor.offset);
      cursor.offset += 4;
      expectSep(buffer, cursor);
      const text = buffer.toString('utf8', cursor.offset, cursor.offset + length);
      cursor.offset += length;
      return text;
    }
    case TAG_ARRAY: {
      expectSep(buffer, cursor);
      const count = buffer.readUInt32LE(cursor.offset);
      cursor.offset += 4;
      expectSep(buffer, cursor);
      const items = [];
      for (let i = 0; i < count; i++) items.push(decodeValue(buffer, cursor));
      return items;
    }
    case TAG_OBJECT: {
      expectSep(buffer, cursor);
      const count = buffer.readUInt32LE(cursor.offset);
      cursor.offset += 4;
      expectSep(buffer, cursor);
      const record = {};
      for (let i = 0; i < count; i++) {
        const key = decodeValue(buffer, cursor);
        record[key] = decodeValue(buffer, cursor);
      }
      return record;
    }
    default:
      storeError('E_CACHE_CORRUPT', 'unknown canonical tag 0x' + tag.toString(16),
        { tag });
  }
}

function expectSep(buffer, cursor) {
  if (buffer[cursor.offset] !== SEP) {
    storeError('E_CACHE_CORRUPT', 'expected 0x1f separator at offset ' + cursor.offset,
      { offset: cursor.offset });
  }
  cursor.offset += 1;
}

// ============================================================
// 工厂
// ============================================================

/**
 * 创建一个带状态的存储。
 *
 * `derive(sources, names)` 必须**源局部**：`derive(sources, [a]) ∪ derive(sources, [b])`
 * 必须等于 `derive(sources, [a, b])`。跨源边归属到产出它的那一个源。
 *
 * @param {{derive: function}} options
 */
function createGraphStore(options) {
  const derive = options && options.derive;
  if (typeof derive !== 'function') {
    storeError('E_STORE_DERIVE', 'createGraphStore requires a derive(sources, names) function');
  }
  let state = null;

  return {
    build(sources) {
      state = buildState(sources, derive);
      return reportOf(state);
    },
    update(sources) {
      state = updateState(sources, derive, state);
      return reportOf(state);
    },
    load(serialized) {
      state = deserializeState(serialized);
      return reportOf(state);
    },
    serialize() {
      return serializeState(state);
    },
    graph() {
      return graphOf(state);
    },
    index() {
      return indexOf(state);
    },
    state() {
      return state;
    },
  };
}

module.exports = {
  STORE_SCHEMA,
  DEPS_SCHEMA,
  SEGMENT_NAMES,
  StoreError,
  crc32,
  sourceHash,
  outEdgeSummary,
  edgeKey,
  buildState,
  updateState,
  graphOf,
  indexOf,
  serializeState,
  deserializeState,
  verifyDeep,
  createGraphStore,
  nodeCasKey,
};
