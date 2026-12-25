'use strict';

/**
 * ContextPocket 4.0 M3 — Agent Cap v1（agent-cap/v1）
 *
 * 能力令牌（MemCap）：协调元数据，不入真相；委托只能收窄，不能放大；
 * 每个执行点默认拒绝、每点重验。签名域分离前缀 `CP-CAP-V1\n`。
 *
 * 契约：docs/contracts/agent-cap.v1.md
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');
const { withLock, writeAtomic, ensureDir } = require('./io');

const CAP_SCHEMA = 'agent-cap/v1';
const SIGNATURE_DOMAIN = 'CP-CAP-V1\n';
const REVOCATION_SIGN_DOMAIN = 'CP-REVOCATION-V1\n';
const CAP_ROLES = ['researcher', 'implementer', 'reviewer', 'tester'];
const TRUST_LEVELS = ['self', 'team', 'external', 'imported', 'untrusted'];
const TRUST_RANK = { self: 4, team: 3, external: 2, imported: 1, untrusted: 0 };
const EXECUTION_POINTS = ['EP-READ', 'EP-WRITE', 'EP-MERGE', 'EP-APPROVE', 'EP-IMPORT', 'EP-DELEGATE', 'EP-REVOKE'];
const REDLINE_FILES = ['absolute.md', 'knowledge.md', 'decisions.md'];
const GENESIS_HASH = '0'.repeat(64);

const CAP_FIELDS = ['schema', 'capId', 'parentCapId', 'leaseId', 'issuer', 'subject', 'taskId', 'scope', 'trust', 'budget', 'validity', 'base', 'caveats', 'revocation', 'createdAt', 'signature'];
const ACTOR_RE = /^(human_[0-9a-f]{8}|ag_[0-9a-f]{12})$/;
const AG_RE = /^ag_[0-9a-f]{12}$/;
const CAP_RE = /^cap_[0-9a-f]{16}$/;
const LEASE_RE = /^lease_[0-9a-f]{16}$/;
const TASK_RE = /^task_[0-9a-f]{12}$/;
const FRAME_RE = /^frame_[0-9a-f]{24}$/;
const KEYID_RE = /^ed25519:[0-9a-f]{16}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value, min) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

function isStr(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStrArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isIsoTime(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function safePath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.indexOf('\\') !== -1 || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  if (value.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  return true;
}

function addErr(errors, code, message) {
  errors.push({ code, message });
}

function fieldErrors(errors, doc, allowed) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(doc)) {
    if (!allowedSet.has(key)) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
  }
}

function validateSignatureShape(sig, errors, prefix) {
  if (!isObject(sig)) {
    addErr(errors, 'BAD_SIGNATURE', prefix + ' must be an object');
    return;
  }
  fieldErrors(errors, sig, ['alg', 'keyId', 'sig']);
  if (sig.alg !== 'Ed25519') addErr(errors, 'BAD_SIGNATURE', prefix + '.alg must be Ed25519');
  if (typeof sig.keyId !== 'string' || !KEYID_RE.test(sig.keyId)) addErr(errors, 'BAD_SIGNATURE', prefix + '.keyId invalid');
  if (typeof sig.sig !== 'string' || !BASE64URL_RE.test(sig.sig) || sig.sig.length !== 86) {
    addErr(errors, 'BAD_SIGNATURE', prefix + '.sig must be base64url 64 bytes');
  }
}

/** 契约形状校验：返回 [{code, message}]。 */
function validateAgentCap(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'agent cap must be an object');
    return errors;
  }
  fieldErrors(errors, doc, CAP_FIELDS);
  if (doc.schema !== CAP_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + CAP_SCHEMA);
  if (typeof doc.capId !== 'string' || !CAP_RE.test(doc.capId)) addErr(errors, 'BAD_ID', 'capId must be cap_<16hex>');
  if (doc.parentCapId !== null && (typeof doc.parentCapId !== 'string' || !CAP_RE.test(doc.parentCapId))) {
    addErr(errors, 'BAD_ID', 'parentCapId must be cap_ or null');
  }
  if (typeof doc.leaseId !== 'string' || !LEASE_RE.test(doc.leaseId)) addErr(errors, 'BAD_ID', 'leaseId must be lease_<16hex>');
  if (!isObject(doc.issuer)) addErr(errors, 'MISSING_FIELD', 'issuer required');
  else {
    fieldErrors(errors, doc.issuer, ['actorId', 'kind', 'keyId']);
    if (typeof doc.issuer.actorId !== 'string' || !ACTOR_RE.test(doc.issuer.actorId)) addErr(errors, 'BAD_ISSUER', 'issuer.actorId invalid');
    if (['human', 'agent'].indexOf(doc.issuer.kind) === -1) addErr(errors, 'BAD_ISSUER', 'issuer.kind invalid');
    else if (typeof doc.issuer.actorId === 'string') {
      const prefix = doc.issuer.actorId.indexOf('human_') === 0 ? 'human' : 'agent';
      if (prefix !== doc.issuer.kind) addErr(errors, 'BAD_ISSUER', 'issuer.kind does not match actorId prefix');
    }
    if (typeof doc.issuer.keyId !== 'string' || !KEYID_RE.test(doc.issuer.keyId)) addErr(errors, 'BAD_ISSUER', 'issuer.keyId invalid');
  }
  if (!isObject(doc.subject)) addErr(errors, 'MISSING_FIELD', 'subject required');
  else {
    fieldErrors(errors, doc.subject, ['agentId', 'actorId', 'role']);
    if (typeof doc.subject.agentId !== 'string' || !AG_RE.test(doc.subject.agentId)) addErr(errors, 'BAD_SUBJECT', 'subject.agentId invalid');
    if (doc.subject.actorId !== undefined && (typeof doc.subject.actorId !== 'string' || !AG_RE.test(doc.subject.actorId))) {
      addErr(errors, 'BAD_SUBJECT', 'subject.actorId invalid');
    }
    if (CAP_ROLES.indexOf(doc.subject.role) === -1) addErr(errors, 'BAD_SUBJECT', 'subject.role invalid');
  }
  if (typeof doc.taskId !== 'string' || !TASK_RE.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId invalid');
  if (!isObject(doc.scope)) addErr(errors, 'MISSING_FIELD', 'scope required');
  else {
    fieldErrors(errors, doc.scope, ['pockets', 'read', 'write', 'merge', 'readOnly']);
    if (!isStrArray(doc.scope.pockets) || doc.scope.pockets.length === 0) addErr(errors, 'BAD_PATH', 'scope.pockets must be non-empty strings');
    if (!isObject(doc.scope.read)) addErr(errors, 'MISSING_FIELD', 'scope.read required');
    else {
      fieldErrors(errors, doc.scope.read, ['pages', 'globs', 'exclude']);
      for (const key of ['pages', 'globs', 'exclude']) {
        if (!isStrArray(doc.scope.read[key])) addErr(errors, 'FIELD_TYPE', 'scope.read.' + key + ' must be strings');
      }
    }
    if (!isObject(doc.scope.write)) addErr(errors, 'MISSING_FIELD', 'scope.write required');
    else {
      fieldErrors(errors, doc.scope.write, ['shard', 'files', 'claims', 'eventTypes']);
      if (typeof doc.scope.write.shard !== 'string' || !safePath(doc.scope.write.shard)) addErr(errors, 'BAD_SHARD', 'scope.write.shard must be a safe path');
      for (const key of ['files', 'claims', 'eventTypes']) {
        if (!isStrArray(doc.scope.write[key])) addErr(errors, 'FIELD_TYPE', 'scope.write.' + key + ' must be strings');
      }
      if (isStrArray(doc.scope.write.files)) {
        for (const f of doc.scope.write.files) if (!safePath(f)) addErr(errors, 'BAD_PATH', 'scope.write.files must be safe paths: ' + f);
      }
      if (isObject(doc.subject) && typeof doc.subject.agentId === 'string' && typeof doc.scope.write.shard === 'string') {
        if (doc.scope.write.shard !== 'inbox/agents/' + doc.subject.agentId + '.md') {
          addErr(errors, 'BAD_SHARD', 'shard must be inbox/agents/<subject.agentId>.md');
        }
      }
    }
    if (!isObject(doc.scope.merge)) addErr(errors, 'MISSING_FIELD', 'scope.merge required');
    else {
      fieldErrors(errors, doc.scope.merge, ['allow', 'targets', 'requiresApproval']);
      if (typeof doc.scope.merge.allow !== 'boolean' || typeof doc.scope.merge.requiresApproval !== 'boolean') {
        addErr(errors, 'FIELD_TYPE', 'scope.merge booleans invalid');
      }
      if (!isStrArray(doc.scope.merge.targets)) addErr(errors, 'FIELD_TYPE', 'scope.merge.targets must be strings');
    }
    if (!isStrArray(doc.scope.readOnly)) addErr(errors, 'FIELD_TYPE', 'scope.readOnly must be strings');
  }
  if (!isObject(doc.trust)) addErr(errors, 'MISSING_FIELD', 'trust required');
  else {
    fieldErrors(errors, doc.trust, ['domain', 'ceiling', 'canImport']);
    if (!isStr(doc.trust.domain)) addErr(errors, 'UNKNOWN_TRUST', 'trust.domain required');
    if (TRUST_LEVELS.indexOf(doc.trust.ceiling) === -1) addErr(errors, 'UNKNOWN_TRUST', 'trust.ceiling invalid');
    if (typeof doc.trust.canImport !== 'boolean') addErr(errors, 'FIELD_TYPE', 'trust.canImport must be boolean');
  }
  if (!isObject(doc.budget)) addErr(errors, 'MISSING_FIELD', 'budget required');
  else {
    fieldErrors(errors, doc.budget, ['events', 'bytes', 'tokens', 'toolCalls']);
    for (const key of ['events', 'bytes', 'tokens', 'toolCalls']) {
      if (!isInt(doc.budget[key], 0)) addErr(errors, 'BAD_RANGE', 'budget.' + key + ' must be a non-negative integer');
    }
  }
  if (!isObject(doc.validity)) addErr(errors, 'MISSING_FIELD', 'validity required');
  else {
    fieldErrors(errors, doc.validity, ['notBefore', 'expiresAt', 'maxDepth', 'delegable']);
    if (!isIsoTime(doc.validity.notBefore)) addErr(errors, 'BAD_TIME', 'validity.notBefore invalid');
    if (!isIsoTime(doc.validity.expiresAt)) addErr(errors, 'BAD_TIME', 'validity.expiresAt invalid');
    if (isIsoTime(doc.validity.notBefore) && isIsoTime(doc.validity.expiresAt)) {
      if (!(Date.parse(doc.validity.expiresAt) > Date.parse(doc.validity.notBefore))) {
        addErr(errors, 'BAD_TIME', 'expiresAt must be later than notBefore');
      }
    }
    if (!isInt(doc.validity.maxDepth, 0)) addErr(errors, 'BAD_RANGE', 'validity.maxDepth must be a non-negative integer');
    if (typeof doc.validity.delegable !== 'boolean') addErr(errors, 'FIELD_TYPE', 'validity.delegable must be boolean');
  }
  if (!isObject(doc.base)) addErr(errors, 'MISSING_FIELD', 'base required');
  else {
    fieldErrors(errors, doc.base, ['snapshotId', 'frameId']);
    if (typeof doc.base.snapshotId !== 'string' || !HASH_RE.test(doc.base.snapshotId)) addErr(errors, 'BAD_HASH', 'base.snapshotId must be sha256');
    if (typeof doc.base.frameId !== 'string' || !FRAME_RE.test(doc.base.frameId)) addErr(errors, 'BAD_ID', 'base.frameId must be frame_<24hex>');
  }
  if (!Array.isArray(doc.caveats)) addErr(errors, 'FIELD_TYPE', 'caveats must be an array');
  else {
    doc.caveats.forEach((c, i) => {
      if (!isObject(c)) {
        addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '] must be an object');
        return;
      }
      fieldErrors(errors, c, ['type', 'targets']);
      if (!isStr(c.type)) addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '].type required');
      if (c.type === 'require-human-approval' && (!isStrArray(c.targets) || c.targets.length === 0)) {
        addErr(errors, 'CAVEAT_TYPE', 'require-human-approval needs targets');
      }
      if (c.targets !== undefined && !isStrArray(c.targets)) addErr(errors, 'CAVEAT_TYPE', 'caveats[' + i + '].targets must be strings');
    });
  }
  if (!isObject(doc.revocation)) addErr(errors, 'MISSING_FIELD', 'revocation required');
  else {
    fieldErrors(errors, doc.revocation, ['minEpoch', 'ledger']);
    if (!isInt(doc.revocation.minEpoch, 0)) addErr(errors, 'BAD_RANGE', 'revocation.minEpoch invalid');
    if (!isStr(doc.revocation.ledger)) addErr(errors, 'BAD_PATH', 'revocation.ledger required');
  }
  if (!isIsoTime(doc.createdAt)) addErr(errors, 'BAD_TIME', 'createdAt invalid');
  if (!isObject(doc.signature)) addErr(errors, 'MISSING_SIGNATURE', 'agent-cap must be signed');
  else {
    validateSignatureShape(doc.signature, errors, 'signature');
    if (isObject(doc.issuer) && isObject(doc.signature) && doc.signature.keyId !== doc.issuer.keyId) {
      addErr(errors, 'BAD_SIGNATURE', 'signature.keyId must equal issuer.keyId');
    }
  }
  if (isObject(doc) && doc.parentCapId === null && isObject(doc.issuer) && doc.issuer.kind !== 'human') {
    addErr(errors, 'CAP_NO_ROOT', 'root cap must be issued by a human');
  }
  return errors;
}

