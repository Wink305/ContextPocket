'use strict';

/**
 * ContextPocket — 3.8 图存储与真实口袋的接缝
 *
 * 这一层回答两个问题：
 *   1. 把磁盘上的一个口袋，变成 graph-store 能吃的 `(sources, derive)`；
 *   2. 把 store 的状态写进 / 读回 `ContextPocket/assets/graph/`（3.8 缓存）。
 *
 * 缓存只服务 v3 查询面（graph show / path / impact / lint）与 graph verify。
 * 旧的 `assets/graph.jsonl` 审计视图和 search --expand 仍走 legacy 读路径，
 * 由 `graph rebuild` 双写维持；退役留给 3.9。
 *
 * 约定：
 *   - sources 是口袋根目录下所有 `*.md` 的当前内容（排序稳定）。
 *   - derive 一次分析整张图，但按 store 的请求切片返回；`units` 只报本次
 *     请求的源，与 derive-blocks 的约定一致。
 *   - 图本身来自 `buildNodeGraph(pocketDir)`，因此 sources 必须与磁盘同一
 *     时刻的内容。调用方（buildStore）在读取后立即构建，不存在第二个写入者。
 *
 * 代价：每次脏源都会重跑一次 `buildNodeGraph`（当前是整图派生）。在
 * `buildNodeGraph` 变成源局部之前，这是真实口袋增量的下限；3.8 的门禁数字
 * 来自合成 derive，不来自这条路径。
 */

const fs = require('fs');
const path = require('path');
const store = require('./graph-store');
const blocks = require('./derive-blocks');
const merkle = require('./merkle');
const { buildNodeGraph } = require('./node-graph');
const { createSnapshot, snapshotIdentity, canonicalJson } = require('./memory-snapshot');
const { inspectWorkingTreeLight } = require('./working-tree');
const retrieval = require('./graph-retrieval');
const crypto = require('crypto');

const BRIDGE_SCHEMA = 'graph-store-bridge/v1';
const MD_SOURCE = /\.md$/i;
const SNAPSHOT_SOURCE = '__snapshot__';

function readSources(pocketDir) {
  const sources = {};
  for (const name of fs.readdirSync(pocketDir).sort()) {
    if (!MD_SOURCE.test(name)) continue;
    const full = path.join(pocketDir, name);
    if (!fs.statSync(full).isFile()) continue;
    sources[name] = fs.readFileSync(full, 'utf8');
  }
  return sources;
}

/** Git 快照不是文件，但它派生 evidence:git:*；给它一个可归因的伪源。 */
function attachSnapshotSource(sources, snapshot) {
  sources[SNAPSHOT_SOURCE] = canonicalJson({
    head: snapshot.git.head,
    changedFilesHash: snapshot.git.changedFilesHash,
  });
  return sources;
}

/** 一次构建内复用整图分析；store 会按源多次调 derive。 */
function createDerive(pocketDir, snapshot) {
  const cache = new WeakMap();

  const analyze = (srcs) => {
    let full = cache.get(srcs);
    if (full) return full;
    // 必须带 snapshot：否则 Evidence 节点整批消失，图和 graphQuery 读到的不是同一张。
    const graph = snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });
    const units = blocks.attribute(srcs, graph);
    blocks.assertComplete(graph, units);
    full = {
      units: units,
      byId: new Map(graph.nodes.map((node) => [node.id, node])),
      byEdge: new Map(graph.edges.map((edge) => [store.edgeKey(edge), edge])),
    };
    cache.set(srcs, full);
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
  return derive;
}

function assertPocket(pocketDir) {
  if (!pocketDir || !fs.existsSync(pocketDir) || !fs.statSync(pocketDir).isDirectory()) {
    const error = new Error('E_GRAPH_STORE_NO_POCKET: ' + pocketDir + ' is not a directory');
    error.code = 'E_GRAPH_STORE_NO_POCKET';
    throw error;
  }
}

/** sources + 派生 + 全量 state，一次拿齐。 */
function buildStore(pocketDir) {
  assertPocket(pocketDir);
  const snapshot = createSnapshot(pocketDir);
  const sources = attachSnapshotSource(readSources(pocketDir), snapshot);
  const derive = createDerive(pocketDir, snapshot);
  const state = store.buildState(sources, derive);
  const graph = store.graphOf(state);
  const root = merkle.graphRootOf(graph);
  if (state.graphRoot !== root.root) {
    const error = new Error('E_GRAPH_STORE_ROOT: store root ' + state.graphRoot +
      ' != merkle root ' + root.root);
    error.code = 'E_GRAPH_STORE_ROOT';
    throw error;
  }
  return { sources: sources, snapshot: snapshot, state: state, graph: graph, root: root };
}

