'use strict';

/**
 * belief/v1（3.10 M1）证据传播
 *
 * 锁死这些语义：
 *   - 强度格 inferred < weak < strong < verified，join = max；路径强度 = 最弱边（瓶颈）；
 *   - independentSupportCount 只算「除起点 Claim 与终点 Evidence 外不共享中间节点」的路径；
 *   - 反驳真值表五行；
 *   - 迭代到不动点并输出收敛证书；边/节点顺序不影响结果；
 *   - 只沿 supports / refutes 边传播；派生值只读、带 derivedBy 与 trace。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const belief = require(path.join(ROOT, 'lib', 'belief'));
const { makeLinkedPocket } = require('./harness');
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

function claim(id, label, extra) {
  return Object.assign({ id, type: 'Claim', label: label || id, status: 'active', evidenceStrength: 'strong' }, extra || {});
}
function evidence(id, extra) {
  return Object.assign({ id, type: 'Evidence', label: id, source: 'log.md' }, extra || {});
}
function supports(from, to, strength) {
  return { from, to, type: 'supports', evidenceStrength: strength === undefined ? 'strong' : strength };
}
function refutes(from, to, strength) {
  return { from, to, type: 'refutes', evidenceStrength: strength === undefined ? 'strong' : strength };
}
function claimOf(result, id) {
  return result.claims.find((item) => item.id === id);
}

test('belief: the strength lattice and the five-row refutation truth table', () => {
  assert.deepStrictEqual(belief.STRENGTHS, ['inferred', 'weak', 'strong', 'verified']);
  assert.ok(belief.RANK.inferred < belief.RANK.weak && belief.RANK.weak < belief.RANK.strong && belief.RANK.strong < belief.RANK.verified);

  const verified = belief.deriveStatus(belief.RANK.verified, null);
  assert.strictEqual(verified.derivedStatus, 'verified');
  assert.strictEqual(verified.disputedNote, null);

  const verifiedWithWeakerRefute = belief.deriveStatus(belief.RANK.verified, belief.RANK.weak);
  assert.strictEqual(verifiedWithWeakerRefute.derivedStatus, 'verified');
  assert.ok(verifiedWithWeakerRefute.disputedNote, 'a weaker refutation is disclosed, not hidden');

  assert.strictEqual(belief.deriveStatus(belief.RANK.strong, belief.RANK.verified).derivedStatus, 'disputed');
  assert.strictEqual(belief.deriveStatus(belief.RANK.weak, belief.RANK.weak).derivedStatus, 'disputed');
  assert.strictEqual(belief.deriveStatus(belief.RANK.strong, belief.RANK.weak).derivedStatus, 'strong');
  assert.strictEqual(belief.deriveStatus(null, belief.RANK.weak).derivedStatus, 'refuted');
  assert.strictEqual(belief.deriveStatus(null, null).derivedStatus, 'unsupported');
});

test('belief: path strength is the bottleneck edge and independent support counts node-disjoint paths only', () => {
  const graph = {
    nodes: [
      claim('claim:top', '顶层结论'),
      claim('claim:mid', '中间结论'),
      evidence('evidence:e1'),
      evidence('evidence:e2'),
      evidence('evidence:e3'),
    ],
    edges: [
      supports('evidence:e1', 'claim:mid', 'verified'),
      supports('evidence:e3', 'claim:mid', 'verified'), // 与 e1 共享中间节点 claim:mid → 不独立
      supports('claim:mid', 'claim:top', 'strong'),    // 瓶颈 strong
      supports('evidence:e2', 'claim:top', 'weak'),
    ],
  };
  const result = belief.computeBelief(graph);
  assert.deepStrictEqual(belief.validateBelief(result), []);
  const top = claimOf(result, 'claim:top');

  assert.strictEqual(top.bestPathStrength, 'strong', 'max over paths: strong(via mid) beats weak(direct), bottleneck caps verified→strong');
  assert.strictEqual(top.derivedStatus, 'strong');
  assert.strictEqual(top.independentSupportCount, 2, 'one path via claim:mid + one direct from e2; e3 path shares mid so is not independent');
  assert.ok(top.trace.length > 0, 'trace must explain the best path');
  for (const step of top.trace) {
    assert.ok(step.from && step.to && step.edge && step.strength);
  }
  assert.strictEqual(top.derived, true);
  assert.strictEqual(top.derivedBy, 'belief/v1');

  const mid = claimOf(result, 'claim:mid');
  assert.strictEqual(mid.bestPathStrength, 'verified');
  assert.strictEqual(mid.independentSupportCount, 2, 'two direct evidence paths (e1, e3) carry no intermediate nodes, so both count independently');
});

test('belief: iteration reaches a fixed point and carries a convergence certificate', () => {
  const graph = {
    nodes: [claim('claim:top'), claim('claim:mid'), evidence('evidence:e1'), evidence('evidence:e2')],
    edges: [
      supports('evidence:e1', 'claim:mid', 'verified'),
      supports('claim:mid', 'claim:top', 'strong'),
      supports('evidence:e2', 'claim:top', 'weak'),
    ],
  };
  const result = belief.computeBelief(graph);
  assert.strictEqual(result.converged, true);
  assert.strictEqual(result.capped, false);
  assert.strictEqual(result.rounds, 3, 'round1 direct paths, round2 path length 2, round3 no change');
  assert.strictEqual(result.perRound.length, result.rounds);
  assert.deepStrictEqual(result.perRound.map((r) => r.changed), [2, 1, 0]);
  assert.strictEqual(result.schema, 'belief/v1');
  assert.strictEqual(result.derived, true);
  assert.strictEqual(result.derivedBy, 'belief/v1');
  assert.strictEqual(result.readOnly, true);

  // 上限截断如实标记 capped / converged=false
  const capped = belief.computeBelief(graph, { maxRounds: 1 });
  assert.strictEqual(capped.rounds, 1);
  assert.strictEqual(capped.converged, false);
  assert.strictEqual(capped.capped, true);
});

test('belief: only supports/refutes edges propagate; order of nodes and edges never matters', () => {
  const nodes = [claim('claim:a'), evidence('evidence:e1'), evidence('evidence:e2')];
  const edges = [
    supports('evidence:e1', 'claim:a', 'verified'),
    refutes('evidence:e2', 'claim:a', 'weak'),
    { from: 'evidence:e2', to: 'claim:a', type: 'affects', evidenceStrength: 'verified' },
    { from: 'evidence:e1', to: 'claim:a', type: 'corrects', evidenceStrength: 'inferred' },
  ];
  const forward = belief.computeBelief({ nodes, edges });
  const reversed = belief.computeBelief({ nodes: nodes.slice().reverse(), edges: edges.slice().reverse() });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(forward)), JSON.parse(JSON.stringify(reversed)),
    'shuffling input order must not change any derived value');

  const a = claimOf(forward, 'claim:a');
  assert.strictEqual(a.bestPathStrength, 'verified');
  assert.strictEqual(a.bestRefuteStrength, 'weak');
  assert.strictEqual(a.derivedStatus, 'verified', 'affects/corrects edges must not count as support or refutation');
  assert.ok(a.disputedNote);

  const before = JSON.stringify({ nodes, edges });
  belief.computeBelief({ nodes, edges });
  assert.strictEqual(JSON.stringify({ nodes, edges }), before, 'computeBelief must not mutate its input');
});

test('belief: disputed / refuted / verified-with-weaker-refute / unsupported each come out right', () => {
  const graph = {
    nodes: [
      claim('claim:disputed'), claim('claim:refuted'), claim('claim:solo'), claim('claim:empty'),
      evidence('evidence:e1'), evidence('evidence:e2'), evidence('evidence:e3'),
    ],
    edges: [
      supports('evidence:e1', 'claim:disputed', 'strong'),
      refutes('evidence:e2', 'claim:disputed', 'strong'),
      refutes('evidence:e3', 'claim:refuted', 'weak'),
      supports('evidence:e1', 'claim:solo', 'verified'),
      refutes('evidence:e2', 'claim:solo', 'weak'),
    ],
  };
  const result = belief.computeBelief(graph);
  assert.strictEqual(claimOf(result, 'claim:disputed').derivedStatus, 'disputed');
  assert.strictEqual(claimOf(result, 'claim:refuted').derivedStatus, 'refuted');
  assert.strictEqual(claimOf(result, 'claim:refuted').bestPathStrength, null);
  assert.strictEqual(claimOf(result, 'claim:solo').derivedStatus, 'verified');
  assert.strictEqual(claimOf(result, 'claim:empty').derivedStatus, 'unsupported');
  assert.strictEqual(result.counts.claims, 4);
  assert.strictEqual(result.counts.disputed, 1);
  assert.strictEqual(result.counts.refuted, 1);
  assert.strictEqual(result.counts.verified, 1);
  assert.strictEqual(result.counts.unsupported, 1);
});

test('belief: independent support is capped at maxIndependent and ignores inferred-only paths', () => {
  const nodes = [claim('claim:c')];
  const edges = [];
  for (let i = 1; i <= 6; i++) {
    nodes.push(evidence('evidence:e' + i));
    edges.push(supports('evidence:e' + i, 'claim:c', i <= 2 ? 'inferred' : 'strong'));
  }
  const result = belief.computeBelief({ nodes, edges });
  const c = claimOf(result, 'claim:c');
  assert.strictEqual(c.bestPathStrength, 'strong');
  assert.strictEqual(c.independentSupportCount, 3, 'default cap is 3 and inferred-only paths are not counted');
  const wider = belief.computeBelief({ nodes, edges }, { maxIndependent: 5 });
  assert.strictEqual(claimOf(wider, 'claim:c').independentSupportCount, 4, '4 strong paths remain after dropping 2 inferred');
});

test('belief: works read-only on a real pocket snapshot graph', () => {
  const { pocketDir } = makeLinkedPocket('belief-real');
  const snapshot = createSnapshot(pocketDir);
  const result = belief.computeBelief(snapshot.nodeGraph);
  assert.deepStrictEqual(belief.validateBelief(result), []);
  assert.ok(result.claims.length > 0, 'linked pocket must yield claims');
  const payload = JSON.stringify(snapshot.nodeGraph);
  belief.computeBelief(snapshot.nodeGraph);
  assert.strictEqual(JSON.stringify(snapshot.nodeGraph), payload, 'derivation must not write back into the graph');
});