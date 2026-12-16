'use strict';

/**
 * ContextPocket yuan — 3.9 M4 · 工作区显式关系服务
 *
 * CLI 与 MCP 共用这一份生命周期判断：
 *   - add / confirm / retract / rebind 默认只返回预览；
 *   - 只有同时给出 apply + approve 才写 `knowledge/relations.md`；
 *   - `ledger` 只写派生缓存，不改关系源；
 *   - 关系源缺失时读取账本必须警告，绝不拿旧账本冒充当前关系。
 */

const fs = require('fs');
const path = require('path');

const {
  readManifest,
  resolvePocket,
} = require('./workspace');
const { parseLogAll } = require('./parser');
const { validateAnchor } = require('./context-capsule');
const { validateRelation, STABLE_KINDS } = require('./file-relations');
const {
  relationsPath,
  canonicalRelationDoc,
  relationKey,
  relationDigest,
  nextRelationId,
  readRelationSource,
  renderRelationSource,
  writeRelationSource,
  findRelation,
  numericId,
  sha256Text,
} = require('./relation-source');
const {
  pinPolicyFor,
  resolveEndpoint,
  buildRelationLedger,
  readRelationLedger,
  writeRelationLedger,
  verifyRelationLedger,
  ledgerPath,
} = require('./relation-ledger');

function relationError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function hashFile(filePath) {
  return sha256Text(normalizeText(fs.readFileSync(filePath, 'utf8')));
}

/** `pocket:kind:id` / `pocket:T1` / `pocket:evt_...` → 规范端点。 */
function parseEndpointInput(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) throw relationError('MISSING_ARGUMENT', 'endpoint is required (pocket:kind:id)');
  const first = raw.indexOf(':');
  if (first <= 0) throw relationError('INVALID_ENDPOINT', 'endpoint must look like pocket:kind:id, got ' + raw);
  const pocket = raw.slice(0, first);
  const rest = raw.slice(first + 1);
  if (/^T\d+$/.test(rest)) return { pocket, kind: 'event', id: 'event:' + rest };
  if (/^evt_/.test(rest)) return { pocket, kind: 'event', id: rest };
  if (/^ADR-\d+$/i.test(rest)) return { pocket, kind: 'event', id: 'event:adr:' + rest.toUpperCase() };
  const second = rest.indexOf(':');
  if (second <= 0) throw relationError('INVALID_ENDPOINT', 'endpoint must look like pocket:kind:id, got ' + raw);
  const kind = rest.slice(0, second);
  let id = rest.slice(second + 1);
  if (STABLE_KINDS.indexOf(kind) === -1) {
    throw relationError('UNSTABLE_ENDPOINT', 'endpoint kind must be one of ' + STABLE_KINDS.join('/') + ', got ' + kind);
  }
  if (kind === 'file' && !/^file:/.test(id)) id = 'file:' + id;
  if (kind === 'event' && /^T\d+$/.test(id)) id = 'event:' + id;
  if (!id) throw relationError('INVALID_ENDPOINT', 'endpoint id is required');
  return { pocket, kind, id };
}

function evidenceRefsOf(options) {
  const raw = options && options.evidence;
  if (raw === undefined || raw === null || raw === '' || raw === true) return [];
  if (Array.isArray(raw)) return raw.map((item) => String(item)).filter(Boolean);
  return String(raw).split(',').map((item) => item.trim()).filter(Boolean);
}

function anchorForRef(root, manifest, ref) {
  const text = String(ref || '').trim();
  const first = text.indexOf(':');
  if (first <= 0) throw relationError('INVALID_EVIDENCE', 'evidence must look like pocket:file#block, got ' + text);
  const pocket = text.slice(0, first);
  const location = text.slice(first + 1);
  const entry = manifest.pockets.find((item) => item.name === pocket);
  if (!entry) throw relationError('INVALID_EVIDENCE', 'evidence pocket not found: ' + pocket);
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) throw relationError('INVALID_EVIDENCE', 'evidence pocket is missing on disk: ' + pocket);
  const hashAt = location.indexOf('#');
  const file = hashAt === -1 ? location : location.slice(0, hashAt);
  const block = hashAt === -1 ? null : location.slice(hashAt + 1);
  if (!file || file.indexOf('\\') !== -1 || file.startsWith('/') || file.split('/').indexOf('..') !== -1) {
    throw relationError('INVALID_EVIDENCE', 'evidence file must be pocket-relative: ' + location);
  }
  const target = path.resolve(resolved.pocketDir, file);
  if (!target.startsWith(path.resolve(resolved.pocketDir) + path.sep) || !fs.existsSync(target)) {
    throw relationError('INVALID_EVIDENCE', 'evidence file not found: ' + text);
  }
  const anchor = { pocket, file, sourceHash: hashFile(target) };
  if (block) {
    if (!/^T\d+(-fix)?$/.test(block)) throw relationError('INVALID_EVIDENCE', 'evidence block must look like T42: ' + text);
    anchor.block = block;
    if (/^T\d+$/.test(block)) {
      try {
        const parsed = parseLogAll(resolved.pocketDir);
        const turn = parsed.blocks.find((item) => item.id === parseInt(block.slice(1), 10));
        if (turn && turn.eventId) anchor.eventId = turn.eventId;
      } catch (error) { /* 锚点仍可只靠 file + sourceHash 成立 */ }
    }
  }
  const errors = validateAnchor(anchor);
  if (errors.length > 0) throw relationError('INVALID_EVIDENCE', errors.map((e) => e.code + ': ' + e.message).join('; '));
  return anchor;
}

