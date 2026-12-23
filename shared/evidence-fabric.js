'use strict';

/**
 * ContextPocket 4.0 M4 — Evidence Fabric 编排层（主线程，CLI 与 MCP 共用）。
 *
 * 职责：
 *   - 调用 provider（worker ABI）或并行投影派生 Symbol 证据并落盘为派生缓存；
 *   - 摄入 JUnit / TAP / coverage 报告 → buildTestEvidence 规范化 → 不可变 run 存储；
 *   - 将基础图（Markdown 派生）与已摄入 Symbol / Test / verifies 合并成只读视图，
 *     供 graph test-select 与符号 shapeDigest 漂移查询读取，不改动 Markdown 真值。
 *
 * 约束：零新增运行时依赖；不依赖 Yuan 独有模块；不读取 .contextpocket/inbox 作为源码输入。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { writeAtomic } = require('./io');
const { canonicalJson, validateProviderOutput, materializeInputs, manifestMeta } = require('./provider-abi');
const { loadProvider, readLockFile, runOneProvider } = require('./provider-host');
const { extractSymbolGraph, ruleHash } = require('./symbol-extract');
const {
  validateTestEvidence, buildTestEvidence, evidenceToGraph, parseReport,
  sha256Prefixed, signEvidence, verifyEvidenceSignature,
} = require('./test-evidence');
const { selectTests } = require('./test-select');
const { projectParallel } = require('./parallel-projection');
const { loadGraph } = require('./graph-store-bridge');

const EVIDENCE_SCHEMA = 'evidence-run/v1';
const SYMBOL_SET_SCHEMA = 'symbol-set/v1';
const RUN_ID_RE = /^run_[0-9a-f]{24}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.py', '.go']);
const SKIP_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'coverage', 'out', 'vendor', '__pycache__']);
const MAX_SOURCE_FILE_BYTES = 4 * 1024 * 1024;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function cmpCode(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function ensureSha256(value) {
  const s = String(value || '');
  return HASH_RE.test(s) ? s : sha256Prefixed(s);
}
function evidenceDir(pocketDir) { return path.join(pocketDir, 'assets', 'evidence'); }
function testsEvidenceDir(pocketDir) { return path.join(evidenceDir(pocketDir), 'tests'); }
function symbolsFile(pocketDir) { return path.join(evidenceDir(pocketDir), 'symbols.json'); }

/** 与 symbol-extract mergeShardOutputs 同口径的形状摘要（只含节点/边身份，不含 provenance/ruleHash）。 */
function computeShapeDigest(nodes, edges) {
  const nodeMap = new Map();
  for (const n of nodes || []) if (n && n.id && !nodeMap.has(n.id)) nodeMap.set(n.id, n);
  const sortedNodes = Array.from(nodeMap.values()).sort((a, b) => cmpCode(a.id, b.id));
  const edgeMap = new Map();
  for (const e of edges || []) {
    if (!e) continue;
    const k = e.from + '|' + e.to + '|' + e.type;
    if (!edgeMap.has(k)) edgeMap.set(k, e);
  }
  const sortedEdges = Array.from(edgeMap.values()).sort((a, b) => {
    const ka = a.from + '|' + a.to + '|' + a.type;
    const kb = b.from + '|' + b.to + '|' + b.type;
    return cmpCode(ka, kb);
  });
  return sha256Prefixed(canonicalJson({
    nodes: sortedNodes.map((n) => n.id + '|' + n.type + '|' + n.label),
    edges: sortedEdges.map((e) => e.from + '|' + e.to + '|' + e.type),
  }));
}

function resolveProviderDir(projectRoot, providerId, options) {
  const opts = options || {};
  const candidates = [];
  if (opts.providerDir) candidates.push(path.resolve(opts.providerDir));
  if (projectRoot) candidates.push(path.join(projectRoot, 'providers', providerId));
  candidates.push(path.resolve(__dirname, '..', 'providers', providerId));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'provider.json'))) return dir;
  }
  return candidates[candidates.length - 1];
}

function loadProviderRuntime(projectRoot, providerId, options) {
  const opts = options || {};
  const dir = resolveProviderDir(projectRoot, opts.providerId || providerId || 'cp.symbols', opts);
  const lockPath = opts.lockPath || path.join(path.dirname(dir), 'providers.lock.json');
  let lock = null;
  if (opts.skipLock !== true) {
    try { lock = readLockFile(lockPath); } catch (e) { return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'invalid providers.lock.json: ' + e.message }; }
  }
  return loadProvider(dir, { lock });
}

