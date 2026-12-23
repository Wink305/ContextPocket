'use strict';

/**
 * Provider ABI v1（`provider-abi/v1`）纯校验与物化规则。
 *
 * 规范件：docs/contracts/provider-abi.v1.md；PLAN-4.0 §4.2。
 * 本模块不读文件系统：entry 字节、lock 表与 sources 由调用方（provider-host）传入。
 * `provider.json` 禁止携带 digest；digest = sha256(canonicalJson(meta) ‖ entry 字节)。
 */

const crypto = require('crypto');

const ABI_VERSION = 'provider-abi/v1';
const PROVIDER_FIELDS = Object.freeze([
  'abi', 'id', 'version', 'entry', 'runtime', 'inputs', 'outputs',
  'deterministic', 'maxStrength', 'sandbox', 'limits',
]);
const LIMIT_FIELDS = Object.freeze(['timeoutMs', 'maxNodes', 'maxEdges', 'maxOutputBytes', 'maxRssMb']);
const STRENGTH_RANK = Object.freeze({ unknown: 0, inferred: 1, weak: 2, strong: 3, verified: 4 });
const MAX_STRENGTHS = Object.freeze(['inferred', 'weak', 'strong']);
const STABLE_ERROR_CODES = Object.freeze([
  'E_PROVIDER_MANIFEST', 'E_PROVIDER_DIGEST', 'E_PROVIDER_IO', 'E_PROVIDER_NONDETERMINISTIC',
  'E_PROVIDER_SCHEMA', 'E_PROVIDER_STRENGTH', 'E_PROVIDER_MISSING_PROVENANCE', 'E_PROVIDER_LIMIT',
  'E_PROVIDER_TIMEOUT', 'E_PROVIDER_CRASH',
]);
const NODE_FIELDS = Object.freeze([
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo',
  'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label',
]);
const EDGE_FIELDS = Object.freeze([
  'from', 'to', 'type', 'source', 'evidenceStrength', 'scope',
  'recordedAt', 'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance',
]);
const V5_NODE_TYPES = Object.freeze([
  'Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision', 'Commit', 'Test', 'Workflow',
  'Symbol', 'Hypothesis', 'Impact', 'Rule', 'Conflict',
]);
const V5_EDGE_TYPES = Object.freeze([
  'affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates', 'supersedes', 'corrects',
  'implements', 'assumed-in', 'declared', 'hypothetical', 'predicts', 'conflicts-with',
]);
const NODE_STATUSES = Object.freeze([
  'active', 'ended', 'corrected', 'superseded', 'uncertain', 'draft', 'stale', 'declared', 'unverified',
  'unresolved', 'blocked', 'hypothetical', 'retracted', 'open', 'resolved', 'dismissed',
]);

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return 'null';
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function isStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}
function isInt(v, min) {
  return Number.isInteger(v) && (min === undefined || v >= min);
}
function isStrArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}
function addErr(errors, code, message) {
  errors.push({ code, message });
}
function fieldErrors(errors, doc, allowed) {
  for (const key of Object.keys(doc)) if (allowed.indexOf(key) === -1) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
}
function safePath(p) {
  return typeof p === 'string' && p.length > 0
    && p.indexOf('\\') === -1 && !p.startsWith('/') && !/^[A-Za-z]:/.test(p)
    && p.split('/').indexOf('..') === -1;
}
function safeGlob(g) {
  if (!isStr(g) || g.indexOf('\\') !== -1 || g.startsWith('/') || g.startsWith('!')) return false;
  return g.split('/').indexOf('..') === -1;
}

