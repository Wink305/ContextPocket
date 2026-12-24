'use strict';

/** 证明包离线验证内核（proof-packet/v1，experimental）。只依赖 Node 内置 crypto，不读口袋/缓存。 */
const crypto = require('crypto');
const HASH = /^sha256:[0-9a-f]{64}$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
const TASK = /^task_[0-9a-f]{12}$/, FRAME = /^frame_[0-9a-f]{24}$/, KEYID = /^ed25519:[0-9a-f]{16}$/, B64U = /^[A-Za-z0-9_-]+$/;
const REDACT_REASONS = ['pii', 'secret', 'third-party', 'policy'];
const NODE_TYPES = ['Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision', 'Commit', 'Test', 'Workflow', 'Symbol', 'Hypothesis', 'Impact', 'Rule', 'Conflict'];
const EDGE_TYPES = ['affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates', 'supersedes', 'corrects', 'implements', 'assumed-in', 'declared', 'hypothetical', 'predicts', 'conflicts-with'];
const STATUSES = ['active', 'ended', 'corrected', 'superseded', 'uncertain', 'draft', 'stale', 'declared', 'unverified', 'unresolved', 'blocked', 'hypothetical', 'retracted', 'open', 'resolved', 'dismissed'];
const STRENGTHS = ['strong', 'weak', 'inferred', 'verified', 'unknown'];
const PACKET_FIELDS = ['packetVersion', 'graphSchema', 'workspaceSchema', 'canonicalization', 'graphRoot', 'leafCount', 'sourceGraphRoot', 'sourceLeafCount', 'createdAt', 'issuer', 'scope', 'selection', 'externalRefs', 'nodes', 'edges', 'proofs', 'redactions', 'frames', 'sessions', 'attestations', 'signature'];
const NODE_FIELDS = ['id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo', 'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label'];
const EDGE_FIELDS = ['from', 'to', 'type', 'source', 'evidenceStrength', 'scope', 'recordedAt', 'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance'];
const TIME_FIELDS = ['recordedAt', 'occurredAt', 'validFrom', 'validTo'];
const PROOF_FIELDS = ['schema', 'canonicalization', 'graphSchema', 'kind', 'nodeId', 'root', 'leafCount', 'index', 'leafHash', 'siblings'];
const EX_FIELDS = ['schema', 'canonicalization', 'graphSchema', 'kind', 'nodeId', 'root', 'leafCount', 'predecessor', 'successor'];
const V2_ONLY = ['graphRoot', 'leafCount', 'proofs', 'prevReceiptHash', 'kernel', 'canonicalization', 'projectionVersion', 'graphSchema', 'verification'];
const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex'), SIGN_DOMAIN = Buffer.from('ctxproof\u0000proof-packet/v1\u0000', 'utf8'), SEP = 0x1f;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
function isInt(v, min) { return Number.isInteger(v) && v >= (min === undefined ? 0 : min); }
function isStrArray(v) { if (!Array.isArray(v)) return false; for (const x of v) if (typeof x !== 'string') return false; return true; }
function isHash(v) { return typeof v === 'string' && HASH.test(v); }
function expectedDepth(n) { return n <= 1 ? 0 : Math.ceil(Math.log2(n)); }
function sha256(input) { return crypto.createHash('sha256').update(input).digest(); }
function digestStr(buf) { return 'sha256:' + buf.toString('hex'); }
function knownProfile(gs, cz) { return (gs === 'node-graph/v5' && cz === 'canonicalization/v3') || (gs === 'node-graph/v4' && cz === 'canonicalization/v2'); }
function whiteList(obj, allowed, where, add) { for (const key of Object.keys(obj)) if (allowed.indexOf(key) === -1) add('UNKNOWN_FIELD', (where ? where + ' ' : '') + 'unknown field ' + key); }

function cmpCP(a, b) {
  const l = String(a), r = String(b); let i = 0, j = 0;
  while (i < l.length && j < r.length) {
    const cl = l.codePointAt(i), cr = r.codePointAt(j);
    if (cl !== cr) return cl < cr ? -1 : 1;
    i += cl > 0xffff ? 2 : 1; j += cr > 0xffff ? 2 : 1;
  }
  return i === l.length && j === r.length ? 0 : (i === l.length ? -1 : 1);
}
function cmpEdge(a, b) { return cmpCP(a.from, b.from) || cmpCP(a.to, b.to) || cmpCP(a.type, b.type); }