// ── 签名 ────────────────────────────────────────────────────────────────────

function capSigningInput(cap) {
  const unsigned = Object.assign({}, cap);
  delete unsigned.signature;
  return Buffer.from(SIGNATURE_DOMAIN + canonicalJson(unsigned), 'utf8');
}

function signCap(cap, privateKey) {
  const { privateKeyObject, publicKeyOf, keyIdOfPublicKey } = require('./actor');
  const key = privateKeyObject(privateKey);
  const publicKey = publicKeyOf(key);
  const keyId = keyIdOfPublicKey(publicKey);
  const sig = crypto.sign(null, capSigningInput(cap), key).toString('base64url');
  const signed = Object.assign({}, cap);
  signed.signature = { alg: 'Ed25519', keyId, sig };
  return signed;
}

function verifyCapSignature(cap, publicKey) {
  if (!isObject(cap) || !isObject(cap.signature)) {
    return { ok: false, code: 'MISSING_SIGNATURE', reason: 'cap is not signed' };
  }
  if (cap.issuer && cap.signature.keyId !== cap.issuer.keyId) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.keyId does not match issuer.keyId' };
  }
  if (!publicKey) return { ok: false, code: 'CAP_UNTRUSTED_ISSUER', reason: 'no public key for issuer keyId' };
  try {
    const { publicKeyObject } = require('./actor');
    const key = publicKeyObject(publicKey);
    const ok = crypto.verify(null, capSigningInput(cap), key, Buffer.from(cap.signature.sig, 'base64url'));
    return ok
      ? { ok: true }
      : { ok: false, code: 'CAP_SIG_INVALID', reason: 'cap signature verification failed' };
  } catch (error) {
    return { ok: false, code: 'CAP_SIG_INVALID', reason: error.message };
  }
}