/** 遍历仓库代码源文件（排除口袋目录、缓存与 node_modules），返回 sources 字典与跳过大文件清单。 */
function collectCodeSources(projectRoot, options) {
  const opts = options || {};
  const exclude = opts.excludeDir ? path.resolve(opts.excludeDir) : null;
  const sources = {};
  const skipped = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (exclude && path.resolve(full) === exclude) continue;
        walk(full);
      } else if (entry.isFile()) {
        if (exclude && path.resolve(full).indexOf(exclude + path.sep) === 0) continue;
        if (!CODE_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
        let stat;
        try { stat = fs.statSync(full); } catch (e) { continue; }
        const rel = path.relative(projectRoot, full).split(path.sep).join('/');
        if (stat.size > MAX_SOURCE_FILE_BYTES) { skipped.push(rel); continue; }
        try {
          const buf = fs.readFileSync(full);
          sources[rel] = { text: buf.toString('utf8'), sha256: sha256Prefixed(buf), bytes: buf.length };
        } catch (e) { skipped.push(rel); }
      }
    }
  };
  walk(projectRoot);
  return { sources, skipped: skipped.sort(cmpCode) };
}

function canonicalSymbolPayload(raw) {
  const nodeMap = new Map();
  for (const n of (raw && raw.nodes) || []) if (n && n.id && !nodeMap.has(n.id)) nodeMap.set(n.id, n);
  const edgeMap = new Map();
  for (const e of (raw && raw.edges) || []) {
    if (!e || !e.from || !e.to || !e.type) continue;
    const key = e.from + '|' + e.to + '|' + e.type;
    if (!edgeMap.has(key)) edgeMap.set(key, e);
  }
  const nodes = Array.from(nodeMap.values()).sort((a, b) => cmpCode(a.id, b.id));
  const edges = Array.from(edgeMap.values()).sort((a, b) =>
    cmpCode(a.from, b.from) || cmpCode(a.to, b.to) || cmpCode(a.type, b.type));
  const warnings = Array.from(new Set(((raw && raw.warnings) || []).map(String))).sort(cmpCode);
  return { nodes, edges, warnings };
}

function persistSymbolResult(pocketDir, provider, raw, extra) {
  const payload = canonicalSymbolPayload(raw);
  const shapeDigest = computeShapeDigest(payload.nodes, payload.edges);
  const prevPath = symbolsFile(pocketDir);
  let previous = null;
  if (fs.existsSync(prevPath)) {
    try { previous = JSON.parse(fs.readFileSync(prevPath, 'utf8')); } catch (e) { previous = null; }
  }
  const rh = (extra && extra.ruleHash) || ruleHash();
  const doc = {
    schema: SYMBOL_SET_SCHEMA,
    providerId: provider.manifest.id,
    providerVersion: provider.manifest.version,
    digest: provider.digest,
    ruleHash: rh,
    shapeDigest,
    sourceSnapshotHash: (extra && extra.sourceSnapshotHash) || sha256Prefixed(canonicalJson({ nodes: payload.nodes, edges: payload.edges })),
    mode: (extra && extra.mode) || 'worker',
    nodes: payload.nodes,
    edges: payload.edges,
    warnings: payload.warnings,
  };
  writeAtomic(prevPath, canonicalJson(doc) + '\n');

  let drift = null;
  if (previous && typeof previous.shapeDigest === 'string') {
    drift = compareSymbolSets(previous, doc);
  }
  return {
    ok: true,
    action: 'projection',
    providerId: provider.manifest.id,
    digest: provider.digest,
    ruleHash: doc.ruleHash,
    mode: doc.mode,
    k: (extra && extra.k) || 1,
    graphRoot: (extra && extra.graphRoot) || sha256Prefixed(canonicalJson({ nodes: doc.nodes, edges: doc.edges })),
    shapeDigest,
    nodeCount: doc.nodes.length,
    edgeCount: doc.edges.length,
    warningCount: doc.warnings.length,
    warnings: doc.warnings.slice(0, 50),
    diagnostics: (extra && extra.diagnostics) || [],
    drift,
    storedAt: path.relative(pocketDir, prevPath).split(path.sep).join('/'),
  };
}

/**
 * 运行代码符号 provider 并写入派生存储（assets/evidence/symbols.json）。
 * 默认走 provider worker（完整 ABI 校验）；指定 jobs / parallel 或 mode='parallel' 时走分片并行投影。
 */
