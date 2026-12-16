'use strict';

/**
 * ContextPocket yuan — 3.9 M4 · workspace-retrieval/v1
 *
 * 先路由到目标口袋，再在每个命中口袋调用 Quan 的命名查询执行器；
 * 只有显式 confirmed 的跨口袋关系可以扇出，弱候选只标注不扩展。
 * 单口袋的 perPocket 业务载荷与 Quan 同查询逐字一致（nodes/edges/plan/stats/omissions），
 * 顶层只增加 workspace / pocket / trustDomain / perPocket / crossPocket 与身份绑定。
 *
 * 只读：不写关系源；图存储缓存由既有 graph-store-bridge 管理。
 */

const fs = require('fs');
const path = require('path');

const {
  readManifest,
  resolvePocket,
  stableWorkspaceId,
  stablePocketId,
  trustDomainOf,
  parsePocketAll,
} = require('./workspace');
const { loadGraph, readStore, loadRetrieval, storeManifestHashOf } = require('./graph-store-bridge');
const { graphRootOf } = require('./merkle');
const { snapshotIdentity } = require('./memory-snapshot');
const { runNamedQuery, WORKSPACE_NAMED_QUERIES } = require('./graph-query');
const { toEpochDay } = require('./graph-primitives');
const { buildRelationLedger, canonicalJson, sha256Text } = require('./relation-ledger');

const WORKSPACE_RETRIEVAL_SCHEMA = 'workspace-retrieval/v1';
const DEFAULT_BUDGET = { maxNodes: 5000, maxEdges: 20000, maxDepth: 3, limit: 100 };
const QUERY_EDGE_TYPES = {
  'deps-of': ['affects', 'depends-on', 'implements'],
  'evidence-for': ['supports', 'refutes'],
  'claims-by-file': ['affects'],
  conflicts: ['refutes'],
  'active-at': [],
};
const QUERY_DIRECTION = {
  'deps-of': 'out',
  'evidence-for': 'in',
  'claims-by-file': 'out',
  conflicts: 'both',
  'active-at': 'both',
};
const SINGLE_POCKET_ONLY = ['tests-for-claim', 'orphans', 'path'];

function retrievalError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  if (detail && detail.candidates) error.candidates = detail.candidates;
  return error;
}

function compareCodePoint(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function splitFilter(value) {
  if (value === undefined || value === null || value === '') return null;
  const list = Array.isArray(value) ? value : String(value).split(',');
  return new Set(list.map((item) => String(item).trim()).filter(Boolean));
}

function allowedPocketEntries(manifest, filterValue) {
  const filter = splitFilter(filterValue);
  if (!filter) return manifest.pockets.slice().sort((a, b) => compareCodePoint(a.name, b.name));
  for (const name of filter) {
    if (!manifest.pockets.some((entry) => entry.name === name)) {
      throw retrievalError('UNKNOWN_POCKET', 'pocket not found in workspace: ' + name);
    }
  }
  return manifest.pockets.filter((entry) => filter.has(entry.name)).sort((a, b) => compareCodePoint(a.name, b.name));
}

function normalizeLocalNode(value) {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return raw;
  if (/^T\d+$/.test(raw)) return 'event:' + raw;
  if (/^ADR-\d+$/i.test(raw)) return 'event:adr:' + raw.toUpperCase();
  if (/^adr:ADR-\d+$/i.test(raw)) return 'event:adr:' + raw.slice(4).toUpperCase();
  if (/^(event|file|claim|evidence|test):/.test(raw)) return raw;
  if (/^evt_/.test(raw)) return 'event:' + raw;
  return raw;
}

function pocketHasNode(root, manifest, entry, localNode) {
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) return false;
  if (/^file:/.test(localNode)) {
    const rel = localNode.slice(5);
    if (!rel || rel.startsWith('/') || rel.split('/').indexOf('..') !== -1) return false;
    const target = path.resolve(resolved.projectRoot, rel);
    return fs.existsSync(target);
  }
  if (/^event:T\d+$/.test(localNode)) {
    const id = parseInt(localNode.slice(7), 10);
    try {
      return (parsePocketAll(resolved.pocketDir).log.blocks || []).some((block) => block.id === id);
    } catch (error) {
      return false;
    }
  }
  if (/^event:adr:ADR-\d+$/i.test(localNode)) {
    const match = /ADR-(\d+)$/i.exec(localNode);
    const id = match ? parseInt(match[1], 10) : -1;
    try {
      return (parsePocketAll(resolved.pocketDir).decisions.adrs || []).some((adr) => adr.id === id);
    } catch (error) {
      return false;
    }
  }
  try {
    const graph = loadGraph(resolved.pocketDir).graph;
    return (graph.nodes || []).some((node) => node.id === localNode || node.rawId === localNode || node.legacyId === localNode);
  } catch (error) {
    return false;
  }
}

