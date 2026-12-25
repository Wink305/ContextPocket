'use strict';

/**
 * ContextPocket 4.0 M3 — 合并账本与检查点（merge-ledger / journal-checkpoint/v1）
 *
 * merge-ledger.jsonl 每行哈希链：
 *   hash = sha256(prevHash + "\n" + canonicalJson(entry))，genesis 为 "0" × 64。
 * 本地链只防误改，不防蓄意重算；扣留靠 frontier / 分片收据对账暴露。
 *
 * 契约：docs/contracts/merge-proof.v1.md、docs/AGENT-PROTOCOL.md §6
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson } = require('./memory-snapshot');
const { withLock, writeAtomic, ensureDir } = require('./io');

const MERGE_LEDGER_SCHEMA = 'merge-ledger/v1';
const CHECKPOINT_SCHEMA = 'journal-checkpoint/v1';
const GENESIS_HASH = '0'.repeat(64);
const CHECKPOINT_SIGN_DOMAIN = 'CP-CHECKPOINT-V1\n';
const KEYID_RE = /^ed25519:[0-9a-f]{16}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function mergeLedgerPath(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'merge-ledger.jsonl');
}

function checkpointPath(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'checkpoints.jsonl');
}

function chainEntryHash(prevHash, entry) {
  const body = Object.assign({}, entry);
  delete body.hash;
  delete body.signature;
  return 'sha256:' + sha256Hex(String(prevHash) + '\n' + canonicalJson(body));
}

// ── 检查点签名（CP-CHECKPOINT-V1；签名覆盖含 hash 的条目，不含 signature 本身） ──

function checkpointSigningInput(entry) {
  const unsigned = Object.assign({}, entry);
  delete unsigned.signature;
  return Buffer.from(CHECKPOINT_SIGN_DOMAIN + canonicalJson(unsigned), 'utf8');
}

function signCheckpointEntry(entry, privateKey) {
  const actorLib = require('./actor');
  const key = actorLib.privateKeyObject(privateKey);
  const publicKey = actorLib.publicKeyOf(key);
  const keyId = actorLib.keyIdOfPublicKey(publicKey);
  const sig = crypto.sign(null, checkpointSigningInput(entry), key).toString('base64url');
  return { alg: 'Ed25519', keyId, publicKey, sig };
}

/** 验签：缺失返回 {ok:false, signed:false, code:'UNSIGNED'}；存在但无效返回 BAD_SIGNATURE。 */
function verifyCheckpointSignature(entry, publicKey) {
  if (!entry || typeof entry !== 'object' || entry.signature === undefined || entry.signature === null) {
    return { ok: false, signed: false, code: 'UNSIGNED', reason: 'checkpoint is unsigned' };
  }
  const sig = entry.signature;
  if (typeof sig !== 'object' || Array.isArray(sig) || sig.alg !== 'Ed25519' ||
      typeof sig.keyId !== 'string' || !KEYID_RE.test(sig.keyId) ||
      typeof sig.publicKey !== 'string' || !BASE64URL_RE.test(sig.publicKey) || sig.publicKey.length !== 43 ||
      typeof sig.sig !== 'string' || !BASE64URL_RE.test(sig.sig) || sig.sig.length !== 86) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'malformed checkpoint signature' };
  }
  const actorLib = require('./actor');
  if (actorLib.keyIdOfPublicKey(sig.publicKey) !== sig.keyId) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'signature.keyId does not match publicKey' };
  }
  const pub = publicKey || sig.publicKey;
  if (pub !== sig.publicKey) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'checkpoint publicKey does not match pinned key' };
  }
  try {
    const ok = crypto.verify(null, checkpointSigningInput(entry), actorLib.publicKeyObject(pub), Buffer.from(sig.sig, 'base64url'));
    return ok ? { ok: true, signed: true } : { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: 'checkpoint signature verification failed' };
  } catch (error) {
    return { ok: false, signed: true, code: 'BAD_SIGNATURE', reason: error.message };
  }
}