async function projectSymbols(projectRoot, pocketDir, options) {
  const opts = options || {};
  const loaded = loadProviderRuntime(projectRoot, opts.providerId || 'cp.symbols', opts);
  if (!loaded.ok) return { ok: false, code: loaded.code || 'E_PROVIDER_MANIFEST', error: loaded.message };
  const provider = loaded.provider;
  const collected = collectCodeSources(projectRoot, { excludeDir: pocketDir });
  const materialized = materializeInputs(manifestMeta(provider.manifest), collected.sources);
  if (!materialized.ok) return { ok: false, code: materialized.code || 'E_PROVIDER_LIMIT', error: materialized.message };

  let raw;
  let mode;
  let k = 1;
  let diagnostics = [];
  let graphRoot = null;
  if (opts.mode === 'parallel' || opts.parallel === true || opts.jobs !== undefined || opts.k !== undefined) {
    mode = 'parallel';
    const p = await projectParallel({
      sources: materialized.sources,
      provenance: { providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest },
      jobs: opts.jobs !== undefined && opts.jobs !== true ? Number(opts.jobs) : undefined,
      k: opts.k !== undefined && opts.k !== true ? Number(opts.k) : undefined,
      timeoutMs: opts.timeoutMs,
    });
    if (!p.ok) return { ok: false, code: p.code || 'E_PROVIDER_CRASH', error: p.message, diagnostics: p.diagnostics || [] };
    raw = { nodes: p.graph.nodes, edges: p.graph.edges, warnings: p.warnings };
    k = p.k;
    diagnostics = p.diagnostics || [];
    graphRoot = p.graphRoot || null;
  } else {
    mode = 'worker';
    const snapshot = { sourceSnapshotHash: sha256Prefixed(canonicalJson(materialized.sources)), clock: null };
    const r = await runOneProvider(provider, snapshot, collected.sources, opts);
    if (!r.ok) return { ok: false, status: 'failed', code: r.code || 'E_PROVIDER_CRASH', error: r.message || 'provider failed' };
    raw = r.result;
  }

  const sx = require('./symbol-extract');
  return persistSymbolResult(pocketDir, provider, raw, {
    mode, k, graphRoot, diagnostics, ruleHash: opts.ruleHash || sx.ruleHash(),
    sourceSnapshotHash: sha256Prefixed(canonicalJson(materialized.sources)),
  });
}

/**
 * 同步版符号投影（供同步 MCP callTool 使用）：按同一 bucket 分片在宿主进程内跑 deriveShard/mergeShardOutputs，
 * 经过完整 validateProviderOutput 契约验收；与并行投影在同 sources 上产出完全相同的节点/边与 shapeDigest。
 */
function projectSymbolsSync(projectRoot, pocketDir, options) {
  const opts = options || {};
  const loaded = loadProviderRuntime(projectRoot, opts.providerId || opts.provider || 'cp.symbols', opts);
  if (!loaded.ok) return { ok: false, code: loaded.code || 'E_PROVIDER_MANIFEST', error: loaded.message };
  const provider = loaded.provider;
  const collected = collectCodeSources(projectRoot, { excludeDir: pocketDir });
  const materialized = materializeInputs(manifestMeta(provider.manifest), collected.sources);
  if (!materialized.ok) return { ok: false, code: materialized.code || 'E_PROVIDER_LIMIT', error: materialized.message };

  const pp = require('./parallel-projection');
  const sx = require('./symbol-extract');
  const prov = { providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest };
  const plan = opts.k ? { k: Number(opts.k) } : pp.planJobs(materialized.sources, opts.jobs !== undefined ? Number(opts.jobs) : undefined);
  const k = plan.k;
  const parts = pp.shardSources(materialized.sources, k);
  let merged;
  try {
    const shardOutputs = parts.map((part, i) => sx.deriveShard({ sources: part, provenance: prov, shardIndex: i, k }));
    merged = sx.mergeShardOutputs(shardOutputs, materialized.sources, prov);
  } catch (e) {
    return { ok: false, code: e.code || 'E_PROVIDER_CRASH', error: e.message };
  }
  const checked = validateProviderOutput({ nodes: merged.nodes, edges: merged.edges, warnings: merged.warnings || [] }, provider.manifest, provider.digest);
  if (!checked.ok) return { ok: false, code: checked.code || 'E_PROVIDER_MANIFEST', error: checked.message };
  const canonical = canonicalJson({ nodes: merged.nodes, edges: merged.edges });
  return persistSymbolResult(pocketDir, provider, { nodes: merged.nodes, edges: merged.edges, warnings: merged.warnings }, {
    mode: 'sync-shards', k, graphRoot: sha256Prefixed(canonical), diagnostics: [], ruleHash: sx.ruleHash(),
    sourceSnapshotHash: sha256Prefixed(canonicalJson(materialized.sources)),
  });
}

function resolveProjectRoot(pocketDir, rootOpt) {
  if (rootOpt && rootOpt !== true) return path.resolve(String(rootOpt));
  try {
    const top = runGit(path.dirname(pocketDir), ['rev-parse', '--show-toplevel']).trim();
    if (top) return path.resolve(top);
  } catch (e) { /* fall through */ }
  return path.dirname(pocketDir);
}

function readSymbolSet(pocketDir) {
  const p = symbolsFile(pocketDir);
  if (!fs.existsSync(p)) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
    return doc && Array.isArray(doc.nodes) && Array.isArray(doc.edges) ? doc : null;
  } catch (e) { return null; }
}

