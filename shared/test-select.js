'use strict';

/**
 * test-select/v1：基于改动路径、Symbol 闭包与已摄入 verifies 边的保守测试选择。
 *
 * 规范件：docs/contracts/test-select.v1.md；PLAN-4.0 §4.5。
 * 纯函数模块：git diff 采集由宿主完成并作为 changedFiles 传入。
 * 永不承诺"会通过"：任何字符串字段都不得出现通过承诺（validateTestSelect 递归扫描）。
 */

const TE_BASIS = Object.freeze(['ingested-result', 'explicit-ingested-binding']);

const TS_FIELDS = Object.freeze([
  'schema', 'base', 'head', 'snapshot', 'mustRun', 'unknownCoverage',
  'skipped', 'truncated', 'fallback', 'confidence', 'reason',
]);
const TS_CONF = Object.freeze(['high', 'medium', 'low']);
const PASS_PROMISES = Object.freeze(['will pass', 'guaranteed pass', '会通过', '一定通过', 'sure to pass']);
const HASH = /^sha256:[0-9a-f]{64}$/;
const TESTID = /^test:run_[0-9a-f]{24}\/[0-9a-f]{16}$/;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }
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
function collectStrings(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (isObj(value)) Object.keys(value).forEach((k) => collectStrings(value[k], out));
  return out;
}
function containsPassPromise(text) {
  const lower = String(text).toLowerCase();
  return PASS_PROMISES.some((p) => lower.indexOf(p) !== -1);
}

function validateTestSelect(doc) {
  const errors = [];
  if (!isObj(doc)) { addErr(errors, 'NOT_OBJECT', 'test-select must be an object'); return errors; }
  fieldErrors(errors, doc, TS_FIELDS);
  if (doc.schema !== 'test-select/v1') addErr(errors, 'SCHEMA', 'schema must be test-select/v1');
  if (!isStr(doc.base) || !isStr(doc.head)) addErr(errors, 'MISSING_FIELD', 'base/head required');
  if (!isObj(doc.snapshot)) addErr(errors, 'MISSING_FIELD', 'snapshot required');
  else {
    fieldErrors(errors, doc.snapshot, ['sourceSnapshotHash', 'graphRoot']);
    for (const key of ['sourceSnapshotHash', 'graphRoot']) {
      if (typeof doc.snapshot[key] !== 'string' || !HASH.test(doc.snapshot[key])) addErr(errors, 'BAD_HASH', 'snapshot.' + key + ' must be sha256');
    }
  }
  const seenIds = new Set();
  const checkList = (field, fields) => {
    if (!Array.isArray(doc[field])) { addErr(errors, 'FIELD_TYPE', field + ' must be an array'); return; }
    doc[field].forEach((item, i) => {
      const where = field + '[' + i + ']';
      if (!isObj(item)) { addErr(errors, 'FIELD_TYPE', where + ' must be an object'); return; }
      fieldErrors(errors, item, fields);
      if (field === 'unknownCoverage') {
        if (!safePath(item.file)) addErr(errors, 'BAD_PATH', where + '.file invalid');
        if (!isStr(item.reason)) addErr(errors, 'MISSING_FIELD', where + '.reason required');
      } else {
        if (typeof item.testId !== 'string' || !TESTID.test(item.testId)) addErr(errors, 'BAD_TEST_ID', where + '.testId invalid');
        else {
          if (seenIds.has(item.testId)) addErr(errors, 'DUPLICATE_TEST', where + ' duplicates ' + item.testId);
          seenIds.add(item.testId);
        }
        if (!isStr(item.label) || !isStr(item.reason)) addErr(errors, 'MISSING_FIELD', where + ' needs label/reason');
        if (field === 'mustRun' && !isStrArray(item.via)) addErr(errors, 'FIELD_TYPE', where + '.via must be strings');
      }
    });
  };
  checkList('mustRun', ['testId', 'label', 'reason', 'via']);
  checkList('skipped', ['testId', 'label', 'reason']);
  checkList('unknownCoverage', ['file', 'reason']);
  if (typeof doc.truncated !== 'boolean') addErr(errors, 'FIELD_TYPE', 'truncated must be boolean');
  if (doc.fallback !== null && doc.fallback !== 'run-all') addErr(errors, 'BAD_FALLBACK', 'fallback must be null or run-all');
  if (TS_CONF.indexOf(doc.confidence) === -1) addErr(errors, 'UNKNOWN_CONFIDENCE', 'confidence invalid');
  if (doc.fallback === 'run-all' && doc.confidence !== 'low') addErr(errors, 'BAD_CONFIDENCE', 'fallback=run-all requires confidence=low');
  if (doc.truncated === true && doc.confidence === 'high') addErr(errors, 'BAD_CONFIDENCE', 'truncated=true cannot be high confidence');
  if (!isStr(doc.reason)) addErr(errors, 'MISSING_FIELD', 'reason required');
  for (const text of collectStrings(doc, [])) {
    if (containsPassPromise(text)) { addErr(errors, 'PASS_PROMISE', 'output must not promise passing: ' + text); break; }
  }
  return errors;
}

