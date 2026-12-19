'use strict';

/**
 * invariant-check/v1 与 why-not（3.10.x）
 *
 * 锁死：
 *   - 仅 forall/exists/not/and/or/implies + 原子谓词；递归/聚合/跨不变量引用被拒绝；
 *   - 有界模型检验 maxDepth=3、maxNodes=5000；预算耗尽输出 partial 与 covered；
 *   - 违例附带确定性的极小核（子图），对同一输入重复求值结果一致；
 *   - graph why-not：最小证据集移除后，派生判定必须真的翻转；最小移除集里不含目标 Claim 节点。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const inv = require(path.join(ROOT, 'lib', 'invariant-check'));
const { computeBelief } = require(path.join(ROOT, 'lib', 'belief'));

function node(id, type, extra) {
  return Object.assign({ id, type, label: id }, extra || {});
}
function edge(from, to, type, strength) {
  return { from, to, type, evidenceStrength: strength };
}
function byId(result, id) {
  return result.results.find((item) => item.id === id);
}

function cleanGraph() {
  return {
    nodes: [
      node('claim:c1', 'Claim', { status: 'active' }),
      node('evidence:e1', 'Evidence', { status: 'active', source: 'log.md' }),
    ],
    edges: [edge('evidence:e1', 'claim:c1', 'supports', 'verified')],
  };
}

/** c1 由 e1 验证支持（verified），又有一条较弱的反驳 → 派生仍是 verified + 争议注记 → INV-1 违例 */
function verifiedWithWeakerRefute() {
  return {
    nodes: [
      node('claim:c1', 'Claim', { status: 'active', label: '核心结论' }),
      node('claim:c2', 'Claim', { status: 'active', label: '反驳者' }),
      node('evidence:e1', 'Evidence', { status: 'active', source: 'log.md' }),
    ],
    edges: [
      edge('evidence:e1', 'claim:c1', 'supports', 'verified'),
      edge('claim:c2', 'claim:c1', 'refutes', 'weak'),
    ],
  };
}

test('invariants: the default set is satisfied by a clean graph and covers the four documented invariants', () => {
  assert.deepStrictEqual(inv.DEFAULT_INVARIANTS.map((item) => item.id), ['INV-1', 'INV-2', 'INV-3', 'INV-4']);
  for (const item of inv.DEFAULT_INVARIANTS) {
    assert.deepStrictEqual(inv.validateInvariant(item.formula), [], item.id + ' formula must be valid');
  }
  const result = inv.checkInvariants(cleanGraph(), inv.DEFAULT_INVARIANTS);
  assert.strictEqual(result.schema, 'invariant-check/v1');
  assert.strictEqual(result.maxDepth, 3);
  assert.strictEqual(result.maxNodes, 5000);
  assert.strictEqual(result.partial, false);
  assert.strictEqual(result.satisfied, true);
  assert.deepStrictEqual(result.violated, []);
  assert.strictEqual(result.covered.invariantsChecked, 4);
  assert.strictEqual(result.covered.invariantsTotal, 4);
  assert.strictEqual(result.readOnly, true);
});

test('invariants: a verified claim with a weaker active refutation violates INV-1, with a deterministic minimal core', () => {
  const graph = verifiedWithWeakerRefute();
  const belief = computeBelief(graph);
  const c1 = belief.claims.find((claim) => claim.id === 'claim:c1');
  assert.strictEqual(c1.derivedStatus, 'verified', 'precondition: weaker refute keeps the claim verified');
  assert.strictEqual(c1.disputedNote !== null, true);

  const result = inv.checkInvariants(graph, inv.DEFAULT_INVARIANTS);
  assert.strictEqual(result.satisfied, false);
  assert.deepStrictEqual(result.violated, ['INV-1']);
  const entry = byId(result, 'INV-1');
  assert.strictEqual(entry.holds, false);
  assert.ok(entry.counterexample && Object.values(entry.counterexample).includes('claim:c1'));
  assert.ok(entry.core, 'a violated invariant must carry its minimal core');
  assert.ok(entry.core.nodes.includes('claim:c1'));
  assert.ok(entry.core.nodes.includes('evidence:e1'), 'core must keep the evidence that makes the claim verified');
  assert.ok(entry.core.nodes.includes('claim:c2'), 'core must keep the refuting claim');
  assert.ok(entry.core.edges.includes('evidence:e1|supports|claim:c1'));
  assert.ok(entry.core.edges.includes('claim:c2|refutes|claim:c1'));

  const again = inv.checkInvariants(graph, inv.DEFAULT_INVARIANTS);
  assert.deepStrictEqual(again, result, 'core minimization must be deterministic');

  const noCore = inv.checkInvariants(graph, inv.DEFAULT_INVARIANTS, { withCore: false });
  assert.strictEqual(byId(noCore, 'INV-1').core, undefined);
  assert.strictEqual(noCore.satisfied, false);
});

