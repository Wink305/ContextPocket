'use strict';

/**
 * ContextPocket — 3.9 M2 · graph-retrieval/v1 快档（精确定位 + 过滤名单）
 *
 * 实现 `docs/contracts/graph-retrieval.v1.md` 冻结的方案 A:
 *   - `locator.bin`: 节点 id -> ordinal 的分页定位表(header 8B + page records 24B +
 *     id blocks 12B/entry),哈希只做定位,命中必须逐字比对完整 id;
 *   - `filters.bin`: 按 filter 键(type/status/evidenceStrength/validFrom/validTo/
 *     source)分组的 ordinal 名单。契约没有冻结它的字节布局(只给了语义),
 *     这里定下确定性布局,任何快档查询都先从这里取候选集,不再全图扫描;
 *   - 邻接不新增段:复用 `adjacency.bin` 的 CSR(偏移对寻址是 O(degree))。
 *
 * 这一层只做「定位与筛选」,不做图遍历:遍历仍由 `graph-query` 的真值执行器
 * 负责。快档与真值路径的业务载荷(nodes/edges/complete/omissions)必须逐字相同,
 * 只有审计字段(plan.mode / stats.retrievalBytes / plan.fallback)不同——
 * 否则就不是优化,而是一条悄悄换了答案的暗道。
 *
 * manifest 每个绑定字段不符即过期(STALE_RETRIEVAL_INDEX),任一段 CRC/长度
 * 不符即损坏(RETRIEVAL_INDEX_CORRUPT,指名到 segment)。两者都不静默降级:
 * 调用方收到结果里的 fallback 标记后自己决定要不要继续用真值路径重跑。
 *
 * 约束(与 3.8 store 同级):
 *   - 零运行时依赖,只用 Node 内置 `crypto`;
 *   - 输出无时间戳、无主机名、无绝对路径:同一快照逐字节可复验;
 *   - 定位段错误必须带 code,且错误码不与既有契约冲突。
 */

const crypto = require('crypto');
const store = require('./graph-store');
const { GRAPH_SCHEMA, CANONICALIZATION_VERSION } = require('./graph-primitives');

const RETRIEVAL_SCHEMA = 'graph-retrieval/v1';
const PAGE_CAPACITY = 64;
const PAGE_RECORD_BYTES = 24;
const ENTRY_BYTES = 12;
const SEGMENT_NAMES = ['locator.bin', 'filters.bin'];
// 过滤键的白名单。type/status/evidenceStrength 走名单, pocket(时间区间)另行处理:
// pocket 在单口袋里恒真, validFrom/validTo 用区间名单(ordinals 已按区间排序验证后写入,
// 查询时仍逐个核对字段值,不信任名单本身)。
const FILTER_KEYS = ['type', 'status', 'evidenceStrength', 'source'];

function retrievalError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function sha256Prefix8(id) {
  return crypto.createHash('sha256').update(String(id), 'utf8').digest().subarray(0, 8);
}

function toHash8(value) {
  if (Buffer.isBuffer(value)) return value.subarray(0, 8);
  // 测试注入用:hex 字符串或普通字符串都按 utf8 字节取前 8 字节补零,
  // 保证碰撞用例的两个 id 能被压成同一前缀(真实路径恒走 sha256)。
  const buf = Buffer.from(String(value === undefined || value === null ? '' : value), 'utf8');
  if (buf.length >= 8) return buf.subarray(0, 8);
  const out = Buffer.alloc(8);
  buf.copy(out, 0);
  return out;
}

function cmpBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

