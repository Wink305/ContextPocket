'use strict';

/**
 * ContextPocket — 3.10 M1 · 记忆生命周期（`memory-lifecycle/v1`）
 *
 * 只读派生视图：告诉调用方「这条记忆现在处于什么状态、要不要变、因为哪条依据」。
 * 它不写任何 Markdown、不写缓存、不改图，也不做自动遗忘。
 *
 * 状态与置信分离（契约 §2.1）：
 *   - Status: draft / active / stale / superseded / archived（沿用知识层语义）
 *   - Confidence: confirmed / inferred / disputed
 *   - disputed 不是生命周期状态：冲突中的记忆仍是 active，但要显示争议
 *
 * 漂移原因码（契约 §2.4）：
 *   time-expired          validTo < asOf，状态仍是 active
 *   explicitly-superseded 有 supersedes 入边（或 lineage），状态未同步
 *   source-changed        证据来源文件哈希相对 baseline 变化，且之后没有新的支持
 *   source-missing        来源无法定位（文件不在当前快照）
 *   relation-stale        外部给出的关系账本 stale / retracted（由调用方传入，Quan 图本身不猜）
 *   conflict-unresolved   有 refutes 入边（或 K 的 confidence=disputed）而争议未解决
 *   capsule-evidence-revoked 基线 Capsule 曾依赖的条目现在被撤回、反驳或不再存在
 *
 * 需要 baseline 才能判断的只有 `source-changed`：没有给 `baseline.sourceHashes`
 * 时如实不判，不拿 mtime 或猜测凑数。
 *
 * 零依赖；不反向 require lib/。
 */

const { createSnapshot } = require('./memory-snapshot');
const { toEpochDay } = require('./graph-primitives');

const LIFECYCLE_SCHEMA = 'memory-lifecycle/v1';

const DRIFT_CODES = [
  'time-expired',
  'explicitly-superseded',
  'source-changed',
  'source-missing',
  'relation-stale',
  'conflict-unresolved',
  'capsule-evidence-revoked',
];

/** 已经走完生命周期、不再报告漂移的 Claim 状态 */
const SETTLED_CLAIM_STATUS = ['superseded', 'corrected', 'ended', 'refuted', 'retracted'];
/** 自身声明为「不可信」的 Claim 状态：不做失效升级 */
const WEAK_CLAIM_STATUS = ['uncertain', 'draft', 'stale'];

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseAsOf(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^-?\d+$/.test(text)) return Number(text);
    return toEpochDay(text);
  }
  return null;
}

/** `claim.source` / `evidence:file:<path>` → 口袋内文件名 */
function sourceFileOf(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const base = text.split('#')[0];
  return base || null;
}

function maxEpochDay(nodes) {
  let max = null;
  for (const node of nodes) {
    for (const field of ['occurredAt', 'validFrom', 'validTo', 'recordedAt']) {
      const value = node[field];
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (max === null || value > max) max = value;
      }
    }
  }
  return max === null ? 0 : max;
}

/**
 * 把 baseline 归一为 `{ sourceHashes, asOf }`。
 * 接受：memory-lifecycle 视图 / capsule（按 anchor.sourceHash 收文件）/ `{sourceHashes}` /
 * `{sources:[{path,sha256}]}` / 直接的 `{file: sha}` 映射。
 */