/** 比较两份符号集合的形状差异（与 provider 版本/ruleHash 变更解耦）。 */
function compareSymbolSets(beforeSet, afterSet) {
  const bNodes = new Map((beforeSet.nodes || []).map((n) => [n.id, n]));
  const aNodes = new Map((afterSet.nodes || []).map((n) => [n.id, n]));
  const addedSymbols = [];
  const removedSymbols = [];
  const changedSpans = [];
  for (const [id, n] of aNodes) {
    if (!bNodes.has(id)) addedSymbols.push(id);
    else {
      const b = bNodes.get(id);
      const bp = (b.provenance || {}), ap = (n.provenance || {});
      if (b.label !== n.label || bp.startLine !== ap.startLine || bp.endLine !== ap.endLine || b.contentHash !== n.contentHash) {
        changedSpans.push(id);
      }
    }
  }
  for (const id of bNodes.keys()) if (!aNodes.has(id)) removedSymbols.push(id);
  const bEdges = new Set((beforeSet.edges || []).map((e) => e.from + '|' + e.to + '|' + e.type));
  const aEdges = new Set((afterSet.edges || []).map((e) => e.from + '|' + e.to + '|' + e.type));
  const addedEdges = Array.from(aEdges).filter((k) => !bEdges.has(k)).sort(cmpCode);
  const removedEdges = Array.from(bEdges).filter((k) => !aEdges.has(k)).sort(cmpCode);
  addedSymbols.sort(cmpCode);
  removedSymbols.sort(cmpCode);
  changedSpans.sort(cmpCode);
  return {
    drift: addedSymbols.length + removedSymbols.length + changedSpans.length + addedEdges.length + removedEdges.length > 0,
    shapeDigestBefore: beforeSet.shapeDigest || computeShapeDigest(beforeSet.nodes, beforeSet.edges),
    shapeDigestAfter: afterSet.shapeDigest || computeShapeDigest(afterSet.nodes, afterSet.edges),
    providerVersionChanged: (beforeSet.providerVersion || null) !== (afterSet.providerVersion || null),
    digestChanged: (beforeSet.digest || null) !== (afterSet.digest || null),
    addedSymbols, removedSymbols, changedSpans, addedEdges, removedEdges,
  };
}

/** 符号 shapeDigest 漂移：与 --since 指定的基线 JSON（symbols.json / 上次投影摘要）或当前存储对比。 */
function symbolDrift(projectRoot, pocketDir, options) {
  const opts = options || {};
  const currentSet = readSymbolSet(pocketDir);
  let baseline = opts.baseline || null;
  if (!baseline && opts.since && typeof opts.since === 'string' && opts.since !== 'true') {
    const candidate = path.resolve(projectRoot, opts.since);
    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        baseline = parsed && parsed.symbols && !parsed.nodes ? parsed.symbols : parsed;
      } catch (e) {
        return { ok: false, code: 'INVALID_BASELINE_FILE', error: e.message };
      }
    }
  }
  if (!baseline) baseline = currentSet;
  if (!baseline || !Array.isArray(baseline.nodes)) {
    return { ok: true, shapeDigest: currentSet ? currentSet.shapeDigest : null, baselineShapeDigest: null, drift: false, reason: 'no-baseline-or-current-symbol-set' };
  }
  let afterSet = currentSet;
  if (opts.refresh !== false && fs.existsSync(projectRoot)) {
    const fresh = extractSymbolGraph(
      collectCodeSources(projectRoot, { excludeDir: pocketDir }).sources,
      { providerId: (currentSet && currentSet.providerId) || 'cp.symbols', providerVersion: (currentSet && currentSet.providerVersion) || '1.0.0', digest: (currentSet && currentSet.digest) || sha256Prefixed('local-extractor') }
    );
    const canonical = canonicalSymbolPayload(fresh);
    afterSet = Object.assign({}, currentSet || {}, { nodes: canonical.nodes, edges: canonical.edges, shapeDigest: computeShapeDigest(canonical.nodes, canonical.edges) });
  }
  return Object.assign({ ok: true, action: 'symbol-drift' }, compareSymbolSets(baseline, afterSet));
}