// ── 创建 ────────────────────────────────────────────────────────────────────

function normalizeCapId(cap) {
  const unsigned = Object.assign({}, cap);
  delete unsigned.capId;
  delete unsigned.signature;
  return 'cap_' + sha256Hex(canonicalJson(unsigned)).slice(0, 16);
}

function createCap(spec, options = {}) {
  const now = new Date();
  const valid = spec.validity || {};
  const notBefore = valid.notBefore || new Date(now.getTime() - 60000).toISOString();
  const expiresAt = valid.expiresAt || new Date(now.getTime() + 4 * 3600 * 1000).toISOString();
  const agentId = spec.subject && spec.subject.agentId;
  const scope = Object.assign({
    pockets: ['main'],
    read: { pages: [], globs: [], exclude: [] },
    write: { shard: agentId ? 'inbox/agents/' + agentId + '.md' : '', files: [], claims: [], eventTypes: [] },
    merge: { allow: false, targets: [], requiresApproval: true },
    readOnly: ['knowledge.md', 'decisions.md', 'absolute.md'],
  }, spec.scope || {});
  const cap = {
    schema: CAP_SCHEMA,
    capId: null,
    parentCapId: spec.parentCapId === undefined ? null : spec.parentCapId,
    leaseId: spec.leaseId,
    issuer: spec.issuer,
    subject: spec.subject,
    taskId: spec.taskId,
    scope,
    trust: Object.assign({ domain: 'td:local', ceiling: 'team', canImport: false }, spec.trust || {}),
    budget: Object.assign({ events: 100, bytes: 262144, tokens: 8000, toolCalls: 40 }, spec.budget || {}),
    validity: {
      notBefore,
      expiresAt,
      maxDepth: valid.maxDepth === undefined ? 1 : valid.maxDepth,
      delegable: valid.delegable === undefined ? true : valid.delegable,
    },
    base: spec.base || { snapshotId: 'sha256:' + '0'.repeat(64), frameId: 'frame_' + '0'.repeat(24) },
    caveats: Array.isArray(spec.caveats) ? spec.caveats : [],
    revocation: Object.assign({ minEpoch: 0, ledger: '.contextpocket/revocations.jsonl' }, spec.revocation || {}),
    createdAt: spec.createdAt || now.toISOString(),
    signature: null,
  };
  if (options.capId) cap.capId = options.capId;
  else if (spec.capId) cap.capId = spec.capId;
  else cap.capId = normalizeCapId(cap);
  if (options.privateKey) return signCap(cap, options.privateKey);
  return cap;
}

