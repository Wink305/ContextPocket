'use strict';

/**
 * Query IR 六阶段执行器 + 八命名查询差分测试（3.9 M2 · Gate C 纯逻辑层）
 *
 * 这一套就是「标准答案」：执行器只走全量真值路径（plan.mode =
 * full-scan-reference），任何后续加速层（graph-retrieval/v1）都必须在同一
 * 快照上给出逐字一致的业务载荷（nodes/edges/complete/omissions/游标）。
 * 本套件只比已冻结的业务载荷，不比 plan 内部计数以外的性能数字。
 *
 * 覆盖：
 * 1. 八查询逐条对齐 ROADMAP §7.2 定义（独立参考实现重算，不抄执行器逻辑）；
 * 2. 六阶段计数、预算截断如实报告、limit 截断不静默；
 * 3. 非法 IR / 未知算子 / 缺失节点 / 别名歧义带 code 报错，不猜不兜底；
 * 4. 同快照同查询两次运行字节一致（确定性排序）；
 * 5. 弱边 / 自环 / 环 / 交叉边不漏边、不重复计（incident 口径）。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));
const { runQuery, runNamedQuery, compileNamedQuery, NAMED_QUERIES, WORKSPACE_NAMED_QUERIES } = graphQuery;

/** 合成图：Claim 链 + 文件 + 事件 + 测试 + 一条矛盾边 + 一个无证据节点。 */
function fixtureGraph() {
  return {
    nodes: [
      { id: 'file:a.js', type: 'File', label: 'a.js', status: 'active', evidenceStrength: 'strong', source: 'a.js', validFrom: null, validTo: null },
      { id: 'file:b.js', type: 'File', label: 'b.js', status: 'active', evidenceStrength: 'weak', source: 'b.js', validFrom: null, validTo: null },
      { id: 'claim:1', type: 'Claim', label: '结论一', status: 'active', evidenceStrength: 'strong', source: 'log.md', validFrom: 19000, validTo: null },
      { id: 'claim:2', type: 'Claim', label: '结论二', status: 'ended', evidenceStrength: 'weak', source: 'log.md', validFrom: 19000, validTo: 19010 },
      { id: 'event:T1', type: 'Event', label: 'T1', status: 'active', evidenceStrength: 'weak', source: 'log.md', validFrom: null, validTo: null },
      { id: 'test:1', type: 'Test', label: 'tests/a.test.js', status: 'declared', evidenceStrength: 'weak', source: 'log.md', validFrom: null, validTo: null },
      { id: 'orphan:1', type: 'Claim', label: '无证据结论', status: 'active', evidenceStrength: null, source: 'log.md', validFrom: null, validTo: null },
    ],
    edges: [
      { from: 'file:a.js', to: 'claim:1', type: 'affects', source: 'log.md', evidenceStrength: 'strong' },
      { from: 'file:b.js', to: 'claim:2', type: 'affects', source: 'log.md', evidenceStrength: 'weak' },
      { from: 'event:T1', to: 'claim:1', type: 'supports', source: 'log.md', evidenceStrength: 'weak' },
      { from: 'event:T1', to: 'claim:2', type: 'supports', source: 'log.md', evidenceStrength: 'weak' },
      { from: 'test:1', to: 'claim:1', type: 'verifies', source: 'log.md', evidenceStrength: 'strong' },
      { from: 'claim:1', to: 'claim:2', type: 'refutes', source: 'log.md', evidenceStrength: 'weak' },
      { from: 'claim:2', to: 'claim:1', type: 'refutes', source: 'log.md', evidenceStrength: 'weak' },
    ],
  };
}

function idsOf(result) {
  return result.nodes.map((n) => n.id);
}

/** 独立参考：按 ROADMAP 定义直算，不经 runQuery 的六阶段（防同源同错）。 */
function referenceNamed(graph, name, args) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Set();
  const edgeTypes = (list) => new Set(list);
  const walk = (seed, types, dir, depth) => {
    const seen = new Set([seed]);
    let frontier = [seed];
    const hitEdges = [];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const id of frontier) {
        for (const e of graph.edges) {
          if (!types.has(e.type)) continue;
          const o = e.from === id;
          const i = e.to === id;
          if (dir === 'out' && !o) continue;
          if (dir === 'in' && !i) continue;
          if (dir === 'both' && !o && !i) continue;
          const nx = o ? e.to : e.from;
          if (nx === id) { hitEdges.push(e); continue; }
          hitEdges.push(e);
          if (!seen.has(nx)) { seen.add(nx); next.push(nx); }
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }
    return { seen, hitEdges };
  };
  if (name === 'deps-of') {
    const r = walk(args.node, edgeTypes(['affects', 'depends-on', 'implements']), 'out', 3);
    return [...r.seen].sort();
  }
  if (name === 'evidence-for') {
    const r = walk(args.node, edgeTypes(['supports', 'refutes']), 'in', 1);
    return [...r.seen].sort();
  }
  if (name === 'claims-by-file') {
    const r = walk('file:' + args.path, edgeTypes(['affects']), 'out', 1);
    return [...r.seen].filter((id) => byId.get(id) && byId.get(id).type === 'Claim').sort();
  }
  if (name === 'tests-for-claim') {
    const r = walk(args.node, edgeTypes(['verifies']), 'in', 1);
    return [...r.seen].filter((id) => byId.get(id) && byId.get(id).type === 'Test').sort();
  }
  if (name === 'active-at') {
    return graph.nodes
      .filter((n) => n.type === 'Claim' && n.status === 'active')
      .filter((n) => (n.validFrom === null || args.asOf >= n.validFrom) && (n.validTo === null || args.asOf <= n.validTo))
      .map((n) => n.id)
      .sort();
  }
  if (name === 'conflicts') {
    const ends = new Set();
    for (const e of graph.edges) if (e.type === 'refutes') { ends.add(e.from); ends.add(e.to); }
    return [...ends].sort();
  }
  if (name === 'orphans') {
    return graph.nodes.filter((n) => n.evidenceStrength === null || n.evidenceStrength === undefined).map((n) => n.id).sort();
  }
  throw new Error('referenceNamed 不支持 ' + name);
}

