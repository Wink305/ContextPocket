'use strict';

/**
 * ContextPocket yuan — 3.9 M4 · Relation Ledger（`relation-ledger/v1`）
 *
 * 真相源是 `knowledge/relations.md`（`relation-source/v1`）。账本
 * `.contextpocket/relation-ledger.json` 只是可删除、可重建的查询投影：
 *   - 删账本不丢任何关系；删关系源则关系事实消失（并给出警告）；
 *   - 稳定端点用 workspace / pocket 稳定 ID + 节点身份，不用路径字符串；
 *   - Pin Policy 由关系类型推导；漂移只报 stale，绝不自动重绑；
 *   - stale → confirmed 必须显式 rebind（产生新的关系块，旧块 retracted）。
 *
 * 零运行时依赖；不写任何文件（写账本由 `writeRelationLedger` 显式调用）。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const {
  readManifest,
  resolvePocket,
  cacheDir,
  stableWorkspaceId,
  stablePocketId,
  trustDomainOf,
  parsePocketAll,
} = require('./workspace');
const {
  canonicalRelationDoc,
  relationDigest,
  numericId,
  readRelationSource,
} = require('./relation-source');
const { WEAK_BASES } = require('./file-relations');

const LEDGER_SCHEMA = 'relation-ledger/v1';
const LEDGER_FILE = 'relation-ledger.json';

const PIN_POLICIES = ['content', 'existence', 'declaration', 'snapshot'];
const PIN_POLICY_BY_TYPE = {
  documents: 'existence',
  'depends-on': 'existence',
  owns: 'existence',
  tests: 'declaration',
  configures: 'declaration',
  'generated-from': 'declaration',
  affects: 'snapshot',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function ledgerError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return 'null';
}

function sha256Text(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function compareCodePoint(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function ledgerPath(root) {
  return path.join(cacheDir(root), LEDGER_FILE);
}

// ============================================================
// Pin Policy / 强度 / 确认者
// ============================================================

function pinPolicyFor(doc) {
  const type = doc && doc.type;
  return PIN_POLICY_BY_TYPE[type] || null;
}

function evidenceStrengthFor(doc) {
  if (!doc) return null;
  return WEAK_BASES.indexOf(doc.basis) === -1 ? 'strong' : 'weak';
}

function confirmedByFor(doc) {
  if (!doc) return null;
  if (typeof doc.approvedBy === 'string' && doc.approvedBy) return doc.approvedBy;
  if (doc.basis === 'structural') return 'system:structural';
  return null;
}

// ============================================================
// 稳定端点解析
// ============================================================

function safeRelativeFile(file) {
  const value = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!value || value.startsWith('/') || value.split('/').indexOf('..') !== -1) return null;
  return value;
}

function fileContentHash(filePath) {
  let bytes;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (error) {
    return null;
  }
  let text;
  try {
    text = normalizeText(bytes.toString('utf8'));
  } catch (error) {
    text = null;
  }
  if (text !== null && !text.includes('\uFFFD')) return sha256Text(text);
  return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
}

function eventContentHash(block) {
  return sha256Text(canonicalJson({
    id: block.id,
    gist: block.gist || '',
    tags: block.tags || [],
    when: block.when || null,
    sections: block.sections || {},
    eventId: block.eventId || null,
  }));
}

function findEventInPocket(pocketDir, id) {
  let data;
  try {
    data = parsePocketAll(pocketDir);
  } catch (error) {
    return null;
  }
  const raw = String(id || '');
  const turn = /^(?:event:)?T(\d+)$/.exec(raw);
  if (turn) {
    const n = parseInt(turn[1], 10);
    const block = (data.log.blocks || []).find((item) => item.id === n);
    if (!block) return null;
    return { nodeId: 'event:T' + n, legacyId: 'T' + n, contentHash: eventContentHash(block) };
  }
  if (/^evt_/.test(raw)) {
    const block = (data.log.blocks || []).find((item) => item.eventId === raw);
    if (!block) return null;
    return { nodeId: 'event:T' + block.id, legacyId: 'T' + block.id, contentHash: eventContentHash(block) };
  }
  const adr = /^(?:event:)?(?:adr:)?(ADR-\d+)$/i.exec(raw);
  if (adr) {
    const idText = adr[1].toUpperCase();
    const number = parseInt(idText.slice(4), 10);
    const record = (data.decisions && data.decisions.adrs || []).find((item) => item.id === number);
    if (!record) return null;
    return {
      nodeId: 'event:adr:' + idText,
      legacyId: idText,
      contentHash: sha256Text(canonicalJson({ id: idText, title: record.title || '', context: record.context || '', decision: record.decision || '', consequences: record.consequences || '' })),
    };
  }
  return null;
}

function findGraphNodeInPocket(pocketDir, id) {
  let snapshot;
  try {
    const { createSnapshot } = require('./memory-snapshot');
    snapshot = createSnapshot(pocketDir, { withNodeGraph: true });
  } catch (error) {
    return null;
  }
  const nodes = (snapshot.nodeGraph && snapshot.nodeGraph.nodes) || [];
  const raw = String(id || '');
  const node = nodes.find((item) => item.id === raw || item.rawId === raw || item.legacyId === raw);
  if (!node) return null;
  return {
    nodeId: node.id,
    legacyId: node.legacyId === undefined ? null : node.legacyId,
    contentHash: sha256Text(canonicalJson({
      id: node.id,
      type: node.type,
      label: node.label || '',
      status: node.status === undefined ? null : node.status,
      validFrom: node.validFrom === undefined ? null : node.validFrom,
      validTo: node.validTo === undefined ? null : node.validTo,
    })),
  };
}

/** 解析关系端点（返回存在性、稳定节点身份与当前内容哈希）。 */
function resolveEndpoint(root, manifest, endpoint) {
  const side = endpoint || {};
  const base = {
    pocket: side.pocket || null,
    kind: side.kind || null,
    id: side.id || null,
    exists: false,
    nodeId: null,
    legacyId: null,
    contentHash: null,
    reason: null,
  };
  const entry = manifest.pockets.find((pocket) => pocket.name === side.pocket);
  if (!entry) return Object.assign(base, { reason: 'POCKET_MISSING' });
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) return Object.assign(base, { reason: 'POCKET_MISSING' });

  if (side.kind === 'file') {
    const raw = String(side.id || '').replace(/^file:/, '');
    const rel = safeRelativeFile(raw);
    if (!rel) return Object.assign(base, { reason: 'INVALID_FILE_PATH' });
    const target = path.resolve(resolved.projectRoot, rel);
    const rootResolved = path.resolve(resolved.projectRoot);
    if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
      return Object.assign(base, { reason: 'INVALID_FILE_PATH' });
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return Object.assign(base, { reason: 'ENDPOINT_MISSING' });
    }
    return Object.assign(base, {
      exists: true,
      nodeId: 'file:' + rel,
      legacyId: null,
      contentHash: fileContentHash(target),
    });
  }

  if (side.kind === 'event') {
    const found = findEventInPocket(resolved.pocketDir, side.id);
    if (!found) return Object.assign(base, { reason: 'ENDPOINT_MISSING' });
    return Object.assign(base, { exists: true }, found);
  }

  if (side.kind === 'claim' || side.kind === 'evidence') {
    const found = findGraphNodeInPocket(resolved.pocketDir, side.id);
    if (!found) return Object.assign(base, { reason: 'ENDPOINT_MISSING' });
    return Object.assign(base, { exists: true }, found);
  }

  return Object.assign(base, { reason: 'UNSTABLE_ENDPOINT' });
}