function anchorsForOptions(root, manifest, options) {
  return evidenceRefsOf(options).map((ref) => ({ anchor: anchorForRef(root, manifest, ref) }));
}

function cloneRelations(relations) {
  return (relations || []).map((entry) => ({
    id: entry.id,
    doc: canonicalRelationDoc(JSON.parse(JSON.stringify(entry.doc))),
  }));
}

function previewOf(root, source, working, extra) {
  const markdown = renderRelationSource(working);
  return Object.assign({
    file: relationsPath(root),
    willCreate: !source.present,
    beforeDigest: source.digest,
    afterDigest: sha256Text(markdown),
    markdown,
  }, extra || {});
}

function applyGate(options) {
  const apply = !!(options && options.apply);
  const approve = !!(options && options.approve);
  if (apply && !approve) {
    throw relationError('APPROVAL_REQUIRED', 'writing relations requires explicit approval (--approve / approve=true)');
  }
  return { apply, approve };
}

function assertValidDoc(doc) {
  const errors = validateRelation(doc);
  if (errors.length > 0) {
    throw relationError(errors[0].code, errors.map((e) => e.message).join('; '));
  }
}

function assertEndpointsExist(root, manifest, doc) {
  const from = resolveEndpoint(root, manifest, doc.from);
  const to = resolveEndpoint(root, manifest, doc.to);
  if (!from.exists || !to.exists) {
    const missing = [];
    if (!from.exists) missing.push('from(' + doc.from.pocket + ':' + doc.from.id + ':' + (from.reason || 'missing') + ')');
    if (!to.exists) missing.push('to(' + doc.to.pocket + ':' + doc.to.id + ':' + (to.reason || 'missing') + ')');
    throw relationError('ENDPOINT_NOT_FOUND', 'relation endpoint(s) do not resolve: ' + missing.join(', '));
  }
}

function findDuplicate(relations, doc, ignoreId) {
  const key = relationKey(doc);
  return relations.find((entry) => entry.id !== ignoreId
    && entry.doc.status !== 'retracted'
    && relationKey(entry.doc) === key) || null;
}

function relationCounts(entries) {
  const byStatus = {};
  const byType = {};
  const byPinPolicy = {};
  for (const entry of entries || []) {
    byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
    byType[entry.relation.type] = (byType[entry.relation.type] || 0) + 1;
    if (entry.pinPolicy) byPinPolicy[entry.pinPolicy] = (byPinPolicy[entry.pinPolicy] || 0) + 1;
  }
  return { total: (entries || []).length, byStatus, byType, byPinPolicy };
}

function listRelations(root) {
  const source = readRelationSource(root);
  const ledger = buildRelationLedger(root);
  return {
    ok: true,
    action: 'relations',
    sub: 'list',
    workspace: ledger.workspace,
    sourcePresent: source.present,
    sourceDigest: source.digest,
    ledgerVersion: ledger.ledgerVersion,
    entries: ledger.entries,
    counts: relationCounts(ledger.entries),
    warnings: ledger.warnings,
    sourceErrors: source.errors,
  };
}

function ledgerRelations(root, options = {}) {
  const ledger = buildRelationLedger(root);
  let written = false;
  let file = ledgerPath(root);
  if (options.apply) {
    const result = writeRelationLedger(root, ledger);
    written = true;
    file = result.file;
  }
  const verification = verifyRelationLedger(root);
  return {
    ok: true,
    action: 'relations',
    sub: 'ledger',
    written,
    file,
    ledger,
    counts: relationCounts(ledger.entries),
    verification,
  };
}

