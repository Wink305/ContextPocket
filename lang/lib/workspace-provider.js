'use strict';

/**
 * Yuan 独有 · 工作区级 Provider（4.0 M4 Evidence Fabric，PLAN §4.8）。
 *
 * 位置约束：本文件只存在于 lang/lib/（与 relation-ledger.js / workspace-graph.js 同级），
 * 不进 shared/manifest.json，不复制到 Quan lib/ 或 Xi lite/lib/。
 *
 * 契约边界：
 *   - provider ABI / 校验器 / 稳定错误码直接复用 shared 同步到 lang/lib 的实现，完全一致；
 *   - 跨口袋依赖边（Symbol → Symbol）恒为 evidenceStrength='weak'、scope='workspace'、
 *     basis='workspace-provider'，且 provenance.approved=false——provider 没有 API 产出 approved 边；
 *   - 显式已批准跨口袋边只从 relation-ledger（经 relation-source 审批）读取，单独放在
 *     approvedCrossPocketEdges 字段；未审批跨口袋候选在 crossPocketCandidates 中，
 *     不会出现在 approvedCrossPocketEdges 里（关系查询的显式 approved 视图不含未审批候选）；
 *   - 跨口袋 CI Test 节点 scope='pocket:<name>'；共享文件归属写在 File 节点 provenance.owners。
 */

const fs = require('fs');
const path = require('path');
const {
  validateProviderManifest, validateProviderOutput, computeProviderDigest,
  materializeInputs, manifestMeta, STABLE_ERROR_CODES, ABI_VERSION,
} = require('./provider-abi');
const { loadProvider, readLockFile, runOneProvider } = require('./provider-host');
const { extractSymbolGraph } = require('./symbol-extract');
const { collectCodeSources, loadEvidenceGraph } = require('./evidence-fabric');
const { readManifest, resolvePocket } = require('./workspace');
const { readRelationLedger, buildRelationLedger } = require('./relation-ledger');

const WORKSPACE_PROVIDER_SCHEMA = 'workspace-provider/v1';

const BUILTIN_MANIFEST_FALLBACK = Object.freeze({
  abi: 'provider-abi/v1',
  id: 'cp.symbols',
  version: '1.0.0',
  entry: 'index.js',
  runtime: 'node',
  inputs: [
    { role: 'code', glob: '**/*.{js,mjs,cjs,ts,tsx,mts,cts,py,go}', maxBytes: 2097152 },
    { role: 'tests', glob: '{test,tests}/**/*.{js,py,go}', maxBytes: 1048576 },
  ],
  outputs: { nodeTypes: ['Symbol'], edgeTypes: ['affects', 'depends-on'] },
  deterministic: true,
  maxStrength: 'weak',
  sandbox: 'worker',
  limits: { timeoutMs: 5000, maxNodes: 20000, maxEdges: 40000, maxOutputBytes: 4194304, maxRssMb: 256 },
});