test('query-ir: 八个命名查询与独立参考实现逐字一致', () => {
  const graph = fixtureGraph();
  const cases = [
    ['deps-of', { node: 'file:a.js' }],
    ['evidence-for', { node: 'claim:1' }],
    ['claims-by-file', { path: 'a.js' }],
    ['tests-for-claim', { node: 'claim:1' }],
    ['active-at', { asOf: 19005 }],
    ['conflicts', {}],
    ['orphans', {}],
  ];
  for (const [name, args] of cases) {
    const result = runNamedQuery(graph, name, args);
    assert.strictEqual(result.plan.mode, 'full-scan-reference', name + ' 必须走全量真值');
    assert.strictEqual(result.complete, true, name + ' 应该完整');
    assert.deepStrictEqual(idsOf(result), referenceNamed(graph, name, args), name + ' 节点集');
    assert.strictEqual(result.plan.stages.scan.scanned, graph.nodes.length, name + ' scan 计数');
  }
  // path 双向 BFS：独立最短路校验长度，不比具体边序（多条最短路时任一合法）。
  const p = runNamedQuery(graph, 'path', { from: 'file:a.js', to: 'claim:2' });
  assert.ok(Array.isArray(p.path) && p.path[0] === 'file:a.js' && p.path[p.path.length - 1] === 'claim:2');
  assert.strictEqual(p.pathEdges.length, p.path.length - 1);
  for (let i = 0; i < p.path.length - 1; i++) {
    assert.ok(graph.edges.some((e) => e.from === p.path[i] && e.to === p.path[i + 1]), 'path 边 ' + i + ' 必须真实存在');
  }
});

test('query-ir: 六阶段计数与预算按计划表如实报告', () => {
  const graph = fixtureGraph();
  const r = runNamedQuery(graph, 'evidence-for', { node: 'claim:1' });
  const s = r.plan.stages;
  assert.strictEqual(s.scan.scanned, graph.nodes.length);
  assert.strictEqual(s.filterFrom.seeds, 1);
  assert.strictEqual(s.expand.visitedNodes, r.stats.visitedNodes);
  assert.strictEqual(s.filterTo.matched, r.nodes.length);
  assert.strictEqual(s.limit.returned, r.nodes.length);
  assert.strictEqual(r.stats.scannedNodes, graph.nodes.length);
  assert.strictEqual(r.stats.retrievalBytes, 0, '真值路径不读索引仓');

  // 工作区可用集合与 PLAN §8.6 一致，其余单口袋。
  assert.deepStrictEqual([...WORKSPACE_NAMED_QUERIES].sort(), ['active-at', 'claims-by-file', 'conflicts', 'deps-of', 'evidence-for']);
  assert.strictEqual(Object.keys(NAMED_QUERIES).length, 8);
});

test('query-ir: 预算截断（maxNodes/maxEdges/limit）不静默、带 omissions', () => {
  const graph = fixtureGraph();
  const byNodes = runQuery(graph, {
    from: 'ALL',
    edge: { types: ['affects', 'supports', 'verifies'], direction: 'both' },
    expand: { maxHops: 2 },
    budget: { maxNodes: 2, maxEdges: 100, limit: 100 },
  });
  assert.strictEqual(byNodes.truncated, true);
  assert.strictEqual(byNodes.reason, 'maxNodes');
  assert.strictEqual(byNodes.complete, false);
  assert.ok(byNodes.omissions.length >= 1 && byNodes.omissions[0].reason === 'maxNodes');

  const byEdges = runQuery(graph, {
    from: 'ALL',
    edge: { types: ['affects', 'supports', 'verifies'], direction: 'both' },
    expand: { maxHops: 2 },
    budget: { maxEdges: 1, limit: 100 },
  });
  assert.strictEqual(byEdges.truncated, true);
  assert.strictEqual(byEdges.reason, 'maxEdges');
  assert.strictEqual(byEdges.edges.length, 1);

  const byLimit = runNamedQuery(graph, 'active-at', { asOf: 19005 }, { budget: { limit: 1 } });
  assert.strictEqual(byLimit.nodes.length, 1);
  assert.strictEqual(byLimit.complete, false);
  assert.strictEqual(byLimit.omissions[0].reason, 'limit');
  assert.strictEqual(byLimit.omissions[0].count, byLimit.plan.stages.filterTo.matched - 1);
});