function serializedBytesOf(state) {
  const serialized = store.serializeState(state);
  let bytes = Buffer.byteLength(JSON.stringify(serialized.manifest), 'utf8');
  for (const name of store.SEGMENT_NAMES) {
    bytes += Buffer.byteLength(name, 'utf8');
    bytes += serialized.segments[name].length;
  }
  return bytes;
}

/** graph stats：计数、根、体积。不写任何文件。 */
function statsOf(pocketDir) {
  const started = Date.now();
  const built = buildStore(pocketDir);
  const byType = {};
  for (const node of built.state.nodes.values()) {
    byType[node.type] = (byType[node.type] || 0) + 1;
  }
  return {
    ok: true,
    action: 'stats',
    schema: BRIDGE_SCHEMA,
    storeSchema: store.STORE_SCHEMA,
    graphSchema: built.state.graphSchema,
    nodes: built.state.nodes.size,
    edges: built.state.edges.size,
    byType: byType,
    sources: Object.keys(built.sources).filter((name) => name !== SNAPSHOT_SOURCE).length,
    units: built.state.deps.units.length,
    graphRoot: built.state.graphRoot,
    leafCount: built.state.leafCount,
    danglingEdges: built.state.danglingEdges,
    serializedBytes: serializedBytesOf(built.state),
    elapsedMs: Date.now() - started,
  };
}

/**
 * graph merkle：默认返回根；`proof` 给包含证明，`absent` 给不存在证明。
 * 两者互斥，由调用方保证。
 */
function merkleOf(pocketDir, options = {}) {
  const built = buildStore(pocketDir);
  const graph = built.graph;
  const result = {
    ok: true,
    action: 'merkle',
    schema: BRIDGE_SCHEMA,
    storeSchema: store.STORE_SCHEMA,
    graphRoot: built.state.graphRoot,
    leafCount: built.root.leafCount,
  };
  if (options.proof) {
    result.proof = merkle.buildInclusionProof(graph, options.proof);
  } else if (options.absent) {
    result.absent = merkle.buildExclusionProof(graph, options.absent);
  }
  return result;
}

/** graph verify --deep：有缓存就深验缓存；没有缓存就现场派生并自洽检查。 */
function verifyDeepOf(pocketDir) {
  const read = readStore(pocketDir);
  if (read.status === 'fresh') {
    const deep = verifyStore(pocketDir, { deep: true });
    return {
      ok: !!deep.ok,
      action: 'verify',
      deep: true,
      cache: 'store',
      schema: BRIDGE_SCHEMA,
      storeSchema: store.STORE_SCHEMA,
      graphRoot: deep.graphRoot || read.manifest.graphRoot,
      leafCount: deep.leafCount || read.manifest.leafCount,
      nodes: read.stats.nodes,
      edges: read.stats.edges,
      issues: deep.issues || [],
    };
  }
  if (read.status === 'corrupt' || read.status === 'stale') {
    return {
      ok: false,
      action: 'verify',
      deep: true,
      cache: 'store',
      status: read.status,
      schema: BRIDGE_SCHEMA,
      storeSchema: store.STORE_SCHEMA,
      issues: read.issues || [{ code: read.status, message: read.reason || read.status }],
    };
  }
  const built = buildStore(pocketDir);
  const report = store.verifyDeep(built.state);
  return {
    ok: !!report.ok,
    action: 'verify',
    deep: true,
    cache: 'derived',
    schema: BRIDGE_SCHEMA,
    storeSchema: store.STORE_SCHEMA,
    graphRoot: built.state.graphRoot,
    leafCount: built.state.leafCount,
    nodes: built.state.nodes.size,
    edges: built.state.edges.size,
    issues: report.issues || [],
  };
}

// ---------------------------------------------------------------------------
// 缓存：ContextPocket/assets/graph/{manifest.json, strings.bin, ...}
// ---------------------------------------------------------------------------

function storeDir(pocketDir) {
  return path.join(pocketDir, 'assets', 'graph');
}

function manifestPath(pocketDir) {
  return path.join(storeDir(pocketDir), 'manifest.json');
}