function stableEndpointOf(identity, resolved, endpoint) {
  const pocketId = identity.pocketIdByName[endpoint.pocket] || null;
  return {
    workspace: identity.workspaceId,
    pocket: pocketId,
    nodeId: resolved.nodeId || endpoint.id,
    legacyId: resolved.legacyId === undefined ? null : resolved.legacyId,
    contentHash: resolved.contentHash === undefined ? null : resolved.contentHash,
    trustDomain: pocketId ? trustDomainOf(pocketId) : null,
  };
}

function workspaceIdentityOf(root, manifest) {
  const wsId = stableWorkspaceId(manifest);
  const pocketIdByName = {};
  for (const entry of manifest.pockets) pocketIdByName[entry.name] = stablePocketId(manifest, entry);
  return { workspaceId: wsId, pocketIdByName };
}

// ============================================================
// 生命周期判定
// ============================================================

function anchorCurrentHash(root, manifest, anchor) {
  if (!anchor || !anchor.pocket || !anchor.file) return null;
  const entry = manifest.pockets.find((pocket) => pocket.name === anchor.pocket);
  if (!entry) return null;
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) return null;
  const rel = safeRelativeFile(anchor.file);
  if (!rel) return null;
  const target = path.resolve(resolved.pocketDir, rel);
  if (!target.startsWith(path.resolve(resolved.pocketDir) + path.sep)) return null;
  return fileContentHash(target);
}