// ── 作用域与衰减 ────────────────────────────────────────────────────────────

function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i++;
        if (pattern[i + 1] === '/') i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + out + '$');
}

function globMatch(pattern, value) {
  try {
    return globToRegExp(String(pattern)).test(String(value));
  } catch (e) {
    return false;
  }
}

function pageAllowed(cap, page) {
  if (!cap || !cap.scope || !cap.scope.read) return false;
  const read = cap.scope.read;
  const excluded = (read.exclude || []).some((pattern) => globMatch(pattern, page) || pattern === page);
  if (excluded) return false;
  if (Array.isArray(read.pages) && read.pages.indexOf(page) !== -1) return true;
  if (Array.isArray(read.globs) && read.globs.some((pattern) => globMatch(pattern, page) || pattern === page)) return true;
  return false;
}

function listSubset(child, parent) {
  const parentSet = new Set(parent || []);
  return (child || []).every((item) => parentSet.has(item));
}

function globsSubset(childGlobs, parentGlobs) {
  const parents = parentGlobs || [];
  if (parents.indexOf('**') !== -1 || parents.indexOf('**/*') !== -1) return true;
  return (childGlobs || []).every((child) => parents.some((parent) => {
    if (parent === child) return true;
    const star = parent.indexOf('*');
    if (star === -1) return false;
    const prefix = parent.slice(0, star);
    return child.indexOf(prefix) === 0;
  }));
}

function caveatKey(caveat) {
  return canonicalJson({ type: caveat.type, targets: (caveat.targets || []).slice().sort() });
}

