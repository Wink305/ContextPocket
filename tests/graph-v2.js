'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildNodeGraph } = require(path.join(ROOT, 'lib', 'node-graph'));
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));

test('graph v2: explicit test/workflow/symbol/commit bindings are declared weak evidence', () => {
  const { pocketDir } = makePocket('graph-v2-bindings');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · bindings · [测试]',
    '--- CP-EVENT: evt_' + 'b'.repeat(32) + ' | at: 2026-12-03T10:00:00+08:00 ---',
    '',
    '### Attachments',
    '- test:tests/cache.test.js',
    '- workflow:.github/workflows/ci.yml',
    '- symbol:src/cache.js#refreshCache',
    '- commit:deadbee',
    '',
  ].join('\n'));
  const graph = buildNodeGraph(pocketDir, { snapshot: createSnapshot(pocketDir) });
  assert.ok(graph.nodes.find((node) => node.type === 'Test'));
  assert.ok(graph.nodes.find((node) => node.type === 'Workflow'));
  assert.ok(graph.nodes.find((node) => node.type === 'Symbol'));
  assert.ok(graph.nodes.find((node) => node.type === 'Commit'));
  const testNode = graph.nodes.find((node) => node.type === 'Test');
  assert.strictEqual(testNode.status, 'declared');
  assert.strictEqual(testNode.evidenceStrength, 'weak');
  assert.strictEqual(graph.edges.filter((edge) => edge.type === 'verifies').length, 0);
});

test('graph query: impact terminates with bounded limits and lint reports cycles', () => {
  const { pocketDir } = makePocket('graph-query-bounded');
  const graph = {
    nodes: [
      { id: 'a', type: 'File', label: 'a' },
      { id: 'b', type: 'File', label: 'b' },
      { id: 'c', type: 'File', label: 'c' },
    ],
    edges: [
      { from: 'a', to: 'b', type: 'affects', source: 'log.md', evidenceStrength: 'strong' },
      { from: 'b', to: 'c', type: 'affects', source: 'log.md', evidenceStrength: 'strong' },
      { from: 'c', to: 'b', type: 'affects', source: 'log.md', evidenceStrength: 'strong' },
    ],
  };
  const impact = graphQuery.impact(pocketDir, 'a', { graph, depth: 2, maxNodes: 2, maxVisited: 2 });
  assert.strictEqual(impact.truncated, true);
  assert.strictEqual(impact.hasMore, true);
  const lint = graphQuery.lint(pocketDir, { graph });
  assert.ok(lint.issues.some((issue) => issue.code === 'cycle'));
});
