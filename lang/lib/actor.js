'use strict';

/**
 * ContextPocket 4.0 M3 — Actor v1（actor/v1）
 *
 * 人与 Agent 的统一身份记录：human 与 agent 分离、密钥分区；签名可选，
 * 缺失即 unsigned（不得当作已验证）。私钥只存 ~/.contextpocket/keys/<actorId>.key
 * （0600），绝不进入仓库/口袋/日志。
 *
 * 契约：docs/contracts/actor.v1.md
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');

const ACTOR_SCHEMA = 'actor/v1';
const ACTOR_ROLES = ['owner', 'reviewer', 'contributor', 'reader'];
const ACTOR_KINDS = ['human', 'agent'];
const SIGNATURE_DOMAIN = 'CP-ACTOR-V1\n';

const ACTOR_ID_RE = /^(human_[0-9a-f]{8}|ag_[0-9a-f]{12})$/;
const KEYID_RE = /^ed25519:[0-9a-f]{16}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const ACTOR_FIELDS = ['schema', 'actorId', 'kind', 'displayName', 'roles', 'trustDomain', 'keyId', 'publicKey', 'parentActorId', 'createdAt', 'signature'];
const SIGNATURE_FIELDS = ['alg', 'keyId', 'sig'];

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isIsoTime(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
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

function isActorId(value) {
  return typeof value === 'string' && ACTOR_ID_RE.test(value);
}

function actorKindOf(actorId) {
  return typeof actorId === 'string' && actorId.indexOf('human_') === 0 ? 'human' : 'agent';
}

function generateActorId(kind) {
  if (kind === 'human') return 'human_' + crypto.randomBytes(4).toString('hex');
  return 'ag_' + crypto.randomBytes(6).toString('hex');
}

function keyIdOfPublicKey(publicKey) {
  const raw = Buffer.from(String(publicKey || ''), 'base64url');
  return 'ed25519:' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function publicKeyObject(publicKey) {
  const raw = Buffer.from(String(publicKey || ''), 'base64url');
  if (raw.length !== 32) throw new Error('publicKey must decode to 32 bytes');
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

function privateKeyObject(privateKey) {
  if (privateKey && typeof privateKey === 'object' && privateKey.type === 'private') return privateKey;
  const text = String(privateKey || '').trim();
  if (text.indexOf('-----BEGIN') !== -1) return crypto.createPrivateKey(text);
  const raw = Buffer.from(text, 'base64url');
  if (raw.length === 32) {
    return crypto.createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]),
      format: 'der',
      type: 'pkcs8',
    });
  }
  return crypto.createPrivateKey({ key: raw, format: 'der', type: 'pkcs8' });
}

function publicKeyOf(privateKey) {
  const key = privateKeyObject(privateKey);
  const spki = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('base64url');
}

function generateKeyPair() {
  const pair = crypto.generateKeyPairSync('ed25519');
  const spki = pair.publicKey.export({ format: 'der', type: 'spki' });
  const rawPublic = spki.subarray(spki.length - 32);
  const publicKey = rawPublic.toString('base64url');
  const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    publicKey,
    privateKey: pkcs8.toString('base64url'),
    keyId: 'ed25519:' + crypto.createHash('sha256').update(rawPublic).digest('hex').slice(0, 16),
  };
}

function keysDir(options) {
  if (options && options.keysDir) return options.keysDir;
  if (process.env.CONTEXTPOCKET_KEYS_DIR) return process.env.CONTEXTPOCKET_KEYS_DIR;
  return path.join(os.homedir(), '.contextpocket', 'keys');
}

function keyFilePath(actorId, options) {
  return path.join(keysDir(options), actorId + '.key');
}

function saveKey(actorId, privateKey, options) {
  const dir = keysDir(options);
  fs.mkdirSync(dir, { recursive: true });
  const file = keyFilePath(actorId, options);
  const raw = privateKeyObject(privateKey).export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  fs.writeFileSync(file, raw + '\n', { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) { /* 非 POSIX 文件系统忽略 */ }
  return file;
}

function readKeyFile(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  const privateKey = privateKeyObject(text);
  const publicKey = publicKeyOf(privateKey);
  return { privateKey, publicKey, keyId: keyIdOfPublicKey(publicKey), file };
}

