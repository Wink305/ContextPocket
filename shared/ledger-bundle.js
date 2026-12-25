'use strict';

/**
 * ContextPocket 4.0 M6 — 账本导出与离线验证（ledger-bundle/v1）
 *
 * 把三类账本（merge-ledger / frames / review-ledger）与相关链（revocations / leases /
 * checkpoints）装进一个自包含 JSON，离线方无需口袋目录即可重算每条哈希链、摘要与签名。
 *
 * 链规则：
 *   - merge / frames / revocations / leases：hash = "sha256:" + sha256(prevHash + "\n" + canonicalJson(entry - hash - signature))
 *   - checkpoints：prevCheckpointHash 首条为 null，hash 以 GENESIS_HASH 起算；可选 CP-CHECKPOINT-V1 签名
 *   - review-ledger：hash = sha256(JSON.stringify(entry - hash))，previousHash 首条为 ""
 *
 * 信任阶梯与 proof-packet 一致：unsigned < self-signed < pinned（--key 钉住才 okForTrust）；
 * 无检查点时只能发现内部不一致，无法发现尾部截断/整体回滚——尾部截断靠钉住已签名检查点发现。
 *
 * 零依赖：仅 Node 内置 crypto/fs/path。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');
const { normalizeText, withLock, writeAtomic, ensureDir } = require('./io');
const mergeLedger = require('./merge-ledger');

const BUNDLE_SCHEMA = 'ledger-bundle/v1';
const FRAMES_LEDGER_SCHEMA = 'frames-ledger/v1';
const LEASES_LEDGER_SCHEMA = 'leases-ledger/v1';
const REVIEW_LEDGER_SCHEMA = 'memory-review-ledger/1';
const MERGE_LEDGER_SCHEMA = mergeLedger.MERGE_LEDGER_SCHEMA;
const REVOCATION_SCHEMA = 'revocation/v1';
const CHECKPOINT_SCHEMA = mergeLedger.CHECKPOINT_SCHEMA;
const GENESIS_HASH = mergeLedger.GENESIS_HASH;
const BUNDLE_SIGN_DOMAIN = 'CP-LEDGER-BUNDLE-V1\n';
const CHECKPOINT_SIGN_DOMAIN = mergeLedger.CHECKPOINT_SIGN_DOMAIN;

const LEDGER_KEYS = ['merge', 'frames', 'review', 'revocations', 'leases', 'checkpoints'];
const LEDGER_FILES = {
  merge: '.contextpocket/merge-ledger.jsonl',
  frames: '.contextpocket/frames.jsonl',
  review: 'review-ledger.jsonl',
  revocations: '.contextpocket/revocations.jsonl',
  leases: '.contextpocket/leases.jsonl',
  checkpoints: '.contextpocket/checkpoints.jsonl',
};
const LEDGER_SPECS = {
  merge: { schema: MERGE_LEDGER_SCHEMA, prevField: 'prevHash' },
  frames: { schema: FRAMES_LEDGER_SCHEMA, prevField: 'prevHash' },
  revocations: { schema: REVOCATION_SCHEMA, prevField: 'prevHash' },
  leases: { schema: LEASES_LEDGER_SCHEMA, prevField: 'prevHash' },
  checkpoints: { schema: CHECKPOINT_SCHEMA, prevField: 'prevCheckpointHash', firstPrev: null },
};

const KEYID_RE = /^ed25519:[0-9a-f]{16}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const BUNDLE_KEYS = ['schema', 'createdAt', 'ledgers', 'digest', 'signature'];
const SIGNATURE_KEYS = ['alg', 'keyId', 'publicKey', 'sig'];

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ledgerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function framesLedgerPath(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'frames.jsonl');
}

function leasesLedgerPath(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'leases.jsonl');
}

function reviewLedgerPath(pocketDir) {
  return path.join(pocketDir, 'review-ledger.jsonl');
}

function ledgerFilePath(pocketDir, key) {
  if (key === 'merge') return mergeLedger.mergeLedgerPath(pocketDir);
  if (key === 'checkpoints') return mergeLedger.checkpointPath(pocketDir);
  if (key === 'frames') return framesLedgerPath(pocketDir);
  if (key === 'leases') return leasesLedgerPath(pocketDir);
  if (key === 'review') return reviewLedgerPath(pocketDir);
  if (key === 'revocations') return path.join(pocketDir, '.contextpocket', 'revocations.jsonl');
  throw ledgerError('UNKNOWN_LEDGER', 'unknown ledger: ' + key);
}

/** 与 merge-ledger 相同的哈希链公式；signature 不进入哈希（由签名覆盖含 hash 的条目）。 */
function chainHash(prevHash, entry) {
  const body = Object.assign({}, entry);
  delete body.hash;
  delete body.signature;
  return 'sha256:' + sha256Hex(String(prevHash) + '\n' + canonicalJson(body));
}

