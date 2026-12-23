'use strict';

/**
 * ContextPocket — 图原语（3.8 P0 探针）
 *
 * 规范件：docs/CANONICALIZATION.md。黄金向量：tests/fixtures/canonicalization/golden-vectors.json。
 *
 * 这是 3.8 增量图存储的地基。只有一件事：**同一份逻辑内容 → 唯一的一串字节**。
 * 节点 CAS 键、叶哈希、Merkle 根、证明验证全都从这串字节导出；两台机器对同一份
 * 内容算出不同字节，后面的一切都不可比（不变量 2：增量必须与全量逐字节一致）。
 *
 * 约束：
 *   - 纯函数：不读盘、不写盘、不用时钟、不依赖 locale / 环境变量；
 *   - 零新增运行时依赖：唯一的 require 是 Node 内置 `crypto`（不变量 3）；
 *   - 不 import 项目内其他模块 —— 3.8 的探针要能在内核被替换时独立验证。
 *
 * 本文件**尚未接入主线**：`node-graph.js` / `graph-query.js` / `workspace-graph.js`
 * 仍然各用自己的遍历与排序。等 ROADMAP §18 第 3 条的六步探针全部通过、并且
 * workspace-graph 的双跑差异报告确认之后，再做接入与旧实现删除。
 */

const crypto = require('crypto');

// ============================================================
// 常量
// ============================================================

/** 当前主线规范化版本。值编码规则与 v2 相同，v3 只扩了 v5 的枚举表。 */
const CANONICALIZATION_VERSION = 'canonicalization/v3';

/** 当前主线图 schema。 */
const GRAPH_SCHEMA = 'node-graph/v5';

// 值编码的类型标签（1 字节）。
const TAG_NULL = 0x00;
const TAG_FALSE = 0x01;
const TAG_TRUE = 0x02;
const TAG_INT = 0x03;
const TAG_STRING = 0x04;
const TAG_ARRAY = 0x05;
const TAG_OBJECT = 0x06;

/** 结构分隔符（ASCII Unit Separator）。 */
const SEP = 0x1f;

// 域分离前缀：叶子 / 内部节点 / 边三类输入永不撞在同一压缩函数调用形状上。
const PREFIX_LEAF = 0x00;
const PREFIX_NODE = 0x01;
const PREFIX_EDGE = 0x02;

const MS_PER_DAY = 86400000;

/** 节点统一字段（与 shared/node-graph.js 的 NODE_FIELDS 一致）。 */
const NODE_FIELDS = [
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo',
  'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label',
];

/** 边统一字段（与 shared/node-graph.js 的 EDGE_FIELDS 一致）。 */
const EDGE_FIELDS = [
  'from', 'to', 'type', 'source', 'evidenceStrength', 'scope',
  'recordedAt', 'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance',
];

/** 节点类型全集（v4，冻结）。 */
const V4_NODE_TYPES = [
  'Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision',
  'Commit', 'Test', 'Workflow', 'Symbol',
  'Hypothesis', 'Impact', 'Rule',
];

/** 边类型全集（v4，冻结）。 */
const V4_EDGE_TYPES = [
  'affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates',
  'supersedes', 'corrects', 'implements', 'assumed-in', 'declared',
  'hypothetical', 'predicts',
];

/** 节点 status 全集（v4，冻结）。 */
const V4_NODE_STATUSES = [
  'active', 'ended', 'corrected', 'superseded', 'uncertain', 'draft', 'stale',
  'declared', 'unverified', 'unresolved', 'blocked', 'hypothetical',
  // 3.10：Overlay 的 retractClaim 算子产出的「已撤回」状态（只在 L2 反事实图上出现，不回写真实口袋）
  'retracted',
];

/** 证据强度全集（v4，冻结）。 */
const V4_EVIDENCE_STRENGTHS = ['strong', 'weak', 'inferred', 'verified'];

function uniqStrings(list) {
  const out = [];
  for (const item of list) if (out.indexOf(item) === -1) out.push(item);
  return out;
}

const V4_ENUMS = Object.freeze({
  nodeTypes: Object.freeze(V4_NODE_TYPES.slice()),
  edgeTypes: Object.freeze(V4_EDGE_TYPES.slice()),
  nodeStatuses: Object.freeze(V4_NODE_STATUSES.slice()),
  strengths: Object.freeze(V4_EVIDENCE_STRENGTHS.slice()),
});

/** v5 在 v4 基础上只追加 Conflict / conflicts-with / open,resolved,dismissed / unknown。 */
const V5_ENUMS = Object.freeze({
  nodeTypes: Object.freeze(uniqStrings(V4_NODE_TYPES.concat(['Conflict']))),
  edgeTypes: Object.freeze(uniqStrings(V4_EDGE_TYPES.concat(['conflicts-with']))),
  nodeStatuses: Object.freeze(uniqStrings(V4_NODE_STATUSES.concat(['open', 'resolved', 'dismissed']))),
  strengths: Object.freeze(uniqStrings(V4_EVIDENCE_STRENGTHS.concat(['unknown']))),
});

