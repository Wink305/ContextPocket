'use strict';

/**
 * test-evidence/v1：JUnit / TAP 14 / coverage JSON 摄入与 Test 节点生成。
 *
 * 规范件：docs/contracts/test-evidence.v1.md；PLAN-4.0 §4.4。
 * 结果字段全部放 provenance.result（不改 NODE_FIELDS）；声明不产生 verifies。
 * 注：node-graph/v5 冻结的 status 枚举不含 passed/failed/error/skipped，图上节点 status 用
 * RESULT_TO_STATUS 映射，真实结果以 provenance.result.result 为准；stale 只在读取视图派生。
 */

const crypto = require('crypto');

const TE_SCHEMA = 'test-evidence/v1';
const TE_FIELDS = Object.freeze([
  'schema', 'runId', 'actor', 'artifactDigest', 'sourceFile', 'sourceHash',
  'format', 'recordedAt', 'tests', 'coverage', 'verifies', 'warnings',
]);
const TE_RESULTS = Object.freeze(['passed', 'failed', 'error', 'skipped']);
const TE_VERIFY_BASIS = Object.freeze(['ingested-result', 'explicit-ingested-binding']);
const RESULT_TO_STATUS = Object.freeze({ passed: 'active', failed: 'unresolved', error: 'unresolved', skipped: 'declared' });
const HASH = /^sha256:[0-9a-f]{64}$/;
const RUN = /^run_[0-9a-f]{24}$/;
const TESTID = /^test:run_[0-9a-f]{24}\/[0-9a-f]{16}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const SIGNATURE_DOMAIN = 'contextpocket-test-evidence/v1';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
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
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
function isInt(v, min) { return Number.isInteger(v) && (min === undefined || v >= min); }
function isStrArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }
function addErr(errors, code, message) { errors.push({ code, message }); }
function fieldErrors(errors, doc, allowed) {
  for (const key of Object.keys(doc)) if (allowed.indexOf(key) === -1) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
}
function safePath(p) {
  return typeof p === 'string' && p.length > 0
    && p.indexOf('\\') === -1 && !p.startsWith('/') && !/^[A-Za-z]:/.test(p)
    && p.split('/').indexOf('..') === -1;
}