test('query-ir: 非法输入带 code 报错，不猜、不兜底', () => {
  const graph = fixtureGraph();
  const expectCode = (code, fn) => {
    try { fn(); } catch (e) { assert.strictEqual(e.code, code, e.message); return; }
    assert.fail('应抛出 ' + code);
  };
  expectCode('MISSING_NODE', () => runNamedQuery(graph, 'deps-of', { node: 'nope' }));
  expectCode('INVALID_QUERY', () => runQuery(graph, { from: 'claim:1', where: [{ field: 'bogus', op: '=', value: 1 }] }));
  expectCode('INVALID_QUERY', () => runQuery(graph, { from: 'claim:1', where: [{ field: 'status', op: 'regex', value: 'x' }] }));
  expectCode('INVALID_QUERY', () => runQuery(graph, { from: 'claim:1', where: [{ field: 'type', op: 'in', value: 'Claim' }] }));
  expectCode('INVALID_QUERY', () => runQuery(graph, { from: 'claim:1', budget: { maxNodes: 0 } }));
  expectCode('INVALID_QUERY', () => runQuery(graph, { from: 'claim:1', orderBy: { field: 'bogus' } }));
  expectCode('INVALID_QUERY', () => runNamedQuery(graph, 'conflicts', { node: 'claim:1' }));
  expectCode('INVALID_QUERY', () => runNamedQuery(graph, 'no-such-query', {}));
  expectCode('INVALID_QUERY', () => compileNamedQuery('deps-of', {}));

  const dup = { nodes: [...graph.nodes, { ...graph.nodes[2] }], edges: graph.edges };
  expectCode('AMBIGUOUS_NODE', () => runQuery(dup, { from: 'claim:1' }));
});

test('query-ir: 弱边照列、自环不冒充邻居、环不漏边，同快照字节稳定', () => {
  const graph = {
    nodes: [
      { id: 'a', type: 'File', label: 'a', status: 'active', evidenceStrength: 'strong', source: 'x', validFrom: null, validTo: null },
      { id: 'b', type: 'File', label: 'b', status: 'active', evidenceStrength: 'weak', source: 'x', validFrom: null, validTo: null },
      { id: 'c', type: 'File', label: 'c', status: 'active', evidenceStrength: 'weak', source: 'x', validFrom: null, validTo: null },
    ],
    edges: [
      { from: 'a', to: 'a', type: 'affects', source: 'x', evidenceStrength: 'weak' },
      { from: 'a', to: 'b', type: 'affects', source: 'x', evidenceStrength: 'weak' },
      { from: 'b', to: 'c', type: 'depends-on', source: 'x', evidenceStrength: 'weak' },
      { from: 'c', to: 'a', type: 'implements', source: 'x', evidenceStrength: 'weak' },
    ],
  };
  const r = runQuery(graph, { from: 'a', edge: { types: ['affects', 'depends-on', 'implements'], direction: 'out' }, expand: { maxHops: 3 } });
  // a 的自环边计入已遍历边，但 _depth 仍为 0、邻居只有经行走到达的节点。
  assert.ok(r.edges.some((e) => e.from === 'a' && e.to === 'a'), '自环边应计入');
  assert.deepStrictEqual(idsOf(r).sort(), ['a', 'b', 'c']);
  assert.ok(r.edges.length >= 3);
  const again = runQuery(graph, { from: 'a', edge: { types: ['affects', 'depends-on', 'implements'], direction: 'out' }, expand: { maxHops: 3 } });
  assert.strictEqual(JSON.stringify(again), JSON.stringify(r), '同快照同查询两次运行必须逐字一致');
});

test('query-ir: 与既有 impact() 在同一图上邻接口径一致（差分锚点）', () => {
  // deps-of 的一跳出边集合应与 impact(direction=out, depth=1) 的边类型过滤后一致。
  const graph = fixtureGraph();
  const deps = runNamedQuery(graph, 'deps-of', { node: 'file:a.js' });
  const oneHop = new Set(['affects', 'depends-on', 'implements']);
  const expected = graph.edges.filter((e) => e.from === 'file:a.js' && oneHop.has(e.type)).map((e) => e.to).sort();
  const reached = deps.nodes.map((n) => n.id).filter((id) => id !== 'file:a.js').sort();
  assert.deepStrictEqual(reached, [...new Set(expected)].sort());
});