/** 冻结 profile：旧回执按 (graphSchema, canonicalization) 查表验证，不重算、不迁移。 */
const V4_PROFILE = Object.freeze({
  graphSchema: 'node-graph/v4',
  canonicalization: 'canonicalization/v2',
  enums: V4_ENUMS,
});
const V5_PROFILE = Object.freeze({
  graphSchema: 'node-graph/v5',
  canonicalization: 'canonicalization/v3',
  enums: V5_ENUMS,
});
const FROZEN_PROFILES = Object.freeze([V4_PROFILE, V5_PROFILE]);

function profileKey(graphSchema, canonicalization) {
  return graphSchema + '|' + canonicalization;
}

function profileFor(graphSchema, canonicalization) {
  for (const profile of FROZEN_PROFILES) {
    if (profile.graphSchema === graphSchema && profile.canonicalization === canonicalization) return profile;
  }
  return null;
}

function profileForGraphSchema(graphSchema) {
  for (const profile of FROZEN_PROFILES) {
    if (profile.graphSchema === graphSchema) return profile;
  }
  return null;
}

function resolveProfile(profile) {
  if (!profile) return V5_PROFILE;
  if (typeof profile === 'string') {
    const found = profileForGraphSchema(profile);
    if (found) return found;
    canonError('E_CANON_PROFILE', 'unknown graph profile: ' + profile);
  }
  if (profile.graphSchema && profile.canonicalization) {
    const found = profileFor(profile.graphSchema, profile.canonicalization);
    if (found) return found;
    canonError('E_CANON_PROFILE', 'unknown graph profile: ' + profile.graphSchema + ' / ' + profile.canonicalization);
  }
  if (profile.enums) return profile;
  canonError('E_CANON_PROFILE', 'invalid graph profile');
  return null;
}

/** 当前主线（v5/v3）节点类型全集。 */
const NODE_TYPES = V5_ENUMS.nodeTypes.slice();

/** 当前主线（v5/v3）边类型全集。 */
const EDGE_TYPES = V5_ENUMS.edgeTypes.slice();

/** 当前主线（v5/v3）节点 status 全集。 */
const NODE_STATUSES = V5_ENUMS.nodeStatuses.slice();

/** 当前主线（v5/v3）证据强度全集。 */
const EVIDENCE_STRENGTHS = V5_ENUMS.strengths.slice();

/**
 * 字段规格表。
 *
 * kind:
 *   key            —— key 字段：必须是字符串、不允许空串，只做 NFC，不做大小写折叠
 *   enum           —— key 字段 + 取值必须落在 values 里
 *   string         —— 字符串，缺省 ''
 *   nullableString —— 字符串或 null，缺省 null
 *   time           —— null / 整数（schema 声明的单位）/ 日期形字符串（转 epoch day）
 *   value          —— 任意可规范化值，缺省 null
 *
 * required: true 表示没有缺省，缺失即 E_CANON_REQUIRED。
 */
function specsFor(profile) {
  const resolved = resolveProfile(profile);
  const nodeSpec = Object.assign({}, BASE_NODE_FIELD_SPEC, {
    type: Object.assign({}, BASE_NODE_FIELD_SPEC.type, { values: resolved.enums.nodeTypes }),
    status: Object.assign({}, BASE_NODE_FIELD_SPEC.status, { values: resolved.enums.nodeStatuses }),
    evidenceStrength: Object.assign({}, BASE_NODE_FIELD_SPEC.evidenceStrength, { values: resolved.enums.strengths }),
  });
  const edgeSpec = Object.assign({}, BASE_EDGE_FIELD_SPEC, {
    type: Object.assign({}, BASE_EDGE_FIELD_SPEC.type, { values: resolved.enums.edgeTypes }),
    evidenceStrength: Object.assign({}, BASE_EDGE_FIELD_SPEC.evidenceStrength, { values: resolved.enums.strengths }),
  });
  return { profile: resolved, nodeSpec, edgeSpec };
}

const BASE_NODE_FIELD_SPEC = {
  id: { kind: 'key', required: true },
  type: { kind: 'enum', values: V5_ENUMS.nodeTypes, required: true },
  contentHash: { kind: 'string', default: '' },
  source: { kind: 'nullableString', default: null },
  recordedAt: { kind: 'time', default: null },
  occurredAt: { kind: 'time', default: null },
  validFrom: { kind: 'time', default: null },
  validTo: { kind: 'time', default: null },
  scope: { kind: 'key', default: 'pocket', forbidden: ['intra', 'cross'] },
  status: { kind: 'enum', values: V5_ENUMS.nodeStatuses, default: 'active' },
  evidenceStrength: { kind: 'enum', values: V5_ENUMS.strengths, default: 'strong' },
  provenance: { kind: 'value', default: null },
  legacyId: { kind: 'nullableString', default: null },
  label: { kind: 'string', default: '' },
};