function attenuationViolation(parent, child) {
  const ps = parent.scope || {};
  const cs = child.scope || {};
  if (!listSubset(cs.pockets, ps.pockets)) return 'scope.pockets widens parent scope';
  const pr = ps.read || {};
  const cr = cs.read || {};
  const parentReadsAnything = (pr.pages || []).length > 0 || (pr.globs || []).length > 0;
  if (parentReadsAnything) {
    for (const page of cr.pages || []) {
      if ((pr.pages || []).indexOf(page) === -1 && !(pr.globs || []).some((pattern) => globMatch(pattern, page))) {
        return 'scope.read.pages widens parent scope: ' + page;
      }
    }
    if (!globsSubset(cr.globs, pr.globs)) return 'scope.read.globs widens parent scope';
  }
  if (!listSubset(cr.exclude, pr.exclude)) return 'scope.read.exclude narrows parent exclusions';
  const pw = ps.write || {};
  const cw = cs.write || {};
  // 分片由 subject.agentId 唯一决定（见 validateAgentCap 的 BAD_SHARD），
  // 委托时子 cap 必然换到子 agent 自己的分片，不能要求与父分片同名。
  if (!listSubset(cw.files, pw.files)) return 'scope.write.files widens parent scope';
  if (!listSubset(cw.claims, pw.claims)) return 'scope.write.claims widens parent scope';
  if (!listSubset(cw.eventTypes, pw.eventTypes)) return 'scope.write.eventTypes widens parent scope';
  const pm = ps.merge || {};
  const cm = cs.merge || {};
  if (cm.allow && !pm.allow) return 'scope.merge.allow widens parent scope';
  if (!listSubset(cm.targets, pm.targets)) return 'scope.merge.targets widens parent scope';
  if (pm.requiresApproval && !cm.requiresApproval) return 'scope.merge.requiresApproval weakens parent approval';
  if (!listSubset(ps.readOnly || [], cs.readOnly || [])) return 'scope.readOnly must keep parent restrictions';

  if ((child.trust || {}).domain !== (parent.trust || {}).domain) return 'trust.domain must equal parent';
  if ((TRUST_RANK[child.trust.ceiling] || 0) > (TRUST_RANK[parent.trust.ceiling] || 0)) return 'trust.ceiling widens parent';
  if ((child.trust || {}).canImport && !(parent.trust || {}).canImport) return 'trust.canImport widens parent';

  if (Date.parse(child.validity.expiresAt) > Date.parse(parent.validity.expiresAt)) return 'expiresAt must not exceed parent';
  if (child.validity.maxDepth > Math.max(0, parent.validity.maxDepth - 1)) return 'maxDepth must be at most parent.maxDepth - 1';
  if (!parent.validity.delegable) return 'parent cap is not delegable';

  for (const key of ['events', 'bytes', 'tokens', 'toolCalls']) {
    if (child.budget[key] > parent.budget[key]) return 'budget.' + key + ' exceeds parent';
  }

  // 子 cap 只能追加 caveat，不能删除父 cap 的任何一条。
  const childCaveats = new Set((child.caveats || []).map(caveatKey));
  for (const caveat of parent.caveats || []) {
    if (!childCaveats.has(caveatKey(caveat))) return 'child caveats must include parent caveats';
  }
  return null;
}

// ── 撤销账本（追加式哈希链） ────────────────────────────────────────────────

function revocationLedgerPath(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'revocations.jsonl');
}

function chainHash(prevHash, entry) {
  const body = Object.assign({}, entry);
  delete body.hash;
  delete body.signature;
  return 'sha256:' + sha256Hex(String(prevHash) + '\n' + canonicalJson(body));
}

// ── 撤销条目签名（CP-REVOCATION-V1；覆盖含 hash 的条目，不含 signature 本身） ──

function revocationSigningInput(entry) {
  const unsigned = Object.assign({}, entry);
  delete unsigned.signature;
  return Buffer.from(REVOCATION_SIGN_DOMAIN + canonicalJson(unsigned), 'utf8');
}

function signRevocationEntry(entry, privateKey) {
  const actorLib = require('./actor');
  const key = actorLib.privateKeyObject(privateKey);
  const publicKey = actorLib.publicKeyOf(key);
  const keyId = actorLib.keyIdOfPublicKey(publicKey);
  const sig = crypto.sign(null, revocationSigningInput(entry), key).toString('base64url');
  return { alg: 'Ed25519', keyId, publicKey, sig };
}

/** 验签：缺失返回 {ok:false, signed:false, code:'UNSIGNED'}；存在但无效返回 BAD_SIGNATURE。 */
function verifyRevocationSignature(entry, publicKey) {
  if (!entry || typeof entry !== 'object' || entry.signature === undefined || entry.signature === null) {
    return { ok: false, signed: false, code: 'UNSIGNED', reason: 'revocation entry is unsigned' };
  }
  const sig = entry.signature;
  if (typeof sig !== 'object' || Array.isArray(sig) || sig.alg !== 'Ed25519' ||
      typeof sig.keyId !== 'string' || !KEYID_RE.test(sig.keyId) ||
      typeof sig.publicKey !== 'string' || !BASE64URL_RE.test(sig.publicKey) || sig.publicKey.length !== 43 ||
      typeof sig.sig !== 'string' || !BASE64URL_RE.test(sig.sig) || sig.sig.length !== 86) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'malformed revocation signature' };
  }
  const actorLib = require('./actor');
  if (actorLib.keyIdOfPublicKey(sig.publicKey) !== sig.keyId) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'signature.keyId does not match publicKey' };
  }
  const pub = publicKey || sig.publicKey;
  if (pub !== sig.publicKey) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'revocation publicKey does not match pinned key' };
  }
  try {
    const ok = crypto.verify(null, revocationSigningInput(entry), actorLib.publicKeyObject(pub), Buffer.from(sig.sig, 'base64url'));
    return ok ? { ok: true, signed: true } : { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'revocation signature verification failed' };
  } catch (error) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: error.message };
  }
}