function normalizeBaseline(baseline) {
  if (!baseline || typeof baseline !== 'object') return null;
  const hashes = {};
  const capsuleItems = [];
  let asOf = null;

  if (isPlainObject(baseline.sourceHashes)) {
    for (const key of Object.keys(baseline.sourceHashes)) hashes[key] = String(baseline.sourceHashes[key]);
  }
  if (Array.isArray(baseline.sources)) {
    for (const source of baseline.sources) {
      if (source && typeof source.path === 'string' && typeof source.sha256 === 'string') {
        hashes[source.path] = source.sha256;
      }
    }
  }
  if (baseline.schema === 'context-capsule/v1') {
    for (const block of ['hardConstraints', 'directEvidence', 'decisions', 'gaps', 'conflicts']) {
      for (const item of baseline[block] || []) {
        const anchor = item && item.anchor;
        if (anchor && typeof anchor.file === 'string' && typeof anchor.sourceHash === 'string') {
          hashes[anchor.file] = anchor.sourceHash;
        }
        if (item && typeof item.text === 'string' && item.text.trim()) {
          capsuleItems.push({ block, text: item.text.trim(), anchor: anchor || null });
        }
      }
    }
    if (typeof baseline.snapshot === 'object' && baseline.snapshot) {
      if (typeof baseline.snapshot.asOf === 'number') asOf = baseline.snapshot.asOf;
    }
  }
  if (typeof baseline.asOf === 'number' && Number.isFinite(baseline.asOf)) asOf = baseline.asOf;
  if (typeof baseline.asOf === 'string') asOf = parseAsOf(baseline.asOf);

  // 最简单形态：直接给 { 'log.md': 'sha256:...' }
  if (Object.keys(hashes).length === 0 && !('schema' in baseline) && !('sources' in baseline)) {
    for (const key of Object.keys(baseline)) {
      if (typeof baseline[key] === 'string' && /^sha256:[0-9a-f]{64}$/.test(baseline[key])) {
        hashes[key] = baseline[key];
      }
    }
  }

  return { sourceHashes: hashes, asOf, capsuleItems };
}

/**
 * 从快照计算生命周期视图（纯函数，便于测试）。
 *
 * @param {object} snapshot createSnapshot 的结果，至少含 nodeGraph / ir / sources / legacyGraph
 * @param {object} [options]
 * @param {number|string} [options.asOf] 判定「现在」的 epoch day；缺省取图内最大日期
 * @param {object} [options.baseline] 基线来源哈希（见 normalizeBaseline）
 * @param {Array}  [options.relations] 外部关系条目 [{status:'stale', from, to, ...}]
 * @param {object} [options.graph] 覆盖图（如对 Overlay 后的图做生命周期检查）
 * @returns {object} memory-lifecycle/v1
 */