function normPath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}
function filePathOfNode(node) {
  if (!node) return null;
  if (typeof node.id === 'string' && node.id.indexOf('file:') === 0) return node.id.slice(5);
  if (node.type === 'File' && node.scope && node.scope.indexOf('file:') === 0) return node.scope.slice(5);
  return node.type === 'File' && node.label ? String(node.label) : null;
}
function cmpCode(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** 从 Test 节点读取 runId（兼容 provenance.result.runId 或 provenance.runId）。 */
function runIdOf(node) {
  const p = (node && node.provenance) || {};
  return (p.result && p.result.runId) || p.runId || null;
}
function recordedAtOf(node) {
  const p = (node && node.provenance) || {};
  return (p.result && p.result.recordedAt) || '';
}
function isIngestedVerifies(edge, testNode) {
  if (edge.type !== 'verifies') return false;
  if (TE_BASIS.indexOf(edge.basis) === -1) return false;
  const runId = (edge.provenance && edge.provenance.runId) || runIdOf(testNode);
  return !!runId;
}

/**
 * 保守测试选择主函数。
 * input: { base, head, snapshot:{sourceSnapshotHash, graphRoot}, changedFiles:[string|{path,exists}],
 *          graph:{nodes,edges}, currentHashes?:{file:'sha256:...'}, maxHops?, gitAvailable?, missingBase? }
 */
function selectTests(input) {
  const maxHops = Number.isInteger(input.maxHops) && input.maxHops >= 0 ? input.maxHops : 3;
  const graph = input.graph || { nodes: [], edges: [] };
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const currentHashes = input.currentHashes || {};
  const base = input.base || 'unknown-base';
  const head = input.head || 'working-tree';
  const snapshot = input.snapshot || {
    sourceSnapshotHash: 'sha256:' + '0'.repeat(64),
    graphRoot: 'sha256:' + '0'.repeat(64),
  };

  const testNodes = nodes.filter((n) => n.type === 'Test' && runIdOf(n));
  const isStale = (t) => {
    const r = t.provenance && t.provenance.result;
    if (!r || !r.sourceFile || !r.sourceHash) return false;
    const cur = currentHashes[r.sourceFile];
    return !!(cur && cur !== r.sourceHash);
  };

  // 按 label 归并，取最新（recordedAt 后比 runId；同 label 多 runId 时取较大 runId 保证确定性）
  const latestByLabel = new Map();
  const sortedTests = testNodes.slice().sort((a, b) =>
    cmpCode(recordedAtOf(a), recordedAtOf(b)) || cmpCode(runIdOf(a), runIdOf(b)) || cmpCode(a.id, b.id));
  for (const t of sortedTests) latestByLabel.set(t.label, t);

  // verifies 索引：目标节点 id（claim/file）→ Set<TestNode>
  const testsByTarget = new Map();
  const filesByTest = new Map();
  for (const e of edges) {
    if (e.type !== 'verifies') continue;
    const fromNode = nodeById.get(e.from);
    const toNode = nodeById.get(e.to);
    const testNode = fromNode && fromNode.type === 'Test' ? fromNode : (toNode && toNode.type === 'Test' ? toNode : null);
    const targetId = testNode === fromNode ? e.to : e.from;
    if (!testNode || !isIngestedVerifies(e, testNode)) continue;
    if (!testsByTarget.has(targetId)) testsByTarget.set(targetId, new Set());
    testsByTarget.get(targetId).add(testNode);
    const targetFile = filePathOfNode(toNode && toNode.type === 'File' ? toNode : nodeById.get(targetId));
    if (targetFile) {
      if (!filesByTest.has(testNode.id)) filesByTest.set(testNode.id, new Set());
      filesByTest.get(testNode.id).add(targetFile);
    }
  }

  const runAllFallback = input.gitAvailable === false || input.missingBase === true || input.fallback === 'run-all';
  if (runAllFallback) {
    const mustRun = [];
    for (const [label, t] of Array.from(latestByLabel.entries()).sort((a, b) => cmpCode(a[0], b[0]))) {
      mustRun.push({ testId: t.id, label, reason: 'fallback-run-all', via: [] });
    }
    const allFiles = new Set();
    for (const n of nodes) { const p = filePathOfNode(n); if (n.type === 'File' && p && safePath(p)) allFiles.add(p); }
    const unknownCoverage = Array.from(allFiles).sort(cmpCode).map((file) => ({ file, reason: 'fallback-run-all' }));
    const doc = {
      schema: 'test-select/v1', base, head, snapshot,
      mustRun, unknownCoverage, skipped: [], truncated: false, fallback: 'run-all', confidence: 'low',
      reason: mustRun.length + ' ingested tests selected via run-all fallback (git/base unavailable)',
    };
    return assertValidSelection(doc);
  }

  const changed = (input.changedFiles || []).map((c) => typeof c === 'string' ? { path: normPath(c), exists: true } : Object.assign({}, c, { path: normPath(c.path) }));
  const changedPaths = new Set(changed.map((c) => c.path));
  const fileNodesByPath = new Map();
  for (const n of nodes) {
    if (n.type !== 'File') continue;
    const p = filePathOfNode(n);
    if (p) fileNodesByPath.set(p, n);
  }

  // BFS 闭包：affects 双向、depends-on 保守双向（弱边只扩大必跑集）
  const adj = new Map();
  const link = (a, b) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); };
  for (const e of edges) {
    if (e.type === 'affects' || e.type === 'depends-on') { link(e.from, e.to); link(e.to, e.from); }
  }
  const visited = new Set();
  let frontier = [];
  for (const c of changed) {
    const fn = fileNodesByPath.get(c.path);
    if (fn && !visited.has(fn.id)) { visited.add(fn.id); frontier.push(fn.id); }
  }
  const boundaryIds = new Set();
  let truncated = false;
  for (let hop = 0; hop < maxHops && frontier.length > 0; hop++) {
    const next = [];
    for (const id of frontier) {
      for (const nb of adj.get(id) || []) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        next.push(nb);
      }
    }
    frontier = next;
    if (hop === maxHops - 1 && frontier.length > 0) {
      // 还有未展开的下一跳：截断，边界节点保守进入 mustRun
      truncated = true;
      for (const id of frontier) boundaryIds.add(id);
    }
  }

  const claimIds = new Set();
  const closureFiles = new Set();
  let symbolCount = 0;
  for (const id of visited) {
    const n = nodeById.get(id);
    if (!n) continue;
    if (n.type === 'Symbol') symbolCount++;
    const fp = filePathOfNode(n);
    if (fp && n.type === 'File') closureFiles.add(fp);
  }
  for (const e of edges) {
    if (e.type !== 'supports' && e.type !== 'implements') continue;
    if (visited.has(e.from) && nodeById.get(e.to) && nodeById.get(e.to).type === 'Claim') claimIds.add(e.to);
    if (visited.has(e.to) && nodeById.get(e.from) && nodeById.get(e.from).type === 'Claim') claimIds.add(e.from);
  }

  const mustMap = new Map();
  const candidateTests = new Map();
  const addCandidate = (t, reason, viaItems) => {
    const prev = candidateTests.get(t.id);
    if (!prev) candidateTests.set(t.id, { node: t, reasons: [reason], via: new Set(viaItems || []) });
    else {
      if (prev.reasons.indexOf(reason) === -1) prev.reasons.push(reason);
      for (const v of viaItems || []) prev.via.add(v);
    }
  };
  for (const cid of claimIds) {
    for (const t of testsByTarget.get(cid) || []) addCandidate(t, 'verified-claim', [cid]);
  }
  // 闭包内 Symbol 节点上的已摄入 verifies 测试也纳入候选（保守只扩大候选集）
  for (const id of visited) {
    const n = nodeById.get(id);
    if (!n || n.type !== 'Symbol') continue;
    for (const t of testsByTarget.get(id) || []) addCandidate(t, 'symbol-closure-verifies', [id]);
  }
  for (const c of changed) {
    const fn = fileNodesByPath.get(c.path);
    if (fn) for (const t of testsByTarget.get(fn.id) || []) addCandidate(t, 'changed-file-verifies', [c.path]);
  }
  // 闭包内文件的 verifies 入边也纳入候选
  for (const fp of closureFiles) {
    const fn = fileNodesByPath.get(fp);
    if (fn) for (const t of testsByTarget.get(fn.id) || []) {
      addCandidate(t, 'closure-file-verifies', [fp]);
    }
  }

  const forceReasons = new Map();
  if (truncated) for (const id of boundaryIds) forceReasons.set(id, 'closure-truncated');
  const hasDeleted = changed.some((c) => c.exists === false);

  // 每个 label 选定最新 Test；保守条件命中的进 mustRun，其余进 skipped
  const selectedIds = new Set();
  const labels = Array.from(latestByLabel.keys()).sort(cmpCode);
  const skipped = [];
  for (const label of labels) {
    const t = latestByLabel.get(label);
    if (!t || selectedIds.has(t.id)) continue;
    const cand = candidateTests.get(t.id);
    const reasons = cand ? cand.reasons.slice() : [];
    const via = cand ? Array.from(cand.via).sort(cmpCode) : [];
    let stale = isStale(t);
    if (stale && cand && reasons.indexOf('stale-coverage') === -1) reasons.push('stale-coverage');
    // 与截断边界或删除文件闭包相连 → 强制 mustRun
    let forced = null;
    if (truncated) {
      for (const e of edges) {
        if (boundaryIds.has(e.from) && (e.to === t.id || (nodeById.get(e.to) && (nodeById.get(e.to).type === 'Claim' || nodeById.get(e.to).type === 'File') && candidateTests.has(t.id)))) {
          forced = 'closure-truncated'; break;
        }
        if (boundaryIds.has(e.to) && e.from === t.id) { forced = 'closure-truncated'; break; }
      }
      if (boundaryIds.has(t.id)) forced = 'closure-truncated';
      if (!forced && cand && cand.via.size > 0) {
        for (const v of cand.via) {
          const fn = fileNodesByPath.get(v);
          if (fn && boundaryIds.has(fn.id)) { forced = 'closure-truncated'; break; }
        }
      }
    }
    if (!forced && hasDeleted && cand) forced = 'deleted-file-closure';
    if (forced && reasons.indexOf(forced) === -1) reasons.push(forced);

    const must = !!cand || !!forced;
    if (must) {
      selectedIds.add(t.id);
      if (!reasons.length) reasons.push('conservative-selection');
      mustMap.set(label, {
        testId: t.id, label,
        reason: reasons.sort(cmpCode).join(','),
        via,
      });
    }
  }
  for (const label of labels) {
    const t = latestByLabel.get(label);
    if (t && !mustMap.has(label)) skipped.push({ testId: t.id, label, reason: 'no-path-from-diff' });
  }
  const mustRun = Array.from(mustMap.values()).sort((a, b) => cmpCode(a.label, b.label));

  // unknownCoverage：无已摄入 verifies 或覆盖全部来自 stale / 删除的文件
  const unknownCoverage = [];
  for (const c of changed.slice().sort((a, b) => cmpCode(a.path, b.path))) {
    if (!safePath(c.path)) continue;
    if (c.exists === false) { unknownCoverage.push({ file: c.path, reason: 'deleted-file' }); continue; }
    const fn = fileNodesByPath.get(c.path);
    const covering = fn ? Array.from(testsByTarget.get(fn.id) || []) : [];
    if (covering.length === 0) unknownCoverage.push({ file: c.path, reason: 'no-ingested-verifies' });
    else if (covering.every((t) => isStale(t))) unknownCoverage.push({ file: c.path, reason: 'stale-verifies' });
  }

  const confidence = unknownCoverage.length > 0 || truncated || mustRun.some((m) => m.reason.indexOf('stale') !== -1) ? 'medium' : 'high';
  const doc = {
    schema: 'test-select/v1',
    base,
    head,
    snapshot,
    mustRun,
    unknownCoverage,
    skipped,
    truncated,
    fallback: null,
    confidence,
    reason: changed.length + ' changed files -> ' + claimIds.size + ' claims -> ' + mustRun.length
      + ' mustRun (' + symbolCount + ' symbols in closure, ' + unknownCoverage.length + ' uncovered/changed files)',
  };
  return assertValidSelection(doc);
}

function assertValidSelection(doc) {
  const errors = validateTestSelect(doc);
  if (errors.length > 0) {
    const err = new Error('test-select produced invalid document: ' + errors.map((e) => e.code).join(','));
    err.code = 'E_TEST_SELECT_INVALID';
    throw err;
  }
  return doc;
}

module.exports = {
  TS_FIELDS,
  PASS_PROMISES,
  validateTestSelect,
  containsPassPromise,
  selectTests,
};