function canonHead(tag, len) { const b = Buffer.alloc(7); b[0] = tag; b[1] = SEP; b.writeUInt32LE(len, 2); b[6] = SEP; return b; }

function writeCanon(value, out, stack) {
  if (value === null) { out.push(Buffer.from([0])); return; }
  const t = typeof value;
  if (t === 'boolean') { out.push(Buffer.from([value ? 2 : 1])); return; }
  if (t === 'number') {
    if (!Number.isInteger(value)) throw new Error('non-integer number');
    out.push(Buffer.from([3, SEP]), Buffer.from(BigInt(value).toString(10), 'ascii')); return;
  }
  if (t === 'string') {
    const bytes = Buffer.from(value.normalize('NFC'), 'utf8');
    out.push(canonHead(4, bytes.length), bytes); return;
  }
  if (t !== 'object' || stack.indexOf(value) !== -1) throw new Error('unsupported value or cycle');
  stack.push(value);
  if (Array.isArray(value)) {
    out.push(canonHead(5, value.length));
    for (const item of value) writeCanon(item, out, stack);
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error('non-plain object');
    const keys = Object.keys(value).sort();
    out.push(canonHead(6, keys.length));
    for (const key of keys) { writeCanon(key, out, stack); writeCanon(value[key], out, stack); }
  }
  stack.pop();
}

function canonicalBytes(value) { const out = []; writeCanon(value, out, []); return Buffer.concat(out); }
function bytesDigest(value) { return digestStr(sha256(canonicalBytes(value))); }

function normalizeTime(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && (DATE.test(value) || /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(value))) {
    const ms = Date.parse(value.replace(' ', 'T'));
    if (Number.isFinite(ms)) return Math.floor(ms / 86400000);
  }
  throw new Error('bad time field');
}


function projectRecord(record, fields, isNode) {
  if (!isObj(record)) throw new Error('record not object');
  for (const key of Object.keys(record)) if (fields.indexOf(key) === -1) throw new Error('unknown field ' + key);
  const out = {}, defaults = { scope: 'pocket', status: 'active', evidenceStrength: 'strong', span: 'intra' };
  for (const field of fields) {
    const v = record[field];
    if (v === undefined && ['id', 'type', 'from', 'to'].indexOf(field) !== -1) throw new Error('missing ' + field);
    if (TIME_FIELDS.indexOf(field) !== -1) out[field] = normalizeTime(v);
    else if (['provenance', 'source', 'legacyId', 'basis'].indexOf(field) !== -1) out[field] = v === undefined ? null : v;
    else out[field] = v === undefined ? (['contentHash', 'label'].indexOf(field) !== -1 ? '' : defaults[field]) : v;
  }
  if (!isNode && out.source === null) out.source = '';
  return out;
}

function computeLeaves(nodes, edges) {
  const outBy = new Map();
  for (const edge of edges) { if (!outBy.has(edge.from)) outBy.set(edge.from, []); outBy.get(edge.from).push(edge); }
  return nodes.slice().sort((a, b) => cmpCP(a.id, b.id)).map((node) => {
    const entries = (outBy.get(node.id) || []).map((e) => ({ to: e.to, type: e.type, digest: digestStr(sha256(Buffer.concat([Buffer.from([2]), canonicalBytes(projectRecord(e, EDGE_FIELDS, false))]))) }));
    entries.sort((a, b) => cmpCP(a.to, b.to) || cmpCP(a.type, b.type) || cmpCP(a.digest, b.digest));
    const bytes = canonicalBytes(projectRecord(node, NODE_FIELDS, true));
    return { id: node.id, hash: digestStr(sha256(Buffer.concat([Buffer.from([0]), bytes, canonicalBytes(entries.map((e) => e.digest))]))) };
  });
}

function merkleRootOf(hashes) {
  if (!hashes.length) return digestStr(sha256(Buffer.from([0])));
  let level = hashes.map((h) => Buffer.from(h.slice(7), 'hex'));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(sha256(Buffer.concat([Buffer.from([1]), level[i], level[i + 1 < level.length ? i + 1 : i]])));
    level = next;
  }
  return digestStr(level[0]);
}