test('invariants: equal-or-stronger refutation turns the claim disputed, so INV-1 no longer fires', () => {
  const graph = verifiedWithWeakerRefute();
  graph.edges.find((e) => e.type === 'refutes').evidenceStrength = 'verified';
  const c1 = computeBelief(graph).claims.find((claim) => claim.id === 'claim:c1');
  assert.strictEqual(c1.derivedStatus, 'disputed');
  const result = inv.checkInvariants(graph, [inv.DEFAULT_INVARIANTS[0]]);
  assert.strictEqual(result.satisfied, true);
});

test('invariants: INV-2 (retracted claims) / INV-3 (evidence source) / INV-4 (derived words never stored) each fire', () => {
  const retracted = {
    nodes: [
      node('claim:r1', 'Claim', { status: 'retracted', label: '已撤回' }),
      node('evidence:e1', 'Evidence', { status: 'active', source: 'log.md' }),
    ],
    edges: [edge('evidence:e1', 'claim:r1', 'supports', 'verified')],
  };
  const r2 = inv.checkInvariants(retracted, [inv.DEFAULT_INVARIANTS[1]]);
  assert.strictEqual(byId(r2, 'INV-2').holds, false);
  assert.ok(byId(r2, 'INV-2').core.nodes.includes('claim:r1'));

  const sourceless = {
    nodes: [node('evidence:e1', 'Evidence', { status: 'active' })],
    edges: [],
  };
  const r3 = inv.checkInvariants(sourceless, [inv.DEFAULT_INVARIANTS[2]]);
  assert.strictEqual(byId(r3, 'INV-3').holds, false);
  assert.deepStrictEqual(byId(r3, 'INV-3').core, { nodes: ['evidence:e1'], edges: [] });

  const storedDerived = {
    nodes: [node('claim:d1', 'Claim', { status: 'verified' })],
    edges: [],
  };
  const r4 = inv.checkInvariants(storedDerived, [inv.DEFAULT_INVARIANTS[3]]);
  assert.strictEqual(byId(r4, 'INV-4').holds, false);
});

test('invariants: the checker is bounded — maxNodes truncates with partial + covered, maxDepth=3 is enforced', () => {
  const graph = verifiedWithWeakerRefute();
  const bounded = inv.checkInvariants(graph, inv.DEFAULT_INVARIANTS, { maxNodes: 1 });
  assert.strictEqual(bounded.partial, true);
  assert.strictEqual(bounded.totalNodes, 3);
  assert.strictEqual(bounded.domainSize, 1);
  assert.strictEqual(bounded.covered.invariantsChecked, 1);
  assert.strictEqual(bounded.covered.invariantsTotal, 4);
  assert.strictEqual(bounded.results.length, 1);

  let nested = { kind: 'atom', var: 'x', test: 'property', name: 'type', oneOf: ['Claim'] };
  for (let i = 0; i < 4; i++) nested = { kind: 'forall', var: 'x', where: {}, formula: nested };
  const depthErrors = inv.validateInvariant(nested);
  assert.ok(depthErrors.some((e) => e.code === 'UNSUPPORTED_DEPTH'));
  const evaluated = inv.evaluateInvariant(nested, cleanGraph());
  assert.strictEqual(evaluated.holds, null);
  assert.strictEqual(evaluated.error, 'UNSUPPORTED_DEPTH');

  const checked = inv.checkInvariants(cleanGraph(), [{ id: 'I-deep', formula: nested }]);
  assert.strictEqual(checked.partial, true);
  assert.strictEqual(checked.results[0].holds, null);
  assert.strictEqual(checked.results[0].error, 'UNSUPPORTED_DEPTH');
  assert.strictEqual(checked.satisfied, false);

  const unsupported = inv.validateInvariant({ kind: 'aggregate', op: 'count', formula: { kind: 'atom', var: 'x', test: 'truthy', name: 'source' } });
  assert.ok(unsupported.some((e) => e.code === 'UNSUPPORTED_FORMULA'), 'aggregation is not part of the language');

  const deepButLegal = { kind: 'forall', var: 'x', where: { type: 'Claim' }, formula: { kind: 'exists', var: 'y', where: {}, formula: { kind: 'not', formula: { kind: 'atom', var: 'y', test: 'property', name: 'type', oneOf: ['Evidence'] } } } };
  assert.deepStrictEqual(inv.validateInvariant(deepButLegal), [], 'depth 2 with not inside is fine');
});