const BASE_EDGE_FIELD_SPEC = {
  from: { kind: 'key', required: true },
  to: { kind: 'key', required: true },
  type: { kind: 'enum', values: V5_ENUMS.edgeTypes, required: true },
  source: { kind: 'nullableString', default: null },
  evidenceStrength: { kind: 'enum', values: V5_ENUMS.strengths, default: 'strong' },
  scope: { kind: 'key', default: 'pocket', forbidden: ['intra', 'cross'] },
  recordedAt: { kind: 'time', default: null },
  occurredAt: { kind: 'time', default: null },
  span: { kind: 'enum', values: ['intra', 'cross'], default: 'intra' },
  basis: { kind: 'nullableString', default: null },
  validFrom: { kind: 'time', default: null },
  validTo: { kind: 'time', default: null },
  provenance: { kind: 'value', default: null },
};

/** 当前主线（v5/v3）字段规格；v4 的规格由 specsFor(V4_PROFILE) 生成。 */
const NODE_FIELD_SPEC = specsFor(V5_PROFILE).nodeSpec;
const EDGE_FIELD_SPEC = specsFor(V5_PROFILE).edgeSpec;

const TIME_FIELDS = ['recordedAt', 'occurredAt', 'validFrom', 'validTo'];

// ============================================================
// 错误
// ============================================================

class CanonError extends Error {
  constructor(code, message) {
    super(code + ': ' + message);
    this.name = 'CanonError';
    this.code = code;
  }
}

function canonError(code, message) {
  throw new CanonError(code, message);
}

// ============================================================
// 通用值编码
// ============================================================

/**
 * 初始缓冲区大小。
 *
 * 一个 14 字段的节点规范化后约 100–160 字节；边约 60–90 字节。从 192 起步，
 * 大多数记录一次都不用扩容。扩容按 2 倍增长并整块 `copy`，总拷贝量是 O(n)，
 * 远低于「每个 token 一个新 Buffer 再层层 concat」的分配成本。
 */
const INITIAL_BUFFER = 192;

/**
 * 把缓冲区扩到至少还能写 `extra` 字节。
 *
 * 单遍写法的代价就在这里：写之前不知道总长度，所以要么先量一遍（两遍遍历），
 * 要么按需扩容。这里选后者 —— 两遍遍历会把 `value[key]` 读两次，遇到 getter
 * 会算出与实际写入不一致的长度，那是静默错字节，比慢一点糟得多。
 */
function ensureCapacity(ctx, extra) {
  if (ctx.offset + extra <= ctx.buffer.length) return;
  let size = ctx.buffer.length > 0 ? ctx.buffer.length : INITIAL_BUFFER;
  while (size < ctx.offset + extra) size *= 2;
  const next = Buffer.allocUnsafe(size);
  ctx.buffer.copy(next, 0, 0, ctx.offset);
  ctx.buffer = next;
}

function putByte(ctx, byte) {
  ensureCapacity(ctx, 1);
  ctx.buffer[ctx.offset++] = byte;
}

function putUint32le(ctx, value) {
  ensureCapacity(ctx, 4);
  ctx.buffer.writeUInt32LE(value >>> 0, ctx.offset);
  ctx.offset += 4;
}

/**
 * 把一个值规范化成唯一的一串字节。
 *
 * 规则见 docs/CANONICALIZATION.md §2。纯函数：不读盘、不用时钟、不看 locale。
 *
 * 实现是**单遍单缓冲**：一个 `allocUnsafe` 的 Buffer，按需 2 倍扩容，字符串走
 * `buf.write` 直接落进目标缓冲。旧的实现给每个 token 新建 Buffer 再层层
 * `Buffer.concat` —— 一个 14 字段节点约 112 次分配，是叶子哈希的主要成本
 * （`docs/PROFILE-3.8.md` §5）。字节格式一字未改：`tests/fixtures/canonicalization`
 * 的 19 组黄金向量与 1k 夹具的 2448 条记录逐字节相同。
 *
 * 返回值可能是底层缓冲的一个视图（`subarray`），长度精确等于写入字节数；
 * 调用方不得假定 `buffer.buffer` 只被它独占。
 *
 * @param {*} value null / boolean / 整数 / 字符串 / 数组 / 普通对象
 * @returns {Buffer}
 */
function canonicalBytes(value) {
  const ctx = { buffer: Buffer.allocUnsafe(INITIAL_BUFFER), offset: 0 };
  writeValue(value, [], ctx);
  return ctx.offset === ctx.buffer.length ? ctx.buffer : ctx.buffer.subarray(0, ctx.offset);
}

function writeValue(value, stack, ctx) {
  if (value === null) {
    putByte(ctx, TAG_NULL);
    return;
  }

  const type = typeof value;

  if (type === 'boolean') {
    putByte(ctx, value ? TAG_TRUE : TAG_FALSE);
    return;
  }
  if (type === 'number') {
    writeNumber(value, ctx);
    return;
  }
  if (type === 'string') {
    writeString(value, ctx);
    return;
  }
  if (type === 'undefined') {
    canonError('E_CANON_UNDEFINED',
      'undefined is not canonicalizable — write the field explicitly as null');
  }
  if (type === 'bigint' || type === 'symbol' || type === 'function') {
    canonError('E_CANON_UNSUPPORTED', 'cannot canonicalize a ' + type);
  }

  if (Array.isArray(value)) {
    writeArray(value, stack, ctx);
    return;
  }

  if (type === 'object') {
    // Date / Map / Set / RegExp 之类没有可枚举自有键的对象会被悄悄编码成 {},
    // 那是「看起来一样其实不一样」的最好藏身处 —— 直接拒绝。
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      canonError('E_CANON_UNSUPPORTED',
        'only plain objects and arrays are canonicalizable, got ' + (value.constructor && value.constructor.name));
    }
    writeObject(value, stack, ctx);
    return;
  }

  canonError('E_CANON_UNSUPPORTED', 'cannot canonicalize a ' + type);
}