function readLedgerFile(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { lines: [], entries: [], head: null, exists: false };
    throw error;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const entries = [];
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (error) {
      const err = new Error('ledger invalid JSON at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    if (entry.seq !== i + 1 || entry.prevHash !== prevHash || entry.hash !== chainEntryHash(prevHash, entry)) {
      const err = new Error('ledger integrity check failed at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    entries.push(entry);
    prevHash = entry.hash;
  }
  return { lines, entries, head: entries.length ? entries[entries.length - 1].hash : null, exists: true };
}

function readMergeLedger(pocketDir) {
  return readLedgerFile(mergeLedgerPath(pocketDir));
}

function ledgerHead(pocketDir) {
  return readMergeLedger(pocketDir).head;
}

function appendLedgerEntry(pocketDir, file, schema, body) {
  ensureDir(path.dirname(file));
  return withLock(file, () => {
    const current = readLedgerFile(file);
    const prevHash = current.entries.length ? current.entries[current.entries.length - 1].hash : GENESIS_HASH;
    const seq = current.entries.length + 1;
    const payload = Object.assign({ schema, seq }, body, { prevHash });
    const entry = Object.assign({}, payload, { hash: chainEntryHash(prevHash, payload) });
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const prefix = text && !text.endsWith('\n') ? text + '\n' : text;
    writeAtomic(file, prefix + JSON.stringify(entry) + '\n');
    return entry;
  });
}

/**
 * 追加合并账本条目。body: {planId, proofDigest, outputDigest, appliedCount, ...}
 */
function appendMergeLedger(pocketDir, body = {}) {
  const entry = appendLedgerEntry(pocketDir, mergeLedgerPath(pocketDir), MERGE_LEDGER_SCHEMA, {
    planId: body.planId || null,
    proofDigest: body.proofDigest || null,
    outputDigest: body.outputDigest || null,
    appliedCount: Number.isInteger(body.appliedCount) ? body.appliedCount : 0,
    recordedAt: body.recordedAt || new Date().toISOString(),
    ...(body.extra && typeof body.extra === 'object' ? body.extra : {}),
  });
  return entry;
}

function verifyMergeLedger(pocketDir) {
  try {
    const ledger = readMergeLedger(pocketDir);
    return { ok: true, entries: ledger.entries, head: ledger.head, count: ledger.entries.length };
  } catch (error) {
    return { ok: false, code: error.code || 'LEDGER_INVALID', reason: error.message };
  }
}

// ── 检查点 journal-checkpoint/v1 ────────────────────────────────────────────

function readCheckpoints(pocketDir) {
  const file = checkpointPath(pocketDir);
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: [], head: null, exists: false };
    throw error;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const entries = [];
  let prevCheckpointHash = null;
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch (error) {
      const err = new Error('checkpoint invalid JSON at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    if (entry.schema !== CHECKPOINT_SCHEMA || entry.seq !== i + 1 || entry.prevCheckpointHash !== prevCheckpointHash) {
      const err = new Error('checkpoint integrity check failed at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    const without = Object.assign({}, entry);
    delete without.hash;
    delete without.signature;
    const expected = 'sha256:' + sha256Hex(String(prevCheckpointHash || GENESIS_HASH) + '\n' + canonicalJson(without));
    if (entry.hash !== expected) {
      const err = new Error('checkpoint hash mismatch at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    if (entry.signature !== undefined && entry.signature !== null) {
      const sig = verifyCheckpointSignature(entry);
      if (!sig.ok) {
        const err = new Error('checkpoint signature invalid at line ' + (i + 1) + ': ' + (sig.reason || sig.code));
        err.code = 'CHECKPOINT_SIGNATURE_INVALID';
        throw err;
      }
    }
    entries.push(entry);
    prevCheckpointHash = entry.hash;
  }
  return { entries, head: entries.length ? entries[entries.length - 1].hash : null, exists: true };
}

/**
 * 追加检查点。body: {coveredFrontier, shardDigest, resolved, openConflicts, tombstones, createdAt?, signer?}
 * signer 为 Ed25519 私钥（PEM / base64url / KeyObject）时，默认对条目签名（CP-CHECKPOINT-V1 域分离）。
 */
function appendCheckpoint(pocketDir, body = {}) {
  const file = checkpointPath(pocketDir);
  ensureDir(path.dirname(file));
  return withLock(file, () => {
    const current = readCheckpoints(pocketDir);
    const prevCheckpointHash = current.entries.length ? current.entries[current.entries.length - 1].hash : null;
    const seq = current.entries.length + 1;
    const payload = {
      schema: CHECKPOINT_SCHEMA,
      seq,
      coveredFrontier: body.coveredFrontier || {},
      shardDigest: body.shardDigest || null,
      resolved: body.resolved || {},
      openConflicts: body.openConflicts || [],
      tombstones: body.tombstones || [],
      prevCheckpointHash,
      createdAt: body.createdAt || new Date().toISOString(),
    };
    const hash = 'sha256:' + sha256Hex(String(prevCheckpointHash || GENESIS_HASH) + '\n' + canonicalJson(payload));
    const entry = Object.assign({}, payload, { hash });
    if (body.signer) entry.signature = signCheckpointEntry(entry, body.signer);
    else if (body.signer === null) entry.signature = null;
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const prefix = text && !text.endsWith('\n') ? text + '\n' : text;
    writeAtomic(file, prefix + JSON.stringify(entry) + '\n');
    return entry;
  });
}

function verifyCheckpoints(pocketDir) {
  try {
    const data = readCheckpoints(pocketDir);
    let signed = 0;
    for (const entry of data.entries) {
      if (entry.signature !== undefined && entry.signature !== null) signed += 1;
    }
    return {
      ok: true,
      entries: data.entries,
      head: data.head,
      count: data.entries.length,
      signed,
      unsigned: data.entries.length - signed,
    };
  } catch (error) {
    return { ok: false, code: error.code || 'CHECKPOINT_MISMATCH', reason: error.message };
  }
}

/** frontier 是否覆盖（每个写者 ≤ 给定 seq 都被检查点覆盖）。 */
function frontierCovers(coveredFrontier, frontier) {
  for (const writerId of Object.keys(frontier || {})) {
    if ((coveredFrontier[writerId] || 0) < frontier[writerId]) return false;
  }
  return true;
}

module.exports = {
  MERGE_LEDGER_SCHEMA,
  CHECKPOINT_SCHEMA,
  GENESIS_HASH,
  CHECKPOINT_SIGN_DOMAIN,
  mergeLedgerPath,
  checkpointPath,
  chainEntryHash,
  checkpointSigningInput,
  signCheckpointEntry,
  verifyCheckpointSignature,
  readMergeLedger,
  ledgerHead,
  appendMergeLedger,
  verifyMergeLedger,
  readCheckpoints,
  appendCheckpoint,
  verifyCheckpoints,
  frontierCovers,
};