function pocketHasFile(root, manifest, entry, relPath) {
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) return false;
  const rel = String(relPath || '').replace(/^file:/, '');
  if (!rel || rel.startsWith('/') || rel.split('/').indexOf('..') !== -1) return false;
  return fs.existsSync(path.resolve(resolved.projectRoot, rel));
}

function parseAsOf(value) {
  if (value === undefined || value === null || value === '') {
    throw retrievalError('INVALID_QUERY', 'active-at requires asOf (epoch day or YYYY-MM-DD)');
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const raw = String(value).trim();
  if (/^-?\d+$/.test(raw)) return Number(raw);
  try {
    return toEpochDay(raw);
  } catch (error) {
    throw retrievalError('INVALID_QUERY', 'active-at: invalid date "' + raw + '" (expected epoch day or YYYY-MM-DD)');
  }
}

function routePockets(root, manifest, name, args, options) {
  const entries = allowedPocketEntries(manifest, options && options.pockets);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  // 前缀识别按全部已注册口袋名匹配：命中未选中口袋要报 POCKET_NOT_SELECTED，而不是当成未知节点。
  const allNames = manifest.pockets.map((entry) => entry.name)
    .sort((a, b) => b.length - a.length || compareCodePoint(a, b));

  const splitPocketPrefix = (value) => {
    const raw = String(value === undefined || value === null ? '' : value).trim();
    for (const pocketName of allNames) {
      if (raw === pocketName) return { pocket: pocketName, rest: '' };
      if (raw.startsWith(pocketName + ':')) return { pocket: pocketName, rest: raw.slice(pocketName.length + 1) };
    }
    return null;
  };

  if (name === 'deps-of' || name === 'evidence-for') {
    const rawNode = args && (args.node !== undefined ? args.node : args[0]);
    if (rawNode === undefined || rawNode === null || rawNode === '') {
      throw retrievalError('INVALID_QUERY', name + ' requires a node argument');
    }
    const prefixed = splitPocketPrefix(rawNode);
    if (prefixed) {
      if (!prefixed.rest) throw retrievalError('INVALID_QUERY', name + ' requires a node id after the pocket prefix');
      if (!byName.has(prefixed.pocket)) {
        throw retrievalError('POCKET_NOT_SELECTED', 'pocket ' + prefixed.pocket + ' is not in the selected pockets');
      }
      return {
        entries: [byName.get(prefixed.pocket)],
        localArgs: { node: normalizeLocalNode(prefixed.rest) },
      };
    }
    const localNode = normalizeLocalNode(rawNode);
    const candidates = entries.filter((entry) => pocketHasNode(root, manifest, entry, localNode));
    if (candidates.length === 0) {
      throw retrievalError('MISSING_NODE', 'node not found in any pocket: ' + String(rawNode));
    }
    if (candidates.length > 1) {
      throw retrievalError('AMBIGUOUS_NODE', 'node ' + String(rawNode) + ' matches multiple pockets; qualify it as pocket:id',
        {
          candidates: candidates.map((entry) => ({
            pocket: entry.name,
            id: localNode,
            trustDomain: trustDomainOf(stablePocketId(manifest, entry)),
          })),
        });
    }
    return { entries: candidates, localArgs: { node: localNode } };
  }

  if (name === 'claims-by-file') {
    const rawPath = args && (args.path !== undefined ? args.path : args[0]);
    if (rawPath === undefined || rawPath === null || rawPath === '') {
      throw retrievalError('INVALID_QUERY', 'claims-by-file requires a file path');
    }
    const prefixed = splitPocketPrefix(rawPath);
    if (prefixed) {
      if (!prefixed.rest) throw retrievalError('INVALID_QUERY', 'claims-by-file requires a path after the pocket prefix');
      if (!byName.has(prefixed.pocket)) {
        throw retrievalError('POCKET_NOT_SELECTED', 'pocket ' + prefixed.pocket + ' is not in the selected pockets');
      }
      return {
        entries: [byName.get(prefixed.pocket)],
        localArgs: { path: prefixed.rest.replace(/^file:/, '') },
      };
    }
    const rel = String(rawPath).replace(/^file:/, '');
    const candidates = entries.filter((entry) => pocketHasFile(root, manifest, entry, rel));
    if (candidates.length === 0) {
      throw retrievalError('MISSING_NODE', 'file not found in any pocket: ' + rel);
    }
    if (candidates.length > 1) {
      throw retrievalError('AMBIGUOUS_NODE', 'file ' + rel + ' exists in multiple pockets; qualify it as pocket:path',
        {
          candidates: candidates.map((entry) => ({
            pocket: entry.name,
            path: rel,
            trustDomain: trustDomainOf(stablePocketId(manifest, entry)),
          })),
        });
    }
    return { entries: candidates, localArgs: { path: rel } };
  }

  if (name === 'conflicts') {
    if (args && (args.node !== undefined || args.from !== undefined)) {
      throw retrievalError('INVALID_QUERY', 'conflicts takes no node argument');
    }
    return { entries, localArgs: {} };
  }

  if (name === 'active-at') {
    const rawAsOf = args && (args.asOf !== undefined ? args.asOf : (options && options.asOf));
    return { entries, localArgs: { asOf: parseAsOf(rawAsOf) } };
  }

  throw retrievalError('UNSUPPORTED_QUERY', 'workspace retrieval does not support named query: ' + name);
}

function resolveOverrides(options) {
  const overrides = {};
  const budget = {};
  if (options && options.maxNodes !== undefined) budget.maxNodes = Number(options.maxNodes);
  if (options && options.maxEdges !== undefined) budget.maxEdges = Number(options.maxEdges);
  if (options && options.maxDepth !== undefined) budget.maxDepth = Number(options.maxDepth);
  if (options && options.limit !== undefined) budget.limit = Number(options.limit);
  for (const key of Object.keys(budget)) {
    if (!Number.isInteger(budget[key]) || budget[key] < 0) {
      throw retrievalError('INVALID_QUERY', 'budget.' + key + ' must be a non-negative integer');
    }
  }
  if (Object.keys(budget).length > 0) overrides.budget = budget;
  return overrides;
}

function effectiveBudget(overrides) {
  return Object.assign({}, DEFAULT_BUDGET, (overrides && overrides.budget) || {});
}

function pocketBinding(root, manifest, entry, graphCache) {
  const resolved = resolvePocket(root, entry);
  const id = stablePocketId(manifest, entry);
  if (!resolved.exists) return null;
  const snapshot = snapshotIdentity(resolved.pocketDir);
  const sourceSnapshotHash = snapshot.memoryDigest;
  const store = readStore(resolved.pocketDir);
  if (store.status === 'fresh' && store.manifest && typeof store.manifest.graphRoot === 'string') {
    return {
      name: entry.name,
      id,
      graphRoot: store.manifest.graphRoot,
      sourceSnapshotHash,
      retrieval: 'graph-retrieval/v1',
    };
  }
  if (!graphCache.has(entry.name)) graphCache.set(entry.name, loadGraph(resolved.pocketDir));
  const graph = graphCache.get(entry.name).graph;
  return {
    name: entry.name,
    id,
    graphRoot: graphRootOf(graph).root,
    sourceSnapshotHash,
    retrieval: 'graph-retrieval/v1',
  };
}

function workspaceRetrievalIdentity(root, options = {}) {
  const manifest = readManifest(root);
  const ledger = options.ledger || buildRelationLedger(root);
  const graphCache = options.graphCache || new Map();
  const pockets = manifest.pockets
    .slice()
    .sort((a, b) => compareCodePoint(a.name, b.name))
    .map((entry) => pocketBinding(root, manifest, entry, graphCache))
    .filter(Boolean);
  const body = {
    schema: WORKSPACE_RETRIEVAL_SCHEMA,
    pockets,
    annotationDigest: ledger.annotationDigest,
    ledgerVersion: ledger.ledgerVersion,
  };
  return Object.assign({ id: sha256Text(canonicalJson(body)) }, body);
}

function runPocketQuery(root, manifest, entry, name, localArgs, overrides, graphCache) {
  const resolved = resolvePocket(root, entry);
  const pocketId = stablePocketId(manifest, entry);
  const trustDomain = trustDomainOf(pocketId);
  if (!resolved.exists) {
    return {
      pocket: entry.name,
      trustDomain,
      ok: false,
      error: 'pocket is missing on disk',
      nodes: [],
      edges: [],
      omissions: [{ reason: 'pocket-unavailable', count: null, expandable: false }],
      complete: false,
      truncated: false,
      reason: 'pocket-unavailable',
    };
  }
  try {
    if (!graphCache.has(entry.name)) graphCache.set(entry.name, loadGraph(resolved.pocketDir));
    const graph = graphCache.get(entry.name).graph;
    let retrieval = null;
    try {
      const read = readStore(resolved.pocketDir);
      if (read.status === 'fresh' && read.manifest) {
        retrieval = loadRetrieval(resolved.pocketDir, {
          baseGraphRoot: read.manifest.graphRoot,
          baseStoreManifestHash: storeManifestHashOf(read.manifest),
          sourceSnapshotHash: snapshotIdentity(resolved.pocketDir).memoryDigest,
          nodeCount: graph.nodes.length,
          edgeCount: graph.edges.length,
        });
      }
    } catch (retrievalError) {
      retrieval = {
        locator: null,
        locatorBuffer: null,
        filterOrdinals: null,
        fallback: true,
        fallbackReason: retrievalError.code || 'STALE_RETRIEVAL_INDEX',
        fallbackMessage: retrievalError.message,
      };
    }
    const result = runNamedQuery(graph, name, localArgs, overrides, retrieval);
    return Object.assign({ pocket: entry.name, trustDomain }, result);
  } catch (error) {
    if (error && error.code === 'MISSING_NODE') throw error;
    if (error && error.code === 'AMBIGUOUS_NODE') throw error;
    if (error && error.code === 'INVALID_QUERY') throw error;
    throw error;
  }
}

function workspaceQuery(root, name, args = {}, options = {}) {
  if (!WORKSPACE_NAMED_QUERIES.has(name)) {
    if (SINGLE_POCKET_ONLY.indexOf(name) !== -1) {
      throw retrievalError('UNSUPPORTED_QUERY', name + ' stays single-pocket until cross-pocket semantics are defined; use "pocket <name> graph ' + name + '"');
    }
    throw retrievalError('INVALID_QUERY', 'unknown named query: ' + String(name));
  }
  const manifest = readManifest(root);
  const overrides = resolveOverrides(options);
  const ledger = buildRelationLedger(root);
  const graphCache = new Map();
  const identity = workspaceRetrievalIdentity(root, { ledger, graphCache });
  const routed = routePockets(root, manifest, name, args, options);
  const identityPockets = new Map(identity.pockets.map((p) => [p.name, p]));

  const perPocket = [];
  const gaps = [];
  const omissions = [];
  const mergedNodes = [];
  const mergedEdges = [];
  const pocketsUsed = new Set();
  const resultKeys = new Set();

  const targetNames = routed.entries.map((entry) => entry.name);
  for (const entry of routed.entries) {
    const row = runPocketQuery(root, manifest, entry, name, routed.localArgs, overrides, graphCache);
    perPocket.push(row);
    pocketsUsed.add(entry.name);
    const binding = identityPockets.get(entry.name);
    if (row.ok === false) {
      gaps.push({ pocket: entry.name, reason: row.reason || 'pocket-unavailable', error: row.error || null });
      for (const item of row.omissions || []) omissions.push(Object.assign({ pocket: entry.name }, item));
      continue;
    }
    for (const item of row.omissions || []) omissions.push(Object.assign({ pocket: entry.name }, item));
    for (const node of row.nodes || []) {
      const key = entry.name + ':' + node.id;
      resultKeys.add(key);
      mergedNodes.push(Object.assign({}, node, {
        pocket: entry.name,
        trustDomain: row.trustDomain,
        workspaceNodeKey: key,
      }));
    }
    for (const edge of row.edges || []) {
      mergedEdges.push(Object.assign({}, edge, {
        pocket: entry.name,
        trustDomain: row.trustDomain,
        fromWorkspaceKey: entry.name + ':' + edge.from,
        toWorkspaceKey: entry.name + ':' + edge.to,
      }));
    }
  }

  // 种子键：无结果时也要能判断关系是否触及本次路由目标。
  const seedKeys = new Set(resultKeys);
  if (name === 'deps-of' || name === 'evidence-for') {
    for (const entry of routed.entries) seedKeys.add(entry.name + ':' + routed.localArgs.node);
  } else if (name === 'claims-by-file') {
    for (const entry of routed.entries) seedKeys.add(entry.name + ':file:' + routed.localArgs.path);
  }

  const expanded = [];
  const skippedWeak = [];
  const skippedInactive = [];
  const expandedSeen = new Set();
  const pocketNameById = new Map(identity.pockets.map((p) => [p.id, p.name]));
  const edgeTypes = new Set(QUERY_EDGE_TYPES[name] || []);
  const direction = QUERY_DIRECTION[name] || 'both';

  for (const ledgerEntry of ledger.entries) {
    const fromPocket = pocketNameById.get(ledgerEntry.stableEndpoints.from.pocket);
    const toPocket = pocketNameById.get(ledgerEntry.stableEndpoints.to.pocket);
    if (!fromPocket || !toPocket) continue;
    const fromKey = fromPocket + ':' + ledgerEntry.stableEndpoints.from.nodeId;
    const toKey = toPocket + ':' + ledgerEntry.stableEndpoints.to.nodeId;
    const touchesFrom = seedKeys.has(fromKey) && (direction === 'out' || direction === 'both');
    const touchesTo = seedKeys.has(toKey) && (direction === 'in' || direction === 'both');
    if (!touchesFrom && !touchesTo) continue;
    const typeAllowed = edgeTypes.has(ledgerEntry.relation.type);
    if (ledgerEntry.status === 'proposed' || ledgerEntry.evidenceStrength === 'weak') {
      skippedWeak.push({
        relationId: ledgerEntry.id,
        reason: ledgerEntry.evidenceStrength === 'weak' ? 'weak-basis' : 'proposed',
        type: ledgerEntry.relation.type,
        basis: ledgerEntry.relation.basis,
        from: fromKey,
        to: toKey,
      });
      continue;
    }
    if (ledgerEntry.status !== 'confirmed') {
      skippedInactive.push({
        relationId: ledgerEntry.id,
        status: ledgerEntry.status,
        reason: ledgerEntry.staleReason || ledgerEntry.status,
        type: ledgerEntry.relation.type,
        basis: ledgerEntry.relation.basis,
        from: fromKey,
        to: toKey,
      });
      continue;
    }
    if (!typeAllowed) continue;
    if (ledgerEntry.relation.basis !== 'explicit') continue;

    const targetPocket = touchesFrom ? toPocket : fromPocket;
    const targetKey = touchesFrom ? toKey : fromKey;
    const targetNodeId = touchesFrom ? ledgerEntry.stableEndpoints.to.nodeId : ledgerEntry.stableEndpoints.from.nodeId;
    const relationId = ledgerEntry.id;
    const seenKey = [relationId, fromKey, toKey].join('\u0000');
    if (expandedSeen.has(seenKey)) continue;
    expandedSeen.add(seenKey);

    let targetEntry = manifest.pockets.find((entry) => entry.name === targetPocket) || null;
    if (!targetEntry) continue;
    let node = null;
    try {
      if (!graphCache.has(targetPocket)) {
        const resolved = resolvePocket(root, targetEntry);
        if (resolved.exists) graphCache.set(targetPocket, loadGraph(resolved.pocketDir));
      }
      const targetGraph = graphCache.get(targetPocket) && graphCache.get(targetPocket).graph;
      node = targetGraph
        ? (targetGraph.nodes || []).find((item) => item.id === targetNodeId || item.rawId === targetNodeId || item.legacyId === targetNodeId)
        : null;
    } catch (error) {
      node = null;
    }
    if (!node) {
      gaps.push({ pocket: targetPocket, reason: 'relation-endpoint-missing', relationId });
      continue;
    }
    const targetTrust = trustDomainOf(stablePocketId(manifest, targetEntry));
    const already = mergedNodes.some((item) => item.workspaceNodeKey === targetKey);
    const localRow = {
      id: node.id,
      type: node.type,
      label: node.label || '',
      status: node.status === undefined ? null : node.status,
      evidenceStrength: node.evidenceStrength === undefined ? null : node.evidenceStrength,
      source: node.source === undefined ? null : node.source,
      _depth: 1,
      _via: null,
    };
    if (!already) {
      mergedNodes.push(Object.assign({}, localRow, {
        pocket: targetPocket,
        trustDomain: targetTrust,
        workspaceNodeKey: targetKey,
      }));
      resultKeys.add(targetKey);
      seedKeys.add(targetKey);
    }
    mergedEdges.push({
      from: touchesFrom ? fromKey : targetKey,
      to: touchesFrom ? targetKey : toKey,
      type: ledgerEntry.relation.type,
      source: 'relation-source/v1',
      evidenceStrength: ledgerEntry.evidenceStrength,
      basis: ledgerEntry.relation.basis,
      relationId,
      pinPolicy: ledgerEntry.pinPolicy,
      pocket: fromPocket,
      trustDomain: trustDomainOf(stablePocketId(manifest, manifest.pockets.find((e) => e.name === fromPocket))),
      fromWorkspaceKey: fromKey,
      toWorkspaceKey: toKey,
    });
    expanded.push({
      relationId,
      type: ledgerEntry.relation.type,
      basis: ledgerEntry.relation.basis,
      pinPolicy: ledgerEntry.pinPolicy,
      from: fromKey,
      to: toKey,
    });
    if (!pocketsUsed.has(targetPocket)) {
      pocketsUsed.add(targetPocket);
      perPocket.push({
        pocket: targetPocket,
        trustDomain: targetTrust,
        ok: true,
        fanout: true,
        nodes: [localRow],
        edges: [],
        omissions: [],
        complete: true,
        truncated: false,
        reason: null,
      });
    }
  }

  mergedNodes.sort((a, b) => compareCodePoint(a.workspaceNodeKey, b.workspaceNodeKey));
  mergedEdges.sort((a, b) => compareCodePoint(a.fromWorkspaceKey, b.fromWorkspaceKey)
    || compareCodePoint(a.toWorkspaceKey, b.toWorkspaceKey)
    || compareCodePoint(a.type, b.type)
    || compareCodePoint(a.relationId || '', b.relationId || ''));

  const budget = effectiveBudget(overrides);
  let mergedTruncated = false;
  let mergedReason = null;
  if (budget.limit > 0 && mergedNodes.length > budget.limit) {
    const dropped = mergedNodes.length - budget.limit;
    mergedNodes.length = budget.limit;
    mergedTruncated = true;
    mergedReason = 'limit';
    omissions.push({ reason: 'limit', count: dropped, expandable: true, scope: 'workspace' });
  }

  const perPocketTruncated = perPocket.some((row) => row.truncated === true);
  const truncated = perPocketTruncated || mergedTruncated;
  const complete = perPocket.every((row) => row.complete !== false) && !truncated && gaps.length === 0;
  const reason = mergedReason || (perPocket.find((row) => row.reason) || {}).reason || null;

  return {
    schema: WORKSPACE_RETRIEVAL_SCHEMA,
    ok: true,
    action: name,
    query: name,
    workspace: stableWorkspaceId(manifest),
    retrieval: identity,
    pockets: Array.from(pocketsUsed).sort(compareCodePoint),
    nodes: mergedNodes,
    edges: mergedEdges,
    perPocket: perPocket.slice().sort((a, b) => compareCodePoint(a.pocket, b.pocket)),
    crossPocket: { expanded, skippedWeak, skippedInactive },
    complete,
    truncated,
    reason,
    omissions,
    gaps,
    budget,
  };
}

module.exports = {
  WORKSPACE_RETRIEVAL_SCHEMA,
  DEFAULT_BUDGET,
  QUERY_EDGE_TYPES,
  retrievalError,
  routePockets,
  workspaceRetrievalIdentity,
  workspaceQuery,
  parseAsOf,
  normalizeLocalNode,
};