function writeNumber(value, ctx) {
  if (!Number.isFinite(value)) {
    canonError('E_CANON_NUMBER', 'NaN and Infinity are not canonicalizable');
  }
  if (!Number.isInteger(value)) {
    canonError('E_CANON_FLOAT',
      'floats are not canonicalizable — declare an integer unit in the schema instead');
  }
  // BigInt(n).toString(10) 永不产生科学计数法；BigInt(-0) 是 0n。
  const text = BigInt(value).toString(10);
  putByte(ctx, TAG_INT);
  putByte(ctx, SEP);
  ensureCapacity(ctx, text.length);
  ctx.buffer.write(text, ctx.offset, text.length, 'ascii');
  ctx.offset += text.length;
}

function writeString(value, ctx) {
  const normalized = value.normalize('NFC');
  const length = Buffer.byteLength(normalized, 'utf8');
  if (length > 0xffffffff) {
    canonError('E_CANON_TOO_LONG', 'string of ' + length + ' bytes exceeds the 32-bit length prefix');
  }
  putByte(ctx, TAG_STRING);
  putByte(ctx, SEP);
  putUint32le(ctx, length);
  putByte(ctx, SEP);
  if (length > 0) {
    ensureCapacity(ctx, length);
    ctx.buffer.write(normalized, ctx.offset, length, 'utf8');
    ctx.offset += length;
  }
}

function writeArray(value, stack, ctx) {
  if (stack.indexOf(value) !== -1) canonError('E_CANON_CYCLE', 'array contains a cycle');
  stack.push(value);
  putByte(ctx, TAG_ARRAY);
  putByte(ctx, SEP);
  putUint32le(ctx, value.length);
  putByte(ctx, SEP);
  for (const item of value) writeValue(item, stack, ctx);
  stack.pop();
}

function writeObject(value, stack, ctx) {
  if (stack.indexOf(value) !== -1) canonError('E_CANON_CYCLE', 'object contains a cycle');
  stack.push(value);
  // 默认 sort 比较的就是 UTF-16 码元序 —— 语言无关，localeCompare 不是。
  const keys = Object.keys(value).sort();
  putByte(ctx, TAG_OBJECT);
  putByte(ctx, SEP);
  putUint32le(ctx, keys.length);
  putByte(ctx, SEP);
  for (const key of keys) {
    writeString(key, ctx);
    writeValue(value[key], stack, ctx);
  }
  stack.pop();
}

// ============================================================
// 时间字段
// ============================================================

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * 把日期形字符串转成 epoch day（`floor(UTC 毫秒 / 86400000)`）。
 *
 * `YYYY-MM-DD` 按 UTC 零点处理；带时区的 ISO-8601 按该时刻所在的 UTC 日处理 ——
 * 所以 `2026-11-02T00:00:00+08:00` 与 `2026-11-01T16:00:00Z` 得到同一个值。
 *
 * @param {string} value
 * @returns {number} epoch day
 */
function toEpochDay(value) {
  const text = String(value).trim();
  let ms;
  if (DATE_ONLY_RE.test(text)) {
    ms = Date.parse(text + 'T00:00:00Z');
  } else if (DATE_TIME_RE.test(text)) {
    ms = Date.parse(text.replace(' ', 'T'));
  } else {
    canonError('E_CANON_TIME',
      'expected YYYY-MM-DD or an ISO-8601 timestamp with a zone, got ' + JSON.stringify(value));
  }
  if (!Number.isFinite(ms)) {
    canonError('E_CANON_TIME', 'cannot parse ' + JSON.stringify(value));
  }
  return Math.floor(ms / MS_PER_DAY);
}

function normalizeTimeField(field, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      canonError('E_CANON_TIME', field + ' must be an integer (schema-declared unit), got ' + value);
    }
    // 整数原样保留：单位由 schema 声明（node-graph/v4 里 `recordedAt` 仍是轮次序号，
    // `occurredAt` 才是 epoch day），规范化不能替它重新解释 —— 那会悄悄改掉投影语义。
    return value;
  }
  if (typeof value === 'string') return toEpochDay(value);
  canonError('E_CANON_TIME', field + ' must be null, an integer, or a date-shaped string');
}

function normalizeKeyField(field, value) {
  if (typeof value !== 'string') {
    canonError('E_CANON_KEY_FIELD', field + ' must be a string');
  }
  const normalized = value.normalize('NFC');
  if (normalized === '') {
    canonError('E_CANON_KEY_FIELD', field + ' must not be empty');
  }
  return normalized;
}