function cmpCodePoint(a, b) {
  const sa = String(a);
  const sb = String(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function uint32le(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0, 0);
  return buffer;
}

// ============================================================
// locator.bin
// ============================================================

/**
 * 编码定位表。`ids` 是 ordinal 顺序的节点 id 数组(graphOf 的排序序)。
 * 页按 (hash, id) 码点序切分,容量 PAGE_CAPACITY;页内先写全部 hash 再写全部 ordinal。
 * 全程确定性:同一 ids 任意时刻得到同一字节。
 */
function encodeLocator(ids, options) {
  const hashOf = options && options.hashFn ? (id) => toHash8(options.hashFn(id)) : sha256Prefix8;
  const entries = ids.map((id, ordinal) => ({
    id: String(id),
    ordinal: ordinal,
    hash: hashOf(String(id)),
  }));
  entries.sort((a, b) => {
    const c = cmpBytes(a.hash, b.hash);
    if (c !== 0) return c;
    return cmpCodePoint(a.id, b.id);
  });

  const pageCount = entries.length === 0 ? 0 : Math.ceil(entries.length / PAGE_CAPACITY);
  const parts = [uint32le(pageCount), uint32le(PAGE_CAPACITY)];
  const pageRecords = [];
  const idBlocks = [];
  for (let p = 0; p < pageCount; p++) {
    const slice = entries.slice(p * PAGE_CAPACITY, (p + 1) * PAGE_CAPACITY);
    // idBlockOffset 是 8B 的 uint64 小端(布局冻结为 [8],Node 的 writeBigUInt64LE)。
    const offset = Buffer.alloc(8);
    offset.writeBigUInt64LE(BigInt(8 + pageCount * PAGE_RECORD_BYTES + p * PAGE_CAPACITY * ENTRY_BYTES), 0);
    pageRecords.push(Buffer.concat([slice[0].hash, slice[slice.length - 1].hash, offset]));
    const block = Buffer.alloc(PAGE_CAPACITY * ENTRY_BYTES);
    for (let i = 0; i < PAGE_CAPACITY; i++) {
      if (i < slice.length) {
        slice[i].hash.copy(block, i * 8);
        block.writeUInt32LE(slice[i].ordinal >>> 0, PAGE_CAPACITY * 8 + i * 4);
      } else {
        // 最后一个页的尾格填 0xFF:读侧按数量校验封顶时,这些格子的 ordinal 是垃圾值,
        // 完整 id 比对必然失败,不会误命中。保持定长块,读取字节数与契约一致。
        block.writeUInt32LE(0xffffffff, PAGE_CAPACITY * 8 + i * 4);
      }
    }
    idBlocks.push(block);
  }
  return Buffer.concat([parts[0], parts[1]].concat(pageRecords, idBlocks));
}

function readLocatorHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'locator.bin is too short for a header', { segment: 'locator.bin' });
  }
  const pageCount = buffer.readUInt32LE(0);
  const capacity = buffer.readUInt32LE(4);
  if (capacity !== PAGE_CAPACITY) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT',
      'locator.bin capacity is ' + capacity + ', expected ' + PAGE_CAPACITY, { segment: 'locator.bin' });
  }
  const expected = 8 + pageCount * PAGE_RECORD_BYTES + pageCount * PAGE_CAPACITY * ENTRY_BYTES;
  if (buffer.length !== expected) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT',
      'locator.bin is ' + buffer.length + ' bytes, manifest/header say ' + expected, { segment: 'locator.bin' });
  }
  return { pageCount: pageCount, capacity: capacity };
}

function readPageRecord(buffer, pageIndex) {
  const base = 8 + pageIndex * PAGE_RECORD_BYTES;
  return {
    firstHash: buffer.subarray(base, base + 8),
    lastHash: buffer.subarray(base + 8, base + 16),
    idBlockOffset: Number(buffer.readBigUInt64LE(base + 16)),
  };
}

/**
 * 按页读 id 块:返回该页全部条目的 {hash, ordinal}。不做完整 id 比对(那需要
 * 完整 id 数组,见 lookupOrdinal 的注释)。
 */
function readLocatorPage(buffer, pageIndex) {
  const header = readLocatorHeader(buffer);
  if (pageIndex < 0 || pageIndex >= header.pageCount) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'pageIndex out of range: ' + pageIndex, { segment: 'locator.bin' });
  }
  const record = readPageRecord(buffer, pageIndex);
  const block = buffer.subarray(record.idBlockOffset, record.idBlockOffset + header.capacity * ENTRY_BYTES);
  const entries = [];
  for (let i = 0; i < header.capacity; i++) {
    entries.push({
      hash: block.subarray(i * 8, i * 8 + 8),
      ordinal: block.readUInt32LE(header.capacity * 8 + i * 4),
    });
  }
  return { pageIndex: pageIndex, entries: entries };
}

/**
 * 精确查找。`idsByOrdinal` 是当前已加载图的 id 数组(ordinal 序),用于完整 id
 * 逐字比对——定位段本身只存 hash 前缀,不存完整 id(契约 §2.1),所以「前缀相同
 * 不算命中」这条只能靠外部 id 数组兜底。落盘快档若要纯按页读,需要先把
 * nodes.bin 的 id 列读进来;第一版不做,避免在读路径上重造一份解码器。
 *
 * bytesRead 与冻结口径逐字一致:二分每跳 24B,命中页 12*capacity。
 * 二分策略与参考实现同构:找第一个 lastHash >= target 且 firstHash <= target 的页。
 *
 * 返回 { status: 'hit'|'missing'|'ambiguous', pageIndex, ordinal, bytesRead }。
 */