function verifyRelations(root) {
  const source = readRelationSource(root);
  const ledger = buildRelationLedger(root);
  const issues = [];
  const warnings = [];
  for (const error of source.errors || []) {
    issues.push({ code: error.code || 'RELATION_SOURCE_INVALID', id: error.id || null, message: error.message });
  }
  for (const warning of ledger.warnings || []) {
    if (warning.code === 'RELATION_SOURCE_MISSING') warnings.push(warning);
  }
  const seenKeys = new Map();
  for (const entry of source.relations) {
    if (entry.doc.status === 'retracted') continue;
    const key = relationKey(entry.doc);
    if (seenKeys.has(key)) {
      issues.push({ code: 'DUPLICATE_RELATION', id: entry.id, message: entry.id + ' duplicates ' + seenKeys.get(key) });
    } else {
      seenKeys.set(key, entry.id);
    }
  }
  for (const entry of ledger.entries) {
    if (entry.status === 'stale') {
      warnings.push({ code: 'RELATION_STALE', id: entry.id, message: entry.id + ' is stale: ' + (entry.staleReason || 'unknown') });
    }
  }
  const ledgerCheck = verifyRelationLedger(root);
  if (ledgerCheck.present && !ledgerCheck.fresh) {
    warnings.push({ code: 'LEDGER_STALE', message: 'relation ledger cache is stale (run "workspace relations ledger --apply")' });
  }
  return {
    ok: issues.length === 0,
    action: 'relations',
    sub: 'verify',
    workspace: ledger.workspace,
    sourcePresent: source.present,
    sourceDigest: source.digest,
    ledgerVersion: ledger.ledgerVersion,
    entries: ledger.entries.length,
    issues,
    warnings,
    ledger: ledgerCheck,
  };
}

function addRelation(root, input = {}, options = {}) {
  const manifest = readManifest(root);
  const source = readRelationSource(root);
  if (source.errors.length > 0) {
    throw relationError('RELATION_SOURCE_INVALID', 'relation source has errors: ' + source.errors.map((e) => e.code).join(', '));
  }
  const from = input.from && typeof input.from === 'object' ? input.from : parseEndpointInput(input.from);
  const to = input.to && typeof input.to === 'object' ? input.to : parseEndpointInput(input.to);
  if (!input.type) throw relationError('MISSING_ARGUMENT', 'relation type is required');
  const basis = input.basis || 'explicit';
  const status = input.status || (basis === 'explicit' || basis === 'structural' ? 'confirmed' : 'proposed');
  const policy = pinPolicyFor({ type: input.type });
  if (input.pinPolicy !== undefined && input.pinPolicy !== null && input.pinPolicy !== policy) {
    throw relationError('PIN_POLICY_FIXED', 'pin policy is derived from relation type (' + policy + '); create a new relation with supersedes to change interpretation');
  }
  const { apply, approve } = applyGate(options);
  const approvedBy = input.approvedBy !== undefined
    ? input.approvedBy
    : (basis === 'explicit' && status === 'confirmed' ? 'user:cli' : null);
  const doc = canonicalRelationDoc({
    schema: 'relation-source/v1',
    from,
    to,
    type: input.type,
    basis,
    status,
    evidence: anchorsForOptions(root, manifest, { evidence: input.evidence }),
    approvedBy,
    validFrom: input.validFrom || null,
    supersedes: input.supersedes || null,
  });
  assertValidDoc(doc);
  assertEndpointsExist(root, manifest, doc);

  const working = cloneRelations(source.relations);
  if (doc.supersedes) {
    const old = findRelation(working, doc.supersedes);
    if (!old) throw relationError('UNKNOWN_SUPERSEDES', 'supersedes unknown relation: ' + doc.supersedes);
    if (old.doc.status === 'retracted') throw relationError('SUPERSEDES_RETRACTED', 'cannot supersede a retracted relation: ' + doc.supersedes);
    old.doc.status = 'retracted';
  }
  const duplicate = findDuplicate(working, doc, doc.supersedes || null);
  if (duplicate) throw relationError('DUPLICATE_RELATION', 'an equivalent active relation already exists: ' + duplicate.id);
  const id = nextRelationId(working);
  const entry = { id, doc };
  working.push(entry);
  const preview = previewOf(root, source, working, { relation: { id, doc }, supersedes: doc.supersedes || null });

  if (!apply) {
    return { ok: true, action: 'relations', sub: 'add', applied: false, approved: false, preview };
  }
  const written = writeRelationSource(root, working);
  return {
    ok: true,
    action: 'relations',
    sub: 'add',
    applied: true,
    approved: approve,
    file: written.file,
    sourceDigest: written.digest,
    relation: { id, doc },
  };
}

function loadMutable(root) {
  const manifest = readManifest(root);
  const source = readRelationSource(root);
  if (source.errors.length > 0) {
    throw relationError('RELATION_SOURCE_INVALID', 'relation source has errors: ' + source.errors.map((e) => e.code).join(', '));
  }
  return { manifest, source, working: cloneRelations(source.relations) };
}

