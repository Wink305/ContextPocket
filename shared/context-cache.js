'use strict';

/**
 * ContextPocket 4.0 M1 — CIR 派生缓存（`.contextpocket/cache/cir/`）。
 * 可删可重建；读时重算 outputDigest，不符即丢弃；永不进快照哈希。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');

const CACHE_PREFIX = 'cir-cache/1';
const PASS_VERSION = '1';
const RULE_VERSION = 'context-cover/1.0.0';

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function cirCacheKey(inputDigests, pass = 'cover') {
  return sha256(CACHE_PREFIX + '\0' + pass + '\0' + PASS_VERSION + '\0' + RULE_VERSION + '\0' + canonicalJson(inputDigests));
}

function cacheDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'cache', 'cir');
}

function cacheFile(pocketDir, key) {
  return path.join(cacheDir(pocketDir), key.replace(/^sha256:/, '') + '.json');
}

function readCirCache(pocketDir, key) {
  const file = cacheFile(pocketDir, key);
  if (!fs.existsSync(file)) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!entry || entry.key !== key || !entry.output) return null;
    const expected = sha256(canonicalJson(entry.output));
    if (entry.outputDigest !== expected) {
      // 篡改或损坏：丢弃并重算。
      fs.rmSync(file, { force: true });
      return null;
    }
    return entry;
  } catch (e) {
    try { fs.rmSync(file, { force: true }); } catch (ignored) { /* ignore */ }
    return null;
  }
}

function writeCirCache(pocketDir, key, inputDigests, output) {
  const dir = cacheDir(pocketDir);
  fs.mkdirSync(dir, { recursive: true });
  const entry = {
    key,
    inputDigests,
    outputDigest: sha256(canonicalJson(output)),
    output,
  };
  fs.writeFileSync(cacheFile(pocketDir, key), JSON.stringify(entry, null, 2) + '\n', 'utf8');
  return entry;
}

function clearCirCache(pocketDir) {
  const dir = cacheDir(pocketDir);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

module.exports = {
  CACHE_PREFIX,
  PASS_VERSION,
  RULE_VERSION,
  cirCacheKey,
  cacheDir,
  cacheFile,
  readCirCache,
  writeCirCache,
  clearCirCache,
};