function lifecycleViewFromSnapshot(snapshot, options = {}) {
  const graph = options.graph || snapshot.nodeGraph || { nodes: [], edges: [] };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const parsedAsOf = parseAsOf(options.asOf);
  const asOf = parsedAsOf === null ? maxEpochDay(nodes) : parsedAsOf;

  const baseline = normalizeBaseline(options.baseline);
  const sourceHashes = {};
  for (const source of snapshot.sources || []) {
    if (source && typeof source.path === 'string') sourceHashes[source.path] = source.sha256;
  }

  const byId = new Map();
  for (const node of nodes) byId.set(node.id, node);

  // ---- 入边索引（按目标节点） ----
  const incoming = new Map();
  const outgoing = new Map();
  for (const edge of edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    incoming.get(edge.to).push(edge);
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.type, b.type) || compareStrings(a.to, b.to));
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.type, b.type) || compareStrings(a.to, b.to));
  }

  // ---- legacyGraph 的 K 元数据（Status / Confidence） ----
  const kByLegacyId = new Map();
  for (const legacyNode of (snapshot.legacyGraph && snapshot.legacyGraph.nodes) || []) {
    if (legacyNode && legacyNode.type === 'K') kByLegacyId.set(legacyNode.id, legacyNode);
  }

  // ---- 外部关系 stale 目标（可选） ----
  const staleRelationTargets = new Map();
  for (const relation of options.relations || []) {
    if (!relation || (relation.status !== 'stale' && relation.status !== 'retracted')) continue;
    for (const target of [relation.to, relation.from]) {
      if (typeof target === 'string' && !staleRelationTargets.has(target)) staleRelationTargets.set(target, relation);
    }
  }

  const items = [];
  const summary = { total: 0, claims: 0, knowledge: 0, drifted: 0, disputed: 0, byStatus: {} };

  const sortedNodes = nodes.slice().sort((a, b) => compareStrings(a.id, b.id));

  for (const node of sortedNodes) {
    const isClaim = node.type === 'Claim';
    const isKnowledge = node.type === 'Event' && node.provenance && node.provenance.legacyType === 'K';
    if (!isClaim && !isKnowledge) continue;

    const drift = [];
    const addDrift = (code, detail) => drift.push({ code, detail: String(detail || code) });

    let status = String(node.status || 'active');
    let confidence = null;
    let proposedStatus = null;
    let disputed = Boolean(node.provenance && node.provenance.disputed);
    let noteId = null;
    let label = node.label || '';

    if (isClaim) {
      // validTo 到期且状态仍 active
      if (typeof node.validTo === 'number' && Number.isFinite(node.validTo) &&
          node.validTo < asOf && !SETTLED_CLAIM_STATUS.includes(status) && !WEAK_CLAIM_STATUS.includes(status)) {
        addDrift('time-expired', `validTo=${node.validTo} < asOf=${asOf}`);
        proposedStatus = 'stale';
      }

      // supersedes 入边但状态未同步
      const superseders = (incoming.get(node.id) || []).filter((edge) => edge.type === 'supersedes');
      if (superseders.length > 0 && !SETTLED_CLAIM_STATUS.includes(status)) {
        addDrift('explicitly-superseded', 'superseded by ' + superseders.map((edge) => edge.from).sort(compareStrings).join(', '));
        proposedStatus = 'superseded';
      }

      // 反驳入边
      const refuters = (incoming.get(node.id) || []).filter((edge) => edge.type === 'refutes');
      if (refuters.length > 0 && status === 'active') {
        disputed = true;
        addDrift('conflict-unresolved', 'refuted by ' + refuters.map((edge) => edge.from).sort(compareStrings).join(', '));
      }

      // 来源证据（evidence:file:* / claim.source）
      const sourceFile = sourceFileOf(node.source) || (node.provenance && node.provenance.sourceFile) || null;
      if (sourceFile && Object.keys(sourceHashes).length > 0 && !(sourceFile in sourceHashes)) {
        addDrift('source-missing', `source file not in current snapshot: ${sourceFile}`);
      }

      if (baseline && sourceFile && baseline.sourceHashes[sourceFile] && sourceHashes[sourceFile] &&
          baseline.sourceHashes[sourceFile] !== sourceHashes[sourceFile] &&
          !SETTLED_CLAIM_STATUS.includes(status) && !WEAK_CLAIM_STATUS.includes(status)) {
        // 「此后没有新的支持」：若存在发生在 baseline.asOf 之后（或任意晚于 baseline.asOf）的 Event 支持边，则视为已获新支持
        const baselineAsOf = baseline.asOf;
        const supportEvents = (incoming.get(node.id) || []).filter((edge) => edge.type === 'supports' && edge.from.indexOf('event:') === 0);
        const hasNewerSupport = supportEvents.some((edge) => {
          const from = byId.get(edge.from);
          const when = from && typeof from.occurredAt === 'number' ? from.occurredAt : null;
          if (baselineAsOf === null) return true; // 没给时间基准时保守地视为有支持，不报 source-changed
          return when !== null && when > baselineAsOf;
        });
        if (!hasNewerSupport) {
          addDrift('source-changed', `${sourceFile} hash changed since baseline`);
        }
      }
    }

    if (isKnowledge) {
      const legacyId = node.provenance && node.provenance.legacyId;
      const legacyNode = legacyId ? kByLegacyId.get(legacyId) : null;
      noteId = legacyNode ? legacyNode.id.replace(/^k:/i, '') : (legacyId ? String(legacyId).replace(/^k:/i, '') : null);
      if (legacyNode) {
        status = String(legacyNode.status || status);
        confidence = legacyNode.confidence || null;
      }
      if (confidence === 'disputed') {
        disputed = true;
        addDrift('conflict-unresolved', 'knowledge confidence=disputed');
      }
      if (typeof node.validTo === 'number' && Number.isFinite(node.validTo) && node.validTo < asOf &&
          status === 'active') {
        addDrift('time-expired', `validTo=${node.validTo} < asOf=${asOf}`);
        proposedStatus = 'stale';
      }
    }

    // relation-stale：外部关系账本指向该节点
    if (staleRelationTargets.has(node.id)) {
      const relation = staleRelationTargets.get(node.id);
      addDrift('relation-stale', relation.reason || (relation.from + ' -> ' + relation.to + ' is ' + (relation.status || 'stale')));
    }

    // capsule-evidence-revoked：基线 Capsule 依赖的同一文本节点已被撤回 / 反驳 / 取代
    if (baseline && Array.isArray(baseline.capsuleItems)) {
      const labelText = String(node.label || '').trim();
      const matched = baseline.capsuleItems.some((item) => item.text === labelText || (item.anchor && item.anchor.blockId && node.provenance && node.provenance.blockId === item.anchor.blockId));
      if (matched && (status === 'retracted' || status === 'refuted' || status === 'superseded' ||
          drift.some((entry) => entry.code === 'conflict-unresolved' || entry.code === 'explicitly-superseded'))) {
        addDrift('capsule-evidence-revoked', 'capsule dependency is now ' + (status === 'retracted' || status === 'refuted' || status === 'superseded' ? status : 'disputed/superseded'));
      }
    }

    drift.sort((a, b) => compareStrings(a.code, b.code) || compareStrings(a.detail, b.detail));

    const item = {
      id: node.id,
      kind: isClaim ? 'claim' : 'knowledge',
      label,
      status,
      confidence,
      disputed,
      validTo: typeof node.validTo === 'number' ? node.validTo : null,
      evidenceStrength: node.evidenceStrength || null,
      proposedStatus: drift.length > 0 && proposedStatus ? proposedStatus : null,
      drift,
    };
    if (noteId) item.noteId = noteId;
    items.push(item);

    summary.total += 1;
    if (isClaim) summary.claims += 1; else summary.knowledge += 1;
    if (drift.length > 0) summary.drifted += 1;
    if (disputed) summary.disputed += 1;
    summary.byStatus[status] = (summary.byStatus[status] || 0) + 1;
  }

  // 来源哈希在当前快照里缺席、且 baseline 里存在的文件 → 作为 view 级 missingSources 提示
  const missingSources = [];
  if (baseline) {
    for (const file of Object.keys(baseline.sourceHashes).sort(compareStrings)) {
      if (!(file in sourceHashes)) missingSources.push(file);
    }
  }

  return {
    schema: LIFECYCLE_SCHEMA,
    asOf,
    snapshotId: snapshot.snapshotId || (snapshot.identity && snapshot.identity.snapshotId) || null,
    graphRoot: options.graphRoot || null,
    baseline: baseline ? { files: Object.keys(baseline.sourceHashes).length, asOf: baseline.asOf } : null,
    summary,
    items,
    missingSources,
    readOnly: true,
  };
}