function lookupOrdinal(buffer, id, idsByOrdinal, options) {
  const header = readLocatorHeader(buffer);
  if (header.pageCount === 0) {
    return { status: 'missing', pageIndex: -1, ordinal: -1, bytesRead: 8 };
  }
  const hashOf = options && options.hashFn ? (v) => toHash8(options.hashFn(v)) : sha256Prefix8;
  const target = hashOf(String(id));
  let low = 0;
  let high = header.pageCount - 1;
  let steps = 0;
  let pageIndex = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    steps++;
    const record = readPageRecord(buffer, mid);
    if (cmpBytes(record.lastHash, target) < 0) low = mid + 1;
    else if (cmpBytes(record.firstHash, target) > 0) high = mid - 1;
    else { pageIndex = mid; break; }
  }
  if (pageIndex === -1) {
    return { status: 'missing', pageIndex: -1, ordinal: -1, bytesRead: steps * PAGE_RECORD_BYTES };
  }
  const page = readLocatorPage(buffer, pageIndex);
  const bytesRead = steps * PAGE_RECORD_BYTES + header.capacity * ENTRY_BYTES;
  const matches = [];
  const idAt = options && typeof options.idAt === 'function'
    ? options.idAt
    : (idsByOrdinal ? (ordinal) => idsByOrdinal[ordinal] : null);
  for (const entry of page.entries) {
    if (entry.ordinal === 0xffffffff) continue;
    const candidate = idAt ? idAt(entry.ordinal) : undefined;
    if (candidate === String(id)) matches.push(entry.ordinal);
  }
  if (matches.length === 0) return { status: 'missing', pageIndex: pageIndex, ordinal: -1, bytesRead: bytesRead };
  if (matches.length > 1) {
    return { status: 'ambiguous', pageIndex: pageIndex, ordinal: -1, bytesRead: bytesRead, candidates: matches.slice() };
  }
  return { status: 'hit', pageIndex: pageIndex, ordinal: matches[0], bytesRead: bytesRead };
}

/** 邻接读取字节数:CSR 偏移对 + 每条出边的目标/类型各 4B。与契约 §4 一致。 */
function adjacencyBytes(degree) {
  return 8 + 8 * degree;
}

// ============================================================
// filters.bin
// ============================================================
//
// 布局(确定性,字节级冻结在本实现):
//   header       uint32 groupCount
//   per group    uint32 keyLen + key utf8
//                uint32 valueCount
//                per value: uint32 valueLen + value utf8
//                            uint32 count
//                            ordinal uint32 × count   (升序)
// 分组键格式: "<filterKey>\u0000<value>"。null/undefined 值归一成空串组。
// 时间区间(as-of)不进名单:它依赖查询参数,名单没有意义;执行器侧仍逐个核对。

function encodeFilters(graph) {
  const groups = new Map();
  const nodes = (graph && graph.nodes) || [];
  for (let ordinal = 0; ordinal < nodes.length; ordinal++) {
    const node = nodes[ordinal];
    for (const key of FILTER_KEYS) {
      const raw = node[key];
      const value = raw === undefined || raw === null ? '' : String(raw);
      const gkey = key + '\u0000' + value;
      if (!groups.has(gkey)) groups.set(gkey, { key: key, value: value, ordinals: [] });
      groups.get(gkey).ordinals.push(ordinal);
    }
  }
  const keys = Array.from(groups.keys()).sort(cmpCodePoint);
  const parts = [uint32le(keys.length)];
  for (const gkey of keys) {
    const group = groups.get(gkey);
    const keyBytes = Buffer.from(group.key, 'utf8');
    const valueBytes = Buffer.from(group.value, 'utf8');
    parts.push(uint32le(keyBytes.length), keyBytes, uint32le(valueBytes.length), valueBytes, uint32le(group.ordinals.length));
    const ord = Buffer.alloc(group.ordinals.length * 4);
    group.ordinals.forEach((o, i) => ord.writeUInt32LE(o >>> 0, i * 4));
    parts.push(ord);
  }
  return Buffer.concat(parts);
}