function cmpCode(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function resolveBuiltinProviderDir(options) {
  if (options && options.providerDir) return path.resolve(options.providerDir);
  const local = path.resolve(__dirname, '..', 'providers', 'cp.symbols');
  if (fs.existsSync(path.join(local, 'provider.json'))) return local;
  return path.resolve(__dirname, '..', '..', 'providers', 'cp.symbols');
}

function loadWorkspaceProvider(options) {
  const dir = resolveBuiltinProviderDir(options);
  const lockPath = (options && options.lockPath) || path.join(path.dirname(dir), 'providers.lock.json');
  let lock = {};
  try { lock = readLockFile(lockPath); } catch (e) { return { ok: false, code: 'E_PROVIDER_MANIFEST', message: e.message }; }
  const loaded = loadProvider(dir, { lock });
  if (loaded.ok) return loaded;
  // 独立安装（仅 lang/ 包，无相邻 providers/ 目录）回退：同一 ABI manifest + 进程内 extractSymbolGraph，仍过 ABI 输出校验
  const manifest = JSON.parse(JSON.stringify(BUILTIN_MANIFEST_FALLBACK));
  const digest = computeProviderDigest(manifest, Buffer.from('symbol-extract/' + manifest.version + '/' + require('./symbol-extract').ruleHash(), 'utf8'));
  return {
    ok: true,
    provider: {
      manifest: Object.assign({}, manifest, { digest }),
      digest,
      dir: null,
      entryPath: null,
      inProcess: true,
    },
  };
}

/** 从代码文本里提取 import / require 的模块说明符与命名绑定，纯字符串扫描无外部依赖。 */
function parseImportsOfSource(text) {
  const results = [];
  const importRe = /import\s+(?:\{([^}]*)\}\s+from\s+|([A-Za-z_$][\w$]*)\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(text)) !== null) {
    const bindings = (m[1] || m[2] || '').split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean);
    results.push({ specifier: m[3], names: bindings });
  }
  const reqRe = /(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reqRe.exec(text)) !== null) {
    const bindings = m[1].split(',').map((s) => s.trim().split(/\s*:\s*/).pop()).filter(Boolean);
    results.push({ specifier: m[2], names: bindings });
  }
  return results;
}

function symbolExportName(node) {
  return (node.provenance && node.provenance.kind) ? node.label : node.label;
}

function buildApprovedView(root) {
  const fromCache = readRelationLedger(root);
  const ledger = fromCache || buildRelationLedger(root, { derivedAt: '1970-01-01T00:00:00Z' });
  const approved = [];
  for (const entry of ledger.entries || []) {
    const rel = entry.relation || {};
    const from = rel.from || {};
    const to = rel.to || {};
    if (entry.status !== 'confirmed' || rel.status !== 'confirmed' || !rel.approvedBy) continue;
    if (!from.pocket || !to.pocket || from.pocket === to.pocket) continue;
    approved.push({
      relationId: entry.id,
      from: { pocket: from.pocket, kind: from.kind || null, id: String(from.id || '').replace(/^file:/, '') },
      to: { pocket: to.pocket, kind: to.kind || null, id: String(to.id || '').replace(/^file:/, '') },
      type: rel.type,
      basis: rel.basis || null,
      evidenceStrength: entry.evidenceStrength || 'weak',
      approvedBy: rel.approvedBy,
    });
  }
  approved.sort((a, b) => cmpCode(a.relationId, b.relationId));
  return approved;
}

function wsLocalNodeId(pocketName, rawId) {
  const s = String(rawId || '');
  if (s.indexOf('file:') === 0) return 'wsfile:' + pocketName + ':' + s.slice(5);
  return 'wsymbol:' + pocketName + ':' + s;
}