function signingInput(domain, doc) {
  return Buffer.from(domain + canonicalJson(doc), 'utf8');
}

function signDocument(doc, privateKey, domain) {
  const actorLib = require('./actor');
  const key = actorLib.privateKeyObject(privateKey);
  const publicKey = actorLib.publicKeyOf(key);
  const keyId = actorLib.keyIdOfPublicKey(publicKey);
  const sig = crypto.sign(null, signingInput(domain, doc), key).toString('base64url');
  return { alg: 'Ed25519', keyId, publicKey, sig };
}

function verifyDocumentSignature(doc, signature, domain) {
  if (!isObject(signature)) return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature must be an object' };
  for (const key of Object.keys(signature)) {
    if (SIGNATURE_KEYS.indexOf(key) === -1) return { ok: false, code: 'BAD_SIGNATURE', reason: 'unknown signature field: ' + key };
  }
  if (signature.alg !== 'Ed25519') return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.alg must be Ed25519' };
  if (typeof signature.keyId !== 'string' || !KEYID_RE.test(signature.keyId)) return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.keyId invalid' };
  if (typeof signature.publicKey !== 'string' || !BASE64URL_RE.test(signature.publicKey) || signature.publicKey.length !== 43) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.publicKey must be base64url 32 bytes' };
  }
  if (typeof signature.sig !== 'string' || !BASE64URL_RE.test(signature.sig) || signature.sig.length !== 86) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.sig must be base64url 64 bytes' };
  }
  const actorLib = require('./actor');
  if (actorLib.keyIdOfPublicKey(signature.publicKey) !== signature.keyId) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature.keyId does not match publicKey' };
  }
  try {
    const ok = crypto.verify(null, signingInput(domain, doc), actorLib.publicKeyObject(signature.publicKey), Buffer.from(signature.sig, 'base64url'));
    return ok ? { ok: true } : { ok: false, code: 'SIGNATURE_INVALID', reason: 'signature verification failed' };
  } catch (error) {
    return { ok: false, code: 'SIGNATURE_INVALID', reason: error.message };
  }
}

// ── 链解析 / 追加 ────────────────────────────────────────────────────────────

function verifyPrefixedEntries(entries, spec) {
  const errors = [];
  if (!Array.isArray(entries)) {
    errors.push({ code: 'LEDGER_INVALID', message: 'entries must be an array' });
    return { ok: false, count: 0, head: null, errors };
  }
  const prevField = spec.prevField || 'prevHash';
  let prev = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isObject(entry)) {
      errors.push({ code: 'LEDGER_INVALID', index: i, message: 'entry must be an object' });
      break;
    }
    if (spec.schema && entry.schema !== spec.schema) {
      errors.push({ code: 'BAD_SCHEMA', index: i, message: 'schema must be ' + spec.schema });
    }
    if (entry.seq !== i + 1) {
      errors.push({ code: 'BAD_SEQ', index: i, message: 'seq must be ' + (i + 1) });
    }
    const expectedFieldPrev = (i === 0 && spec.firstPrev !== undefined) ? spec.firstPrev : prev;
    if (entry[prevField] !== expectedFieldPrev) {
      errors.push({ code: 'BAD_PREV', index: i, message: prevField + ' does not match previous hash' });
    }
    if (entry.hash !== chainHash(prev, entry)) {
      errors.push({ code: 'BAD_HASH', index: i, message: 'hash does not match entry content' });
    }
    prev = typeof entry.hash === 'string' ? entry.hash : prev;
  }
  return {
    ok: errors.length === 0,
    count: entries.length,
    head: entries.length ? (entries[entries.length - 1].hash || null) : null,
    errors,
  };
}