/** 契约 §6 错误码校验器；`digest` 字段专属 MANIFEST_DIGEST_FORBIDDEN。 */
function validateProviderManifest(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'provider manifest must be an object'); return errors; }
  for (const key of Object.keys(doc)) {
    if (key === 'digest') addErr(errors, 'MANIFEST_DIGEST_FORBIDDEN', 'provider.json must not carry digest; use providers.lock.json');
    else if (PROVIDER_FIELDS.indexOf(key) === -1) addErr(errors, 'UNKNOWN_FIELD', 'unknown provider field: ' + key);
  }
  if (doc.abi !== ABI_VERSION) addErr(errors, 'ABI', 'abi must be provider-abi/v1');
  if (typeof doc.id !== 'string' || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/.test(doc.id)) addErr(errors, 'BAD_ID', 'id must be dot-separated lowercase identifier');
  if (typeof doc.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(doc.version)) addErr(errors, 'BAD_VERSION', 'version must be x.y.z');
  if (!safePath(doc.entry) || !/\.js$/.test(doc.entry || '')) addErr(errors, 'BAD_ENTRY', 'entry must be a safe relative .js path');
  if (doc.runtime !== 'node') addErr(errors, 'BAD_RUNTIME', 'runtime must be node');
  if (!Array.isArray(doc.inputs)) addErr(errors, 'BAD_INPUTS', 'inputs must be an array');
  else {
    doc.inputs.forEach((input, i) => {
      const where = 'inputs[' + i + ']';
      if (!isObj(input)) { addErr(errors, 'BAD_INPUTS', where + ' must be an object'); return; }
      fieldErrors(errors, input, ['role', 'glob', 'maxBytes']);
      if (!isStr(input.role) || !safeGlob(input.glob)) addErr(errors, 'BAD_INPUTS', where + ' needs role/safe glob');
      if (!isInt(input.maxBytes, 1)) addErr(errors, 'BAD_INPUTS', where + '.maxBytes must be positive integer');
    });
  }
  if (!isObj(doc.outputs)) addErr(errors, 'BAD_OUTPUTS', 'outputs required');
  else {
    fieldErrors(errors, doc.outputs, ['nodeTypes', 'edgeTypes']);
    if (!isStrArray(doc.outputs.nodeTypes) || doc.outputs.nodeTypes.some((t) => V5_NODE_TYPES.indexOf(t) === -1)) addErr(errors, 'BAD_OUTPUTS', 'outputs.nodeTypes must be v5 node types');
    if (!isStrArray(doc.outputs.edgeTypes) || doc.outputs.edgeTypes.some((t) => V5_EDGE_TYPES.indexOf(t) === -1)) addErr(errors, 'BAD_OUTPUTS', 'outputs.edgeTypes must be v5 edge types');
  }
  if (doc.deterministic !== true) addErr(errors, 'NOT_DETERMINISTIC', 'deterministic must be true');
  if (MAX_STRENGTHS.indexOf(doc.maxStrength) === -1) addErr(errors, 'UNKNOWN_STRENGTH', 'maxStrength must be inferred/weak/strong');
  if (doc.sandbox !== 'worker') addErr(errors, 'BAD_SANDBOX', 'sandbox must be worker');
  if (!isObj(doc.limits)) addErr(errors, 'BAD_LIMITS', 'limits required');
  else {
    fieldErrors(errors, doc.limits, LIMIT_FIELDS);
    for (const key of LIMIT_FIELDS) if (!isInt(doc.limits[key], 1)) addErr(errors, 'BAD_LIMITS', 'limits.' + key + ' must be positive integer');
  }
  return errors;
}

/** 去掉 digest 后的规范元数据；只取白名单字段。 */
function manifestMeta(manifest) {
  const meta = {};
  for (const key of PROVIDER_FIELDS) if (manifest[key] !== undefined) meta[key] = manifest[key];
  return meta;
}

function computeProviderDigest(manifest, entryBytes) {
  const bytes = Buffer.isBuffer(entryBytes) ? entryBytes : Buffer.from(String(entryBytes), 'utf8');
  return 'sha256:' + sha256Hex(Buffer.concat([Buffer.from(canonicalJson(manifestMeta(manifest)), 'utf8'), bytes]));
}

function expandBraces(pattern) {
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  const close = pattern.indexOf('}', open);
  if (close === -1) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const parts = pattern.slice(open + 1, close).split(',');
  const out = [];
  for (const part of parts) {
    for (const expanded of expandBraces(head + part + tail)) out.push(expanded);
  }
  return out;
}

function singleGlobToRegExpSource(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else if ('.+^$()[]|{}\\'.indexOf(ch) !== -1) out += '\\' + ch;
    else out += ch;
  }
  return out;
}

function globToRegExp(glob) {
  const sources = expandBraces(glob).map(singleGlobToRegExpSource);
  return new RegExp('^(?:' + sources.join('|') + ')$');
}

function matchGlob(relPath, glob) {
  return globToRegExp(glob).test(relPath);
}

/**
 * 按 manifest.inputs 从宿主给定的已提交快照 sources 物化输入。
 * 任一匹配文件超过该 input 的 maxBytes 返回 E_PROVIDER_LIMIT（绝不截断）。
 */