function normalizeField(field, spec, value) {
  if (value === undefined) {
    if (spec.required) canonError('E_CANON_REQUIRED', field + ' is required');
    return spec.default;
  }
  switch (spec.kind) {
    case 'key': {
      const normalized = normalizeKeyField(field, value);
      if (spec.forbidden && spec.forbidden.indexOf(normalized) !== -1) {
        canonError('E_CANON_ENUM',
          field + ' must not be one of ' + spec.forbidden.join(' | ') + ', got ' + JSON.stringify(value));
      }
      return normalized;
    }
    case 'enum': {
      const normalized = normalizeKeyField(field, value);
      if (spec.values.indexOf(normalized) === -1) {
        canonError('E_CANON_ENUM',
          field + ' must be one of ' + spec.values.join(' | ') + ', got ' + JSON.stringify(value));
      }
      return normalized;
    }
    case 'string':
      if (typeof value !== 'string') {
        canonError('E_CANON_UNSUPPORTED', field + ' must be a string');
      }
      return value;
    case 'nullableString':
      if (value === null) return null;
      if (typeof value !== 'string') {
        canonError('E_CANON_UNSUPPORTED', field + ' must be a string or null');
      }
      return value;
    case 'time':
      return normalizeTimeField(field, value);
    case 'value':
      return value;
    default:
      canonError('E_CANON_UNSUPPORTED', 'unknown field kind ' + spec.kind);
  }
}

function projectRecord(record, fields, spec, kindLabel) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    canonError('E_CANON_UNSUPPORTED', kindLabel + ' must be a plain object');
  }
  for (const key of Object.keys(record)) {
    if (fields.indexOf(key) === -1) {
      // 丢掉未知字段会让两份不同的记录算出同一个身份 —— 宁可报错。
      canonError('E_CANON_UNKNOWN_FIELD',
        kindLabel + ' has field ' + JSON.stringify(key) + ', which is not in ' + fields.join('/'));
    }
  }
  const projected = {};
  for (const field of fields) {
    projected[field] = normalizeField(field, spec[field], record[field]);
  }
  return projected;
}

/**
 * 把节点投影成固定形状：缺省值显式写出（`null` 也写），key 字段校验，时间字段归一。
 *
 * 存储层保存的是**投影后的记录**，不是调用方传进来的原始对象 —— 否则同一份内容
 * 经过「全量」与「读缓存」两条路径会得到字段数不同的对象，「逐字节一致」就只能
 * 在字节层面成立、在对象层面不成立。
 *
 * @param {object} node
 * @returns {object} 字段数与顺序固定的新对象（不改入参）
 */
function projectNode(node, profile) {
  return projectRecord(node, NODE_FIELDS, specsFor(profile).nodeSpec, 'node');
}

/**
 * 把边投影成固定形状。
 *
 * @param {object} edge
 * @param {object|string} [profile]
 * @returns {object}
 */
function projectEdge(edge, profile) {
  return projectRecord(edge, EDGE_FIELDS, specsFor(profile).edgeSpec, 'edge');
}

/**
 * 规范化节点记录。
 *
 * 缺省值显式写出（`null` 也写），不省略键；未知字段直接报错而不是丢弃。
 *
 * @param {object} node
 * @param {object|string} [profile] 缺省当前主线 v5/v3；传 V4_PROFILE 走冻结 v4/v2。
 * @returns {Buffer}
 */
function canonicalNodeBytes(node, profile) {
  return canonicalBytes(projectNode(node, profile));
}

function canonicalNodeBytesWithProfile(node, profile) {
  return canonicalNodeBytes(node, profile);
}

/**
 * 规范化边记录。
 *
 * @param {object} edge
 * @param {object|string} [profile]
 * @returns {Buffer}
 */
function canonicalEdgeBytes(edge, profile) {
  return canonicalBytes(projectEdge(edge, profile));
}

function canonicalEdgeBytesWithProfile(edge, profile) {
  return canonicalEdgeBytes(edge, profile);
}

// ============================================================
// 哈希
// ============================================================

function sha256Buffer(input) {
  return crypto.createHash('sha256').update(input).digest();
}

/** `sha256:<64 hex>` 形式的对外哈希串。 */
function toDigest(buffer) {
  return 'sha256:' + Buffer.from(buffer).toString('hex');
}

function fromDigest(digest) {
  if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    canonError('E_CANON_UNSUPPORTED', 'expected a sha256:<64 hex> digest, got ' + JSON.stringify(digest));
  }
  return Buffer.from(digest.slice(7), 'hex');
}

/** 节点 CAS 键：`sha256(0x00 ‖ canonicalNodeBytes(node))`。 */
function nodeCasKey(node, profile) {
  return toDigest(sha256Buffer(Buffer.concat([
    Buffer.from([PREFIX_LEAF]),
    canonicalNodeBytes(node, profile),
  ])));
}