function readRevocationLedger(pocketDir) {
  const file = revocationLedgerPath(pocketDir);
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const entries = [];
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (error) {
      const err = new Error('revocation ledger invalid at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    if (entry.seq !== i + 1 || entry.prevHash !== prevHash || entry.hash !== chainHash(prevHash, entry)) {
      const err = new Error('revocation ledger integrity check failed at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    if (entry.signature !== undefined && entry.signature !== null) {
      const sig = verifyRevocationSignature(entry);
      if (!sig.ok) {
        const err = new Error('revocation signature invalid at line ' + (i + 1) + ': ' + (sig.reason || sig.code));
        err.code = 'REVOCATION_LEDGER_INVALID';
        throw err;
      }
    }
    entries.push(entry);
    prevHash = entry.hash;
  }
  const signed = entries.filter((entry) => entry.signature !== undefined && entry.signature !== null).length;
  return {
    entries,
    epoch: entries.length ? entries[entries.length - 1].epoch : 0,
    head: entries.length ? entries[entries.length - 1].hash : null,
    signed,
    unsigned: entries.length - signed,
  };
}

function appendRevocation(pocketDir, input = {}) {
  const file = revocationLedgerPath(pocketDir);
  ensureDir(path.dirname(file));
  return withLock(file, () => {
    let ledger;
    try {
      ledger = readRevocationLedger(pocketDir);
    } catch (error) {
      throw error;
    }
    const prevHash = ledger.entries.length ? ledger.entries[ledger.entries.length - 1].hash : GENESIS_HASH;
    const seq = ledger.entries.length + 1;
    const epoch = Number.isInteger(input.epoch) ? input.epoch : (ledger.epoch || 0) + 1;
    const body = {
      schema: 'revocation/v1',
      seq,
      epoch,
      capId: input.capId,
      reason: input.reason || 'revoked',
      revokedBy: input.revokedBy || 'unknown',
      revokedAt: input.revokedAt || new Date().toISOString(),
      prevHash,
    };
    const entry = Object.assign({}, body, { hash: chainHash(prevHash, body) });
    if (input.signer) entry.signature = signRevocationEntry(entry, input.signer);
    else if (input.signer === null) entry.signature = null;
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    writeAtomic(file, current + (current && !current.endsWith('\n') ? '\n' : '') + JSON.stringify(entry) + '\n');
    return entry;
  });
}

function isCapRevoked(entries, cap) {
  if (!Array.isArray(entries) || !cap) return false;
  return entries.some((entry) => entry && entry.capId === cap.capId);
}

// ── 链验证（委托衰减 + 签名 + 时间 + 撤销） ────────────────────────────────

function normalizeCaps(caps) {
  if (!caps) return new Map();
  if (caps instanceof Map) return caps;
  if (Array.isArray(caps)) {
    const map = new Map();
    for (const cap of caps) if (cap && cap.capId) map.set(cap.capId, cap);
    return map;
  }
  if (isObject(caps)) {
    const map = new Map();
    for (const key of Object.keys(caps)) {
      const cap = caps[key];
      if (cap && cap.capId) map.set(cap.capId, cap);
    }
    return map;
  }
  return new Map();
}

/**
 * 回溯整条链到人类根 cap，逐点重验。
 * options: { caps, publicKeys: {keyId: publicKey}, now, revocations, strict }
 * 返回 { ok, code?, reason?, chain, root, depth }
 */
function verifyCapChain(cap, options = {}) {
  const errors = validateAgentCap(cap);
  if (errors.length) return { ok: false, code: errors[0].code, reason: errors[0].message, errors };

  const caps = normalizeCaps(options.caps);
  const chain = [cap];
  const seen = new Set([cap.capId]);
  let current = cap;
  while (current.parentCapId) {
    if (seen.has(current.parentCapId)) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'cap chain cycle at ' + current.parentCapId };
    const parent = caps.get(current.parentCapId);
    if (!parent) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'missing parent cap ' + current.parentCapId };
    seen.add(parent.capId);
    chain.push(parent);
    current = parent;
  }
  const root = chain[chain.length - 1];
  if (root.parentCapId !== null) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'chain does not terminate at a root cap' };
  if (root.issuer.kind !== 'human') return { ok: false, code: 'CAP_NO_ROOT', reason: 'root cap must be issued by a human' };

  const nowMs = options.now === undefined ? Date.now()
    : (options.now instanceof Date ? options.now.getTime() : Date.parse(options.now));
  if (!Number.isFinite(nowMs)) return { ok: false, code: 'CAP_EXPIRED', reason: 'invalid now' };

  const publicKeys = options.publicKeys || null;
  for (const item of chain) {
    const shape = validateAgentCap(item);
    if (shape.length) return { ok: false, code: shape[0].code, reason: shape[0].message };
    if (item.validity && nowMs < Date.parse(item.validity.notBefore)) {
      return { ok: false, code: 'CAP_EXPIRED', reason: 'cap not yet valid: ' + item.capId };
    }
    if (item.validity && nowMs > Date.parse(item.validity.expiresAt)) {
      return { ok: false, code: 'CAP_EXPIRED', reason: 'cap expired: ' + item.capId };
    }
    const pub = publicKeys ? publicKeys[item.issuer.keyId] : (options.publicKey && item.capId === cap.capId ? options.publicKey : null);
    if (publicKeys && !pub) return { ok: false, code: 'CAP_UNTRUSTED_ISSUER', reason: 'untrusted issuer keyId ' + item.issuer.keyId };
    const sig = verifyCapSignature(item, pub);
    if (!sig.ok) return { ok: false, code: sig.code === 'BAD_SIGNATURE' || sig.code === 'MISSING_SIGNATURE' ? 'CAP_SIG_INVALID' : sig.code, reason: sig.reason };
  }

  if (options.revocations) {
    const ledger = Array.isArray(options.revocations) ? { entries: options.revocations, epoch: 0 } : options.revocations;
    const entries = ledger.entries || [];
    if (options.strict && ledger.epoch !== undefined) {
      for (const item of chain) {
        if (item.revocation.minEpoch < ledger.epoch) {
          return { ok: false, code: 'REVOCATION_STALE', reason: 'cap ' + item.capId + ' minEpoch ' + item.revocation.minEpoch + ' < ledger epoch ' + ledger.epoch };
        }
      }
    }
    for (const item of chain) {
      if (isCapRevoked(entries, item)) return { ok: false, code: 'CAP_REVOKED', reason: 'cap revoked: ' + item.capId };
    }
  }

  const depth = chain.length - 1;
  if (depth > root.validity.maxDepth) {
    return { ok: false, code: 'CAP_DEPTH_EXCEEDED', reason: 'delegation depth ' + depth + ' exceeds maxDepth ' + root.validity.maxDepth };
  }
  for (let i = 0; i < chain.length - 1; i++) {
    const child = chain[i];
    const parent = chain[i + 1];
    if (!parent.validity.delegable || parent.validity.maxDepth < 1) {
      return { ok: false, code: 'CAP_DEPTH_EXCEEDED', reason: 'parent cap is not delegable: ' + parent.capId };
    }
    if (child.validity.maxDepth > parent.validity.maxDepth - 1) {
      return { ok: false, code: 'CAP_DEPTH_EXCEEDED', reason: 'child maxDepth exceeds parent - 1' };
    }
    if (child.trust.domain !== parent.trust.domain) {
      return { ok: false, code: 'TRUST_DOMAIN_VIOLATION', reason: 'child trust.domain differs from parent' };
    }
    const violation = attenuationViolation(parent, child);
    if (violation) return { ok: false, code: 'CAP_ATTENUATION_VIOLATION', reason: violation };
  }

  return { ok: true, chain, root, depth };
}