/** 口袋入口：读当前快照（或 options.snapshot）并算生命周期视图。 */
function buildLifecycleView(pocketDir, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir);
  return lifecycleViewFromSnapshot(snapshot, options);
}

/** 最小结构校验（contract 测试 / 消费方用） */
function validateLifecycleView(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'lifecycle view must be an object');
    return errors;
  }
  if (doc.schema !== LIFECYCLE_SCHEMA) add('SCHEMA', 'schema must be ' + LIFECYCLE_SCHEMA);
  if (typeof doc.asOf !== 'number') add('AS_OF', 'asOf must be an epoch day number');
  if (!Array.isArray(doc.items)) add('ITEMS', 'items must be an array');
  for (const item of doc.items || []) {
    if (!item || typeof item.id !== 'string') { add('ITEM_ID', 'item.id must be a string'); continue; }
    if (!Array.isArray(item.drift)) { add('DRIFT', item.id + ': drift must be an array'); continue; }
    for (const entry of item.drift) {
      if (!entry || DRIFT_CODES.indexOf(entry.code) === -1) {
        add('UNKNOWN_CODE', item.id + ': unknown drift code ' + (entry && entry.code));
      }
    }
  }
  if (doc.summary && typeof doc.summary.total === 'number' && doc.summary.total !== (doc.items || []).length) {
    add('SUMMARY', 'summary.total must match items.length');
  }
  if (doc.readOnly !== true) add('READ_ONLY', 'lifecycle view must declare readOnly: true');
  return errors;
}

module.exports = {
  LIFECYCLE_SCHEMA,
  DRIFT_CODES,
  buildLifecycleView,
  lifecycleViewFromSnapshot,
  normalizeBaseline,
  validateLifecycleView,
  parseAsOf,
};