function validateTestEvidence(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'test evidence must be an object'); return errors; }
  fieldErrors(errors, doc, TE_FIELDS);
  if (doc.schema !== TE_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be test-evidence/v1');
  if (typeof doc.runId !== 'string' || !RUN.test(doc.runId)) addErr(errors, 'BAD_ID', 'runId must be run_<24hex>');
  if (!isStr(doc.actor)) addErr(errors, 'MISSING_FIELD', 'actor required');
  if (typeof doc.artifactDigest !== 'string' || !HASH.test(doc.artifactDigest)) addErr(errors, 'BAD_HASH', 'artifactDigest must be sha256');
  if (!safePath(doc.sourceFile)) addErr(errors, 'BAD_PATH', 'sourceFile must be safe path');
  if (typeof doc.sourceHash !== 'string' || !HASH.test(doc.sourceHash)) addErr(errors, 'BAD_HASH', 'sourceHash must be sha256');
  if (['junit', 'tap', 'coverage'].indexOf(doc.format) === -1) addErr(errors, 'UNKNOWN_FORMAT', 'format invalid');
  if (typeof doc.recordedAt !== 'string' || !ISO.test(doc.recordedAt)) addErr(errors, 'BAD_TIME', 'recordedAt invalid');
  const testIds = new Set();
  if (!Array.isArray(doc.tests)) addErr(errors, 'FIELD_TYPE', 'tests must be an array');
  else {
    doc.tests.forEach((t, i) => {
      const where = 'tests[' + i + ']';
      if (!isObj(t)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, t, ['classname', 'name', 'result', 'durationMs', 'testId']);
      if (typeof t.classname !== 'string') addErr(errors, 'FIELD_TYPE', where + '.classname must be string');
      if (!isStr(t.name)) addErr(errors, 'MISSING_FIELD', where + '.name required');
      if (TE_RESULTS.indexOf(t.result) === -1) addErr(errors, 'UNKNOWN_RESULT', where + '.result invalid');
      if (t.durationMs !== null && !isInt(t.durationMs, 0)) addErr(errors, 'FIELD_TYPE', where + '.durationMs must be non-negative integer or null');
      if (typeof t.testId !== 'string' || !TESTID.test(t.testId)) addErr(errors, 'BAD_ID', where + '.testId invalid');
      else {
        if (typeof doc.runId === 'string' && typeof t.classname === 'string' && typeof t.name === 'string') {
          const expected = makeTestId(doc.runId, t.classname, t.name);
          if (t.testId !== expected) addErr(errors, 'TEST_ID_MISMATCH', where + '.testId does not match classname/name');
        }
        if (testIds.has(t.testId)) addErr(errors, 'UNKNOWN_TEST', where + ' duplicate testId ' + t.testId);
        testIds.add(t.testId);
      }
    });
  }
  if (doc.coverage !== undefined) {
    if (!isObj(doc.coverage)) addErr(errors, 'BAD_COVERAGE', 'coverage must be an object');
    else {
      fieldErrors(errors, doc.coverage, ['files']);
      if (!isObj(doc.coverage.files)) addErr(errors, 'BAD_COVERAGE', 'coverage.files must be an object');
      else {
        for (const file of Object.keys(doc.coverage.files)) {
          if (!safePath(file)) addErr(errors, 'BAD_PATH', 'coverage file path invalid: ' + file);
          if (typeof doc.coverage.files[file] !== 'boolean') addErr(errors, 'BAD_COVERAGE', 'coverage values must be booleans');
        }
      }
    }
  }
  if (!Array.isArray(doc.verifies)) addErr(errors, 'FIELD_TYPE', 'verifies must be an array');
  else {
    doc.verifies.forEach((v, i) => {
      const where = 'verifies[' + i + ']';
      if (!isObj(v)) { addErr(errors, 'BAD_VERIFIES', where + ' must be an object'); return; }
      fieldErrors(errors, v, ['testId', 'claimId', 'basis']);
      if (typeof v.testId !== 'string' || !testIds.has(v.testId)) addErr(errors, 'UNKNOWN_TEST', where + '.testId unknown');
      if (!isStr(v.claimId)) addErr(errors, 'BAD_VERIFIES', where + '.claimId required');
      if (TE_VERIFY_BASIS.indexOf(v.basis) === -1) addErr(errors, 'BAD_VERIFIES', where + '.basis must be ingested-result or explicit-ingested-binding');
    });
  }
  if (!isStrArray(doc.warnings)) addErr(errors, 'FIELD_TYPE', 'warnings must be strings');
  return errors;
}

function makeTestId(runId, classname, name) {
  return 'test:' + runId + '/' + sha256Hex(classname + '\u0000' + name).slice(0, 16);
}
function sha256Prefixed(bufOrText) {
  return 'sha256:' + crypto.createHash('sha256').update(bufOrText).digest('hex');
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
function parseAttrs(tag) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag)) !== null) attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  return attrs;
}

function parseJUnit(xml) {
  const text = String(xml || '');
  if (!/<testcase\b/.test(text) && !/<testsuite(s)?\b/.test(text)) return { error: 'E_EVIDENCE_FORMAT' };
  const openCount = (text.match(/<testcase\b[^>]*(?<!\/)>/g) || []).length;
  const closeCount = (text.match(/<\/testcase\s*>/g) || []).length;
  if (openCount !== closeCount) return { error: 'E_EVIDENCE_FORMAT' };
  const tests = [];
  const warnings = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const attrs = parseAttrs(m[1]);
    const inner = m[2] || '';
    let classname = attrs.classname || '';
    let name = attrs.name || '';
    if (!attrs.name) warnings.push('junit-missing-name');
    if (!attrs.classname) warnings.push('junit-missing-classname');
    classname = decodeEntities(classname);
    name = decodeEntities(name);
    if (!name) name = '(unnamed)';
    let result = 'passed';
    if (/<error\b/.test(inner)) result = 'error';
    else if (/<failure\b/.test(inner)) result = 'failed';
    else if (/<skipped\b/.test(inner)) result = 'skipped';
    let durationMs = null;
    if (attrs.time !== undefined) {
      const sec = Number(attrs.time);
      if (Number.isFinite(sec) && sec >= 0) durationMs = Math.round(sec * 1000);
      else warnings.push('junit-bad-time');
    }
    tests.push({ classname, name, result, durationMs });
  }
  return { tests, warnings };
}