/** 存储一次测试摄入（不可变 runId；同 runId 不同内容拒绝覆盖，除非显式 replace）。 */
function storeTestEvidence(pocketDir, evidence, options) {
  const opts = options || {};
  const errors = validateTestEvidence(evidence);
  if (errors.length) {
    return { ok: false, code: 'E_EVIDENCE_SCHEMA', error: errors.map((e) => e.code + ': ' + e.message).join('; '), errors };
  }
  const dir = testsEvidenceDir(pocketDir);
  const file = path.join(dir, evidence.runId + '.json');
  let previousSignature = null;
  if (fs.existsSync(file)) {
    try {
      const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
      previousSignature = prev.signature || null;
      if (opts.replace !== true && canonicalJson(prev.evidence) !== canonicalJson(evidence)) {
        return { ok: false, code: 'E_EVIDENCE_RUN_CONFLICT', error: 'runId ' + evidence.runId + ' already exists with different evidence; immutable runs cannot be overwritten' };
      }
    } catch (e) {
      if (opts.replace !== true) return { ok: false, code: 'E_EVIDENCE_RUN_CONFLICT', error: 'corrupt existing run file: ' + e.message };
    }
  }
  const wrapper = {
    schema: EVIDENCE_SCHEMA,
    evidence,
    signature: opts.signature || previousSignature || null,
  };
  writeAtomic(file, canonicalJson(wrapper) + '\n');
  return { ok: true, stored: true, runId: evidence.runId, path: file };
}

function listTestEvidence(pocketDir) {
  const dir = testsEvidenceDir(pocketDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).sort(cmpCode)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const evidence = parsed && parsed.evidence && parsed.evidence.schema === 'test-evidence/v1' ? parsed.evidence : (parsed && parsed.schema === 'test-evidence/v1' ? parsed : null);
      if (evidence && validateTestEvidence(evidence).length === 0) {
        out.push({ runId: evidence.runId, evidence, signature: (parsed && parsed.signature) || null, file: path.join(dir, name) });
      }
    } catch (e) { /* 损坏的单份缓存跳过，不影响宿主读取其余证据 */ }
  }
  return out.sort((a, b) => cmpCode(a.runId, b.runId));
}

function normalizeClaimIds(input) {
  const list = Array.isArray(input) ? input : (input ? [input] : []);
  const out = [];
  for (const item of list) {
    for (const part of String(item).split(',')) {
      const trimmed = part.trim();
      if (trimmed && out.indexOf(trimmed) === -1) out.push(trimmed);
    }
  }
  return out.sort(cmpCode);
}

function gitHeadIso(projectRoot) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cI'], {
      cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    }).trim();
    if (ISO_RE.test(out)) return out;
  } catch (e) { /* fall through */ }
  return '1970-01-01T00:00:00+00:00';
}

function inferReportFormat(filePath, text) {
  if (filePath) {
    const ext = path.extname(String(filePath)).toLowerCase();
    if (ext === '.xml') return 'junit';
    if (ext === '.tap') return 'tap';
    if (ext === '.json') return 'coverage';
  }
  const t = String(text || '').trim();
  if (t.charAt(0) === '<') return 'junit';
  if (/^TAP version\b/m.test(t) || /^\d+\.\.\d+/m.test(t)) return 'tap';
  if (t.charAt(0) === '{') return 'coverage';
  return 'junit';
}

function makeRunId(label, seedBuf) {
  if (label && typeof label === 'string' && RUN_ID_RE.test(label)) return label;
  const seed = (label ? 'label:' + String(label) + '\n' : 'report:\n') + sha256Hex(seedBuf);
  return 'run_' + sha256Hex(seed).slice(0, 24);
}

/**
 * 摄入一份测试报告：坏格式整份返回 E_EVIDENCE_FORMAT（不写盘、不退出宿主）。
 * 返回对象同时带纯契约 evidence 字段供直接比对。
 */