function loadOrCreateKey(actorId, options) {
  const file = keyFilePath(actorId, options);
  if (fs.existsSync(file)) return readKeyFile(file);
  const pair = generateKeyPair();
  const saved = saveKey(actorId, pair.privateKey, options);
  return { privateKey: privateKeyObject(pair.privateKey), publicKey: pair.publicKey, keyId: pair.keyId, file: saved };
}

function validateSignatureShape(sig, errors, prefix) {
  if (!isObject(sig)) {
    addErr(errors, 'BAD_SIGNATURE', prefix + ' must be an object');
    return;
  }
  fieldErrors(errors, sig, SIGNATURE_FIELDS);
  if (sig.alg !== 'Ed25519') addErr(errors, 'BAD_SIGNATURE', prefix + '.alg must be Ed25519');
  if (typeof sig.keyId !== 'string' || !KEYID_RE.test(sig.keyId)) addErr(errors, 'BAD_SIGNATURE', prefix + '.keyId invalid');
  if (typeof sig.sig !== 'string' || !BASE64URL_RE.test(sig.sig) || sig.sig.length !== 86) {
    addErr(errors, 'BAD_SIGNATURE', prefix + '.sig must be base64url 64 bytes');
  }
}

/** 契约校验：返回 [{code, message}]，空数组即合法。 */
function validateActor(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'actor must be an object');
    return errors;
  }
  fieldErrors(errors, doc, ACTOR_FIELDS);
  if (doc.schema !== ACTOR_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + ACTOR_SCHEMA);
  if (typeof doc.actorId !== 'string' || !ACTOR_ID_RE.test(doc.actorId)) addErr(errors, 'BAD_ID', 'actorId invalid');
  if (ACTOR_KINDS.indexOf(doc.kind) === -1) {
    addErr(errors, 'KIND_MISMATCH', 'kind must be human/agent');
  } else if (typeof doc.actorId === 'string') {
    if (doc.kind !== actorKindOf(doc.actorId)) addErr(errors, 'KIND_MISMATCH', 'kind does not match actorId prefix');
  }
  if (!isNonEmptyString(doc.displayName)) addErr(errors, 'MISSING_FIELD', 'displayName required');
  if (!isNonEmptyString(doc.trustDomain)) addErr(errors, 'MISSING_FIELD', 'trustDomain required');
  if (!Array.isArray(doc.roles) || doc.roles.length === 0) {
    addErr(errors, 'UNKNOWN_ROLE', 'roles must be non-empty');
  } else {
    const seen = new Set();
    for (const role of doc.roles) {
      if (ACTOR_ROLES.indexOf(role) === -1) addErr(errors, 'UNKNOWN_ROLE', 'unknown role: ' + role);
      if (seen.has(role)) addErr(errors, 'DUPLICATE_ROLE', 'duplicate role: ' + role);
      seen.add(role);
    }
  }
  const hasKeyId = doc.keyId !== null && doc.keyId !== undefined;
  const hasPub = doc.publicKey !== null && doc.publicKey !== undefined;
  if (hasKeyId !== hasPub) addErr(errors, 'BAD_KEY', 'keyId and publicKey must appear together');
  if (hasKeyId && (typeof doc.keyId !== 'string' || !KEYID_RE.test(doc.keyId))) addErr(errors, 'BAD_KEY', 'keyId invalid');
  if (hasPub) {
    if (typeof doc.publicKey !== 'string' || !BASE64URL_RE.test(doc.publicKey) || doc.publicKey.length !== 43) {
      addErr(errors, 'BAD_KEY', 'publicKey must be base64url 32 bytes');
    } else if (hasKeyId && keyIdOfPublicKey(doc.publicKey) !== doc.keyId) {
      addErr(errors, 'BAD_KEY', 'keyId does not match publicKey');
    }
  }
  if (doc.parentActorId !== null && doc.parentActorId !== undefined &&
      (typeof doc.parentActorId !== 'string' || !ACTOR_ID_RE.test(doc.parentActorId))) {
    addErr(errors, 'BAD_ID', 'parentActorId invalid');
  }
  if (!isIsoTime(doc.createdAt)) addErr(errors, 'BAD_TIME', 'createdAt invalid');
  if (doc.signature !== null && doc.signature !== undefined) {
    validateSignatureShape(doc.signature, errors, 'signature');
    if (isObject(doc.signature) && doc.signature.keyId !== doc.keyId) {
      addErr(errors, 'BAD_SIGNATURE', 'signature.keyId must equal actor.keyId');
    }
  }
  return errors;
}