/**
 * 新鲜度只认快照身份：源文件内容哈希 + Git changedFilesHash。
 * `evidence:git` 的 id 只用 changedFilesHash，所以 head 变了但工作树仍干净时图不变。
 */
function sameSnapshotIdentity(manifest, identity) {
  const expected = manifest.sources;
  const actual = identity.sources;
  if (!Array.isArray(expected) || !Array.isArray(actual) || expected.length !== actual.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (expected[i].path !== actual[i].path ||
        expected[i].sha256 !== actual[i].sha256 ||
        expected[i].bytes !== actual[i].bytes) {
      return false;
    }
  }
  const git = manifest.git || {};
  return git.changedFilesHash === identity.git.changedFilesHash;
}

/** 二进制段不能用 io.writeAtomic（它 String() 化，会破坏非 UTF-8 字节）。 */
function writeBufferAtomic(filePath, buffer) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, buffer);
  try {
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (ignored) { /* best effort */ }
    fs.writeFileSync(filePath, buffer);
  }
}

function retrievalDir(pocketDir) {
  return path.join(storeDir(pocketDir), 'retrieval');
}

function retrievalManifestPath(pocketDir) {
  return path.join(retrievalDir(pocketDir), 'manifest.json');
}

/** baseStoreManifestHash:所基于的 store manifest 文件最终字节的 sha256(与写盘原文同口径)。 */
function storeManifestHashOf(manifest) {
  const text = JSON.stringify(manifest, null, 2) + '\n';
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 写缓存。段先写、manifest 最后写：读侧看到 manifest 时，段已经齐了。
 * 不写时间戳 —— 同一快照重建必须逐字节一致。
 *
 * 写完 store 后在同一进程内同步建 retrieval/(graph-retrieval/v1):段先写、
 * manifest 后写,绑定到刚写出的 store manifest 与本次快照。删掉 retrieval/
 * 不影响 store 判定(format 与新鲜度只认 store),快档查询会自动回退真值路径。
 */
function writeStore(pocketDir) {
  assertPocket(pocketDir);
  const built = buildStore(pocketDir);
  const serialized = store.serializeState(built.state);
  const dir = storeDir(pocketDir);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = Object.assign({}, serialized.manifest, {
    sources: built.snapshot.sources,
    git: {
      head: built.snapshot.git.head,
      changedFilesHash: built.snapshot.git.changedFilesHash,
    },
  });
  let bytes = Buffer.byteLength(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  for (const name of store.SEGMENT_NAMES) {
    const buffer = serialized.segments[name];
    writeBufferAtomic(path.join(dir, name), buffer);
    bytes += buffer.length;
  }
  const text = JSON.stringify(manifest, null, 2) + '\n';
  writeBufferAtomic(manifestPath(pocketDir), Buffer.from(text, 'utf8'));

  const bindings = {
    baseGraphRoot: manifest.graphRoot,
    baseStoreManifestHash: storeManifestHashOf(manifest),
    sourceSnapshotHash: built.snapshot.memoryDigest,
  };
  const builtRetrieval = retrieval.buildRetrieval(built.graph, bindings);
  const rDir = retrievalDir(pocketDir);
  fs.mkdirSync(rDir, { recursive: true });
  for (const name of retrieval.SEGMENT_NAMES) {
    writeBufferAtomic(path.join(rDir, name), builtRetrieval.segments[name]);
  }
  writeBufferAtomic(
    retrievalManifestPath(pocketDir),
    Buffer.from(JSON.stringify(builtRetrieval.manifest, null, 2) + '\n', 'utf8')
  );

  return {
    path: dir,
    graph: built.graph,
    state: built.state,
    manifest: manifest,
    nodes: built.state.nodes.size,
    edges: built.state.edges.size,
    bytes: bytes,
    retrieval: builtRetrieval,
  };
}

/**
 * 读缓存。status ∈ missing / corrupt / stale / fresh。
 * corrupt 带 issues（manifest 损坏、段缺失/截断/CRC 不符、解码失败）；
 * stale 带 reason（源哈希变了）。fresh 时 graph 可直接喂 graph-query。
 */
function readStore(pocketDir) {
  assertPocket(pocketDir);
  const dir = storeDir(pocketDir);
  const mPath = manifestPath(pocketDir);
  if (!fs.existsSync(mPath)) return { status: 'missing', path: dir };

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  } catch (error) {
    return {
      status: 'corrupt',
      path: dir,
      issues: [{ line: 0, problem: 'manifest.json: ' + error.message }],
    };
  }

  const segments = {};
  for (const name of store.SEGMENT_NAMES) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) {
      return { status: 'corrupt', path: dir, issues: [{ line: 0, problem: 'missing segment ' + name }] };
    }
    segments[name] = fs.readFileSync(p);
  }

  let state;
  try {
    state = store.deserializeState({ manifest, segments });
  } catch (error) {
    if (error && error.code === 'E_CACHE_MISSING') return { status: 'missing', path: dir };
    // v4/v2 旧缓存：整份重建，不迁移、不修补。
    if (error && error.code === 'E_CACHE_VERSION') {
      return { status: 'stale', path: dir, reason: error.message };
    }
    const segment = error && error.detail && error.detail.segment;
    return {
      status: 'corrupt',
      path: dir,
      issues: [{ line: 0, problem: error.message, segment: segment }],
    };
  }

  const identity = snapshotIdentity(pocketDir, {
    projectDir: path.dirname(pocketDir),
    workingTree: inspectWorkingTreeLight(path.dirname(pocketDir)),
  });
  if (!sameSnapshotIdentity(manifest, identity)) {
    return {
      status: 'stale',
      path: dir,
      reason: 'sources or Git working tree changed since the cache was written',
      state: state,
    };
  }

  const graph = store.graphOf(state);
  return {
    status: 'fresh',
    path: dir,
    state: state,
    graph: graph,
    manifest: manifest,
    root: { root: manifest.graphRoot, leafCount: manifest.leafCount },
    stats: { nodes: graph.nodes.length, edges: graph.edges.length },
  };
}

