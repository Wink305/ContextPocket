'use strict';

/**
 * Yuan 独有 · 工作区测试选择（4.0 M4 Evidence Fabric，PLAN §4.5 / §4.8）。
 *
 * 边界：
 *   - 每个口袋独立产出 test-select/v1，unknownCoverage 放在各自口袋对象内，绝不跨口袋混成一个池；
 *   - 跨口袋闭包只沿 relation-ledger 已批准（status=confirmed 且带 approvedBy）的显式跨口袋边传播；
 *   - 未批准跨口袋链接不触发目标口袋闭包：记入源口袋 unknownCoverage，并把源口袋内直接覆盖该文件的
 *     已摄入测试保守提升进源口袋 mustRun（“未知覆盖 → mustRun”），测试归属仍按口袋分开；
 *   - 不改动任何口袋的 Markdown 或派生缓存（只读查询）。
 */

const { readManifest, resolvePocket } = require('./workspace');
const { readRelationLedger, buildRelationLedger } = require('./relation-ledger');
const { loadEvidenceGraph, selectPocketTests, gitChangedFiles } = require('./evidence-fabric');
const { validateTestSelect } = require('./test-select');

const WORKSPACE_TEST_SELECT_SCHEMA = 'workspace-test-select/v1';

function cmpCode(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function stripFilePrefix(id) {
  return String(id || '').replace(/^file:/, '');
}

function relationEndpointInfo(ep) {
  const raw = ep || {};
  return {
    pocket: raw.pocket || null,
    kind: raw.kind || null,
    file: raw.kind === 'file' || String(raw.id || '').indexOf('file:') === 0 ? stripFilePrefix(raw.id) : null,
    id: String(raw.id || ''),
  };
}

/**
 * 从关系账本（或可选覆盖的 ledger 对象）读取已批准跨口袋边。
 * 已批准判据：账本 status === 'confirmed'、关系文档 status === 'confirmed' 且 approvedBy 非空。
 */
function readApprovedCrossPocketEdges(root, ledgerOverride) {
  const fromCache = ledgerOverride || readRelationLedger(root);
  const ledger = fromCache || buildRelationLedger(root, { derivedAt: '1970-01-01T00:00:00Z' });
  const approved = [];
  for (const entry of ledger.entries || []) {
    const rel = entry.relation || {};
    if (entry.status !== 'confirmed' || rel.status !== 'confirmed' || !rel.approvedBy) continue;
    const from = relationEndpointInfo(rel.from);
    const to = relationEndpointInfo(rel.to);
    if (!from.pocket || !to.pocket || from.pocket === to.pocket) continue;
    approved.push({
      relationId: entry.id,
      fromPocket: from.pocket, fromFile: from.file, fromId: from.id,
      toPocket: to.pocket, toFile: to.file, toId: to.id,
      type: rel.type, basis: rel.basis || null, approvedBy: rel.approvedBy,
    });
  }
  return approved.sort((a, b) => cmpCode(a.relationId, b.relationId));
}

/** 从已加载的本地图收集覆盖某文件的测试节点 id（verifies 边两端含 Test）。 */
function localTestsVerifyingFile(graph, filePath) {
  const nodeById = new Map((graph.nodes || []).map((n) => [n.id, n]));
  const targetId = 'file:' + filePath;
  const out = new Set();
  for (const e of graph.edges || []) {
    if (e.type !== 'verifies') continue;
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (a && a.type === 'Test' && (e.to === targetId || b && b.type === 'File' && (b.label === filePath || b.id === targetId))) out.add(a.id);
    if (b && b.type === 'Test' && e.from === targetId) out.add(b.id);
  }
  return Array.from(out).sort(cmpCode);
}

function mergeSelectionDocs(baseDoc, extraDoc, extraViaItems) {
  if (extraViaItems && extraViaItems.length) {
    // extraDoc 相对 baseDoc 新增的 mustRun 记录附带来源 via
    const baseIds = new Set(baseDoc.mustRun.map((t) => t.testId));
    for (const item of extraDoc.mustRun) {
      if (!baseIds.has(item.testId)) {
        for (const v of extraViaItems) if (item.via.indexOf(v) === -1) item.via.push(v);
      }
    }
  }
  const merged = {
    schema: baseDoc.schema,
    base: baseDoc.base,
    head: baseDoc.head,
    snapshot: baseDoc.snapshot,
    mustRun: baseDoc.mustRun.map((t) => ({ testId: t.testId, label: t.label, reason: t.reason, via: t.via.slice() })),
    unknownCoverage: baseDoc.unknownCoverage.map((u) => ({ file: u.file, reason: u.reason })),
    skipped: [],
    truncated: baseDoc.truncated || extraDoc.truncated,
    fallback: baseDoc.fallback || extraDoc.fallback || null,
    confidence: baseDoc.confidence,
    reason: baseDoc.reason,
  };
  const byId = new Map(merged.mustRun.map((t) => [t.testId, t]));
  for (const item of extraDoc.mustRun) {
    if (!byId.has(item.testId)) {
      const copy = { testId: item.testId, label: item.label, reason: item.reason, via: item.via.slice() };
      byId.set(item.testId, copy);
      merged.mustRun.push(copy);
    } else {
      const prev = byId.get(item.testId);
      for (const v of item.via) if (prev.via.indexOf(v) === -1) prev.via.push(v);
    }
  }
  const skippedIds = new Set(merged.mustRun.map((t) => t.testId));
  const allSkipped = baseDoc.skipped.concat(extraDoc.skipped);
  const seenSkip = new Set();
  for (const s of allSkipped) {
    if (skippedIds.has(s.testId) || seenSkip.has(s.testId)) continue;
    seenSkip.add(s.testId);
    merged.skipped.push({ testId: s.testId, label: s.label, reason: s.reason });
  }
  merged.mustRun.sort((a, b) => cmpCode(a.testId, b.testId));
  merged.skipped.sort((a, b) => cmpCode(a.testId, b.testId));
  if (merged.fallback === 'run-all') merged.confidence = 'low';
  else if (merged.truncated && merged.confidence === 'high') merged.confidence = 'medium';
  if (merged.fallback === null && baseDoc.fallback !== null) merged.confidence = 'low';
  const errors = validateTestSelect(merged);
  if (errors.length) throw Object.assign(new Error('workspace merged test-select invalid: ' + errors.map((e) => e.code + ' ' + e.message).join('; ')), { code: 'INVALID_TEST_SELECT' });
  return merged;
}

function selectWorkspaceTests(root, options) {
  const opts = options || {};
  const manifestList = readManifest(root).pockets.slice().sort((a, b) => cmpCode(a.name, b.name));
  const pockets = {};
  const localGraphs = {};
  const localChanged = {};
  const baseOf = opts.base || (typeof opts.diff === 'string' ? opts.diff : null) || 'HEAD';

  for (const entry of manifestList) {
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) continue;
    pockets[entry.name] = selectPocketTests(resolved.projectRoot, resolved.pocketDir, {
      base: opts.base, diff: opts.diff, maxHops: opts.maxHops,
    });
    localGraphs[entry.name] = loadEvidenceGraph(resolved.pocketDir);
    try { localChanged[entry.name] = gitChangedFiles(resolved.projectRoot, resolved.pocketDir, pockets[entry.name].base); }
    catch (e) { localChanged[entry.name] = []; }
  }

  const approvedAll = readApprovedCrossPocketEdges(root, opts.ledger);
  const approved = approvedAll.filter((e) => pockets[e.fromPocket] && pockets[e.toPocket]);

  // 1) 已批准跨口袋边：目标端文件变化时，把源端对应文件作为源口袋的额外变更输入本地选择器
  const crossExtra = new Map();
  const propagations = [];
  for (const edge of approved) {
    if (!edge.fromFile || !edge.toFile) continue;
    const toChanged = localChanged[edge.toPocket].some((c) => c.path === edge.toFile);
    const fromChanged = localChanged[edge.fromPocket].some((c) => c.path === edge.fromFile);
    if (toChanged) {
      if (!crossExtra.has(edge.fromPocket)) crossExtra.set(edge.fromPocket, []);
      crossExtra.get(edge.fromPocket).push({ path: edge.fromFile, exists: true });
      propagations.push({ direction: 'to-to-from', relationId: edge.relationId, changedPocket: edge.toPocket, changedFile: edge.toFile, targetPocket: edge.fromPocket, targetFile: edge.fromFile, approvedBy: edge.approvedBy });
    }
    if (edge.type === 'depends-on' && fromChanged && opts.propagateBothWays !== false) {
      // depends-on 保守双向：依赖方文件变更时也提醒依赖提供方的验证测试（仍严格限定在已批准边）
      if (!crossExtra.has(edge.toPocket)) crossExtra.set(edge.toPocket, []);
      crossExtra.get(edge.toPocket).push({ path: edge.toFile, exists: true });
    }
  }

  for (const pocketName of Array.from(crossExtra.keys()).sort(cmpCode)) {
    const resolved = manifestList.find((m) => m.name === pocketName);
    const rp = resolvePocket(root, resolved);
    const doc = selectPocketTests(rp.projectRoot, rp.pocketDir, {
      base: baseOf, maxHops: opts.maxHops, extraChangedFiles: crossExtra.get(pocketName),
    });
    const viaTags = crossExtra.get(pocketName).map((f) => 'cross-pocket-file:' + f.path);
    const baseIds = new Set(pockets[pocketName].mustRun.map((t) => t.testId));
    for (const item of doc.mustRun) {
      if (baseIds.has(item.testId)) continue;
      for (const v of viaTags) if (item.via.indexOf(v) === -1) item.via.push(v);
    }
    pockets[pocketName] = mergeSelectionDocs(pockets[pocketName], doc, viaTags);
  }

  // 2) 未批准跨口袋链接：绝不跨口袋传播 mustRun，只在源口袋记 unknownCoverage 并本地保守提升 mustRun
  const unapprovedInput = Array.isArray(opts.unapprovedLinks) ? opts.unapprovedLinks.slice() : [];
  if (opts.includeProviderCandidates !== false) {
    try {
      const wp = require('./workspace-provider').deriveWorkspaceSymbolsSync(root, {});
      for (const c of wp.crossPocketCandidates || []) {
        const fp = c.provenance && c.provenance.fromPocket;
        const tp = c.provenance && c.provenance.toPocket;
        const ff = c.provenance && c.provenance.fromFile;
        const tf = c.provenance && c.provenance.toFile;
        if (fp && tp && ff && pockets[fp] && pockets[tp]) {
          const alreadyApproved = approved.some((a) => (a.fromPocket === fp && a.toPocket === tp && (a.fromFile === ff || a.toFile === tf)));
          if (!alreadyApproved) unapprovedInput.push({ fromPocket: fp, fromFile: ff, toPocket: tp, toFile: tf || 'unknown', reason: 'workspace-provider-candidate' });
        }
      }
    } catch (e) { /* provider 候选读取失败不影响显式 ledger 与显式参数 */ }
  }

  const unapprovedSummary = [];
  for (const link of unapprovedInput) {
    if (!link || !pockets[link.fromPocket]) continue;
    const sp = link.fromPocket;
    const fromFile = link.fromFile || null;
    const record = {
      fromPocket: sp, fromFile: fromFile || null,
      toPocket: link.toPocket || null, toFile: link.toFile || null,
      reason: link.reason || 'unapproved-cross-pocket-link',
    };
    if (!fromFile || !/^[^\\]+$/.test(fromFile) || fromFile.indexOf('..') !== -1) {
      // 无安全源文件路径时只记录链接，不写入未知覆盖文件项
      unapprovedSummary.push(record);
      continue;
    }
    const doc = pockets[sp];
    if (!doc.unknownCoverage.some((u) => u.file === fromFile && u.reason === 'unapproved-cross-pocket-coverage')) {
      doc.unknownCoverage.push({ file: fromFile, reason: 'unapproved-cross-pocket-coverage' });
      doc.unknownCoverage.sort((a, b) => cmpCode(a.file, b.file) || cmpCode(a.reason, b.reason));
    }
    const covering = localTestsVerifyingFile(localGraphs[sp] || { nodes: [], edges: [] }, fromFile);
    if (covering.length > 0) {
      const labelsById = new Map();
      for (const sk of doc.skipped) labelsById.set(sk.testId, sk.label);
      for (const n of (localGraphs[sp] || {}).nodes || []) if (covering.indexOf(n.id) !== -1) labelsById.set(n.id, n.label);
      const keepIds = new Set();
      for (const tid of covering) {
        const existing = doc.mustRun.find((m) => m.testId === tid);
        if (existing) {
          if (existing.reason.indexOf('unapproved-cross-pocket') === -1) existing.reason += ',unknown-coverage-unapproved-cross-pocket';
          if (existing.via.indexOf(fromFile) === -1) existing.via.push(fromFile);
          continue;
        }
        keepIds.add(tid);
        doc.mustRun.push({ testId: tid, label: labelsById.get(tid) || tid, reason: 'unknown-coverage-unapproved-cross-pocket', via: [fromFile] });
      }
      doc.mustRun.sort((a, b) => cmpCode(a.testId, b.testId));
      doc.skipped = doc.skipped.filter((s) => !keepIds.has(s.testId));
      doc.confidence = doc.confidence === 'high' ? 'medium' : doc.confidence;
    }
    const verr = validateTestSelect(doc);
    if (verr.length) throw Object.assign(new Error('unapproved propagation invalid test-select: ' + verr.map((e) => e.code).join(',')), { code: 'INVALID_TEST_SELECT' });
    unapprovedSummary.push(record);
  }

  return {
    schema: WORKSPACE_TEST_SELECT_SCHEMA,
    base: baseOf,
    pockets,
    approvedCrossPocketEdges: approved.map((e) => ({ relationId: e.relationId, fromPocket: e.fromPocket, toPocket: e.toPocket, type: e.type, approvedBy: e.approvedBy })),
    crossPocketPropagations: propagations,
    unapprovedCrossPocketLinks: unapprovedSummary,
  };
}

module.exports = {
  WORKSPACE_TEST_SELECT_SCHEMA,
  readApprovedCrossPocketEdges,
  selectWorkspaceTests,
};