function declarationChanged(root, manifest, doc) {
  const evidence = Array.isArray(doc.evidence) ? doc.evidence : [];
  for (const item of evidence) {
    const anchor = item && item.anchor;
    if (!anchor) continue;
    const current = anchorCurrentHash(root, manifest, anchor);
    if (!current || current !== anchor.sourceHash) return true;
  }
  return false;
}

function evaluateEntry(root, manifest, identity, entry, previousLedger) {
  const doc = canonicalRelationDoc(entry.doc);
  const digest = relationDigest(doc);
  const resolvedFrom = resolveEndpoint(root, manifest, doc.from);
  const resolvedTo = resolveEndpoint(root, manifest, doc.to);
  const previous = ((previousLedger && previousLedger.entries) || []).find((item) => item.id === entry.id) || null;
  const sameDigest = !!previous && previous.relationDigest === digest;
  const policy = pinPolicyFor(doc);

  let status = doc.status;
  let staleReason = null;

  if (doc.status === 'confirmed') {
    if (!resolvedFrom.exists || !resolvedTo.exists) {
      status = 'stale';
      staleReason = 'ENDPOINT_MISSING';
    } else if (sameDigest && previous.status === 'stale') {
      // 禁止 stale → confirmed 的无证据自动转换。
      status = 'stale';
      staleReason = previous.staleReason || 'PREVIOUS_STALE';
    } else {
      const baseline = sameDigest && previous.baseline
        ? previous.baseline
        : { from: resolvedFrom.contentHash, to: resolvedTo.contentHash };
      if ((policy === 'content' || policy === 'snapshot')
        && ((baseline.from && resolvedFrom.contentHash && baseline.from !== resolvedFrom.contentHash)
          || (baseline.to && resolvedTo.contentHash && baseline.to !== resolvedTo.contentHash))) {
        status = 'stale';
        staleReason = policy === 'content' ? 'CONTENT_CHANGED' : 'SNAPSHOT_CHANGED';
      } else if (policy === 'declaration' && declarationChanged(root, manifest, doc)) {
        status = 'stale';
        staleReason = 'DECLARATION_CHANGED';
      }
      const baselineOut = status === 'confirmed' ? baseline : (sameDigest && previous.baseline ? previous.baseline : baseline);
      return {
        id: entry.id,
        relation: doc,
        stableEndpoints: {
          from: stableEndpointOf(identity, resolvedFrom, doc.from),
          to: stableEndpointOf(identity, resolvedTo, doc.to),
        },
        pinPolicy: policy,
        evidenceStrength: evidenceStrengthFor(doc),
        confirmedBy: confirmedByFor(doc),
        status,
        sourceStatus: doc.status,
        staleReason,
        validFrom: doc.validFrom || null,
        supersedes: doc.supersedes || null,
        relationDigest: digest,
        baseline: baselineOut,
        current: {
          from: { exists: resolvedFrom.exists, contentHash: resolvedFrom.contentHash },
          to: { exists: resolvedTo.exists, contentHash: resolvedTo.contentHash },
        },
      };
    }
  }

  return {
    id: entry.id,
    relation: doc,
    stableEndpoints: {
      from: stableEndpointOf(identity, resolvedFrom, doc.from),
      to: stableEndpointOf(identity, resolvedTo, doc.to),
    },
    pinPolicy: policy,
    evidenceStrength: evidenceStrengthFor(doc),
    confirmedBy: confirmedByFor(doc),
    status,
    sourceStatus: doc.status,
    staleReason,
    validFrom: doc.validFrom || null,
    supersedes: doc.supersedes || null,
    relationDigest: digest,
    baseline: sameDigest && previous.baseline
      ? previous.baseline
      : { from: resolvedFrom.contentHash, to: resolvedTo.contentHash },
    current: {
      from: { exists: resolvedFrom.exists, contentHash: resolvedFrom.contentHash },
      to: { exists: resolvedTo.exists, contentHash: resolvedTo.contentHash },
    },
  };
}