function decodeFilters(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'filters.bin is too short for a header', { segment: 'filters.bin' });
  }
  let off = 0;
  const readU32 = () => {
    if (off + 4 > buffer.length) throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'filters.bin truncated', { segment: 'filters.bin' });
    const v = buffer.readUInt32LE(off);
    off += 4;
    return v;
  };
  const readStr = () => {
    const len = readU32();
    if (off + len > buffer.length) throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'filters.bin truncated string', { segment: 'filters.bin' });
    const s = buffer.subarray(off, off + len).toString('utf8');
    off += len;
    return s;
  };
  const groupCount = readU32();
  const groups = new Map();
  for (let g = 0; g < groupCount; g++) {
    const key = readStr();
    const value = readStr();
    const count = readU32();
    if (off + count * 4 > buffer.length) throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'filters.bin truncated ordinals', { segment: 'filters.bin' });
    const ordinals = [];
    for (let i = 0; i < count; i++) {
      ordinals.push(buffer.readUInt32LE(off));
      off += 4;
    }
    groups.set(key + '\u0000' + value, ordinals);
  }
  if (off !== buffer.length) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'filters.bin has trailing bytes', { segment: 'filters.bin' });
  }
  return groups;
}

// ============================================================
// manifest 与校验
// ============================================================

function buildManifest(bindings, graph, segments) {
  const manifest = {
    retrievalSchema: RETRIEVAL_SCHEMA,
    baseGraphRoot: bindings.baseGraphRoot,
    baseStoreManifestHash: bindings.baseStoreManifestHash,
    sourceSnapshotHash: bindings.sourceSnapshotHash,
    graphSchema: GRAPH_SCHEMA,
    canonicalization: CANONICALIZATION_VERSION,
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    pageCount: Math.ceil(graph.nodes.length / PAGE_CAPACITY),
    segmentCrc: {},
  };
  for (const name of SEGMENT_NAMES) {
    manifest.segmentCrc[name] = store.crc32(segments[name]);
  }
  return manifest;
}

/**
 * 校验一份已读到的 retrieval(内存对象:{manifest, segments})与预期绑定是否一致。
 * 任一绑定不符 -> STALE_RETRIEVAL_INDEX;任一段长度/CRC 不符 -> RETRIEVAL_INDEX_CORRUPT。
 * 返回 { ok: true } 或抛带 code 的错(调用方据此如实回退,不静默)。
 */
function validateRetrieval(retrieval, expected) {
  if (!retrieval || typeof retrieval !== 'object' || !retrieval.manifest || !retrieval.segments) {
    throw retrievalError('STALE_RETRIEVAL_INDEX', 'retrieval index is missing its manifest or segments');
  }
  const manifest = retrieval.manifest;
  if (manifest.retrievalSchema !== RETRIEVAL_SCHEMA) {
    throw retrievalError('STALE_RETRIEVAL_INDEX',
      'retrieval schema is ' + JSON.stringify(manifest.retrievalSchema) + ', expected ' + RETRIEVAL_SCHEMA);
  }
  const bind = (field, actual, wanted) => {
    if (actual !== wanted) {
      throw retrievalError('STALE_RETRIEVAL_INDEX',
        field + ' mismatch (index has ' + JSON.stringify(actual) + ', current is ' + JSON.stringify(wanted) + ')',
        { field: field });
    }
  };
  bind('baseGraphRoot', manifest.baseGraphRoot, expected.baseGraphRoot);
  bind('baseStoreManifestHash', manifest.baseStoreManifestHash, expected.baseStoreManifestHash);
  bind('sourceSnapshotHash', manifest.sourceSnapshotHash, expected.sourceSnapshotHash);
  bind('graphSchema', manifest.graphSchema, GRAPH_SCHEMA);
  bind('canonicalization', manifest.canonicalization, CANONICALIZATION_VERSION);
  if (manifest.nodeCount !== expected.nodeCount || manifest.edgeCount !== expected.edgeCount) {
    throw retrievalError('STALE_RETRIEVAL_INDEX',
      'node/edge counts mismatch (index ' + manifest.nodeCount + '/' + manifest.edgeCount +
      ', current ' + expected.nodeCount + '/' + expected.edgeCount + ')');
  }
  for (const name of SEGMENT_NAMES) {
    const buffer = retrieval.segments[name];
    if (!Buffer.isBuffer(buffer)) {
      throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'segment ' + name + ' is missing', { segment: name });
    }
    const expectedCrc = manifest.segmentCrc && manifest.segmentCrc[name];
    if (typeof expectedCrc !== 'number' || store.crc32(buffer) !== expectedCrc) {
      throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'segment ' + name + ' fails crc32', { segment: name });
    }
  }
  return { ok: true };
}