function parseTap(tapText) {
  const lines = String(tapText || '').split(/\r?\n/);
  const tests = [];
  const warnings = [];
  let hasPlan = false;
  let expectedNum = 1;
  let outOfOrder = false;
  let currentClass = 'tap';
  let bail = null;
  for (const line of lines) {
    const sub = line.match(/^#\s*Subtest:\s*(.+)$/i);
    if (sub) { currentClass = sub[1].trim(); continue; }
    if (/^\s*1\.\.\d+/.test(line)) { hasPlan = true; continue; }
    if (/^\s*Bail out!/i.test(line)) { bail = line.trim(); continue; }
    const m = line.match(/^\s*(not\s+)?ok\b(?:\s+(\d+))?(?:\s*-\s*(.*))?$/i);
    if (!m) continue;
    const directive = (m[3] || '').match(/#\s*(SKIP|TODO)\b/i);
    let name = (m[3] || '').replace(/#\s*(SKIP|TODO)\b.*$/i, '').trim() || 'case-' + expectedNum;
    if (m[2]) {
      if (Number(m[2]) !== expectedNum) outOfOrder = true;
      expectedNum = Number(m[2]) + 1;
    }
    let result = m[1] ? 'failed' : 'passed';
    if (directive) result = 'skipped';
    tests.push({ classname: currentClass, name, result, durationMs: null });
  }
  if (!hasPlan) warnings.push('tap-no-plan');
  if (outOfOrder) warnings.push('tap-order');
  if (bail) {
    for (const t of tests) t.result = 'error';
    if (tests.length === 0) tests.push({ classname: 'tap', name: bail, result: 'error', durationMs: null });
    warnings.push('tap-bail-out');
  }
  return { tests, warnings };
}

function normalizePosix(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^webpack:\/\//, '');
}

function parseCoverage(input) {
  let data = input;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch (e) { return { error: 'E_EVIDENCE_FORMAT' }; }
  }
  if (!isObj(data)) return { error: 'E_EVIDENCE_FORMAT' };
  const files = Object.create(null);
  if (isObj(data.files) && Object.keys(data.files).every((k) => isObj(data.files[k]) && Array.isArray(data.files[k].executed_lines))) {
    for (const key of Object.keys(data.files)) {
      files[normalizePosix(key)] = data.files[key].executed_lines.length > 0;
    }
    return { coverage: { files }, warnings: [] };
  }
  const keys = Object.keys(data);
  if (keys.length === 0) return { error: 'E_EVIDENCE_FORMAT' };
  for (const key of keys) {
    const rec = data[key];
    if (!isObj(rec)) return { error: 'E_EVIDENCE_FORMAT' };
    let executed = null;
    if (isObj(rec.s)) executed = Object.keys(rec.s).some((k) => Number(rec.s[k]) > 0);
    else if (Array.isArray(rec.lines)) executed = rec.lines.some((v) => Number(v) > 0);
    else if (typeof rec.lines === 'number') executed = rec.lines > 0;
    if (executed === null) {
      if (isObj(rec.coverage) && isObj(rec.coverage.statementMap)) {
        executed = Object.keys(rec.coverage.s || {}).some((k) => Number(rec.coverage.s[k]) > 0);
      } else return { error: 'E_EVIDENCE_FORMAT' };
    }
    files[normalizePosix(key)] = !!executed;
  }
  return { coverage: { files }, warnings: [] };
}

/** 解析报告文本；失败返回 { ok:false, code:'E_EVIDENCE_FORMAT', message }（调用方跳过该文件并记 warnings）。 */
function parseReport(format, content) {
  let out;
  if (format === 'junit') out = parseJUnit(content);
  else if (format === 'tap') out = parseTap(content);
  else if (format === 'coverage') out = parseCoverage(content);
  else return { ok: false, code: 'E_EVIDENCE_FORMAT', message: 'unsupported report format: ' + format };
  if (out.error) return { ok: false, code: 'E_EVIDENCE_FORMAT', message: 'malformed ' + format + ' report' };
  return { ok: true, parsed: out };
}

/** 规范化 parsed + ctx → test-evidence/v1 文档（过契约校验，否则抛带 errors 的错误）。 */
function buildTestEvidence(parsed, ctx) {
  const runId = ctx.runId;
  const warnings = (parsed.warnings || []).slice();
  const rawTests = (parsed.tests || []).map((t) => ({
    classname: String(t.classname || ''),
    name: String(t.name || '(unnamed)'),
    result: t.result,
    durationMs: t.durationMs === undefined ? null : t.durationMs,
  }));
  const nameCounts = Object.create(null);
  const tests = rawTests.map((t) => {
    const key = t.classname + '\u0000' + t.name;
    nameCounts[key] = (nameCounts[key] || 0) + 1;
    const name = nameCounts[key] > 1 ? t.name + ' [' + nameCounts[key] + ']' : t.name;
    if (name !== t.name) warnings.push('duplicate-test-name-renamed');
    return {
      classname: t.classname,
      name,
      result: t.result,
      durationMs: t.durationMs,
      testId: makeTestId(runId, t.classname, name),
    };
  });

  const verifies = [];
  const seenVerify = new Set();
  const pushVerify = (testId, claimId, basis) => {
    const key = testId + '|' + claimId + '|' + basis;
    if (seenVerify.has(key)) return;
    seenVerify.add(key);
    verifies.push({ testId, claimId, basis });
  };
  const claimIds = ctx.claimIds || ctx.claims || [];
  for (const claimId of claimIds) {
    for (const t of tests) pushVerify(t.testId, claimId, 'explicit-ingested-binding');
  }
  for (const v of parsed.verifies || []) pushVerify(v.testId, v.claimId, v.basis || 'ingested-result');

  const doc = {
    schema: TE_SCHEMA,
    runId,
    actor: ctx.actor,
    artifactDigest: ctx.artifactDigest,
    sourceFile: ctx.sourceFile,
    sourceHash: ctx.sourceHash,
    format: ctx.format,
    recordedAt: ctx.recordedAt,
    tests,
  };
  if (parsed.coverage && parsed.coverage.files) doc.coverage = parsed.coverage;
  doc.verifies = verifies;
  doc.warnings = Array.from(new Set(warnings)).sort();
  const errors = validateTestEvidence(doc);
  if (errors.length > 0) {
    const err = new Error('invalid test-evidence: ' + errors.map((e) => e.code + ' ' + e.message).join('; '));
    err.code = 'E_EVIDENCE_SCHEMA';
    err.errors = errors;
    throw err;
  }
  return doc;
}

function canonicalReachableFiles(fromFile, graph, maxHops) {
  const edges = (graph && graph.edges) || [];
  const fileOf = (id, node) => {
    if (id && id.indexOf('file:') === 0) return id.slice(5);
    if (node && node.scope && node.scope.indexOf('file:') === 0) return node.scope.slice(5);
    return null;
  };
  const nodeById = new Map(((graph && graph.nodes) || []).map((n) => [n.id, n]));
  const adj = new Map();
  const addLink = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  };
  for (const e of edges) {
    if (e.type === 'affects') {
      addLink(e.from, e.to);
      addLink(e.to, e.from);
    } else if (e.type === 'depends-on') {
      addLink(e.from, e.to);
    }
  }
  const startFileId = 'file:' + fromFile;
  const visited = new Set([startFileId]);
  let frontier = [startFileId];
  for (let hop = 0; hop < (maxHops || 6); hop++) {
    const next = [];
    for (const id of frontier) {
      for (const nb of adj.get(id) || []) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        next.push(nb);
      }
    }
    frontier = next;
  }
  const files = new Set();
  for (const id of visited) {
    const p = fileOf(id, nodeById.get(id));
    if (p) files.add(p);
  }
  return files;
}