function ingestTestReport(projectRoot, pocketDir, options) {
  const opts = options || {};
  let bytes;
  try {
    if (opts.text !== undefined && opts.text !== null) bytes = Buffer.isBuffer(opts.text) ? opts.text : Buffer.from(String(opts.text), 'utf8');
    else if (opts.file) bytes = fs.readFileSync(path.resolve(projectRoot, String(opts.file)));
    else return { ok: false, code: 'E_EVIDENCE_FORMAT', error: 'report --file or report text is required', stored: false };
  } catch (e) {
    return { ok: false, code: 'E_EVIDENCE_FORMAT', error: 'cannot read report: ' + e.message, stored: false };
  }

  const format = opts.format && opts.format !== true ? String(opts.format) : inferReportFormat(opts.file, bytes.toString('utf8'));
  const parsed = parseReport(format, bytes.toString('utf8'));
  if (!parsed.ok) return { ok: false, code: parsed.code || 'E_EVIDENCE_FORMAT', error: parsed.message, stored: false };

  const runId = makeRunId(opts.runId || opts.run, bytes);
  const testsIn = parsed.parsed.tests || [];
  let sourceFile = opts.sourceFile && opts.sourceFile !== true ? String(opts.sourceFile) : null;
  if (!sourceFile && testsIn[0] && testsIn[0].classname && /^[A-Za-z0-9_./-]+\.[A-Za-z0-9]+$/.test(testsIn[0].classname)) {
    sourceFile = testsIn[0].classname;
  }
  if (!sourceFile) sourceFile = 'reports/' + runId + '.test';
  let sourceHash = opts.sourceHash && HASH_RE.test(String(opts.sourceHash)) ? String(opts.sourceHash) : null;
  if (!sourceHash) {
    try { sourceHash = sha256Prefixed(fs.readFileSync(path.resolve(projectRoot, sourceFile))); }
    catch (e) { sourceHash = sha256Prefixed('missing-source:' + sourceFile); }
  }
  const artifactDigest = sha256Prefixed(bytes);
  const recordedAt = opts.recordedAt && ISO_RE.test(String(opts.recordedAt)) ? String(opts.recordedAt) : gitHeadIso(projectRoot);
  const actor = opts.actor && opts.actor !== true ? String(opts.actor) : 'evidence-host';

  let evidence;
  try {
    evidence = buildTestEvidence(parsed.parsed, {
      runId, actor, artifactDigest, sourceFile, sourceHash, format, recordedAt,
      claimIds: normalizeClaimIds(opts.claimIds !== undefined ? opts.claimIds : opts.claim),
    });
  } catch (e) {
    return { ok: false, code: e.code || 'E_EVIDENCE_SCHEMA', error: e.message, stored: false };
  }

  let signature = null;
  const keyPath = opts.keyFile || (typeof opts.key === 'string' ? opts.key : null);
  if (opts.sign || keyPath) {
    try {
      const keyMaterial = opts.privateKey || (keyPath ? fs.readFileSync(path.resolve(projectRoot, keyPath), 'utf8') : null);
      if (!keyMaterial) return { ok: false, code: 'E_EVIDENCE_SIGN_KEY', error: 'signing requested but no --key private key file provided', stored: false };
      signature = signEvidence(evidence, keyMaterial);
    } catch (e) {
      return { ok: false, code: 'E_EVIDENCE_SIGN_KEY', error: 'failed to sign evidence: ' + e.message, stored: false };
    }
  }

  const stored = storeTestEvidence(pocketDir, evidence, { signature, replace: opts.replace === true });
  if (!stored.ok) return { ok: false, code: stored.code, error: stored.error, stored: false };

  return {
    ok: true,
    action: 'evidence-ingest',
    runId: evidence.runId,
    stored: true,
    format,
    artifactDigest,
    sourceFile: evidence.sourceFile,
    sourceHash: evidence.sourceHash,
    recordedAt: evidence.recordedAt,
    tests: evidence.tests.length,
    verifies: evidence.verifies.length,
    warnings: evidence.warnings,
    signed: !!signature,
    signatureStatus: verifyEvidenceSignature(evidence, signature, opts.publicKey).status,
    evidencePath: path.relative(pocketDir, stored.path).split(path.sep).join('/'),
    evidence,
  };
}

/** 只读合成节点：为证据边端点补最小 File 节点，避免悬挂边影响闭包与邻接。 */
function syntheticFileNode(relFile) {
  return {
    id: 'file:' + relFile,
    type: 'File',
    label: relFile,
    scope: 'file:' + relFile,
    status: 'declared',
    evidenceStrength: 'weak',
    provenance: { source: 'evidence-fabric', synthetic: true },
  };
}

/**
 * 合并 Markdown 基础图与已摄入证据（Symbol 集 + 全部 Test 证据）。
 * 同 id 节点保留首个（基础图优先）；verifies 边按 (from,to,type,basis) 去重，声明边不冒充摄入边。
 */
function loadEvidenceGraph(pocketDir, options) {
  const opts = options || {};
  const base = opts.baseGraph || (opts.skipBaseGraph ? { nodes: [], edges: [] } : loadGraph(pocketDir).graph);
  const nodeMap = new Map();
  for (const n of base.nodes || []) if (n && n.id && !nodeMap.has(n.id)) nodeMap.set(n.id, n);
  const edgeMap = new Map();
  const edgeKey = (e) => e.from + '|' + e.to + '|' + e.type + '|' + (e.basis || '');
  for (const e of base.edges || []) if (e && e.from && e.to && !edgeMap.has(edgeKey(e))) edgeMap.set(edgeKey(e), e);

  const addPair = (pair) => {
    for (const n of pair.nodes || []) if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
    for (const e of pair.edges || []) if (!edgeMap.has(edgeKey(e))) edgeMap.set(edgeKey(e), e);
  };

  const symbolSet = readSymbolSet(pocketDir);
  if (symbolSet) addPair({ nodes: symbolSet.nodes, edges: symbolSet.edges });

  const runs = listTestEvidence(pocketDir);
  const preGraph = { nodes: Array.from(nodeMap.values()), edges: Array.from(edgeMap.values()) };
  for (const run of runs) {
    addPair(evidenceToGraph(run.evidence, { graph: preGraph }));
  }

  const ensureFileId = (id) => {
    if (typeof id === 'string' && id.indexOf('file:') === 0 && !nodeMap.has(id)) {
      const p = id.slice(5);
      if (p && p.indexOf('..') === -1) nodeMap.set(id, syntheticFileNode(p));
    }
  };
  for (const run of runs) ensureFileId('file:' + run.evidence.sourceFile);
  for (const e of Array.from(edgeMap.values())) { ensureFileId(e.from); ensureFileId(e.to); }

  const nodes = Array.from(nodeMap.values()).sort((a, b) => cmpCode(a.id, b.id));
  const edges = Array.from(edgeMap.values()).sort((a, b) =>
    cmpCode(a.from, b.from) || cmpCode(a.to, b.to) || cmpCode(a.type, b.type) || cmpCode(a.basis || '', b.basis || ''));
  return { nodes, edges, evidenceRunCount: runs.length, hasSymbolSet: !!symbolSet };
}