function assembleWorkspaceOutput(root, pocketsData, provider, runErrors, extraDiagnostics) {
  const manifestList = readManifest(root).pockets.slice().sort((a, b) => cmpCode(a.name, b.name));
  const pocketNames = manifestList.map((p) => p.name);
  const pocketSet = new Set(pocketNames);

  const nodes = [];
  const edges = [];
  const crossPocketCandidates = [];
  const testNodes = [];
  const fileOwners = new Map();

  // 导出符号索引：pocket -> (label -> [Symbol 节点])
  const exportsByPocket = new Map();
  for (const pd of pocketsData) {
    const symById = new Map(pd.symbols.nodes.map((n) => [n.id, n]));
    const exportsMap = new Map();
    for (const n of pd.symbols.nodes) {
      const wsNode = {
        id: 'wsymbol:' + pd.name + ':' + n.id,
        type: 'Symbol',
        label: n.label,
        scope: n.scope || ('file:' + n.id),
        status: n.status || 'declared',
        evidenceStrength: 'weak',
        contentHash: n.contentHash || '',
        provenance: Object.assign({}, n.provenance || {}, {
          pocket: pd.name,
          localSymbolId: n.id,
          providerId: provider.manifest.id,
          providerVersion: provider.manifest.version,
          digest: provider.digest,
        }),
      };
      nodes.push(wsNode);
      const expName = symbolExportName(n);
      if (!exportsMap.has(expName)) exportsMap.set(expName, []);
      exportsMap.get(expName).push(wsNode);
    }
    exportsByPocket.set(pd.name, exportsMap);

    for (const file of Object.keys(pd.sources)) {
      const fid = 'wsfile:' + pd.name + ':' + file;
      nodes.push({
        id: fid, type: 'File', label: file, scope: 'file:' + file, status: 'declared', evidenceStrength: 'weak',
        provenance: { file, pocket: pd.name, providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest },
      });
    }

    for (const e of pd.symbols.edges) {
      edges.push({
        from: wsLocalNodeId(pd.name, e.from),
        to: wsLocalNodeId(pd.name, e.to),
        type: e.type,
        scope: e.scope,
        evidenceStrength: 'weak',
        basis: e.basis || null,
        provenance: { providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest, pocket: pd.name },
      });
    }
    void symById;

    // 同相对路径出现在 ≥2 个口袋 → 共享文件归属 owners
    for (const file of Object.keys(pd.sources)) {
      if (!fileOwners.has(file)) fileOwners.set(file, new Set());
      fileOwners.get(file).add(pd.name);
    }

    // 已摄入测试证据 → Test 节点 scope = pocket:<name>
    const eg = loadEvidenceGraph(pd.pocketDir, { skipBaseGraph: true });
    for (const n of eg.nodes) {
      if (n.type !== 'Test') continue;
      testNodes.push(Object.assign({}, n, {
        scope: 'pocket:' + pd.name,
        evidenceStrength: 'weak',
        provenance: Object.assign({}, n.provenance || {}, { pocket: pd.name }),
      }));
    }
  }

  // 跨口袋依赖：import 说明符等于另一口袋名（或 @pocket/<name>），或相对路径解析进另一口袋目录
  const workspaceRootResolved = path.resolve(root);
  for (const pd of pocketsData) {
    for (const file of Object.keys(pd.sources)) {
      const src = pd.sources[file];
      const relFile = path.resolve(pd.projectRoot, file);
      const importers = pd.symbols.nodes.filter((n) => {
        const p = n.provenance || {};
        if (!p.file || p.file !== file) return false;
        // 文件顶层声明作为 importer（scope 以文件开头或 type 为 Symbol 即保守匹配文件内符号）
        return true;
      });
      for (const imp of parseImportsOfSource(src.text)) {
        const spec = imp.specifier;
        let targetPocket = null;
        if (spec.startsWith('@pocket/') && pocketSet.has(spec.slice('@pocket/'.length))) {
          targetPocket = spec.slice('@pocket/'.length);
        } else if (pocketSet.has(spec)) {
          targetPocket = spec;
        } else if (spec.startsWith('.')) {
          const resolvedTarget = path.resolve(path.dirname(relFile), spec);
          for (const other of pocketsData) {
            if (other.name === pd.name) continue;
            const otherRoot = path.resolve(other.projectRoot);
            if (resolvedTarget === otherRoot || resolvedTarget.indexOf(otherRoot + path.sep) === 0) {
              targetPocket = other.name;
              break;
            }
          }
        }
        if (!targetPocket) continue;

        const candidates = [];
        for (const name of imp.names) {
          for (const targetNode of exportsByPocket.get(targetPocket).get(name) || []) {
            for (const fromNode of importers) {
              const targetLocalFile = targetNode.provenance && targetNode.provenance.file;
              const edge = {
                from: 'wsymbol:' + pd.name + ':' + fromNode.id,
                to: targetNode.id,
                type: 'depends-on',
                scope: 'workspace',
                evidenceStrength: 'weak',
                basis: 'workspace-provider',
                provenance: {
                  providerId: provider.manifest.id,
                  providerVersion: provider.manifest.version,
                  digest: provider.digest,
                  fromPocket: pd.name,
                  toPocket: targetPocket,
                  fromFile: file,
                  toFile: targetLocalFile || null,
                  specifier: spec,
                  basis: 'workspace-provider',
                  crossPocket: true,
                  approved: false,
                },
              };
              const key = edge.from + '|' + edge.to + '|' + edge.type;
              if (!candidates.some((c) => c.from + '|' + c.to + '|' + c.type === key)) candidates.push(edge);
            }
          }
        }
        crossPocketCandidates.push(...candidates);
      }
      void relFile;
      void workspaceRootResolved;
    }
  }

  // 去重、排序
  const nodeMap = new Map();
  for (const n of nodes) if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  for (const n of testNodes) if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  for (const [file, owners] of fileOwners) {
    const list = Array.from(owners).sort(cmpCode);
    if (list.length >= 2) {
      const id = 'wfile:' + file;
      if (!nodeMap.has(id)) {
        nodeMap.set(id, {
          id, type: 'File', label: file, scope: 'workspace', status: 'declared', evidenceStrength: 'weak',
          provenance: { owners: list, providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest },
        });
      }
    }
  }

  const crossMap = new Map();
  for (const e of crossPocketCandidates) {
    const k = e.from + '|' + e.to + '|' + e.type;
    if (!crossMap.has(k)) crossMap.set(k, e);
  }
  const weakCrossEdges = Array.from(crossMap.values()).sort((a, b) => cmpCode(a.from + a.to, b.from + b.to));
  // 全部跨口袋弱候选边并入主 edges（weak + basis workspace-provider + approved=false），显式 approved 视图另列
  for (const e of weakCrossEdges) edges.push(e);

  const finalNodes = Array.from(nodeMap.values()).sort((a, b) => cmpCode(a.id, b.id));
  const finalNodeIds = new Set(finalNodes.map((n) => n.id));
  const edgeMap = new Map();
  for (const e of edges) {
    if (!finalNodeIds.has(e.from) || !finalNodeIds.has(e.to)) continue;
    const k = e.from + '|' + e.to + '|' + e.type;
    if (!edgeMap.has(k)) edgeMap.set(k, e);
  }
  const finalEdges = Array.from(edgeMap.values()).sort((a, b) => cmpCode(a.from + '|' + a.to + '|' + a.type, b.from + '|' + b.to + '|' + b.type));

  return {
    schema: WORKSPACE_PROVIDER_SCHEMA,
    ok: runErrors.length === 0,
    providerId: provider.manifest.id,
    providerVersion: provider.manifest.version,
    digest: provider.digest,
    pockets: pocketNames,
    nodes: finalNodes,
    edges: finalEdges,
    crossPocketCandidates: weakCrossEdges,
    approvedCrossPocketEdges: buildApprovedView(root),
    errors: runErrors,
    diagnostics: extraDiagnostics || [],
  };
}