/** test-evidence 文档 → 图节点与边（Test 节点 + 仅来自摄入的 verifies 边）。 */
function evidenceToGraph(evidence, options) {
  const opts = options || {};
  const nodes = [];
  const edges = [];
  const provBase = {
    runId: evidence.runId,
    actor: evidence.actor,
    artifactDigest: evidence.artifactDigest,
    digest: evidence.artifactDigest,
  };
  for (const t of evidence.tests) {
    const result = {
      schema: 'test-result/v1',
      result: t.result,
      durationMs: t.durationMs,
      sourceFile: evidence.sourceFile,
      sourceHash: evidence.sourceHash,
      runId: evidence.runId,
      artifactDigest: evidence.artifactDigest,
      actor: evidence.actor,
      recordedAt: evidence.recordedAt,
    };
    const node = {
      id: t.testId,
      type: 'Test',
      label: t.classname ? t.classname + '.' + t.name : t.name,
      scope: 'file:' + evidence.sourceFile,
      status: RESULT_TO_STATUS[t.result],
      evidenceStrength: 'weak',
      provenance: Object.assign({}, provBase, { result }),
    };
    node.contentHash = sha256Prefixed(canonicalJson(node));
    nodes.push(node);
  }
  const edgeProv = Object.assign({}, provBase);
  for (const v of evidence.verifies) {
    edges.push({
      from: v.testId,
      to: v.claimId,
      type: 'verifies',
      evidenceStrength: 'weak',
      basis: v.basis,
      scope: 'file:' + evidence.sourceFile,
      provenance: Object.assign({}, edgeProv, { basis: v.basis }),
    });
  }
  if (evidence.coverage && evidence.coverage.files) {
    const singleDirect = opts.singleTestDirect === true && evidence.tests.length === 1;
    const directIds = new Set(opts.directTestIds || []);
    const reachCache = new Map();
    for (const [file, executed] of Object.entries(evidence.coverage.files)) {
      if (!executed) continue;
      for (const t of evidence.tests) {
        let allowed = directIds.has(t.testId) || singleDirect;
        if (!allowed) {
          if (!reachCache.has(t.testId)) reachCache.set(t.testId, canonicalReachableFiles(evidence.sourceFile, opts.graph, 6));
          allowed = reachCache.get(t.testId).has(file);
        }
        if (allowed) {
          edges.push({
            from: t.testId,
            to: 'file:' + file,
            type: 'verifies',
            evidenceStrength: 'weak',
            basis: 'ingested-result',
            scope: 'file:' + evidence.sourceFile,
            provenance: Object.assign({}, edgeProv, { basis: 'ingested-result' }),
          });
        }
      }
    }
  }
  return { nodes, edges };
}