// ============================================================
// CSR 区间读(供差分测试与未来执行器邻接提供者使用)
// ============================================================

/**
 * 从 adjacency.bin 的 Buffer 按 ordinal 读一段出边/入边区间。
 * 寻址公式与 graph-store 编码一致:
 *   header(8B) | outOffsets (n+1)×4B | outTargets m×4B | outTypes m×4B |
 *   inOffsets (n+1)×4B | inSources m×4B | outSummaries m×32B
 *
 * 注意：只有出边带类型（outTypes）。入边 CSR 只存 source ordinal（inSources），
 * 没有 inTypes；调用方若需要入边类型，必须回到已加载的规范边表按 (source,to)
 * 解析，不能从 outSummaries 区域误读。
 *
 * 返回的 `targets`：out 方向是目标 ordinal，in 方向是来源 ordinal。
 * `types`：out 方向是类型在 strings.bin 的驻留下标；in 方向为 null。
 * bytesRead：out = 8 + 8×degree（偏移对 + 目标/类型）；in = 8 + 4×degree（偏移对 + 来源）。
 */
function readAdjacencyRange(adjacencyBuffer, ordinal, direction) {
  if (!Buffer.isBuffer(adjacencyBuffer) || adjacencyBuffer.length < 8) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'adjacency.bin is too short for a header', { segment: 'adjacency.bin' });
  }
  const dir = direction === 'in' ? 'in' : 'out';
  const nodeCount = adjacencyBuffer.readUInt32LE(0);
  const edgeCount = adjacencyBuffer.readUInt32LE(4);
  const offsetsBytes = (nodeCount + 1) * 4;
  const expectedLength = 8 + offsetsBytes * 2 + edgeCount * 44;
  if (adjacencyBuffer.length !== expectedLength) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT',
      'adjacency.bin is ' + adjacencyBuffer.length + ' bytes, header says ' + expectedLength,
      { segment: 'adjacency.bin' });
  }
  if (ordinal < 0 || ordinal >= nodeCount) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT', 'ordinal out of range: ' + ordinal, { segment: 'adjacency.bin' });
  }
  // 布局(header 之后): outOffsets | outTargets | outTypes | inOffsets | inSources | outSummaries
  const offsetsBase = dir === 'out'
    ? 8
    : 8 + offsetsBytes + edgeCount * 4 * 2;
  const start = adjacencyBuffer.readUInt32LE(offsetsBase + ordinal * 4);
  const end = adjacencyBuffer.readUInt32LE(offsetsBase + (ordinal + 1) * 4);
  if (start > end || end > edgeCount) {
    throw retrievalError('RETRIEVAL_INDEX_CORRUPT',
      'adjacency offset out of range for ' + dir + ' ordinal ' + ordinal + ': [' + start + ',' + end + ')',
      { segment: 'adjacency.bin' });
  }
  const targetsBase = dir === 'out'
    ? 8 + offsetsBytes
    : 8 + offsetsBytes * 2 + edgeCount * 4 * 2;
  const targets = [];
  for (let i = start; i < end; i++) {
    targets.push(adjacencyBuffer.readUInt32LE(targetsBase + i * 4));
  }
  let types = null;
  if (dir === 'out') {
    const typesBase = targetsBase + edgeCount * 4;
    types = [];
    for (let i = start; i < end; i++) {
      types.push(adjacencyBuffer.readUInt32LE(typesBase + i * 4));
    }
  }
  return {
    targets: targets,
    types: types,
    bytesRead: dir === 'out' ? 8 + 8 * (end - start) : 8 + 4 * (end - start),
  };
}

/** 一次建齐 retrieval 的两段与 manifest。纯函数,不碰文件系统。 */
function buildRetrieval(graph, bindings) {
  const segments = {
    'locator.bin': encodeLocator(graph.nodes.map((n) => n.id)),
    'filters.bin': encodeFilters(graph),
  };
  const manifest = buildManifest(bindings, graph, segments);
  return { manifest: manifest, segments: segments };
}

module.exports = {
  RETRIEVAL_SCHEMA,
  PAGE_CAPACITY,
  PAGE_RECORD_BYTES,
  ENTRY_BYTES,
  SEGMENT_NAMES,
  FILTER_KEYS,
  encodeLocator,
  readLocatorHeader,
  readLocatorPage,
  lookupOrdinal,
  adjacencyBytes,
  encodeFilters,
  decodeFilters,
  buildManifest,
  validateRetrieval,
  readAdjacencyRange,
  buildRetrieval,
};