/** 边摘要：`sha256(0x02 ‖ canonicalEdgeBytes(edge))`。 */
function edgeDigest(edge, profile) {
  return toDigest(sha256Buffer(Buffer.concat([
    Buffer.from([PREFIX_EDGE]),
    canonicalEdgeBytes(edge, profile),
  ])));
}

// ============================================================
// 排序
// ============================================================

/**
 * 按 Unicode 码点比较（等价于 UTF-8 字节序）。
 *
 * 裸 `<` 比的是 UTF-16 码元，遇到代理对（U+10000 以上）与 U+E000–U+FFFF 会排反；
 * `localeCompare` 的结果随 ICU 与语言环境变化。逐码点比较对两者都免疫。
 */
function compareByCodePoint(a, b) {
  const left = String(a === undefined || a === null ? '' : a);
  const right = String(b === undefined || b === null ? '' : b);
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
  if (i >= left.length && j >= right.length) return 0;
  return i >= left.length ? -1 : 1;
}

/** 节点 id 的比较键：UTF-8 字节序。 */
function compareNodeId(a, b) {
  return compareByCodePoint(a, b);
}

/**
 * 按 `id` 升序的稳定排序，返回新数组（不改入参）。
 *
 * @param {object[]} items
 * @returns {object[]}
 */
function stableSortById(items) {
  return (items || []).slice().sort((a, b) => compareNodeId(a.id, b.id));
}

// ============================================================
// 叶哈希与 Merkle
// ============================================================

/**
 * 节点叶哈希：`sha256(0x00 ‖ canonicalNodeBytes(node) ‖ 出边摘要列表)`。
 *
 * 出边摘要列表按 `(to, type, digest)` 升序排好再编码 —— 同一份出边集合无论
 * 以什么顺序传进来，叶哈希都必须相同。
 *
 * @param {object} node
 * @param {object[]} [outEdges] 该节点的出边（`edge.from === node.id`）
 * @returns {string} `sha256:<64 hex>`
 */
function nodeLeafHash(node, outEdges, profile) {
  const entries = (outEdges || []).map((edge) => ({
    to: edge.to,
    type: edge.type,
    digest: edgeDigest(edge, profile),
  }));
  entries.sort((a, b) => compareByCodePoint(a.to, b.to)
    || compareByCodePoint(a.type, b.type)
    || compareByCodePoint(a.digest, b.digest));

  return toDigest(sha256Buffer(Buffer.concat([
    Buffer.from([PREFIX_LEAF]),
    canonicalNodeBytes(node, profile),
    canonicalBytes(entries.map((entry) => entry.digest)),
  ])));
}

/**
 * Merkle 根。叶子按 nodeId 的 UTF-8 字节序排好；奇数个叶子时最后一个与自己配对。
 *
 * 空树的根定义为 `sha256(0x00)` —— 空图也是一个合法状态，它需要一根可比对的根。
 *
 * @param {string[]} leafDigests `sha256:<64 hex>` 数组
 * @returns {string} `sha256:<64 hex>`
 */
function merkleRoot(leafDigests) {
  if (!leafDigests || leafDigests.length === 0) {
    return toDigest(sha256Buffer(Buffer.from([PREFIX_LEAF])));
  }
  let level = leafDigests.map(fromDigest);
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(sha256Buffer(Buffer.concat([
        Buffer.from([PREFIX_NODE]),
        left,
        right,
      ])));
    }
    level = next;
  }
  return toDigest(level[0]);
}

/**
 * 一棵图的叶子集合：按 nodeId 升序，每个叶子带上它的叶哈希。
 *
 * @param {object[]} nodes
 * @param {object[]} edges
 * @returns {{id: string, hash: string}[]}
 */
function buildLeaves(nodes, edges, profile) {
  const outByNode = new Map();
  for (const edge of edges || []) {
    if (!outByNode.has(edge.from)) outByNode.set(edge.from, []);
    outByNode.get(edge.from).push(edge);
  }
  return stableSortById(nodes).map((node) => ({
    id: node.id,
    hash: nodeLeafHash(node, outByNode.get(node.id) || [], profile),
  }));
}

/** 图根：`graphRoot` 串。 */
function graphRootOf(nodes, edges, profile) {
  return merkleRoot(buildLeaves(nodes, edges, profile).map((leaf) => leaf.hash));
}

/**
 * 包含证明：证明 `id` 这片叶子确实在树里。
 *
 * @param {{id: string, hash: string}[]} leaves 由 buildLeaves() 产出（已按 id 升序）
 * @param {string} id
 * @returns {{kind: 'inclusion', nodeId: string, index: number, leafHash: string, siblings: string[], root: string}}
 */
function inclusionProof(leaves, id) {
  const index = findLeafIndex(leaves, id);
  if (index === -1) {
    canonError('E_CANON_NOT_FOUND', 'no leaf with id ' + JSON.stringify(id));
  }
  return {
    kind: 'inclusion',
    nodeId: id,
    index,
    leafHash: leaves[index].hash,
    siblings: siblingPath(leaves.map((leaf) => leaf.hash), index),
    root: merkleRoot(leaves.map((leaf) => leaf.hash)),
  };
}