/** 读取视图派生 stale（不改存储节点）：sourceHash 与当前快照不等 → stale:true。 */
function annotateStale(viewItem, currentSourceHash) {
  const copy = JSON.parse(JSON.stringify(viewItem));
  const recorded = copy && copy.provenance && copy.provenance.result && copy.provenance.result.sourceHash;
  copy.stale = !!(recorded && currentSourceHash && recorded !== currentSourceHash);
  return copy;
}

function signingPayload(evidence) {
  return SIGNATURE_DOMAIN + '\n' + evidence.runId + '\n' + evidence.artifactDigest + '\n' + evidence.sourceHash;
}
function toBase64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64Url(str) {
  const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}
function signEvidence(evidence, privateKey) {
  return toBase64Url(crypto.sign(null, Buffer.from(signingPayload(evidence), 'utf8'), privateKey));
}
function verifyEvidenceSignature(evidence, signature, publicKey) {
  if (!signature) return { status: 'unsigned', valid: false, reason: 'signature missing; unsigned evidence is not trusted' };
  if (!publicKey) return { status: 'unsigned', valid: false, reason: 'public key missing; cannot verify signature' };
  try {
    const ok = crypto.verify(null, Buffer.from(signingPayload(evidence), 'utf8'), publicKey, fromBase64Url(signature));
    return ok ? { status: 'signed', valid: true } : { status: 'unsigned', valid: false, reason: 'signature mismatch' };
  } catch (e) {
    return { status: 'unsigned', valid: false, reason: e.message };
  }
}

module.exports = {
  TE_SCHEMA,
  TE_FIELDS,
  TE_RESULTS,
  RESULT_TO_STATUS,
  SIGNATURE_DOMAIN,
  validateTestEvidence,
  makeTestId,
  sha256Prefixed,
  parseReport,
  parseJUnit,
  parseTap,
  parseCoverage,
  buildTestEvidence,
  evidenceToGraph,
  annotateStale,
  signEvidence,
  verifyEvidenceSignature,
};
