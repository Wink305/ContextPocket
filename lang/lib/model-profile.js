'use strict';

/**
 * ContextPocket 4.0 M1 — 模型档案 `model-profile/v1`。
 *
 * 档案只进入 P7–P9（budget / layout / prove），不进入 lower/resolve/link/cover，
 * 因此不改变 `covered must` 集合（F1）。仓库不硬编码任何厂商标识；
 * 未知档案一律 `PROFILE_INVALID`，不静默回退。
 */

const fs = require('fs');
const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');

const PROFILE_SCHEMA = 'model-profile/v1';
const PROFILE_FIELDS = ['schema', 'id', 'contextTokens', 'effectiveTokens', 'safetyRatio', 'costModel',
  'supportsTools', 'supportsAnchors', 'jsonOnly', 'prefersCompact', 'cache', 'layout', 'tokenizer'];

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function profileError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && (max === undefined || value <= max);
}

/** 通用默认档案：不含任何厂商标识，只提供保守的整数预算。 */
const DEFAULT_PROFILE = {
  schema: PROFILE_SCHEMA,
  id: 'default',
  contextTokens: 128000,
  effectiveTokens: 96000,
  safetyRatio: 750,
  costModel: 'codepoint-v1',
  supportsTools: true,
  supportsAnchors: true,
  jsonOnly: false,
  prefersCompact: false,
  cache: {
    mode: 'prefix',
    minPrefixTokens: 1024,
    blockTokens: 1024,
    ttlSeconds: 300,
    writeMultPermille: 1250,
    hitMultPermille: 100,
    breakpoints: 2,
  },
  layout: {
    stablePrefix: true,
    bookend: false,
    maxRepeat: 2,
    tailRepeatMaxRatioPermille: 150,
    riskWeights: { hard: 5, evidence: 2, gaps: 3 },
  },
  tokenizer: { kind: 'estimate', bytesPerTokenPermille: 4000 },
};