/** 同步工作区 provider 投影（进程内 extractSymbolGraph + validateProviderOutput 契约验收）。 */
function deriveWorkspaceSymbolsSync(root, options) {
  const opts = options || {};
  const loaded = loadWorkspaceProvider(opts);
  if (!loaded.ok) return { ok: false, code: loaded.code || 'E_PROVIDER_MANIFEST', error: loaded.message, schema: WORKSPACE_PROVIDER_SCHEMA };
  const provider = loaded.provider;
  const prov = { providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest };
  const manifestList = readManifest(root).pockets.slice().sort((a, b) => cmpCode(a.name, b.name));
  const pocketsData = [];
  const runErrors = [];
  for (const entry of manifestList) {
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) continue;
    const collected = collectCodeSources(resolved.projectRoot, { excludeDir: resolved.pocketDir });
    const materialized = materializeInputs(manifestMeta(provider.manifest), collected.sources);
    if (!materialized.ok) {
      runErrors.push({ pocket: entry.name, code: materialized.code || 'E_PROVIDER_LIMIT', message: materialized.message });
      continue;
    }
    const raw = extractSymbolGraph(materialized.sources, prov);
    const checked = validateProviderOutput({ nodes: raw.nodes, edges: raw.edges, warnings: raw.warnings }, provider.manifest, provider.digest);
    if (!checked.ok) {
      runErrors.push({ pocket: entry.name, code: checked.code, message: checked.message });
      continue;
    }
    pocketsData.push({ name: entry.name, pocketDir: resolved.pocketDir, projectRoot: resolved.projectRoot, sources: materialized.sources, symbols: { nodes: raw.nodes, edges: raw.edges } });
  }
  return assembleWorkspaceOutput(root, pocketsData, provider, runErrors);
}

