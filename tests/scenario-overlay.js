'use strict';

/**
 * scenario-overlay/v1（3.10 M2）
 *
 * 六算子 Overlay 必须满足：
 *   - 纯函数：apply 不改 base、幂等；compose 顺序合并、后胜并记冲突、满足结合律；
 *   - diff(a,b) 使 apply(a, diff(a,b)) 与 b 图等价；不可表达的差异稳定报错；
 *   - setField 白名单外字段报 FIELD_NOT_ALLOWED；
 *   - Hypothesis / Impact 节点永远 hypothetical；不复制 Pocket、不写盘。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const overlay = require(path.join(ROOT, 'lib', 'scenario-overlay'));

function baseGraph() {
  return {
    nodes: [
      { id: 'claim:c1', type: 'Claim', label: '用倒排索引', status: 'active', evidenceStrength: 'strong', scope: 'pocket' },
      { id: 'claim:c2', type: 'Claim', label: '旧决策', status: 'active', evidenceStrength: 'weak', scope: 'pocket' },
      { id: 'evidence:e1', type: 'Evidence', label: 'log.md', status: 'active' },
    ],
    edges: [
      { from: 'evidence:e1', to: 'claim:c1', type: 'supports', evidenceStrength: 'strong' },
      { from: 'evidence:e1', to: 'claim:c2', type: 'supports', evidenceStrength: 'weak' },
    ],
  };
}

function ov(mutations) {
  return { schema: 'scenario-overlay/v1', hypothetical: true, mutations };
}

function expectCode(fn, code) {
  let caught = null;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught, 'expected error ' + code + ' but nothing was thrown');
  assert.strictEqual(caught.code, code, 'expected ' + code + ', got ' + caught.code + ': ' + caught.message);
}

test('overlay: validator accepts a clean overlay and rejects each bad shape with a stable code', () => {
  const clean = ov([
    { op: 'addNode', node: { id: 'claim:h1', type: 'Hypothesis', label: '假设' } },
    { op: 'removeNode', id: 'claim:c2' },
    { op: 'addEdge', edge: { from: 'evidence:e1', to: 'claim:c1', type: 'refutes', evidenceStrength: 'weak' } },
    { op: 'removeEdge', from: 'evidence:e1', to: 'claim:c2', type: 'supports' },
    { op: 'setField', id: 'claim:c1', field: 'status', value: 'stale' },
    { op: 'retractClaim', id: 'claim:c2' },
  ]);
  assert.deepStrictEqual(overlay.validateOverlay(clean), []);

  assert.ok(overlay.validateOverlay(ov([{ op: 'explode', id: 'x' }])).some((e) => e.code === 'UNKNOWN_OPERATOR'));
  assert.ok(overlay.validateOverlay(ov([{ op: 'setField', id: 'claim:c1', field: 'label', value: 'x' }])).some((e) => e.code === 'FIELD_NOT_ALLOWED'));
  assert.ok(overlay.validateOverlay(ov([{ op: 'setField', id: 'claim:c1', field: 'evidenceStrength', value: 'super' }])).some((e) => e.code === 'BAD_FIELD_VALUE'));
  assert.ok(overlay.validateOverlay(ov([{ op: 'setField', id: 'claim:c1', field: 'validTo', value: 'tomorrow' }])).some((e) => e.code === 'BAD_FIELD_VALUE'));
  assert.ok(overlay.validateOverlay(ov([{ op: 'retractClaim' }])).some((e) => e.code === 'MISSING_FIELD'));
  assert.ok(overlay.validateOverlay(ov([{ op: 'addEdge', edge: { from: 'a', to: 'b' } }])).some((e) => e.code === 'MISSING_FIELD'));
  assert.ok(overlay.validateOverlay({ schema: 'nope', mutations: [] }).some((e) => e.code === 'SCHEMA'));
  assert.ok(overlay.validateOverlay([{ op: 'retractClaim', id: 'claim:c1' }]).some((e) => e.code === 'NOT_OBJECT'));
});

test('overlay: apply is pure, idempotent, and implements all six operators', () => {
  const base = baseGraph();
  const snapshot = JSON.stringify(base);
  const doc = ov([
    { op: 'addNode', node: { id: 'hyp:h1', type: 'Hypothesis', label: '假设改用向量', status: 'active' } },
    { op: 'addNode', node: { id: 'impact:i1', type: 'Impact', label: '影响检索', status: 'verified' } },
    { op: 'addNode', node: { id: 'claim:h2', type: 'Claim', label: '新假设结论', status: 'active', evidenceStrength: 'weak' } },
    { op: 'addEdge', edge: { from: 'hyp:h1', to: 'claim:c1', type: 'supports', evidenceStrength: 'weak' } },
    { op: 'setField', id: 'claim:c1', field: 'evidenceStrength', value: 'verified' },
    { op: 'setField', id: 'claim:c1', field: 'validTo', value: 19000 },
    { op: 'removeEdge', from: 'evidence:e1', to: 'claim:c2', type: 'supports' },
    { op: 'retractClaim', id: 'claim:c2' },
    { op: 'removeNode', id: 'evidence:e1' },
  ]);

  const result = overlay.applyOverlay(base, doc);
  assert.strictEqual(JSON.stringify(base), snapshot, 'applyOverlay must never mutate the base graph');
  assert.strictEqual(result.hypothetical, true);
  assert.strictEqual(result.overlay.mutations, doc.mutations.length);

  const byId = new Map(result.nodes.map((node) => [node.id, node]));
  assert.strictEqual(byId.get('hyp:h1').status, 'hypothetical', 'Hypothesis is forced to hypothetical even if input said active');
  assert.strictEqual(byId.get('impact:i1').status, 'hypothetical', 'Impact is forced to hypothetical even if input said verified');
  assert.strictEqual(byId.get('claim:c2').status, 'retracted');
  assert.strictEqual(byId.get('claim:c1').evidenceStrength, 'verified');
  assert.strictEqual(byId.get('claim:c1').validTo, 19000);
  assert.strictEqual(byId.has('evidence:e1'), false);
  assert.strictEqual(result.edges.some((edge) => edge.from === 'evidence:e1'), false, 'removing a node drops its edges');
  assert.strictEqual(result.edges.some((edge) => edge.from === 'hyp:h1' && edge.to === 'claim:c1' && edge.evidenceStrength === 'weak'), true);

  const again = overlay.applyOverlay(base, doc);
  assert.strictEqual(overlay.canonicalGraph(again), overlay.canonicalGraph(result), 'same overlay applied twice => identical graph');
  assert.strictEqual(overlay.graphsEquivalent(overlay.applyOverlay(result, doc), result), true, 're-applying is idempotent on its own output');
});

test('overlay: dangling edges, missing targets and non-claim retractions fail with stable codes', () => {
  expectCode(() => overlay.applyOverlay(baseGraph(), ov([{ op: 'addEdge', edge: { from: 'evidence:e1', to: 'claim:ghost', type: 'supports' } }])), 'DANGLING_EDGE');
  expectCode(() => overlay.applyOverlay(baseGraph(), ov([{ op: 'setField', id: 'claim:ghost', field: 'status', value: 'stale' }])), 'TARGET_MISSING');
  expectCode(() => overlay.applyOverlay(baseGraph(), ov([{ op: 'retractClaim', id: 'claim:ghost' }])), 'TARGET_MISSING');
  expectCode(() => overlay.applyOverlay(baseGraph(), ov([{ op: 'retractClaim', id: 'evidence:e1' }])), 'NOT_CLAIM');

  // removeNode 不存在时 no-op，不抛
  const noop = overlay.applyOverlay(baseGraph(), ov([{ op: 'removeNode', id: 'claim:ghost' }]));
  assert.strictEqual(overlay.graphsEquivalent(noop, baseGraph()), true);
});

test('overlay: compose merges in order, later wins on the same target, and is associative', () => {
  const a = ov([{ op: 'setField', id: 'claim:c1', field: 'evidenceStrength', value: 'weak' }]);
  const b = ov([
    { op: 'setField', id: 'claim:c1', field: 'evidenceStrength', value: 'verified' },
    { op: 'retractClaim', id: 'claim:c2' },
  ]);
  const c = ov([{ op: 'setField', id: 'claim:c1', field: 'status', value: 'stale' }]);

  const ab = overlay.composeOverlays(a, b);
  assert.match(ab.id, /^ov:[0-9a-f]{16}$/);
  assert.strictEqual(ab.mutations.length, 3);
  assert.strictEqual(ab.conflicts.length, 1);
  assert.strictEqual(ab.conflicts[0].target, 'node:claim:c1');
  assert.strictEqual(ab.conflicts[0].earlierOp, 'setField');
  assert.strictEqual(ab.conflicts[0].laterOp, 'setField');
  assert.strictEqual(ab.conflicts[0].resolution, 'later-wins');

  const applied = overlay.applyOverlay(baseGraph(), ab);
  const c1 = applied.nodes.find((node) => node.id === 'claim:c1');
  assert.strictEqual(c1.evidenceStrength, 'verified', 'later mutation must win');
  assert.strictEqual(applied.nodes.find((node) => node.id === 'claim:c2').status, 'retracted');

  const left = overlay.composeOverlays(overlay.composeOverlays(a, b), c);
  const right = overlay.composeOverlays(a, overlay.composeOverlays(b, c));
  assert.deepStrictEqual(left.mutations, right.mutations);
  assert.deepStrictEqual(left.conflicts, right.conflicts);
  assert.strictEqual(left.id, right.id);
  assert.strictEqual(overlay.graphsEquivalent(
    overlay.applyOverlay(baseGraph(), left),
    overlay.applyOverlay(baseGraph(), right)), true);
});

test('overlay: diff(a,b) round-trips through apply, and unrepresentable differences are refused', () => {
  const base = baseGraph();
  const target = overlay.applyOverlay(base, ov([
    { op: 'addNode', node: { id: 'claim:c3', type: 'Claim', label: '新增结论', status: 'active', evidenceStrength: 'inferred' } },
    { op: 'addEdge', edge: { from: 'claim:c3', to: 'claim:c1', type: 'supports', evidenceStrength: 'inferred' } },
    { op: 'setField', id: 'claim:c1', field: 'evidenceStrength', value: 'verified' },
    { op: 'retractClaim', id: 'claim:c2' },
    { op: 'removeEdge', from: 'evidence:e1', to: 'claim:c1', type: 'supports' },
    { op: 'removeNode', id: 'evidence:e1' },
  ]));

  const diff = overlay.diffGraphs(base, target);
  assert.strictEqual(diff.schema, 'scenario-overlay/v1');
  assert.deepStrictEqual(overlay.validateOverlay(diff), []);
  const replayed = overlay.applyOverlay(base, diff);
  assert.strictEqual(overlay.canonicalGraph(replayed), overlay.canonicalGraph(target),
    'apply(base, diff(base, target)) must equal target');

  const unrepresentable = JSON.parse(JSON.stringify(target));
  unrepresentable.nodes.find((node) => node.id === 'claim:c1').label = '偷改标题';
  expectCode(() => overlay.diffGraphs(base, unrepresentable), 'DIFF_UNREPRESENTABLE');
});