function signingInput(actor) {
  const unsigned = Object.assign({}, actor);
  delete unsigned.signature;
  return Buffer.from(SIGNATURE_DOMAIN + canonicalJson(unsigned), 'utf8');
}

function signActor(actor, privateKey) {
  const key = privateKeyObject(privateKey);
  const publicKey = publicKeyOf(key);
  const keyId = keyIdOfPublicKey(publicKey);
  const unsigned = Object.assign({}, actor, { keyId, publicKey });
  const sig = crypto.sign(null, signingInput(unsigned), key).toString('base64url');
  unsigned.signature = { alg: 'Ed25519', keyId, sig };
  return unsigned;
}

/** 验签：缺失签名返回 {ok:false, signed:false, code:'UNSIGNED'}，不得当作已验证。 */
function verifyActorSignature(actor, publicKey) {
  if (!isObject(actor) || actor.signature === null || actor.signature === undefined) {
    return { ok: false, signed: false, code: 'UNSIGNED', reason: 'actor is unsigned' };
  }
  const sig = actor.signature;
  if (!isObject(sig) || sig.alg !== 'Ed25519' || typeof sig.sig !== 'string') {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'malformed signature' };
  }
  const pub = publicKey || actor.publicKey;
  if (!pub) return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'no public key to verify' };
  if (actor.keyId && sig.keyId !== actor.keyId) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'signature.keyId does not match actor.keyId' };
  }
  try {
    const key = publicKeyObject(pub);
    const ok = crypto.verify(null, signingInput(actor), key, Buffer.from(sig.sig, 'base64url'));
    return ok
      ? { ok: true, signed: true }
      : { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'signature verification failed' };
  } catch (error) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: error.message };
  }
}

function createActor(input, options = {}) {
  const kind = input.kind || 'human';
  let privateKey = options.privateKey || input.privateKey || null;
  let publicKey = input.publicKey || null;
  let keyId = input.keyId || null;
  if (privateKey) {
    const key = privateKeyObject(privateKey);
    publicKey = publicKey || publicKeyOf(key);
    keyId = keyId || keyIdOfPublicKey(publicKey);
  } else if (publicKey) {
    keyId = keyId || keyIdOfPublicKey(publicKey);
  }
  const actor = {
    schema: ACTOR_SCHEMA,
    actorId: input.actorId || generateActorId(kind),
    kind,
    displayName: input.displayName || (kind === 'human' ? 'Pocket Owner' : 'Agent'),
    roles: Array.isArray(input.roles) && input.roles.length ? input.roles.slice() : (kind === 'human' ? ['owner', 'reviewer'] : ['contributor']),
    trustDomain: input.trustDomain || 'td:local',
    keyId: keyId || null,
    publicKey: publicKey || null,
    parentActorId: input.parentActorId === undefined ? null : input.parentActorId,
    createdAt: input.createdAt || new Date().toISOString(),
    signature: null,
  };
  if (privateKey) return signActor(actor, privateKey);
  return actor;
}

module.exports = {
  ACTOR_SCHEMA,
  ACTOR_ROLES,
  ACTOR_KINDS,
  SIGNATURE_DOMAIN,
  ACTOR_ID_RE,
  KEYID_RE,
  validateActor,
  validateSignatureShape,
  isActorId,
  actorKindOf,
  generateActorId,
  keyIdOfPublicKey,
  publicKeyObject,
  privateKeyObject,
  publicKeyOf,
  generateKeyPair,
  keysDir,
  keyFilePath,
  saveKey,
  readKeyFile,
  loadOrCreateKey,
  signingInput,
  signActor,
  verifyActorSignature,
  createActor,
  sha256Hex,
  isIsoTime,
};