function validateProfile(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isObj(doc)) { add('NOT_OBJECT', 'profile must be an object'); return errors; }
  for (const key of Object.keys(doc)) {
    if (PROFILE_FIELDS.indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown profile field: ' + key);
  }
  if (doc.schema !== PROFILE_SCHEMA) add('SCHEMA', 'schema must be model-profile/v1');
  if (typeof doc.id !== 'string' || !doc.id) add('MISSING_FIELD', 'id is required');
  if (!isInt(doc.contextTokens, 1)) add('BAD_RANGE', 'contextTokens must be a positive integer');
  if (!isInt(doc.safetyRatio, 0, 1000)) add('BAD_RANGE', 'safetyRatio must be integer 0..1000');
  if (!isInt(doc.effectiveTokens, 1)) add('BAD_RANGE', 'effectiveTokens must be a positive integer');
  if (isInt(doc.contextTokens, 1) && isInt(doc.effectiveTokens, 1)) {
    if (doc.effectiveTokens > doc.contextTokens) add('EFFECTIVE_TOKENS_EXCEEDED', 'effectiveTokens exceeds contextTokens');
    if (isInt(doc.safetyRatio, 1, 1000) && doc.effectiveTokens > Math.floor(doc.contextTokens * doc.safetyRatio / 1000)) {
      add('EFFECTIVE_TOKENS_EXCEEDED', 'effectiveTokens exceeds safetyRatio budget');
    }
  }
  if (doc.costModel !== 'codepoint-v1') add('UNKNOWN_COST_MODEL', 'costModel must be codepoint-v1');
  for (const key of ['supportsTools', 'supportsAnchors', 'jsonOnly', 'prefersCompact']) {
    if (typeof doc[key] !== 'boolean') add('BAD_TYPE', key + ' must be a boolean');
  }
  if (!isObj(doc.tokenizer)) add('MISSING_FIELD', 'tokenizer is required');
  else {
    for (const key of Object.keys(doc.tokenizer)) {
      if (['kind', 'bytesPerTokenPermille'].indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown tokenizer field: ' + key);
    }
    if (doc.tokenizer.kind !== 'estimate') add('UNKNOWN_TOKENIZER', 'tokenizer.kind must be estimate');
    if (!isInt(doc.tokenizer.bytesPerTokenPermille, 1)) add('BAD_RANGE', 'bytesPerTokenPermille must be positive integer');
  }
  if (!isObj(doc.cache)) add('MISSING_FIELD', 'cache is required');
  else {
    for (const key of Object.keys(doc.cache)) {
      if (['mode', 'minPrefixTokens', 'blockTokens', 'ttlSeconds', 'writeMultPermille', 'hitMultPermille', 'breakpoints'].indexOf(key) === -1) {
        add('UNKNOWN_FIELD', 'unknown cache field: ' + key);
      }
    }
    if (['none', 'prefix', 'block'].indexOf(doc.cache.mode) === -1) add('UNKNOWN_CACHE_MODE', 'cache.mode invalid');
    if (!isInt(doc.cache.minPrefixTokens, 0)) add('BAD_RANGE', 'minPrefixTokens invalid');
    if (!isInt(doc.cache.blockTokens, 1)) add('BAD_RANGE', 'blockTokens invalid');
    if (!isInt(doc.cache.ttlSeconds, 0)) add('BAD_RANGE', 'ttlSeconds invalid');
    if (!isInt(doc.cache.writeMultPermille, 1000)) add('BAD_RANGE', 'writeMultPermille must be >= 1000');
    if (!isInt(doc.cache.hitMultPermille, 0)) add('BAD_RANGE', 'hitMultPermille invalid');
    if (!isInt(doc.cache.breakpoints, 0)) add('BAD_RANGE', 'breakpoints invalid');
  }
  if (!isObj(doc.layout)) add('MISSING_FIELD', 'layout is required');
  else {
    for (const key of Object.keys(doc.layout)) {
      if (['stablePrefix', 'bookend', 'maxRepeat', 'tailRepeatMaxRatioPermille', 'riskWeights'].indexOf(key) === -1) {
        add('UNKNOWN_FIELD', 'unknown layout field: ' + key);
      }
    }
    if (typeof doc.layout.stablePrefix !== 'boolean' || typeof doc.layout.bookend !== 'boolean') add('BAD_TYPE', 'layout booleans invalid');
    if (!isInt(doc.layout.maxRepeat, 0, 2)) add('BAD_RANGE', 'maxRepeat must be 0..2');
    if (!isInt(doc.layout.tailRepeatMaxRatioPermille, 0, 150)) add('TAIL_RATIO_EXCEEDED', 'tailRepeatMaxRatioPermille must be <= 150');
    if (!isObj(doc.layout.riskWeights)) add('BAD_TYPE', 'riskWeights required');
    else {
      for (const key of ['hard', 'evidence', 'gaps']) {
        if (!isInt(doc.layout.riskWeights[key], 1)) add('BAD_RANGE', 'riskWeights.' + key + ' must be positive integer');
      }
      for (const key of Object.keys(doc.layout.riskWeights)) {
        if (['hard', 'evidence', 'gaps'].indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown riskWeights field: ' + key);
      }
    }
  }
  return errors;
}

function profileDigest(profile) {
  return sha256(canonicalJson(profile));
}

function loadProfile(input) {
  let doc;
  if (input === undefined || input === null || input === 'default') {
    doc = JSON.parse(JSON.stringify(DEFAULT_PROFILE));
  } else if (typeof input === 'string') {
    if (!fs.existsSync(input)) throw profileError('PROFILE_INVALID', 'profile file not found: ' + input);
    try {
      doc = JSON.parse(fs.readFileSync(input, 'utf8'));
    } catch (e) {
      throw profileError('PROFILE_INVALID', 'profile is not valid JSON: ' + e.message);
    }
  } else {
    doc = JSON.parse(JSON.stringify(input));
  }
  const errors = validateProfile(doc);
  if (errors.length > 0) {
    throw profileError('PROFILE_INVALID', errors[0].code + ': ' + errors[0].message);
  }
  return doc;
}

module.exports = {
  PROFILE_SCHEMA,
  PROFILE_FIELDS,
  DEFAULT_PROFILE,
  validateProfile,
  profileDigest,
  loadProfile,
  profileError,
};