function runGit(projectRoot, args) {
  return execFileSync('git', args, {
    cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 计算 git diff 变更文件（--no-renames 保证重命名是 D+A），排除口袋派生目录自身。 */
function gitChangedFiles(projectRoot, pocketDir, base) {
  const excludeRel = path.relative(projectRoot, pocketDir).split(path.sep).join('/');
  const isExcluded = (p) => excludeRel && (p === excludeRel || p.indexOf(excludeRel + '/') === 0);
  runGit(projectRoot, ['rev-parse', '--verify', '--quiet', base + '^{commit}']);
  const trackedRaw = runGit(projectRoot, ['diff', '--name-only', '--no-renames', '-z', base, '--']);
  const untrackedRaw = runGit(projectRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
  const paths = new Set();
  for (const chunk of (trackedRaw + '\u0000' + untrackedRaw).split('\u0000')) {
    const p = chunk.trim() === '' ? '' : chunk.replace(/\\/g, '/');
    if (p && !isExcluded(p)) paths.add(p);
  }
  const sorted = Array.from(paths).sort(cmpCode);
  return sorted.map((p) => ({ path: p, exists: fs.existsSync(path.resolve(projectRoot, p)) }));
}

/** graph test-select 主入口：返回纯 test-select/v1 文档（无多余顶层字段，直接过契约校验）。 */
function selectPocketTests(projectRoot, pocketDir, options) {
  const opts = options || {};
  const base = String(opts.base || (typeof opts.diff === 'string' ? opts.diff : null) || 'HEAD');
  let gitAvailable = true;
  let missingBase = false;
  let changedFiles = [];
  try {
    changedFiles = gitChangedFiles(projectRoot, pocketDir, base);
  } catch (e) {
    if (e && e.status !== undefined) missingBase = true;
    else gitAvailable = false;
  }
  if (opts.gitAvailable === false) gitAvailable = false;
  if (opts.missingBase === true) missingBase = true;

  if (Array.isArray(opts.extraChangedFiles) && opts.extraChangedFiles.length) {
    const seen = new Set(changedFiles.map((c) => c.path));
    for (const item of opts.extraChangedFiles) {
      const obj = typeof item === 'string' ? { path: item, exists: true } : item;
      if (obj && obj.path && !seen.has(obj.path)) { seen.add(obj.path); changedFiles.push({ path: obj.path, exists: obj.exists !== false }); }
    }
    changedFiles.sort((a, b) => cmpCode(a.path, b.path));
  }
  const graph = loadEvidenceGraph(pocketDir);
  for (const c of changedFiles) {
    const id = 'file:' + c.path;
    if (!graph.nodes.some((n) => n.id === id)) {
      graph.nodes.push(syntheticFileNode(c.path));
      graph.nodes.sort((a, b) => cmpCode(a.id, b.id));
    }
  }

  const currentHashes = {};
  for (const n of graph.nodes) {
    if (n.type !== 'Test') continue;
    const r = n.provenance && n.provenance.result;
    if (r && r.sourceFile && currentHashes[r.sourceFile] === undefined) {
      try { currentHashes[r.sourceFile] = sha256Prefixed(fs.readFileSync(path.resolve(projectRoot, r.sourceFile))); }
      catch (e) { currentHashes[r.sourceFile] = 'missing:' + r.sourceFile; }
    }
  }

  const sourceSnapshotHash = sha256Prefixed(canonicalJson({
    changed: changedFiles.map((c) => c.path + '=' + (c.exists ? '1' : '0')),
    hashes: Object.keys(currentHashes).sort(cmpCode).map((k) => k + ':' + currentHashes[k]),
  }));
  const graphRoot = sha256Prefixed(canonicalJson({
    nodes: graph.nodes.map((n) => n.id),
    edges: graph.edges.map((e) => e.from + '|' + e.to + '|' + e.type + '|' + (e.basis || '')),
  }));
  const maxHops = opts.maxHops !== undefined && opts.maxHops !== true ? Number(opts.maxHops) : 3;

  return selectTests({
    base,
    head: opts.head || 'working-tree',
    snapshot: { sourceSnapshotHash, graphRoot },
    changedFiles,
    graph,
    currentHashes,
    maxHops: Number.isFinite(maxHops) ? maxHops : 3,
    gitAvailable,
    missingBase,
  });
}

/** 从 testsRun 验证证据侧车恢复并存储 Test 证据（供 agent merge --apply 调用）。 */
function storeAgentResultEvidence(pocketDir, resultId) {
  const sidecar = path.join(pocketDir, '.contextpocket', 'results', String(resultId) + '.evidence.json');
  if (!fs.existsSync(sidecar)) return { stored: 0, skipped: 0 };
  let doc;
  try { doc = JSON.parse(fs.readFileSync(sidecar, 'utf8')); } catch (e) { return { stored: 0, skipped: 1 }; }
  let stored = 0;
  let skipped = 0;
  for (const evidence of (doc && doc.evidence) || []) {
    const r = storeTestEvidence(pocketDir, evidence);
    if (r.ok) stored++;
    else skipped++;
  }
  return { stored, skipped };
}

/** 同步统一动作入口（供 MCP context_pocket_graph 与 CLI 子命令共用）。 */
function handleGraphEvidenceAction(action, pocketDir, params) {
  const p = params || {};
  const projectRoot = resolveProjectRoot(pocketDir, p.root);
  if (action === 'evidence-ingest' || action === 'ingest') {
    if (p.provider && !p.file && p.text === undefined && p.report === undefined) {
      return projectSymbolsSync(projectRoot, pocketDir, {
        providerId: typeof p.provider === 'string' ? p.provider : undefined,
        providerDir: p.providerDir, jobs: p.jobs, k: p.k,
      });
    }
    return ingestTestReport(projectRoot, pocketDir, {
      file: p.file || p.reportPath || (typeof p.file === 'string' ? p.file : null),
      text: p.text !== undefined ? p.text : p.report,
      format: p.format,
      runId: p.runId || p.run,
      actor: p.actor,
      sourceFile: p.sourceFile || p['source-file'],
      sourceHash: p.sourceHash || p['source-hash'],
      recordedAt: p.recordedAt || p['recorded-at'],
      claimIds: p.claimIds !== undefined ? p.claimIds : p.claim,
      sign: p.sign, keyFile: p.keyFile || (typeof p.key === 'string' ? p.key : null),
      replace: p.replace === true,
    });
  }
  if (action === 'evidence-list') {
    const symbolSet = readSymbolSet(pocketDir);
    return {
      ok: true,
      action: 'evidence-list',
      runs: listTestEvidence(pocketDir).map((r) => ({
        runId: r.runId, format: r.evidence.format, recordedAt: r.evidence.recordedAt,
        tests: r.evidence.tests.length, verifies: r.evidence.verifies.length,
        signed: !!r.signature,
        signatureStatus: verifyEvidenceSignature(r.evidence, r.signature, p.publicKey).status,
      })),
      symbols: symbolSet ? { providerId: symbolSet.providerId, shapeDigest: symbolSet.shapeDigest, nodeCount: symbolSet.nodes.length, edgeCount: symbolSet.edges.length } : null,
    };
  }
  if (action === 'test-select') {
    return selectPocketTests(projectRoot, pocketDir, {
      base: p.base || (typeof p.diff === 'string' ? p.diff : null) || p['diff-base'],
      head: p.head, maxHops: p.maxHops !== undefined ? p.maxHops : p['max-hops'],
    });
  }
  if (action === 'symbol-drift') {
    return symbolDrift(projectRoot, pocketDir, {
      since: p.since || (typeof p.baseline === 'string' ? p.baseline : undefined),
      baseline: p.baseline && typeof p.baseline === 'object' ? p.baseline : undefined,
    });
  }
  if (action === 'projection') {
    return projectSymbolsSync(projectRoot, pocketDir, {
      jobs: p.jobs, k: p.k, providerId: p.providerId || (typeof p.provider === 'string' ? p.provider : undefined),
      providerDir: p.providerDir,
    });
  }
  return { ok: false, code: 'UNKNOWN_EVIDENCE_ACTION', error: 'unknown M4 evidence action: ' + action };
}

module.exports = {
  EVIDENCE_SCHEMA,
  SYMBOL_SET_SCHEMA,
  evidenceDir,
  testsEvidenceDir,
  symbolsFile,
  computeShapeDigest,
  loadProviderRuntime,
  collectCodeSources,
  projectSymbols,
  projectSymbolsSync,
  resolveProjectRoot,
  handleGraphEvidenceAction,
  readSymbolSet,
  compareSymbolSets,
  symbolDrift,
  storeTestEvidence,
  listTestEvidence,
  ingestTestReport,
  loadEvidenceGraph,
  selectPocketTests,
  gitChangedFiles,
  storeAgentResultEvidence,
  makeRunId,
};