/**
 * v3 查询面的统一入口。
 * - fresh：直接吃缓存；
 * - missing：现场派生但**不写盘**（缓存要不要建，由显式 `graph rebuild` 决定）；
 * - stale / corrupt：说明用户已经选择过缓存，现场重建并写回（自愈）。
 * 返回形状对齐 legacy `readGraph`：{graph, cacheStatus, rebuilt, previousStatus, path}。
 */
function loadGraph(pocketDir) {
  const read = readStore(pocketDir);
  if (read.status === 'fresh') {
    return {
      graph: read.graph,
      cacheStatus: 'fresh',
      rebuilt: false,
      previousStatus: 'fresh',
      path: read.path,
    };
  }
  if (read.status === 'missing') {
    const built = buildStore(pocketDir);
    return {
      graph: built.graph,
      cacheStatus: 'missing',
      rebuilt: false,
      previousStatus: 'missing',
      path: read.path,
    };
  }
  const written = writeStore(pocketDir);
  return {
    graph: written.graph,
    cacheStatus: 'fresh',
    rebuilt: true,
    previousStatus: read.status,
    path: written.path,
  };
}

/**
 * graph verify：校验落盘缓存。
 * - missing：通过（缓存是可选物）
 * - corrupt / stale：失败
 * - fresh：CRC + 根一致性已由 deserializeState 保证；deep 再逐叶复算，
 *   并与一次现场派生的 graphRoot 比对（挡住「段和 manifest 一起被改」）。
 */
function verifyStore(pocketDir, options = {}) {
  const read = readStore(pocketDir);
  if (read.status === 'missing') {
    return {
      ok: true,
      status: 'missing',
      cache: 'store',
      path: read.path,
      message: 'No graph store cache. Run "context-pocket graph rebuild" to create one.',
    };
  }
  if (read.status === 'corrupt') {
    return { ok: false, status: 'corrupt', cache: 'store', path: read.path, issues: read.issues };
  }
  if (read.status === 'stale') {
    return { ok: false, status: 'stale', cache: 'store', path: read.path, reason: read.reason };
  }

  const result = {
    ok: true,
    status: 'fresh',
    cache: 'store',
    path: read.path,
    stats: read.stats,
    graphRoot: read.manifest.graphRoot,
    leafCount: read.manifest.leafCount,
  };
  if (!options.deep) return result;

  const report = store.verifyDeep(read.state);
  if (!report.ok) {
    return Object.assign({}, result, {
      ok: false,
      status: 'inconsistent',
      issues: report.issues || [],
    });
  }
  const built = buildStore(pocketDir);
  if (built.state.graphRoot !== read.manifest.graphRoot) {
    return Object.assign({}, result, {
      ok: false,
      status: 'tampered',
      reason: 'cache root differs from a fresh derivation of the same sources',
      freshGraphRoot: built.state.graphRoot,
    });
  }
  return Object.assign({}, result, { deep: true });
}