function confirmRelation(root, id, input = {}, options = {}) {
  const { manifest, source, working } = loadMutable(root);
  const entry = findRelation(working, id);
  if (!entry) throw relationError('RELATION_NOT_FOUND', 'relation not found: ' + id);
  if (entry.doc.status === 'retracted') throw relationError('RETRACTED_TERMINAL', id + ' is retracted (terminal)');
  const ledger = buildRelationLedger(root);
  const evaluated = ledger.entries.find((item) => item.id === id);
  const effective = evaluated ? evaluated.status : entry.doc.status;
  if (effective === 'stale' || entry.doc.status === 'stale') {
    throw relationError('STALE_REQUIRES_REBIND', id + ' is stale; use rebind to create a new confirmation record');
  }
  if (entry.doc.status === 'confirmed') throw relationError('ALREADY_CONFIRMED', id + ' is already confirmed');
  const { apply, approve } = applyGate(options);
  entry.doc.status = 'confirmed';
  if (!entry.doc.approvedBy) entry.doc.approvedBy = input.approvedBy || 'user:cli';
  if (input.validFrom) entry.doc.validFrom = input.validFrom;
  assertValidDoc(entry.doc);
  assertEndpointsExist(root, manifest, entry.doc);
  const preview = previewOf(root, source, working, { relation: { id, doc: entry.doc } });
  if (!apply) {
    return { ok: true, action: 'relations', sub: 'confirm', applied: false, approved: false, preview };
  }
  const written = writeRelationSource(root, working);
  return {
    ok: true,
    action: 'relations',
    sub: 'confirm',
    applied: true,
    approved: approve,
    file: written.file,
    sourceDigest: written.digest,
    relation: { id, doc: entry.doc },
  };
}

function retractRelation(root, id, input = {}, options = {}) {
  const { source, working } = loadMutable(root);
  const entry = findRelation(working, id);
  if (!entry) throw relationError('RELATION_NOT_FOUND', 'relation not found: ' + id);
  if (entry.doc.status === 'retracted') throw relationError('ALREADY_RETRACTED', id + ' is already retracted');
  const { apply, approve } = applyGate(options);
  entry.doc.status = 'retracted';
  assertValidDoc(entry.doc);
  const preview = previewOf(root, source, working, { relation: { id, doc: entry.doc } });
  if (!apply) {
    return { ok: true, action: 'relations', sub: 'retract', applied: false, approved: false, preview };
  }
  const written = writeRelationSource(root, working);
  return {
    ok: true,
    action: 'relations',
    sub: 'retract',
    applied: true,
    approved: approve,
    file: written.file,
    sourceDigest: written.digest,
    relation: { id, doc: entry.doc },
  };
}

function rebindRelation(root, id, input = {}, options = {}) {
  const { manifest, source, working } = loadMutable(root);
  const old = findRelation(working, id);
  if (!old) throw relationError('RELATION_NOT_FOUND', 'relation not found: ' + id);
  const ledger = buildRelationLedger(root);
  const evaluated = ledger.entries.find((item) => item.id === id);
  const effective = evaluated ? evaluated.status : old.doc.status;
  if (effective !== 'stale') {
    throw relationError('NOT_STALE', id + ' is ' + effective + '; rebind only applies to stale relations');
  }
  if (!input.from || !input.to) {
    throw relationError('MISSING_ARGUMENT', 'rebind requires new from and to endpoints based on the current snapshot');
  }
  const from = input.from && typeof input.from === 'object' ? input.from : parseEndpointInput(input.from);
  const to = input.to && typeof input.to === 'object' ? input.to : parseEndpointInput(input.to);
  const basis = input.basis || 'explicit';
  const doc = canonicalRelationDoc({
    schema: 'relation-source/v1',
    from,
    to,
    type: input.type || old.doc.type,
    basis,
    status: 'confirmed',
    evidence: anchorsForOptions(root, manifest, { evidence: input.evidence }),
    approvedBy: input.approvedBy || 'user:cli',
    validFrom: input.validFrom || null,
    supersedes: id,
  });
  assertValidDoc(doc);
  assertEndpointsExist(root, manifest, doc);
  const { apply, approve } = applyGate(options);
  old.doc.status = 'retracted';
  const newId = nextRelationId(working);
  working.push({ id: newId, doc });
  const preview = previewOf(root, source, working, { relation: { id: newId, doc }, supersedes: id });
  if (!apply) {
    return { ok: true, action: 'relations', sub: 'rebind', applied: false, approved: false, preview };
  }
  const written = writeRelationSource(root, working);
  return {
    ok: true,
    action: 'relations',
    sub: 'rebind',
    applied: true,
    approved: approve,
    file: written.file,
    sourceDigest: written.digest,
    relation: { id: newId, doc },
    supersedes: id,
  };
}

module.exports = {
  relationError,
  parseEndpointInput,
  relationCounts,
  listRelations,
  ledgerRelations,
  verifyRelations,
  addRelation,
  confirmRelation,
  retractRelation,
  rebindRelation,
};