function verifyReviewEntries(entries) {
  const errors = [];
  if (!Array.isArray(entries)) {
    errors.push({ code: 'LEDGER_INVALID', message: 'entries must be an array' });
    return { ok: false, count: 0, head: null, errors };
  }
  let prev = '';
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isObject(entry)) {
      errors.push({ code: 'LEDGER_INVALID', index: i, message: 'entry must be an object' });
      break;
    }
    if (entry.schema !== REVIEW_LEDGER_SCHEMA) errors.push({ code: 'BAD_SCHEMA', index: i, message: 'schema must be ' + REVIEW_LEDGER_SCHEMA });
    if (entry.sequence !== i + 1) errors.push({ code: 'BAD_SEQ', index: i, message: 'sequence must be ' + (i + 1) });
    if (entry.previousHash !== prev) errors.push({ code: 'BAD_PREV', index: i, message: 'previousHash does not match previous hash' });
    const body = Object.assign({}, entry);
    const stored = body.hash;
    delete body.hash;
    if (typeof stored !== 'string' || sha256Hex(JSON.stringify(body)) !== stored) {
      errors.push({ code: 'BAD_HASH', index: i, message: 'hash does not match entry content' });
    }
    prev = typeof stored === 'string' ? stored : prev;
  }
  return {
    ok: errors.length === 0,
    count: entries.length,
    head: entries.length ? (entries[entries.length - 1].hash || null) : null,
    errors,
  };
}

function readPrefixedFile(file, spec) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, entries: [], head: null, count: 0 };
    throw error;
  }
  const lines = normalizeText(text).split(/\r?\n/).filter((line) => line.trim());
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (error) {
      throw ledgerError('LEDGER_INVALID', 'ledger invalid JSON at line ' + (i + 1));
    }
    entries.push(entry);
  }
  const checked = verifyPrefixedEntries(entries, spec);
  if (!checked.ok) {
    const first = checked.errors[0];
    throw ledgerError('LEDGER_INVALID', (first.message || 'ledger integrity check failed') + ' at line ' + ((first.index || 0) + 1));
  }
  return { exists: true, entries, head: checked.head, count: checked.count };
}

function readReviewFile(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, entries: [], head: null, count: 0 };
    throw error;
  }
  const lines = normalizeText(text).split('\n').filter(Boolean);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (error) {
      throw ledgerError('LEDGER_INVALID', 'review ledger invalid JSON at line ' + (i + 1));
    }
    entries.push(entry);
  }
  const checked = verifyReviewEntries(entries);
  if (!checked.ok) {
    const first = checked.errors[0];
    throw ledgerError('LEDGER_INVALID', (first.message || 'review ledger integrity check failed') + ' at line ' + ((first.index || 0) + 1));
  }
  return { exists: true, entries, head: checked.head, count: checked.count };
}

function appendPrefixedEntry(file, spec, body) {
  ensureDir(path.dirname(file));
  return withLock(file, () => {
    const current = readPrefixedFile(file, spec);
    const prevHash = current.head || GENESIS_HASH;
    const seq = current.entries.length + 1;
    const prevField = spec.prevField || 'prevHash';
    const payload = Object.assign({ schema: spec.schema, seq }, body, {
      [prevField]: (current.entries.length === 0 && spec.firstPrev !== undefined) ? spec.firstPrev : prevHash,
    });
    const entry = Object.assign({}, payload, { hash: chainHash(prevHash, payload) });
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const prefix = text && !text.endsWith('\n') ? text + '\n' : text;
    writeAtomic(file, prefix + JSON.stringify(entry) + '\n');
    return entry;
  });
}

function appendFrameEntry(pocketDir, info = {}) {
  return appendPrefixedEntry(framesLedgerPath(pocketDir), LEDGER_SPECS.frames, {
    frameId: info.frameId || null,
    taskId: info.taskId || null,
    contextDigest: info.contextDigest || null,
    verdict: info.verdict || null,
    code: info.code || null,
    profileId: info.profileId || null,
    pages: Number.isInteger(info.pages) ? info.pages : 0,
    coverage: info.coverage || null,
    recordedAt: info.recordedAt || new Date().toISOString(),
  });
}