function verifyPath(proof, root) {
  if (!isObj(proof) || !isInt(proof.index, 0) || !isHash(proof.leafHash) || !isStrArray(proof.siblings)) return false;
  for (const sib of proof.siblings) if (!isHash(sib)) return false;
  let hash = Buffer.from(proof.leafHash.slice(7), 'hex'), pos = proof.index;
  for (const sib of proof.siblings) {
    const sb = Buffer.from(sib.slice(7), 'hex'), left = pos % 2 === 0 ? hash : sb, right = pos % 2 === 0 ? sb : hash;
    hash = sha256(Buffer.concat([Buffer.from([1]), left, right])); pos = Math.floor(pos / 2);
  }
  return digestStr(hash) === root;
}

function verifyInnerInclusion(p, root, leafCount) {
  if (!isObj(p) || (p.kind !== undefined && p.kind !== 'inclusion') || (p.root !== undefined && p.root !== root)) return false;
  if (!isInt(p.index, 0) || p.index >= leafCount || !Array.isArray(p.siblings) || p.siblings.length !== expectedDepth(leafCount)) return false;
  return verifyPath(p, root);
}

function verifyExclusion(ex, targetId, root, leafCount) {
  const pred = ex.predecessor, succ = ex.successor;
  if (pred === undefined || succ === undefined || (pred === null && succ === null)) return false;
  if (pred !== null && (!verifyInnerInclusion(pred, root, leafCount) || !isStr(pred.nodeId) || cmpCP(pred.nodeId, targetId) >= 0)) return false;
  if (succ !== null && (!verifyInnerInclusion(succ, root, leafCount) || !isStr(succ.nodeId) || cmpCP(succ.nodeId, targetId) <= 0)) return false;
  if (pred && succ && (succ.index !== pred.index + 1 || cmpCP(pred.nodeId, succ.nodeId) >= 0)) return false;
  return (pred !== null || succ.index === 0) && (succ !== null || pred.index === leafCount - 1);
}

function verifyArtifact(a, root, leafCount) {
  if (!isObj(a) || a.schema !== 'graph-proof/v1' || a.root !== root || a.leafCount !== leafCount || !knownProfile(a.graphSchema, a.canonicalization)) return false;
  if (a.kind === 'inclusion') return isHash(a.leafHash) && verifyInnerInclusion(a, root, leafCount);
  return a.kind === 'exclusion' && isStr(a.nodeId) && verifyExclusion(a, a.nodeId, root, leafCount);
}

function hasFloat(value) {
  if (typeof value === 'number') return !Number.isInteger(value);
  if (Array.isArray(value)) return Array.from(value).some(hasFloat);
  return isObj(value) && Object.keys(value).some((k) => hasFloat(value[k]));
}

function verifyReceiptOffline(receipt, add) {
  if (!isObj(receipt)) { add('FIELD_TYPE', 'receipt must be an object'); return; }
  if (receipt.schema !== 'contextpocket-receipt/v1') { add('SCHEMA_MISMATCH', 'receipt.schema invalid'); return; }
  if (!isHash(receipt.bodySha256) || !isStr(receipt.snapshotId) || !isStr(receipt.memoryDigest) || ['GO', 'ASK', 'STOP'].indexOf(receipt.verdict) === -1) add('FIELD_TYPE', 'receipt v1 fields invalid');
  if (receipt.v === undefined || receipt.v === 1) {
    for (const key of V2_ONLY) if (Object.prototype.hasOwnProperty.call(receipt, key)) { add('PROOF_INVALID', 'v1 receipt carries v2-only field ' + key); break; }
    return;
  }
  if (receipt.v !== 2) { add('SCHEMA_MISMATCH', 'unknown receipt v ' + receipt.v); return; }
  if (receipt.kernel !== 'v2' || !knownProfile(receipt.graphSchema, receipt.canonicalization) || receipt.projectionVersion !== receipt.graphSchema) { add('SCHEMA_MISMATCH', 'receipt v2 profile/kernel invalid'); return; }
  if (!isHash(receipt.graphRoot) || !isInt(receipt.leafCount, 0) || !Array.isArray(receipt.proofs)) { add('FIELD_TYPE', 'receipt v2 graph fields invalid'); return; }
  for (const proof of receipt.proofs) if (!verifyArtifact(proof, receipt.graphRoot, receipt.leafCount)) { add('PROOF_INVALID', 'receipt proof failed against receipt.graphRoot'); return; }
}