/**
 * 读取快档句柄(校验绑定后)。绑定不符抛 STALE_RETRIEVAL_INDEX,段损坏抛
 * RETRIEVAL_INDEX_CORRUPT;调用方据此如实回退全量真值路径并标 fallback,
 * 不静默换答案。graph 仍要由 loadGraph 提供——快档只是定位与候选名单,
 * 节点正文与边仍从已加载图取(第一版口径,见 shared/graph-retrieval.js 头注释)。
 */
function loadRetrieval(pocketDir, current) {
  const rDir = retrievalDir(pocketDir);
  const mPath = retrievalManifestPath(pocketDir);
  if (!fs.existsSync(mPath)) {
    const err = new Error('STALE_RETRIEVAL_INDEX: no retrieval index under ' + rDir);
    err.code = 'STALE_RETRIEVAL_INDEX';
    throw err;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
  } catch (e) {
    const err = new Error('RETRIEVAL_INDEX_CORRUPT: manifest.json: ' + e.message);
    err.code = 'RETRIEVAL_INDEX_CORRUPT';
    err.detail = { segment: 'manifest.json' };
    throw err;
  }
  const segments = {};
  for (const name of retrieval.SEGMENT_NAMES) {
    const p = path.join(rDir, name);
    if (!fs.existsSync(p)) {
      const err = new Error('RETRIEVAL_INDEX_CORRUPT: segment ' + name + ' is missing');
      err.code = 'RETRIEVAL_INDEX_CORRUPT';
      err.detail = { segment: name };
      throw err;
    }
    segments[name] = fs.readFileSync(p);
  }
  retrieval.validateRetrieval({ manifest: manifest, segments: segments }, current);
  const filterGroups = retrieval.decodeFilters(segments['filters.bin']);
  // adjacency-range(3.9 M6): 复用 graph-store 的 adjacency.bin（与 store manifest
  // 同一 crc32/长度校验）。只有 header 计数与当前图完全一致（不存在被索引跳过的
  // dangling 边）才交给执行器做 CSR 区间读；否则宁可不启用快档边寻址，也不猜。
  let adjacencyBuffer = null;
  try {
    const storeManifest = JSON.parse(fs.readFileSync(manifestPath(pocketDir), 'utf8'));
    const adjacency = fs.readFileSync(path.join(storeDir(pocketDir), 'adjacency.bin'));
    const expected = storeManifest.segments && storeManifest.segments['adjacency.bin'];
    if (!expected || expected.length !== adjacency.length || store.crc32(adjacency) !== expected.crc32) {
      const err = new Error('RETRIEVAL_INDEX_CORRUPT: adjacency.bin does not match store manifest');
      err.code = 'RETRIEVAL_INDEX_CORRUPT';
      err.detail = { segment: 'adjacency.bin' };
      throw err;
    }
    if (adjacency.length >= 8) {
      const nodeCount = adjacency.readUInt32LE(0);
      const edgeCount = adjacency.readUInt32LE(4);
      if (nodeCount === current.nodeCount && edgeCount === current.edgeCount) adjacencyBuffer = adjacency;
    }
  } catch (e) {
    if (e && e.code === 'RETRIEVAL_INDEX_CORRUPT') throw e;
    const err = new Error('RETRIEVAL_INDEX_CORRUPT: adjacency.bin unreadable: ' + (e && e.message ? e.message : String(e)));
    err.code = 'RETRIEVAL_INDEX_CORRUPT';
    err.detail = { segment: 'adjacency.bin' };
    throw err;
  }
  return {
    locator: retrieval,
    locatorBuffer: segments['locator.bin'],
    adjacencyBuffer: adjacencyBuffer,
    canonicalGraph: true,
    filterOrdinals(where) {
      if (!where || where.length === 0) return null;
      let acc = null;
      let bytesRead = 0;
      for (const cond of where) {
        if (cond.op !== '=') return null;
        const value = cond.value === null || cond.value === undefined ? '' : String(cond.value);
        const ordinals = filterGroups.get(cond.field + '\u0000' + value);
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

module.exports = {
  BRIDGE_SCHEMA,
  readSources,
  createDerive,
  buildStore,
  statsOf,
  merkleOf,
  verifyDeepOf,
  storeDir,
  manifestPath,
  retrievalDir,
  retrievalManifestPath,
  storeManifestHashOf,
  writeStore,
  readStore,
  loadGraph,
  loadRetrieval,
  verifyStore,
};