function appendLeaseEntry(pocketDir, lease = {}) {
  return appendPrefixedEntry(leasesLedgerPath(pocketDir), LEDGER_SPECS.leases, {
    leaseId: lease.leaseId || null,
    agentId: lease.agentId || null,
    taskId: lease.taskId || null,
    capId: lease.capId || null,
    baseSnapshotId: lease.baseSnapshotId || null,
    createdAt: lease.createdAt || new Date().toISOString(),
    expiresAt: lease.expiresAt || null,
    status: lease.status || 'open',
  });
}

function readFramesLedger(pocketDir) {
  return readPrefixedFile(framesLedgerPath(pocketDir), LEDGER_SPECS.frames);
}

function readLeasesLedger(pocketDir) {
  return readPrefixedFile(leasesLedgerPath(pocketDir), LEDGER_SPECS.leases);
}

function readReviewLedger(pocketDir) {
  return readReviewFile(reviewLedgerPath(pocketDir));
}

// ── 导出 ─────────────────────────────────────────────────────────────────────

function collectLedgers(pocketDir) {
  const ledgers = {};
  for (const key of LEDGER_KEYS) {
    const file = ledgerFilePath(pocketDir, key);
    let data;
    if (key === 'review') data = readReviewFile(file);
    else data = readPrefixedFile(file, LEDGER_SPECS[key]);
    const section = {
      file: LEDGER_FILES[key],
      schema: LEDGER_SPECS[key] ? LEDGER_SPECS[key].schema : REVIEW_LEDGER_SCHEMA,
      count: data.count,
      head: data.head,
      entries: data.entries,
    };
    if (key === 'revocations') {
      const last = data.entries.length ? data.entries[data.entries.length - 1] : null;
      section.epoch = last && Number.isInteger(last.epoch) ? last.epoch : 0;
    }
    ledgers[key] = section;
  }
  return ledgers;
}

/**
 * 导出账本包。默认用本地人类密钥签名（Ed25519）；options.noSign=true 显式降级为 unsigned。
 * options: { keysDir, actorId, noSign, createdAt, out }
 */
function exportLedgerBundle(pocketDir, options = {}) {
  let ledgers;
  try {
    ledgers = collectLedgers(pocketDir);
  } catch (error) {
    return { ok: false, code: error.code || 'LEDGER_INVALID', reason: error.message };
  }
  const createdAt = options.createdAt || new Date().toISOString();
  const unsigned = { schema: BUNDLE_SCHEMA, createdAt, ledgers };
  const digest = 'sha256:' + sha256Hex(canonicalJson(unsigned));
  const bundle = Object.assign({}, unsigned, { digest });
  if (options.noSign !== true) {
    try {
      const actorLib = require('./actor');
      const actorId = options.actorId || ('human_' + sha256Hex('local-owner').slice(0, 8));
      const key = actorLib.loadOrCreateKey(actorId, { keysDir: options.keysDir });
      bundle.signature = signDocument(bundle, key.privateKey, BUNDLE_SIGN_DOMAIN);
    } catch (error) {
      return { ok: false, code: 'SIGNING_KEY_MISSING', reason: error.message };
    }
  } else {
    bundle.signature = null;
  }
  let outPath = null;
  if (options.out) {
    outPath = path.resolve(options.out);
    ensureDir(path.dirname(outPath));
    writeAtomic(outPath, JSON.stringify(bundle, null, 2) + '\n');
  }
  const counts = {};
  for (const key of LEDGER_KEYS) counts[key] = ledgers[key].count;
  return {
    ok: true,
    schema: BUNDLE_SCHEMA,
    bundle,
    digest,
    signed: !!bundle.signature,
    trust: bundle.signature ? 'self-signed' : 'unsigned',
    signer: bundle.signature ? { keyId: bundle.signature.keyId, publicKey: bundle.signature.publicKey } : null,
    counts,
    out: outPath,
  };
}

// ── 离线验证 ─────────────────────────────────────────────────────────────────