function normalizePin(pin) {
  if (!pin) return null;
  if (typeof pin === 'object') return pin.publicKey || pin.keyId ? { publicKey: pin.publicKey && String(pin.publicKey), keyId: pin.keyId && String(pin.keyId) } : null;
  const text = String(pin).trim();
  if (KEYID.test(text)) return { keyId: text };
  const b64 = text.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (/^[A-Za-z0-9_-]{43}$/.test(b64)) return { publicKey: b64 };
  return /^[0-9a-f]{64}$/.test(text) ? { publicKey: Buffer.from(text, 'hex').toString('base64url') } : null;
}

function verifyPayloadItem(item, spec, add) {
  const { where, idKey, idRe, schema } = spec;
  if (!isObj(item) || !isObj(item.body)) { add('FIELD_TYPE', where + ' needs body object'); return null; }
  whiteList(item, [idKey, 'schema', 'body', 'digest'], where, add);
  if (typeof item[idKey] !== 'string' || !idRe.test(item[idKey])) add('BAD_ID', where + '.' + idKey + ' invalid');
  if (item.schema !== schema) add('SCHEMA_MISMATCH', where + '.schema invalid');
  if (!isHash(item.digest)) add('BAD_HASH', where + '.digest invalid');
  else {
    try { if (bytesDigest(item.body) !== item.digest) add('PAYLOAD_DIGEST', where + '.digest does not match body'); }
    catch (e) { add('PAYLOAD_DIGEST', where + '.body not canonicalizable'); return null; }
  }
  if (item.body[idKey] !== undefined && item.body[idKey] !== item[idKey]) add('PAYLOAD_DIGEST', where + ' body.' + idKey + ' mismatch');
  return item.body;
}