/** 异步工作区 provider 投影：每个口袋经 provider worker_threads 沙箱运行 runOneProvider。 */
async function deriveWorkspaceSymbols(root, options) {
  const opts = options || {};
  const loaded = loadWorkspaceProvider(opts);
  if (!loaded.ok) return { ok: false, code: loaded.code || 'E_PROVIDER_MANIFEST', error: loaded.message, schema: WORKSPACE_PROVIDER_SCHEMA };
  const provider = loaded.provider;
  const manifestList = readManifest(root).pockets.slice().sort((a, b) => cmpCode(a.name, b.name));
  const pocketsData = [];
  const runErrors = [];
  const diagnostics = [];
  for (const entry of manifestList) {
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) continue;
    const collected = collectCodeSources(resolved.projectRoot, { excludeDir: resolved.pocketDir });
    const snapshot = { sourceSnapshotHash: computeProviderDigest(manifestMeta(provider.manifest), Buffer.from(JSON.stringify(Object.keys(collected.sources).sort()))), clock: null };
    if (provider.inProcess) {
      const materialized = materializeInputs(manifestMeta(provider.manifest), collected.sources);
      if (!materialized.ok) {
        runErrors.push({ pocket: entry.name, code: materialized.code || 'E_PROVIDER_LIMIT', message: materialized.message });
        diagnostics.push({ pocket: entry.name, status: 'failed', code: materialized.code });
        continue;
      }
      const prov = { providerId: provider.manifest.id, providerVersion: provider.manifest.version, digest: provider.digest };
      const raw = extractSymbolGraph(materialized.sources, prov);
      const checked = validateProviderOutput({ nodes: raw.nodes, edges: raw.edges, warnings: raw.warnings }, provider.manifest, provider.digest);
      diagnostics.push({ pocket: entry.name, status: checked.ok ? 'ok' : 'failed', code: checked.ok ? null : checked.code });
      if (!checked.ok) runErrors.push({ pocket: entry.name, code: checked.code, message: checked.message });
      else pocketsData.push({ name: entry.name, pocketDir: resolved.pocketDir, projectRoot: resolved.projectRoot, sources: materialized.sources, symbols: { nodes: raw.nodes, edges: raw.edges } });
      continue;
    }
    const r = await runOneProvider(provider, snapshot, collected.sources);
    diagnostics.push({ pocket: entry.name, status: r.status, code: r.ok ? null : r.code });
    if (!r.ok) {
      runErrors.push({ pocket: entry.name, code: r.code || 'E_PROVIDER_CRASH', message: r.message });
      continue;
    }
    const materialized = materializeInputs(manifestMeta(provider.manifest), collected.sources);
    pocketsData.push({ name: entry.name, pocketDir: resolved.pocketDir, projectRoot: resolved.projectRoot, sources: materialized.ok ? materialized.sources : collected.sources, symbols: r.result });
  }
  return assembleWorkspaceOutput(root, pocketsData, provider, runErrors, diagnostics);
}

module.exports = {
  WORKSPACE_PROVIDER_SCHEMA,
  ABI_VERSION,
  STABLE_ERROR_CODES,
  validateProviderManifest,
  validateProviderOutput,
  computeProviderDigest,
  deriveWorkspaceSymbolsSync,
  deriveWorkspaceSymbols,
  parseImportsOfSource,
};