function parseKeyPin(input) {
  if (isObject(input)) {
    if (input.publicKey) return { publicKey: input.publicKey, keyId: input.keyId || require('./actor').keyIdOfPublicKey(input.publicKey) };
    if (input.keyId) return { keyId: input.keyId };
  }
  const raw = String(input === undefined || input === null ? '' : input).trim();
  if (!raw) throw new Error('key pin is empty');
  if (KEYID_RE.test(raw)) return { keyId: raw };
  if (/^[A-Za-z0-9_-]{43}$/.test(raw)) {
    return { publicKey: raw, keyId: require('./actor').keyIdOfPublicKey(raw) };
  }
  const file = path.resolve(raw);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    const content = fs.readFileSync(file, 'utf8').trim();
    if (content.indexOf('-----BEGIN') !== -1) {
      const keyObj = content.indexOf('PUBLIC KEY') !== -1 ? crypto.createPublicKey(content) : crypto.createPublicKey(crypto.createPrivateKey(content));
      const spki = keyObj.export({ format: 'der', type: 'spki' });
      const publicKey = spki.subarray(spki.length - 32).toString('base64url');
      return { publicKey, keyId: require('./actor').keyIdOfPublicKey(publicKey) };
    }
    try {
      const doc = JSON.parse(content);
      if (isObject(doc) && (doc.publicKey || doc.keyId)) return parseKeyPin(doc);
    } catch (error) { /* fall through */ }
  }
  throw new Error('unrecognized key pin (use base64url publicKey, ed25519:<16hex>, or a key/JSON file)');
}

function pinMatches(pin, signature) {
  if (!pin || !signature) return false;
  if (pin.keyId && pin.keyId !== signature.keyId) return false;
  if (pin.publicKey && pin.publicKey !== signature.publicKey) return false;
  return true;
}

function verifySingleCheckpoint(cp, options = {}) {
  const errors = [];
  const add = (code, message) => errors.push({ scope: 'checkpoint', code, message });
  if (!isObject(cp)) {
    add('CHECKPOINT_MISMATCH', 'pinned checkpoint must be an object');
    return { ok: false, errors, signed: false };
  }
  if (cp.schema !== CHECKPOINT_SCHEMA) add('CHECKPOINT_MISMATCH', 'pinned checkpoint schema must be ' + CHECKPOINT_SCHEMA);
  const expected = chainHash(cp.prevCheckpointHash || GENESIS_HASH, cp);
  if (cp.hash !== expected) add('CHECKPOINT_MISMATCH', 'pinned checkpoint hash does not match its content');
  let signed = false;
  if (cp.signature === undefined || cp.signature === null) {
    add('UNSIGNED_CHECKPOINT', 'pinned checkpoint must carry an Ed25519 signature');
  } else {
    const verified = mergeLedger.verifyCheckpointSignature(cp);
    if (!verified.ok) add('CHECKPOINT_SIGNATURE_INVALID', verified.reason || 'pinned checkpoint signature invalid');
    else signed = true;
  }
  if (options.pin && cp.signature && !pinMatches(options.pin, cp.signature)) {
    add('KEY_PIN_MISMATCH', 'pinned checkpoint signature does not match --key pin');
  }
  return { ok: errors.length === 0, errors, signed };
}

/**
 * 离线验证账本包（不读口袋目录）。options: { key?, checkpoint?, checkpoints? }
 * 返回 { ok, schema, digest, signed, trust, okForTrust, signer, ledgers, checkpoint, errors }
 */