function materializeInputs(manifest, sources) {
  // 运行时 manifest 由宿主附加 digest；磁盘 provider.json 的禁 digest 校验在 loadProvider 完成
  const inputErrors = validateProviderManifest(manifestMeta(manifest));
  if (inputErrors.length > 0) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: inputErrors.map((e) => e.code + ': ' + e.message).join('; ') };
  }
  const allKeys = Object.keys(sources || {});
  const picked = Object.create(null);
  for (const rule of manifest.inputs) {
    const re = globToRegExp(rule.glob);
    for (const key of allKeys) {
      if (!re.test(key)) continue;
      const entry = sources[key];
      const bytes = entry && typeof entry.bytes === 'number' ? entry.bytes : Buffer.byteLength(String(entry && entry.text || ''), 'utf8');
      if (bytes > rule.maxBytes) {
        return { ok: false, code: 'E_PROVIDER_LIMIT', message: 'source ' + key + ' (' + bytes + 'B) exceeds maxBytes ' + rule.maxBytes + ' for role ' + rule.role };
      }
      picked[key] = entry;
    }
  }
  const frozenSources = {};
  for (const key of Object.keys(picked).sort()) {
    const entry = sources[key] || {};
    const text = String(entry.text || '');
    const bytes = entry.bytes === undefined ? Buffer.byteLength(text, 'utf8') : entry.bytes;
    frozenSources[key] = Object.freeze({ text, sha256: entry.sha256 || '', bytes });
  }
  return { ok: true, sources: Object.freeze(frozenSources) };
}

/** 宿主侧输出上限/类型/强度/provenance 校验；任一失败整份拒绝。 */
function validateProviderOutput(result, manifest, expectedDigest) {
  if (!isObj(result) || !Array.isArray(result.nodes) || !Array.isArray(result.edges) || !Array.isArray(result.warnings)) {
    return { ok: false, code: 'E_PROVIDER_SCHEMA', message: 'result must contain nodes/edges/warnings arrays' };
  }
  const limits = manifest.limits || {};
  if (result.nodes.length > limits.maxNodes || result.edges.length > limits.maxEdges) {
    return { ok: false, code: 'E_PROVIDER_LIMIT', message: 'node/edge count exceeds limits' };
  }
  let outputBytes = 0;
  try {
    outputBytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
  } catch (e) {
    return { ok: false, code: 'E_PROVIDER_SCHEMA', message: 'result is not JSON-serializable' };
  }
  if (outputBytes > limits.maxOutputBytes) return { ok: false, code: 'E_PROVIDER_LIMIT', message: 'output bytes exceed limit' };
  if (!result.warnings.every((w) => typeof w === 'string')) return { ok: false, code: 'E_PROVIDER_SCHEMA', message: 'warnings must be strings' };

  const maxRank = STRENGTH_RANK[manifest.maxStrength];
  const digest = expectedDigest || manifest.digest;
  const checkItem = (item, where, fields) => {
    if (!isObj(item)) return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' must be an object' };
    for (const key of Object.keys(item)) {
      if (fields.indexOf(key) === -1) return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' unknown field ' + key };
    }
    const rank = STRENGTH_RANK[item.evidenceStrength];
    if (rank === undefined) return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' evidenceStrength invalid' };
    if (rank > maxRank) return { ok: false, code: 'E_PROVIDER_STRENGTH', message: where + ' exceeds maxStrength' };
    const prov = item.provenance;
    if (!isObj(prov) || prov.providerId !== manifest.id || prov.providerVersion !== manifest.version || prov.digest !== digest) {
      return { ok: false, code: 'E_PROVIDER_MISSING_PROVENANCE', message: where + ' provenance must match providerId/version/digest' };
    }
    if (item.status !== undefined && NODE_STATUSES.indexOf(item.status) === -1) {
      return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' status not in node-graph/v5 vocabulary' };
    }
    return null;
  };
  for (let i = 0; i < result.nodes.length; i++) {
    const node = result.nodes[i];
    const where = 'nodes[' + i + ']';
    if (!isObj(node) || !isStr(node.id) || manifest.outputs.nodeTypes.indexOf(node.type) === -1) {
      return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' id/type invalid or outside outputs whitelist' };
    }
    const err = checkItem(node, where, NODE_FIELDS);
    if (err) return err;
  }
  for (let i = 0; i < result.edges.length; i++) {
    const edge = result.edges[i];
    const where = 'edges[' + i + ']';
    if (!isObj(edge) || !isStr(edge.from) || !isStr(edge.to) || manifest.outputs.edgeTypes.indexOf(edge.type) === -1) {
      return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' from/to/type invalid or outside outputs whitelist' };
    }
    const err = checkItem(edge, where, EDGE_FIELDS);
    if (err) return err;
  }
  return { ok: true, result };
}

module.exports = {
  ABI_VERSION,
  PROVIDER_FIELDS,
  LIMIT_FIELDS,
  STRENGTH_RANK,
  STABLE_ERROR_CODES,
  canonicalJson,
  safePath,
  safeGlob,
  validateProviderManifest,
  manifestMeta,
  computeProviderDigest,
  expandBraces,
  globToRegExp,
  matchGlob,
  materializeInputs,
  validateProviderOutput,
};