/**
 * 非包含证明：证明 `id` 不在树里。
 *
 * 做法是给出排序叶表里夹住它的两片相邻叶子（`id` 严格落在两者之间），
 * 外加它们各自的包含证明。相邻性 + 夹逼 + 两者都能验到同一根，三者合起来才成立。
 *
 * @param {{id: string, hash: string}[]} leaves
 * @param {string} id
 * @returns {{kind: 'exclusion', nodeId: string, predecessor: object|null, successor: object|null, root: string}}
 */
function exclusionProof(leaves, id) {
  const index = findLeafIndex(leaves, id);
  if (index !== -1) {
    canonError('E_CANON_UNSUPPORTED', 'leaf ' + JSON.stringify(id) + ' is present — use inclusionProof');
  }
  let predIndex = -1;
  for (let i = 0; i < leaves.length; i++) {
    if (compareNodeId(leaves[i].id, id) < 0) predIndex = i;
    else break;
  }
  const succIndex = predIndex + 1 < leaves.length ? predIndex + 1 : -1;
  return {
    kind: 'exclusion',
    nodeId: id,
    predecessor: predIndex === -1 ? null : inclusionProof(leaves, leaves[predIndex].id),
    successor: succIndex === -1 ? null : inclusionProof(leaves, leaves[succIndex].id),
    root: merkleRoot(leaves.map((leaf) => leaf.hash)),
  };
}

function findLeafIndex(leaves, id) {
  let low = 0;
  let high = leaves.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const order = compareNodeId(leaves[mid].id, id);
    if (order === 0) return mid;
    if (order < 0) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

function siblingPath(leafDigests, index) {
  let level = leafDigests.map(fromDigest);
  const siblings = [];
  let position = index;
  while (level.length > 1) {
    const pairIndex = position % 2 === 0 ? position + 1 : position - 1;
    const sibling = pairIndex < level.length ? level[pairIndex] : level[position];
    siblings.push(toDigest(sibling));
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(sha256Buffer(Buffer.concat([Buffer.from([PREFIX_NODE]), left, right])));
    }
    level = next;
    position = Math.floor(position / 2);
  }
  return siblings;
}

/**
 * 离线验证一份证明。
 *
 * 只依赖 `root` + `proof` + `nodeId`：不需要图、不需要口袋、不需要时钟。
 * 这就是「证明验证可离线重放」的意思 —— `node.claim` 的正文永远不参与。
 *
 * @param {object} proof inclusionProof() 或 exclusionProof() 的产物
 * @param {string} root `sha256:<64 hex>`
 * @returns {boolean}
 */
function verifyProof(proof, root) {
  if (!proof || typeof proof !== 'object') return false;
  let expectedRoot;
  try {
    expectedRoot = fromDigest(root);
  } catch (e) {
    return false;
  }
  if (proof.kind === 'inclusion') return verifyInclusion(proof, expectedRoot);
  if (proof.kind === 'exclusion') return verifyExclusion(proof, expectedRoot);
  return false;
}

function verifyInclusion(proof, expectedRoot) {
  if (typeof proof.index !== 'number' || !Number.isInteger(proof.index) || proof.index < 0) return false;
  if (!Array.isArray(proof.siblings)) return false;
  let hash;
  try {
    hash = fromDigest(proof.leafHash);
  } catch (e) {
    return false;
  }
  let position = proof.index;
  for (const siblingDigest of proof.siblings) {
    let sibling;
    try {
      sibling = fromDigest(siblingDigest);
    } catch (e) {
      return false;
    }
    hash = position % 2 === 0
      ? sha256Buffer(Buffer.concat([Buffer.from([PREFIX_NODE]), hash, sibling]))
      : sha256Buffer(Buffer.concat([Buffer.from([PREFIX_NODE]), sibling, hash]));
    position = Math.floor(position / 2);
  }
  return hash.equals(expectedRoot);
}

function verifyExclusion(proof, expectedRoot) {
  const { predecessor, successor } = proof;
  if (!predecessor && !successor) return false;
  if (predecessor) {
    if (!verifyInclusion(predecessor, expectedRoot)) return false;
    if (compareNodeId(predecessor.nodeId, proof.nodeId) >= 0) return false;
  }
  if (successor) {
    if (!verifyInclusion(successor, expectedRoot)) return false;
    if (compareNodeId(successor.nodeId, proof.nodeId) <= 0) return false;
  }
  if (predecessor && successor) {
    // 相邻性：中间不能藏着别的叶子，否则「夹逼」是假的。
    if (successor.index !== predecessor.index + 1) return false;
  }
  return true;
}

// ============================================================
// 有界遍历
// ============================================================

/**
 * 有界 BFS。
 *
 * 邻接表按 id 升序展开，遍历顺序因此只取决于图结构 —— 与邻接表的插入顺序无关。
 * 预算用完时**不**抛错，而是返回 `truncated: true` 与已访问计数：调用方必须把
 * 「我看完了」和「我被预算截断了」区分开，否则裁剪过的结果会被当成事实。
 *
 * @param {Map<string,string[]>|Object<string,string[]>} adjacency id → 邻居 id 列表
 * @param {string} start
 * @param {{maxDepth?: number, maxNodes?: number, maxEdges?: number}} [options]
 * @returns {{order: string[], depthByNode: Object<string,number>, truncated: boolean, visitedNodes: number, visitedEdges: number}}
 */