function verifyLedgerBundle(bundle, options = {}) {
  const errors = [];
  const add = (scope, code, message) => errors.push({ scope, code, message });
  if (!isObject(bundle)) {
    add('bundle', 'NOT_OBJECT', 'ledger bundle must be an object');
    return {
      ok: false, schema: BUNDLE_SCHEMA, digest: null, signed: false, trust: 'untrusted', okForTrust: false,
      signer: null, ledgers: {}, checkpoint: { pinned: 0, matched: 0 }, errors,
    };
  }
  for (const key of Object.keys(bundle)) {
    if (BUNDLE_KEYS.indexOf(key) === -1) add('bundle', 'UNKNOWN_FIELD', 'unknown field: ' + key);
  }
  if (bundle.schema !== BUNDLE_SCHEMA) add('bundle', 'SCHEMA', 'schema must be ' + BUNDLE_SCHEMA);
  if (typeof bundle.createdAt !== 'string' || !bundle.createdAt.trim()) add('bundle', 'MISSING_FIELD', 'createdAt required');
  if (!isObject(bundle.ledgers)) add('bundle', 'MISSING_FIELD', 'ledgers must be an object');

  let computedDigest = null;
  if (isObject(bundle.ledgers)) {
    computedDigest = 'sha256:' + sha256Hex(canonicalJson({ schema: bundle.schema, createdAt: bundle.createdAt, ledgers: bundle.ledgers }));
    if (bundle.digest !== computedDigest) add('bundle', 'BUNDLE_DIGEST', 'bundle digest does not match content');
  }

  // 签名与信任阶梯（signature 缺失或 null 都表示显式未签名，不得当作已验证）
  let signed = false;
  let signatureValid = false;
  let signer = null;
  const hasSignature = Object.prototype.hasOwnProperty.call(bundle, 'signature') && bundle.signature !== null && bundle.signature !== undefined;
  if (hasSignature) {
    signed = true;
    const unsignedBundle = Object.assign({}, bundle);
    delete unsignedBundle.signature;
    const verified = verifyDocumentSignature(unsignedBundle, bundle.signature, BUNDLE_SIGN_DOMAIN);
    if (!verified.ok) add('signature', verified.code || 'SIGNATURE_INVALID', verified.reason || 'signature invalid');
    else {
      signatureValid = true;
      signer = { keyId: bundle.signature.keyId, publicKey: bundle.signature.publicKey };
    }
  }
  let trust = 'unsigned';
  if (signed) trust = signatureValid ? 'self-signed' : 'untrusted';
  if (signatureValid && options.key) {
    let pin = null;
    try { pin = parseKeyPin(options.key); }
    catch (error) { add('signature', 'BAD_KEY', error.message); }
    if (pin) {
      if (pinMatches(pin, bundle.signature)) trust = 'pinned';
      else { trust = 'untrusted'; add('signature', 'KEY_PIN_MISMATCH', 'bundle signer does not match --key pin'); }
    }
  }

  // 各账本链
  const ledgers = {};
  const declaredLedgers = isObject(bundle.ledgers) ? bundle.ledgers : {};
  for (const key of Object.keys(declaredLedgers)) {
    if (LEDGER_KEYS.indexOf(key) === -1) add('ledgers', 'UNKNOWN_LEDGER', 'unknown ledger: ' + key);
  }
  for (const key of LEDGER_KEYS) {
    const section = declaredLedgers[key];
    if (!isObject(section)) {
      add(key, 'MISSING_LEDGER', 'ledger section missing: ' + key);
      ledgers[key] = { ok: false, count: 0, head: null };
      continue;
    }
    const checked = key === 'review'
      ? verifyReviewEntries(section.entries)
      : verifyPrefixedEntries(section.entries, LEDGER_SPECS[key]);
    const expectedSchema = LEDGER_SPECS[key] ? LEDGER_SPECS[key].schema : REVIEW_LEDGER_SCHEMA;
    if (section.schema !== expectedSchema) add(key, 'BAD_SCHEMA', 'ledger schema must be ' + expectedSchema);
    if (section.file !== LEDGER_FILES[key]) add(key, 'BAD_FILE', 'ledger file must be ' + LEDGER_FILES[key]);
    for (const error of checked.errors) add(key, error.code, (error.message || 'invalid entry') + (error.index !== undefined ? ' at index ' + error.index : ''));
    if (section.count !== checked.count) add(key, 'BAD_COUNT', 'declared count ' + section.count + ' !== ' + checked.count);
    if (section.head !== checked.head) add(key, 'BAD_HEAD', 'declared head does not match chain head');
    const entry = { ok: checked.ok && section.count === checked.count && section.head === checked.head, count: checked.count, head: checked.head };
    if (key === 'checkpoints') {
      let signedCount = 0;
      let unsignedCount = 0;
      for (let i = 0; i < (Array.isArray(section.entries) ? section.entries.length : 0); i++) {
        const cp = section.entries[i];
        if (!isObject(cp)) continue;
        if (cp.signature === undefined || cp.signature === null) { unsignedCount += 1; continue; }
        const verified = mergeLedger.verifyCheckpointSignature(cp);
        if (!verified.ok) add('checkpoints', 'CHECKPOINT_SIGNATURE_INVALID', 'checkpoint #' + (i + 1) + ': ' + (verified.reason || 'signature invalid'));
        else signedCount += 1;
      }
      entry.signed = signedCount;
      entry.unsigned = unsignedCount;
    }
    if (key === 'revocations') {
      const last = Array.isArray(section.entries) && section.entries.length ? section.entries[section.entries.length - 1] : null;
      entry.epoch = last && Number.isInteger(last.epoch) ? last.epoch : 0;
      if (section.epoch !== entry.epoch) add(key, 'BAD_EPOCH', 'declared epoch does not match last entry');
      let signedCount = 0;
      let unsignedCount = 0;
      const capLib = require('./agent-cap');
      for (let i = 0; i < (Array.isArray(section.entries) ? section.entries.length : 0); i++) {
        const rev = section.entries[i];
        if (!isObject(rev)) continue;
        if (rev.signature === undefined || rev.signature === null) { unsignedCount += 1; continue; }
        const verified = capLib.verifyRevocationSignature(rev);
        if (!verified.ok) add('revocations', 'REVOCATION_SIGNATURE_INVALID', 'revocation #' + (i + 1) + ': ' + (verified.reason || 'signature invalid'));
        else signedCount += 1;
      }
      entry.signed = signedCount;
      entry.unsigned = unsignedCount;
    }
    ledgers[key] = entry;
  }

  // 钉住的已签名检查点（防尾部截断/整体回滚）
  let pinnedInput = options.checkpoint !== undefined ? options.checkpoint : options.checkpoints;
  const pinnedList = pinnedInput === undefined || pinnedInput === null ? [] : (Array.isArray(pinnedInput) ? pinnedInput : [pinnedInput]);
  let matched = 0;
  let pin = null;
  if (options.key) { try { pin = parseKeyPin(options.key); } catch (error) { /* 已记录 BAD_KEY */ } }
  for (const cp of pinnedList) {
    const result = verifySingleCheckpoint(cp, { pin });
    for (const error of result.errors) errors.push(error);
    const section = declaredLedgers.checkpoints;
    const entries = section && Array.isArray(section.entries) ? section.entries : [];
    const found = entries.find((item) => isObject(item) && item.hash === cp.hash);
    if (!found) {
      add('checkpoint', 'CHECKPOINT_MISMATCH', 'pinned checkpoint is missing from bundle (tail truncated or rolled back)');
    } else {
      const foundBody = Object.assign({}, found);
      const pinnedBody = Object.assign({}, cp);
      delete foundBody.signature;
      delete pinnedBody.signature;
      if (canonicalJson(foundBody) !== canonicalJson(pinnedBody)) {
        add('checkpoint', 'CHECKPOINT_MISMATCH', 'pinned checkpoint content differs from bundle entry');
      } else if (result.ok) {
        matched += 1;
      }
    }
  }

  const ok = errors.length === 0;
  return {
    ok,
    schema: BUNDLE_SCHEMA,
    digest: computedDigest,
    signed,
    trust,
    okForTrust: ok && trust === 'pinned',
    signer,
    ledgers,
    checkpoint: { pinned: pinnedList.length, matched },
    errors,
  };
}