// ── 执行点（默认拒绝、每点重验） ────────────────────────────────────────────

function writeTargetAllowed(cap, target) {
  if (!cap || !cap.scope) return false;
  const write = cap.scope.write || {};
  if (target === write.shard) return true;
  if ((write.files || []).indexOf(target) !== -1) return true;
  return false;
}

function isRedlineTarget(target) {
  if (!target) return false;
  return REDLINE_FILES.some((name) => target === name || target.startsWith(name + '#'));
}

/**
 * 执行点校验：默认拒绝。
 * context 依执行点提供：page / path / eventType / claim / target / actorKind / signed / approved / ...
 */
function checkCapAtPoint(cap, point, context = {}) {
  if (!cap) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'missing cap' };
  const shape = validateAgentCap(cap);
  if (shape.length) return { ok: false, code: shape[0].code, reason: shape[0].message };

  switch (point) {
    case 'EP-READ': {
      if (!isStr(context.page)) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'EP-READ requires page' };
      if (!pageAllowed(cap, context.page)) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'page outside cap read scope: ' + context.page };
      return { ok: true };
    }
    case 'EP-WRITE': {
      const target = context.path || context.target;
      if (typeof target !== 'string' || !target) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'EP-WRITE requires path' };
      if (!safePath(target)) return { ok: false, code: 'PATH_ESCAPE', reason: 'unsafe write path: ' + target };
      if (isRedlineTarget(target) && !(cap.scope.write.files || []).some((f) => f === target)) {
        return { ok: false, code: 'REDLINE_WRITE_DENIED', reason: 'redline target requires ChangeSet approval: ' + target };
      }
      const readOnlyHit = (cap.scope.readOnly || []).some((pattern) => globMatch(pattern, target) || pattern === target);
      if (readOnlyHit) return { ok: false, code: 'REDLINE_WRITE_DENIED', reason: 'target is read-only: ' + target };
      if (!writeTargetAllowed(cap, target)) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'write outside cap scope: ' + target };
      if (context.eventType && (cap.scope.write.eventTypes || []).length > 0 &&
          (cap.scope.write.eventTypes || []).indexOf(context.eventType) === -1) {
        return { ok: false, code: 'SCOPE_VIOLATION', reason: 'event type outside cap scope: ' + context.eventType };
      }
      // claim 授权是显式白名单：claims 为空表示不允许写任何 claim 目标（默认拒绝）。
      // 非 claim 目标（note:/result:/test: 等）不受 claims 列表约束。
      if (context.claim && String(context.claim).indexOf('claim:') === 0 &&
          (cap.scope.write.claims || []).indexOf(context.claim) === -1) {
        return { ok: false, code: 'SCOPE_VIOLATION', reason: 'claim outside cap scope: ' + context.claim };
      }
      if (context.op && context.op.files) {
        for (const file of context.op.files) {
          if (!safePath(file)) return { ok: false, code: 'PATH_ESCAPE', reason: 'unsafe file path: ' + file };
          if (!writeTargetAllowed(cap, file)) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'file outside cap write scope: ' + file };
        }
      }
      return { ok: true };
    }
    case 'EP-MERGE': {
      const merge = cap.scope.merge || {};
      if (!merge.allow) return { ok: false, code: 'SCOPE_VIOLATION', reason: 'cap does not allow merge' };
      const targets = merge.targets || [];
      if (targets.length > 0 && context.target && targets.indexOf(context.target) === -1) {
        return { ok: false, code: 'SCOPE_VIOLATION', reason: 'merge target outside cap scope: ' + context.target };
      }
      if (merge.requiresApproval && !(context.approvedByHuman)) {
        return { ok: false, code: 'APPROVAL_REQUIRED', reason: 'merge requires human approval' };
      }
      return { ok: true };
    }
    case 'EP-APPROVE': {
      if (context.actorKind !== 'human') return { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'approval requires a human actor' };
      if (context.signed !== true) return { ok: false, code: 'APPROVAL_SIG_INVALID', reason: 'approval must be signed' };
      if (context.actorId && context.issuerActorId && context.actorId !== context.issuerActorId) {
        return { ok: false, code: 'APPROVAL_ACTOR_MISMATCH', reason: 'approval actor does not match issuer' };
      }
      const target = context.target;
      if (target && isRedlineTarget(target) && context.actorKind !== 'human') {
        return { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'sensitive target requires human approval' };
      }
      return { ok: true };
    }
    case 'EP-IMPORT': {
      if (!cap.trust || cap.trust.canImport !== true) {
        return { ok: false, code: 'TRUST_DOMAIN_VIOLATION', reason: 'cap is not allowed to import' };
      }
      if (context.tainted && context.targetStrength && context.targetStrength !== 'unknown' && context.targetStrength !== 'inferred') {
        return { ok: false, code: 'TAINTED_TO_STRONG_DENIED', reason: 'imported taint cannot be strengthened' };
      }
      return { ok: true };
    }
    case 'EP-DELEGATE': {
      if (!cap.validity.delegable) return { ok: false, code: 'CAP_DEPTH_EXCEEDED', reason: 'cap is not delegable' };
      if (cap.validity.maxDepth < 1) return { ok: false, code: 'CAP_DEPTH_EXCEEDED', reason: 'maxDepth exhausted' };
      if (context.child && context.parent) {
        const violation = attenuationViolation(cap, context.child);
        if (violation) return { ok: false, code: 'CAP_ATTENUATION_VIOLATION', reason: violation };
      }
      return { ok: true };
    }
    case 'EP-REVOKE': {
      if (!cap.issuer || cap.issuer.kind !== 'human') {
        return { ok: false, code: 'CAP_UNTRUSTED_ISSUER', reason: 'only a human root issuer may revoke' };
      }
      return { ok: true };
    }
    default:
      return { ok: false, code: 'SCOPE_VIOLATION', reason: 'unknown execution point: ' + point };
  }
}

