'use strict';

const fs = require('fs');
const path = require('path');
const { createSnapshot } = require('./memory-snapshot');
const { buildNodeGraph } = require('./node-graph');
const temporal = require('./temporal');

function getGraph(pocketDir, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir);
  return options.graph || snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });
}

function show(pocketDir, nodeId, options = {}) {
  const graph = getGraph(pocketDir, options);
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node) return { ok: false, error: 'Node not found: ' + nodeId };
  const outgoing = graph.edges.filter((edge) => edge.from === nodeId);
  const incoming = graph.edges.filter((edge) => edge.to === nodeId);
  return { ok: true, node, outgoing, incoming };
}

function findPath(pocketDir, from, to, options = {}) {
  const graph = getGraph(pocketDir, options);
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length) {
    const route = queue.shift();
    const current = route[route.length - 1];
    if (current === to) {
      const edges = [];
      for (let i = 0; i < route.length - 1; i++) {
        const edge = graph.edges.find((item) => item.from === route[i] && item.to === route[i + 1]);
        if (edge) edges.push({ type: edge.type, source: edge.source, evidenceStrength: edge.evidenceStrength, provenance: edge.provenance });
      }
      return { ok: true, path: route, edges };
    }
    for (const edge of graph.edges) {
      if (edge.from !== current || seen.has(edge.to)) continue;
      seen.add(edge.to);
      queue.push(route.concat(edge.to));
    }
  }
  return { ok: false, error: 'No directed path from ' + from + ' to ' + to };
}

function impact(pocketDir, target, options = {}) {
  const graph = getGraph(pocketDir, options);
  const maxDepth = Number.isFinite(Number(options.depth)) ? Math.max(0, Number(options.depth)) : 3;
  const maxNodes = Number.isFinite(Number(options.maxNodes)) ? Math.max(1, Number(options.maxNodes)) : 100;
  const maxVisited = Number.isFinite(Number(options.maxVisited)) ? Math.max(1, Number(options.maxVisited)) : 1000;
  const queue = [{ id: target, depth: 0 }];
  const seen = new Set([target]);
  const nodes = [];
  const edges = [];
  let truncated = false;
  while (queue.length) {
    const item = queue.shift();
    if (nodes.length >= maxNodes && item.depth > 0) { truncated = true; break; }
    if (seen.size > maxVisited) { truncated = true; break; }
    const node = graph.nodes.find((entry) => entry.id === item.id);
    if (node) nodes.push({ id: node.id, type: node.type, label: node.label, depth: item.depth });
    if (item.depth >= maxDepth) continue;
    for (const edge of graph.edges) {
      if (edge.from !== item.id || seen.has(edge.to)) continue;
      if (seen.size >= maxVisited) { truncated = true; break; }
      seen.add(edge.to);
      edges.push(edge);
      queue.push({ id: edge.to, depth: item.depth + 1 });
      if (nodes.length + queue.length > maxNodes) truncated = true;
    }
  }
  return { ok: true, target, nodes, edges, hasMore: truncated, truncated, limits: { maxDepth, maxNodes, maxVisited } };
}

function timeline(pocketDir, options = {}) {
  return temporal.timeline(pocketDir, options);
}

function diffContract(contractA, contractB) {
  const read = (value) => {
    if (!value) return null;
    if (typeof value === 'object') return value;
    return JSON.parse(fs.readFileSync(path.resolve(String(value)), 'utf8'));
  };
  const a = read(contractA);
  const b = read(contractB);
  if (!a || !b) return { ok: false, error: 'Two contract objects or paths are required' };
  const aNodes = (a.nodes || []).slice().sort();
  const bNodes = (b.nodes || []).slice().sort();
  const aEdges = (a.edges || []).slice().sort();
  const bEdges = (b.edges || []).slice().sort();
  const aConstraints = (a.hardConstraints || []).slice();
  const bConstraints = (b.hardConstraints || []).slice();
  return {
    ok: true,
    nodes: { added: bNodes.filter((v) => aNodes.indexOf(v) === -1), removed: aNodes.filter((v) => bNodes.indexOf(v) === -1) },
    edges: { added: bEdges.filter((v) => aEdges.indexOf(v) === -1), removed: aEdges.filter((v) => bEdges.indexOf(v) === -1) },
    constraints: { before: aConstraints, after: bConstraints },
    verdict: { before: a.verdict || null, after: b.verdict || null, changed: (a.verdict || null) !== (b.verdict || null) },
  };
}

function lint(pocketDir, options = {}) {
  const graph = getGraph(pocketDir, options);
  const issues = [];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    if (!node.source) issues.push({ code: 'orphan-source', nodeId: node.id, severity: 'warning' });
  }
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) issues.push({ code: 'dangling-edge', edge, severity: 'error' });
  }
  const state = new Map();
  const stack = [];
  function dfs(id) {
    state.set(id, 1);
    stack.push(id);
    for (const edge of graph.edges) {
      if (edge.from !== id) continue;
      if (state.get(edge.to) === 1) {
        const start = stack.indexOf(edge.to);
        const cycle = stack.slice(start).concat(edge.to);
        issues.push({ code: 'cycle', cycle, severity: 'warning' });
      } else if (!state.has(edge.to)) dfs(edge.to);
    }
    stack.pop();
    state.set(id, 2);
  }
  for (const node of graph.nodes) if (!state.has(node.id)) dfs(node.id);
  const dedupe = [];
  const seen = new Set();
  for (const issue of issues) {
    const key = issue.code === 'cycle' ? JSON.stringify(issue.cycle) : JSON.stringify(issue);
    if (!seen.has(key)) { seen.add(key); dedupe.push(issue); }
  }
  return { ok: true, issues: dedupe, counts: { errors: dedupe.filter((i) => i.severity === 'error').length, warnings: dedupe.filter((i) => i.severity === 'warning').length } };
}

module.exports = { show, path: findPath, impact, timeline, diffContract, lint };