function exitCodeFor(result) {
  if (!result || !result.ok) return 1;
  return result.trust === 'pinned' ? 0 : 2;
}

function readBundleFile(file) {
  const resolved = path.resolve(String(file));
  const text = normalizeText(fs.readFileSync(resolved, 'utf8'));
  return JSON.parse(text);
}

module.exports = {
  BUNDLE_SCHEMA,
  FRAMES_LEDGER_SCHEMA,
  LEASES_LEDGER_SCHEMA,
  REVIEW_LEDGER_SCHEMA,
  MERGE_LEDGER_SCHEMA,
  REVOCATION_SCHEMA,
  CHECKPOINT_SCHEMA,
  GENESIS_HASH,
  BUNDLE_SIGN_DOMAIN,
  CHECKPOINT_SIGN_DOMAIN,
  LEDGER_KEYS,
  LEDGER_FILES,
  framesLedgerPath,
  leasesLedgerPath,
  reviewLedgerPath,
  ledgerFilePath,
  chainHash,
  verifyPrefixedEntries,
  verifyReviewEntries,
  appendFrameEntry,
  appendLeaseEntry,
  readFramesLedger,
  readLeasesLedger,
  readReviewLedger,
  collectLedgers,
  exportLedgerBundle,
  verifyLedgerBundle,
  verifySingleCheckpoint,
  parseKeyPin,
  exitCodeFor,
  readBundleFile,
};