// ── 落盘（协调元数据，不入真相） ────────────────────────────────────────────

function capsDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'caps');
}

function capPath(pocketDir, capId) {
  return path.join(capsDir(pocketDir), capId + '.json');
}

function saveCap(pocketDir, cap) {
  ensureDir(capsDir(pocketDir));
  writeAtomic(capPath(pocketDir, cap.capId), JSON.stringify(cap, null, 2) + '\n');
  return capPath(pocketDir, cap.capId);
}

function readCap(pocketDir, capId) {
  try {
    return JSON.parse(fs.readFileSync(capPath(pocketDir, capId), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function listCaps(pocketDir) {
  const dir = capsDir(pocketDir);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const caps = [];
  for (const name of names) {
    try {
      caps.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch (e) { /* 损坏的 cap 文件忽略，由 audit 报告 */ }
  }
  return caps;
}

module.exports = {
  CAP_SCHEMA,
  SIGNATURE_DOMAIN,
  CAP_ROLES,
  TRUST_LEVELS,
  TRUST_RANK,
  EXECUTION_POINTS,
  REDLINE_FILES,
  GENESIS_HASH,
  validateAgentCap,
  capSigningInput,
  signCap,
  verifyCapSignature,
  createCap,
  normalizeCapId,
  globMatch,
  pageAllowed,
  attenuationViolation,
  verifyCapChain,
  checkCapAtPoint,
  revocationLedgerPath,
  chainHash,
  revocationSigningInput,
  signRevocationEntry,
  verifyRevocationSignature,
  readRevocationLedger,
  appendRevocation,
  isCapRevoked,
  capsDir,
  capPath,
  saveCap,
  readCap,
  listCaps,
};