function bfs(adjacency, start, options = {}) {
  const maxDepth = options.maxDepth === undefined ? Infinity : options.maxDepth;
  const maxNodes = options.maxNodes === undefined ? Infinity : options.maxNodes;
  const maxEdges = options.maxEdges === undefined ? Infinity : options.maxEdges;

  const neighborsOf = (id) => {
    if (!adjacency) return [];
    const raw = adjacency instanceof Map ? adjacency.get(id) : adjacency[id];
    return (raw || []).slice().sort(compareNodeId);
  };

  const order = [];
  const depthByNode = {};
  const seen = new Set();
  let visitedEdges = 0;
  let truncated = false;

  if (adjacency && (adjacency instanceof Map ? adjacency.has(start) : Object.prototype.hasOwnProperty.call(adjacency, start))) {
    seen.add(start);
  } else {
    // 起点不在邻接表里也照样走一步：孤立节点的深度是 0。
    seen.add(start);
  }

  let frontier = [start];
  depthByNode[start] = 0;
  order.push(start);

  while (frontier.length > 0) {
    if (depthByNode[frontier[0]] >= maxDepth) break;
    const next = [];
    for (const current of frontier) {
      for (const neighbor of neighborsOf(current)) {
        visitedEdges++;
        if (visitedEdges > maxEdges) {
          truncated = true;
          return { order, depthByNode, truncated, visitedNodes: order.length, visitedEdges };
        }
        if (seen.has(neighbor)) continue;
        if (order.length >= maxNodes) {
          truncated = true;
          return { order, depthByNode, truncated, visitedNodes: order.length, visitedEdges };
        }
        seen.add(neighbor);
        depthByNode[neighbor] = depthByNode[current] + 1;
        order.push(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }

  return { order, depthByNode, truncated, visitedNodes: order.length, visitedEdges };
}

// ============================================================
// 引用解析
// ============================================================

function idSetOf(graph) {
  if (!graph) return new Set();
  if (graph instanceof Set) return graph;
  if (Array.isArray(graph)) return new Set(graph);
  if (graph instanceof Map) return new Set(graph.keys());
  if (Array.isArray(graph.nodes)) return new Set(graph.nodes.map((node) => node.id));
  if (graph.nodes instanceof Map) return new Set(graph.nodes.keys());
  return new Set();
}

/**
 * 把人类写的引用解析成图里的节点 id。
 *
 * 候选按固定顺序试，第一个存在于图里的即结果；都不存在返回 `null`（**不**猜一个）。
 *
 * | 引用 | 候选 |
 * |---|---|
 * | 完整 id（`event:T12` / `file:src/a.js` / `api:event:T12`） | 原样 |
 * | `T12` | `event:T12` |
 * | `api:T12` | `api:event:T12` |
 *
 * @param {object|Set<string>|string[]} graph
 * @param {string} ref
 * @returns {string|null}
 */
function resolveNodeId(graph, ref) {
  if (typeof ref !== 'string') return null;
  const text = ref.trim().normalize('NFC');
  if (text === '') return null;

  const ids = idSetOf(graph);
  const candidates = [text];

  const bare = /^T(\d+)$/.exec(text);
  if (bare) candidates.push('event:T' + bare[1]);

  const qualified = /^([A-Za-z][A-Za-z0-9_-]*):T(\d+)$/.exec(text);
  if (qualified) candidates.push(qualified[1] + ':event:T' + qualified[2]);

  for (const candidate of candidates) {
    if (ids.has(candidate)) return candidate;
  }
  return null;
}

module.exports = {
  CANONICALIZATION_VERSION,
  GRAPH_SCHEMA,
  V4_ENUMS,
  V5_ENUMS,
  V4_PROFILE,
  V5_PROFILE,
  FROZEN_PROFILES,
  profileKey,
  profileFor,
  profileForGraphSchema,
  resolveProfile,
  specsFor,
  NODE_FIELDS,
  EDGE_FIELDS,
  NODE_FIELD_SPEC,
  EDGE_FIELD_SPEC,
  NODE_TYPES,
  EDGE_TYPES,
  NODE_STATUSES,
  EVIDENCE_STRENGTHS,
  TIME_FIELDS,
  CanonError,
  canonicalBytes,
  projectNode,
  projectEdge,
  canonicalNodeBytes,
  canonicalNodeBytesWithProfile,
  canonicalEdgeBytes,
  canonicalEdgeBytesWithProfile,
  toEpochDay,
  nodeCasKey,
  edgeDigest,
  nodeLeafHash,
  buildLeaves,
  merkleRoot,
  graphRootOf,
  inclusionProof,
  exclusionProof,
  verifyProof,
  bfs,
  resolveNodeId,
  compareByCodePoint,
  compareNodeId,
  stableSortById,
  sha256Buffer,
  toDigest,
  fromDigest,
};