function verifyProofPacket(doc, options = {}) {
  const errors = [], checks = [];
  const add = (code, message) => errors.push({ code, message });
  const step = (name, fn) => { const before = errors.length; try { fn(); } catch (e) { add('PROOF_INVALID', name + ' check error: ' + e.message); } if (errors.length === before) checks.push(name); };

  step('format', () => {
    if (!isObj(doc)) { add('NOT_OBJECT', 'proof packet must be a plain object'); return; }
    whiteList(doc, PACKET_FIELDS, '', add);
    if (hasFloat(doc)) add('FIELD_TYPE', 'floats are not allowed in proof packets');
    if (doc.packetVersion !== 'proof-packet/v1') add('PACKET_VERSION', 'packetVersion must be proof-packet/v1');
    if (doc.graphSchema !== 'node-graph/v5' || doc.workspaceSchema !== 'workspace-graph/v6' || doc.canonicalization !== 'canonicalization/v3') add('SCHEMA_MISMATCH', 'packet schema versions mismatch');
    if (!isHash(doc.graphRoot)) add('BAD_HASH', 'graphRoot must be sha256');
    if (!isInt(doc.leafCount, 0)) add('FIELD_TYPE', 'leafCount must be non-negative integer');
    if (doc.sourceGraphRoot !== null && !isHash(doc.sourceGraphRoot)) add('BAD_HASH', 'sourceGraphRoot must be sha256 or null');
    if (doc.sourceLeafCount !== null && !isInt(doc.sourceLeafCount, 0)) add('FIELD_TYPE', 'sourceLeafCount must be integer or null');
    if (typeof doc.createdAt !== 'string' || !ISO.test(doc.createdAt) || !Number.isFinite(Date.parse(doc.createdAt))) add('BAD_TIME', 'createdAt must be ISO-8601 with zone');
    if (!isObj(doc.issuer)) add('MISSING_FIELD', 'issuer required');
    else {
      whiteList(doc.issuer, ['actorId', 'displayName', 'workspace', 'pockets'], 'issuer', add);
      if (!isStr(doc.issuer.actorId) || !isStr(doc.issuer.displayName) || !isStr(doc.issuer.workspace) || !isStrArray(doc.issuer.pockets) || doc.issuer.pockets.length === 0) add('BAD_ISSUER', 'issuer fields invalid');
    }
    if (!isObj(doc.scope)) add('MISSING_FIELD', 'scope required');
    else {
      const sc = doc.scope, asOfOk = sc.asOf === null || (typeof sc.asOf === 'string' && DATE.test(sc.asOf) && new Date(sc.asOf + 'T00:00:00Z').toISOString().slice(0, 10) === sc.asOf);
      whiteList(sc, ['pockets', 'asOf', 'includeDerived', 'trustDomains'], 'scope', add);
      if (!isStrArray(sc.pockets) || sc.pockets.length === 0 || !asOfOk || typeof sc.includeDerived !== 'boolean' || !isStrArray(sc.trustDomains)) add('BAD_SCOPE', 'scope fields invalid');
    }
    if (!isObj(doc.selection)) add('MISSING_FIELD', 'selection required');
    else {
      const s = doc.selection, b = isObj(s.budget) ? s.budget : {};
      whiteList(s, ['policy', 'roots', 'queryDigest', 'maxHops', 'budget', 'trimmed'], 'selection', add);
      if (isObj(s.budget)) whiteList(b, ['maxNodes', 'maxEdges'], 'selection.budget', add);
      if (s.policy !== 'minimal-sufficient-subgraph/v1' || !isStrArray(s.roots) || s.roots.length === 0 || !isHash(s.queryDigest) || !isInt(s.maxHops, 0) || !Array.isArray(s.trimmed)) add('BAD_SELECTION', 'selection fields invalid');
      if (!isInt(b.maxNodes, 0) || !isInt(b.maxEdges, 0)) add('BAD_SELECTION', 'selection.budget invalid');
    }
  });

  const nodes = isObj(doc) && Array.isArray(doc.nodes) ? doc.nodes : [];
  const edges = isObj(doc) && Array.isArray(doc.edges) ? doc.edges : [];
  const nodeIds = new Set(), extIds = new Set(), redactedIds = new Set();
  let computedRoot = null, computedCount = -1, leafHashById = new Map(), sortedIds = [];

  step('graph', () => {
    if (!isObj(doc)) return;
    if (!Array.isArray(doc.nodes)) { add('FIELD_TYPE', 'nodes must be an array'); return; }
    nodes.forEach((node, i) => {
      const where = 'nodes[' + i + ']';
      if (!isObj(node)) { add('FIELD_TYPE', where + ' must be object'); return; }
      whiteList(node, NODE_FIELDS, where, add);
      for (const key of NODE_FIELDS) if (!(key in node)) add('MISSING_FIELD', where + ' missing ' + key);
      if (!isStr(node.id)) add('MISSING_FIELD', where + '.id required');
      else {
        if (nodeIds.has(node.id)) add('DUPLICATE_NODE', where + ' duplicate id ' + node.id);
        if (i > 0 && isObj(nodes[i - 1]) && cmpCP(nodes[i - 1].id, node.id) >= 0) add('NODE_ORDER', where + ' not sorted by id');
        nodeIds.add(node.id);
      }
      if (NODE_TYPES.indexOf(node.type) === -1 || STATUSES.indexOf(node.status) === -1 || STRENGTHS.indexOf(node.evidenceStrength) === -1) add('SCHEMA_MISMATCH', where + ' enum field invalid');
      if (!isHash(node.contentHash)) add('BAD_HASH', where + '.contentHash must be sha256');
      if (typeof node.label !== 'string' || !isStr(node.scope) || node.scope === 'intra' || node.scope === 'cross') add('FIELD_TYPE', where + ' label/scope invalid');
    });
    const extList = doc.externalRefs === undefined ? [] : doc.externalRefs;
    if (!Array.isArray(extList)) add('FIELD_TYPE', 'externalRefs must be array');
    else extList.forEach((r) => {
      if (!isObj(r) || !isStr(r.id) || !isStr(r.kind) || !isStr(r.reason)) add('FIELD_TYPE', 'externalRefs entry invalid');
      else { whiteList(r, ['id', 'kind', 'reason'], 'externalRefs', add); extIds.add(r.id); }
    });
    if (!Array.isArray(doc.edges)) { add('FIELD_TYPE', 'edges must be an array'); return; }
    const edgeKeys = new Set();
    edges.forEach((edge, i) => {
      const where = 'edges[' + i + ']';
      if (!isObj(edge)) { add('FIELD_TYPE', where + ' must be object'); return; }
      whiteList(edge, EDGE_FIELDS, where, add);
      for (const key of EDGE_FIELDS) if (!(key in edge)) add('MISSING_FIELD', where + ' missing ' + key);
      if (!isStr(edge.from) || !isStr(edge.to)) add('MISSING_FIELD', where + ' needs from/to');
      if (EDGE_TYPES.indexOf(edge.type) === -1 || STRENGTHS.indexOf(edge.evidenceStrength) === -1) add('SCHEMA_MISMATCH', where + ' enum invalid');
      if (typeof edge.source !== 'string' || ['intra', 'cross'].indexOf(edge.span) === -1) add('FIELD_TYPE', where + ' source/span invalid');
      const key = [edge.from, edge.to, edge.type].join('\u0000');
      if (edgeKeys.has(key)) add('DUPLICATE_EDGE', where + ' duplicate edge');
      edgeKeys.add(key);
      if (i > 0 && isObj(edges[i - 1]) && cmpEdge(edges[i - 1], edge) >= 0) add('EDGE_ORDER', where + ' not sorted');
      if (typeof edge.from === 'string' && !nodeIds.has(edge.from) && !extIds.has(edge.from)) add('EDGE_DANGLING', where + '.from not in nodes/externalRefs');
      if (typeof edge.to === 'string' && !nodeIds.has(edge.to) && !extIds.has(edge.to)) add('EDGE_DANGLING', where + '.to not in nodes/externalRefs');
    });
    try {
      const leaves = computeLeaves(nodes, edges);
      computedRoot = merkleRootOf(leaves.map((l) => l.hash)); computedCount = leaves.length;
      leafHashById = new Map(leaves.map((l) => [l.id, l.hash])); sortedIds = leaves.map((l) => l.id);
    } catch (e) { add('FIELD_TYPE', 'node/edge canonicalization failed: ' + e.message); return; }
    if (computedRoot !== doc.graphRoot || computedCount !== doc.leafCount) add('PROOF_INVALID', 'recomputed graphRoot/leafCount does not match packet');
  });

  step('inclusion', () => {
    if (!isObj(doc)) return;
    if (!Array.isArray(doc.proofs)) { add('FIELD_TYPE', 'proofs must be array'); return; }
    const seen = new Set();
    doc.proofs.forEach((p, i) => {
      const where = 'proofs[' + i + ']';
      if (!isObj(p)) { add('FIELD_TYPE', where + ' must be object'); return; }
      whiteList(p, ['kind', 'nodeId', 'artifact'], where, add);
      if (p.kind !== 'inclusion' || !isStr(p.nodeId) || !nodeIds.has(p.nodeId) || seen.has(p.nodeId)) add('PROOF_MISMATCH', where + ' invalid or duplicate nodeId');
      else seen.add(p.nodeId);
      const a = p.artifact;
      if (!isObj(a)) { add('PROOF_INVALID', where + '.artifact missing'); return; }
      whiteList(a, PROOF_FIELDS, where + ' artifact', add);
      if (a.schema !== 'graph-proof/v1' || a.kind !== 'inclusion' || a.canonicalization !== 'canonicalization/v3' || a.graphSchema !== 'node-graph/v5') add('PROOF_INVALID', where + ' artifact schema/profile invalid');
      if (a.nodeId !== p.nodeId || a.root !== doc.graphRoot || a.leafCount !== doc.leafCount) add('PROOF_INVALID', where + ' artifact node/root/leafCount mismatch');
      if (!isInt(a.index, 0) || !isInt(a.leafCount, 0) || a.index >= a.leafCount || !isHash(a.leafHash) || !isStrArray(a.siblings) || a.siblings.length !== expectedDepth(a.leafCount)) { add('PROOF_INVALID', where + ' artifact index/leafHash/siblings invalid'); return; }
      if (sortedIds[a.index] !== p.nodeId || leafHashById.get(p.nodeId) !== a.leafHash || !verifyPath(a, doc.graphRoot)) add('PROOF_INVALID', where + ' proof path/leaf binding failed');
    });
    for (const id of nodeIds) if (!seen.has(id)) add('PROOF_MISSING', 'node ' + id + ' has no inclusion proof');
  });

  step('exclusion', () => {
    if (!isObj(doc) || !Array.isArray(doc.redactions)) { if (isObj(doc)) add('FIELD_TYPE', 'redactions must be array'); return; }
    doc.redactions.forEach((r, i) => {
      const where = 'redactions[' + i + ']';
      if (!isObj(r)) { add('FIELD_TYPE', where + ' must be object'); return; }
      whiteList(r, ['nodeId', 'reason', 'exclusionProof'], where, add);
      if (!isStr(r.nodeId)) add('MISSING_FIELD', where + '.nodeId required');
      else { if (nodeIds.has(r.nodeId) || redactedIds.has(r.nodeId)) add('REDACTION_LEAK', where + ' redacted node present or duplicate'); redactedIds.add(r.nodeId); }
      if (REDACT_REASONS.indexOf(r.reason) === -1) add('FIELD_TYPE', where + '.reason invalid');
      const ex = r.exclusionProof;
      if (!isObj(ex)) { add('EXCLUSION_INVALID', where + '.exclusionProof missing'); return; }
      whiteList(ex, EX_FIELDS, where + ' exclusion', add);
      if (ex.schema !== 'graph-proof/v1' || ex.kind !== 'exclusion' || ex.canonicalization !== 'canonicalization/v3' || ex.graphSchema !== 'node-graph/v5' || ex.nodeId !== r.nodeId || ex.root !== doc.graphRoot || ex.leafCount !== doc.leafCount) add('EXCLUSION_INVALID', where + '.exclusionProof metadata mismatch');
      else if (!verifyExclusion(ex, r.nodeId, doc.graphRoot, doc.leafCount)) add('EXCLUSION_INVALID', where + ' non-inclusion proof does not verify');
    });
    for (const edge of edges) if (isObj(edge) && (redactedIds.has(edge.from) || redactedIds.has(edge.to))) add('REDACTION_LEAK', 'edge references redacted node');
  });

  step('payload', () => {
    if (!isObj(doc)) return;
    if (!Array.isArray(doc.frames)) add('FIELD_TYPE', 'frames must be array');
    else doc.frames.forEach((item, i) => {
      const where = 'frames[' + i + ']';
      const body = verifyPayloadItem(item, { where, idKey: 'frameId', idRe: FRAME, schema: 'context-frame/v1' }, add);
      if (!body) return;
      if (body.snapshot && isStr(body.snapshot.graphRoot) && doc.sourceGraphRoot && body.snapshot.graphRoot !== doc.sourceGraphRoot) add('PAYLOAD_DIGEST', where + ' frame snapshot root differs from sourceGraphRoot');
      if (Array.isArray(body.pages)) body.pages.forEach((page, pi) => {
        if (!isObj(page)) { add('FIELD_TYPE', where + '.pages[' + pi + '] invalid'); return; }
        if (page.anchor !== undefined && page.anchor !== null && (!isObj(page.anchor) || (page.anchor.sourceHash !== undefined && !isHash(page.anchor.sourceHash)) || (page.anchor.nodeId !== undefined && !nodeIds.has(page.anchor.nodeId)))) add('PAYLOAD_DIGEST', where + ' page anchor unresolved');
        if (Array.isArray(page.obligationIds) && Array.isArray(body.obligations) && body.obligations.length > 0) for (const oid of page.obligationIds) if (!body.obligations.some((o) => isObj(o) && o.id === oid)) add('PAYLOAD_DIGEST', where + ' page obligation unresolved');
      });
    });
    if (!Array.isArray(doc.sessions)) add('FIELD_TYPE', 'sessions must be array');
    else doc.sessions.forEach((item, i) => verifyPayloadItem(item, { where: 'sessions[' + i + ']', idKey: 'taskId', idRe: TASK, schema: 'session-capsule/v1' }, add));
    if (!isObj(doc.attestations)) { add('MISSING_FIELD', 'attestations required'); return; }
    whiteList(doc.attestations, ['coverage', 'receipts'], 'attestations', add);
    const cov = doc.attestations.coverage;
    if (cov !== null && !isObj(cov)) add('FIELD_TYPE', 'attestations.coverage must be null or object');
    else if (cov && Array.isArray(cov.coveredBy) && isObj(cov.snapshot) && isHash(cov.snapshot.graphRoot)) {
      if (doc.sourceGraphRoot && cov.snapshot.graphRoot !== doc.sourceGraphRoot) add('PAYLOAD_DIGEST', 'coverage bound to different sourceGraphRoot');
      for (const row of cov.coveredBy) {
        const proof = isObj(row) ? row.proof : null;
        if (!isObj(proof) || !isInt(proof.index, 0) || proof.index >= cov.snapshot.leafCount || !verifyInnerInclusion(proof, cov.snapshot.graphRoot, cov.snapshot.leafCount)) { add('PROOF_INVALID', 'coverage coveredBy proof failed'); break; }
      }
    }
    if (!Array.isArray(doc.attestations.receipts)) add('FIELD_TYPE', 'attestations.receipts must be array');
    else doc.attestations.receipts.forEach((receipt) => verifyReceiptOffline(receipt, add));
  });

  let sigCryptoOk = false, signed = false;
  step('signature', () => {
    if (!isObj(doc) || doc.signature === undefined) return;
    signed = true;
    const sig = doc.signature;
    if (!isObj(sig)) { add('BAD_SIGNATURE', 'signature must be object'); return; }
    whiteList(sig, ['alg', 'keyId', 'publicKey', 'sig'], 'signature', add);
    if (sig.alg !== 'Ed25519' || typeof sig.keyId !== 'string' || !KEYID.test(sig.keyId)) { add('BAD_SIGNATURE', 'signature alg/keyId invalid'); return; }
    if (typeof sig.publicKey !== 'string' || !B64U.test(sig.publicKey) || sig.publicKey.length !== 43 || Buffer.from(sig.publicKey, 'base64url').length !== 32) { add('BAD_SIGNATURE', 'signature.publicKey invalid'); return; }
    if (typeof sig.sig !== 'string' || !B64U.test(sig.sig) || sig.sig.length !== 86 || Buffer.from(sig.sig, 'base64url').length !== 64) { add('BAD_SIGNATURE', 'signature.sig shape invalid'); return; }
    const rawPub = Buffer.from(sig.publicKey, 'base64url');
    if ('ed25519:' + sha256(rawPub).toString('hex').slice(0, 16) !== sig.keyId) { add('BAD_SIGNATURE', 'signature.keyId does not match publicKey'); return; }
    const unsigned = Object.assign({}, doc);
    delete unsigned.signature;
    const input = Buffer.concat([SIGN_DOMAIN, canonicalBytes(unsigned)]);
    sigCryptoOk = crypto.verify(null, input, crypto.createPublicKey({ key: Buffer.concat([ED_SPKI, rawPub]), format: 'der', type: 'spki' }), Buffer.from(sig.sig, 'base64url'));
    if (!sigCryptoOk) add('SIGNATURE_INVALID', 'Ed25519 signature does not verify over unsigned packet');
  });

  const pin = normalizePin(options.pin || options.key);
  let trust = 'unsigned';
  if (signed) {
    if (errors.length > 0 || !sigCryptoOk) trust = 'untrusted';
    else if (pin) {
      if ((pin.publicKey && pin.publicKey !== doc.signature.publicKey) || (pin.keyId && pin.keyId !== doc.signature.keyId)) { add('SIGNATURE_INVALID', 'signer key does not match pinned key (--key mismatch)'); trust = 'untrusted'; }
      else trust = 'pinned';
    } else trust = 'self-signed';
  }
  const ok = errors.length === 0;
  return { ok, signed, trust, okForTrust: ok && trust === 'pinned', signer: signed && doc.signature ? (doc.signature.keyId || null) : null, checks, errors };
}

function exitCodeFor(result) {
  if (!result || !result.ok) return 1;
  return result.trust === 'pinned' ? 0 : 2;
}

module.exports = { verifyProofPacket, exitCodeFor, canonicalBytes, bytesDigest, computeLeaves, merkleRootOf };
