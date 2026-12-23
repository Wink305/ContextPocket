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
  return 'sha256:' + sha256Hex(String(prevHash) + '\n' + canonicalJson(body));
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
    const expected = 'sha256:' + sha256Hex(String(prevCheckpointHash || GENESIS_HASH) + '\n' + canonicalJson(without));
    if (entry.hash !== expected) {
      const err = new Error('checkpoint hash mismatch at line ' + (i + 1));
      err.code = 'LEDGER_INVALID';
      throw err;
    }
    entries.push(entry);
    prevCheckpointHash = entry.hash;
  }
  return { entries, head: entries.length ? entries[entries.length - 1].hash : null, exists: true };
}

/**
 * 追加检查点。body: {coveredFrontier, shardDigest, resolved, openConflicts, tombstones, createdAt?}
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
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const prefix = text && !text.endsWith('\n') ? text + '\n' : text;
    writeAtomic(file, prefix + JSON.stringify(entry) + '\n');
    return entry;
  });
}

function verifyCheckpoints(pocketDir) {
  try {
    const data = readCheckpoints(pocketDir);
    return { ok: true, entries: data.entries, head: data.head, count: data.entries.length };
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
  mergeLedgerPath,
  checkpointPath,
  chainEntryHash,
  readMergeLedger,
  ledgerHead,
  appendMergeLedger,
  verifyMergeLedger,
  readCheckpoints,
  appendCheckpoint,
  verifyCheckpoints,
  frontierCovers,
};
