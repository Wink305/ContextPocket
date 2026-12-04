'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureDir, lockedWrite, readTextOr, writeAtomic } = require('./io');

function isoNow() { return new Date().toISOString(); }
function generateIntentId() { return 'intent_' + crypto.randomBytes(12).toString('hex'); }
function intentPath(pocketDir) { return path.join(pocketDir, '.contextpocket', 'intents.jsonl'); }

function readIntents(pocketDir) {
  const p = intentPath(pocketDir);
  const lines = readTextOr(p, '').split(/\r?\n/).filter((line) => line.trim());
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); } catch (e) {
      throw new Error('Invalid intent ledger JSON on line ' + (i + 1) + ': ' + e.message);
    }
  }
  return out;
}

function overlap(a, b) {
  const af = (a.files || []).map(String).sort().join('\n');
  const bf = (b.files || []).map(String).sort().join('\n');
  if (a.claimId && b.claimId && a.claimId === b.claimId) return true;
  return af !== '' && bf !== '' && (af.split('\n').some((f) => bf.split('\n').indexOf(f) !== -1));
}

function openIntentImpl(pocketDir, input) {
  const now = new Date();
  const ttl = Number(input.ttlMinutes === undefined ? 30 : input.ttlMinutes);
  if (!Number.isFinite(ttl) || ttl <= 0) return { ok: false, error: 'ttl must be a positive number of minutes' };
  const intent = {
    intentId: input.intentId || generateIntentId(),
    eventId: input.eventId || null,
    claimId: input.claimId || null,
    author: input.author || 'unknown',
    files: (input.files || []).map(String),
    baseSnapshotId: input.baseSnapshotId || null,
    createdAt: input.createdAt || isoNow(),
    expiresAt: input.expiresAt || new Date(now.getTime() + ttl * 60000).toISOString(),
    status: 'open',
  };
  const all = readIntents(pocketDir);
  const conflicts = all.filter((old) => old.status === 'open' && old.expiresAt && new Date(old.expiresAt).getTime() > now.getTime() && overlap(intent, old));
  if (conflicts.length) {
    intent.status = 'conflicted';
  }
  ensureDir(path.dirname(intentPath(pocketDir)));
  writeAtomic(intentPath(pocketDir), (all.map((item) => JSON.stringify(item)).join('\n') + (all.length ? '\n' : '') + JSON.stringify(intent) + '\n'));
  return { ok: true, intent, conflicts: conflicts.map((item) => item.intentId) };
}

function closeIntentImpl(pocketDir, intentId) {
  const all = readIntents(pocketDir);
  let found = false;
  const updated = all.map((item) => {
    if (item.intentId !== intentId) return item;
    found = true;
    return Object.assign({}, item, { status: 'closed', closedAt: isoNow() });
  });
  if (!found) return { ok: false, error: 'Intent not found: ' + intentId };
  ensureDir(path.dirname(intentPath(pocketDir)));
  writeAtomic(intentPath(pocketDir), updated.map((item) => JSON.stringify(item)).join('\n') + '\n');
  return { ok: true, intentId };
}

function listIntentsImpl(pocketDir) {
  const now = Date.now();
  const items = readIntents(pocketDir).map((item) => {
    if (item.status === 'open' && item.expiresAt && new Date(item.expiresAt).getTime() <= now) {
      return Object.assign({}, item, { status: 'expired' });
    }
    return item;
  });
  return { ok: true, intents: items };
}

module.exports = {
  generateIntentId,
  intentPath,
  readIntents,
  openIntent: lockedWrite(openIntentImpl),
  closeIntent: lockedWrite(closeIntentImpl),
  listIntents: listIntentsImpl,
};