// ============================================================
// 账本构建 / 读写 / 校验
// ============================================================

function annotationDigestOf(root) {
  let knowledgeSignature = null;
  try {
    knowledgeSignature = require('./workspace-knowledge').knowledgeSignature(root);
  } catch (error) {
    knowledgeSignature = null;
  }
  return sha256Text(canonicalJson({ knowledge: knowledgeSignature }));
}

function readRelationLedger(root) {
  const file = ledgerPath(root);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return null;
  }
  try {
    const data = JSON.parse(text);
    if (!data || data.schema !== LEDGER_SCHEMA || !Array.isArray(data.entries)) return null;
    return data;
  } catch (error) {
    return null;
  }
}

function buildRelationLedger(root, options = {}) {
  const manifest = readManifest(root);
  const identity = workspaceIdentityOf(root, manifest);
  const source = readRelationSource(root);
  const previous = options.previous !== undefined ? options.previous : readRelationLedger(root);
  const warnings = [];

  if (!source.present && previous && Array.isArray(previous.entries) && previous.entries.length > 0) {
    warnings.push({
      code: 'RELATION_SOURCE_MISSING',
      message: 'knowledge/relations.md is missing; explicit relations are gone (the ledger cache is a stale projection)',
    });
  }
  for (const error of source.errors || []) {
    warnings.push({ code: error.code || 'RELATION_SOURCE_INVALID', message: error.message });
  }

  const entries = source.relations
    .map((entry) => evaluateEntry(root, manifest, identity, entry, previous))
    .sort((a, b) => numericId(a.id) - numericId(b.id) || compareCodePoint(a.id, b.id));

  const ledgerVersion = sha256Text(canonicalJson(entries));
  return {
    schema: LEDGER_SCHEMA,
    workspace: identity.workspaceId,
    ledgerVersion,
    sourceDigest: source.digest,
    derivedAt: options.derivedAt || new Date().toISOString(),
    annotationDigest: annotationDigestOf(root),
    entries,
    warnings,
  };
}

function writeRelationLedger(root, ledger) {
  const file = ledgerPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(ledger, null, 2) + '\n';
  fs.writeFileSync(file, text, 'utf8');
  return { file, digest: sha256Text(text) };
}

function verifyRelationLedger(root) {
  const cache = readRelationLedger(root);
  const derived = buildRelationLedger(root, { previous: cache });
  if (!cache) {
    return {
      ok: true,
      present: false,
      fresh: false,
      reason: 'LEDGER_MISSING',
      cacheLedgerVersion: null,
      derivedLedgerVersion: derived.ledgerVersion,
      cacheSourceDigest: null,
      derivedSourceDigest: derived.sourceDigest,
    };
  }
  const fresh = cache.ledgerVersion === derived.ledgerVersion && cache.sourceDigest === derived.sourceDigest;
  return {
    ok: fresh,
    present: true,
    fresh,
    reason: fresh ? null : 'LEDGER_STALE',
    cacheLedgerVersion: cache.ledgerVersion,
    derivedLedgerVersion: derived.ledgerVersion,
    cacheSourceDigest: cache.sourceDigest,
    derivedSourceDigest: derived.sourceDigest,
    path: ledgerPath(root),
  };
}

module.exports = {
  LEDGER_SCHEMA,
  LEDGER_FILE,
  PIN_POLICIES,
  PIN_POLICY_BY_TYPE,
  ledgerError,
  ledgerPath,
  canonicalJson,
  sha256Text,
  pinPolicyFor,
  evidenceStrengthFor,
  confirmedByFor,
  resolveEndpoint,
  stableEndpointOf,
  workspaceIdentityOf,
  evaluateEntry,
  annotationDigestOf,
  readRelationLedger,
  buildRelationLedger,
  writeRelationLedger,
  verifyRelationLedger,
  DATE_RE,
};