test('why-not: minimal evidence removal really flips the verdict and never removes the claim itself', () => {
  const graph = cleanGraph();
  const result = inv.whyNot(graph, 'claim:c1', 'verified');
  assert.strictEqual(result.schema, 'why-not/v1');
  assert.strictEqual(result.currentVerdict, 'verified');
  assert.strictEqual(result.flipped, true);
  assert.notStrictEqual(result.afterVerdict, 'verified');
  assert.strictEqual(result.afterVerdict, 'unsupported');
  assert.deepStrictEqual(result.minimalRemoval.edges, ['evidence:e1|supports|claim:c1']);
  assert.deepStrictEqual(result.minimalRemoval.nodes, [], 'the evidence node itself is not needed in the removal set');

  // 移除后真的翻转（独立重算）
  const after = {
    nodes: graph.nodes.filter((item) => !result.minimalRemoval.nodes.includes(item.id)),
    edges: graph.edges.filter((item) => !result.minimalRemoval.edges.includes([item.from, item.type, item.to].join('|'))
      && !result.minimalRemoval.nodes.includes(item.from) && !result.minimalRemoval.nodes.includes(item.to)),
  };
  const recheck = computeBelief(after).claims.find((claim) => claim.id === 'claim:c1');
  assert.notStrictEqual(recheck.derivedStatus, 'verified');
  assert.ok(result.minimalRemoval.nodes.includes('claim:c1') === false);
  assert.ok(result.attempts > 0);
});

test('why-not: with two supporting paths both must be cut; a non-matching target verdict does not pretend to flip', () => {
  const graph = {
    nodes: [
      node('claim:c1', 'Claim', { status: 'active', label: '双路径结论' }),
      node('claim:mid', 'Claim', { status: 'active' }),
      node('evidence:e1', 'Evidence', { status: 'active', source: 'log.md' }),
      node('evidence:e2', 'Evidence', { status: 'active', source: 'log.md' }),
    ],
    edges: [
      edge('evidence:e1', 'claim:c1', 'supports', 'strong'),
      edge('evidence:e2', 'claim:mid', 'supports', 'strong'),
      edge('claim:mid', 'claim:c1', 'supports', 'strong'),
    ],
  };
  const multi = inv.whyNot(graph, '双路径结论', 'strong'); // 也支持按 label 选 Claim
  assert.strictEqual(multi.flipped, true);
  assert.strictEqual(multi.afterVerdict, 'unsupported');
  assert.deepStrictEqual(multi.minimalRemoval.edges.slice().sort(), ['claim:mid|supports|claim:c1', 'evidence:e1|supports|claim:c1']);
  assert.strictEqual(multi.minimalRemoval.nodes.includes('claim:c1'), false);

  const wrongTarget = inv.whyNot(graph, 'claim:c1', 'verified');
  assert.strictEqual(wrongTarget.flipped, false);
  assert.strictEqual(wrongTarget.currentVerdict, 'strong');
  assert.deepStrictEqual(wrongTarget.minimalRemoval, { nodes: [], edges: [] });
  assert.ok(wrongTarget.reason.includes('does not currently'));

  let caught = null;
  try { inv.whyNot(graph, 'claim:ghost', 'strong'); } catch (error) { caught = error; }
  assert.ok(caught && caught.code === 'CLAIM_NOT_FOUND');
  caught = null;
  try { inv.whyNot(graph, 'evidence:e1', 'strong'); } catch (error) { caught = error; }
  assert.ok(caught && caught.code === 'CLAIM_NOT_FOUND');
});