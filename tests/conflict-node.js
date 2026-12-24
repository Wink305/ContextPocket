'use strict';

/**
 * ContextPocket 4.0 M3 — Conflict 节点（conflict-node/v5）套件。
 *
 * 覆盖：
 *   1. 契约黄金样本与校验器；
 *   2. merge-plan conflict → Conflict 节点的确定性物化与 kind 映射；
 *   3. 落盘、列表、生命周期（open → resolved / dismissed / superseded）；
 *   4. node-graph/v5 集成：Conflict 节点与 conflicts-with 边只在 merge --apply 后出现。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const conflictNode = require(path.join(ROOT, 'shared', 'conflict-node'));
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const kernel = require(path.join(ROOT, 'shared', 'merge-kernel'));
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const contracts = require('./contracts-40');
const { buildNodeGraph } = require(path.join(ROOT, 'shared', 'node-graph'));
const fixtures = require('./fixtures/contracts/v4.samples.json');

const BASE = 'sha256:' + 'a'.repeat(64);
const FIXED_TIME = '2026-12-19T10:00:00+08:00';
const PLAN_ID = 'plan_0123456789abcdef';

function wid(n) {
  return 'ag_' + (0x300000 + n).toString(16).padStart(12, '0');
}

function makeEvent(writer, seq, op, options = {}) {
  const ctx = options.ctx || { [writer]: seq - 1 };
  const base = options.base || BASE;
  const fullOp = Object.assign({ schema: 'memory-op/v1' }, op, { actor: writer });
  const eventId = journal.eventIdOf({ writerId: writer, seq, ctx, base, op: fullOp });
  return {
    schema: 'journal-event/v1',
    eventId,
    writerId: writer,
    seq,
    ctx,
    base,
    leaseId: null,
    capId: null,
    recordedAt: FIXED_TIME,
    prevEventHash: null,
    op: fullOp,
    eventSig: null,
  };
}

test('conflict node: golden samples validate and invalid samples are rejected', () => {
  const section = fixtures.contracts['conflict-node'];
  assert.ok(section && section.valid.length >= 1);
  for (const item of section.valid) {
    assert.deepStrictEqual(conflictNode.validateConflictNode(item.doc), [], item.name + ' implementation validator');
    assert.deepStrictEqual(contracts.validateConflictNode(item.doc), [], item.name + ' contract validator');
  }
  for (const item of section.invalid) {
    assert.ok(conflictNode.validateConflictNode(item.doc).length > 0, item.name + ' must be rejected');
  }
});

test('conflict node: materialization is deterministic and maps every merge conflict kind', () => {
  const a = wid(1);
  const b = wid(2);
  const e1 = makeEvent(a, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'A', strength: 'inferred' } });
  const e2 = makeEvent(b, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'B', strength: 'inferred' } });
  const merged = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, [e1, e2]);
  assert.strictEqual(merged.plan.conflicts.length, 1);
  const mc = merged.plan.conflicts[0];
  const options = { planId: PLAN_ID, recordedAt: FIXED_TIME, actor: 'human_owner', trustDomain: 'td:local' };
  const first = conflictNode.conflictNodeFromMergeConflict(mc, options);
  const second = conflictNode.conflictNodeFromMergeConflict(mc, options);
  assert.deepStrictEqual(conflictNode.validateConflictNode(first), []);
  assert.deepStrictEqual(contracts.validateConflictNode(first), []);
  assert.strictEqual(JSON.stringify(first), JSON.stringify(second), 'materialization must be deterministic');
  assert.strictEqual(first.node.id, conflictNode.conflictIdForMergeConflict(mc));
  assert.strictEqual(first.node.id.indexOf('conflict:'), 0);
  assert.strictEqual(first.node.type, 'Conflict');
  assert.strictEqual(first.node.status, 'open');
  assert.strictEqual(first.node.evidenceStrength, 'weak');
  assert.strictEqual(first.node.provenance.kind, 'divergent-assert');
  assert.strictEqual(first.node.provenance.mergeConflictId, mc.conflictId);
  assert.strictEqual(first.node.provenance.planId, PLAN_ID);
  assert.strictEqual(first.node.provenance.rule, mc.rule);
  assert.strictEqual(first.node.provenance.sides.length, 2);
  assert.strictEqual(first.edges.length, 2);
  for (const edge of first.edges) {
    assert.strictEqual(edge.from, first.node.id);
    assert.strictEqual(edge.type, 'conflicts-with');
    assert.strictEqual(edge.evidenceStrength, 'weak');
    assert.ok(first.node.provenance.sides.some((side) => side.ref === edge.to));
  }

  // 各种合并冲突 kind 都能映射到封闭的 provenance.kind 枚举并通过校验。
  const kinds = ['retract-vs-assert', 'concurrent-correction', 'knowledge-divergence', 'decision-fork',
    'approval-race', 'stale-overlap', 'outcome-contradiction', 'relation-race', 'writer-fork', 'causal-anomaly'];
  const allowed = ['divergent-assert', 'divergent-edit', 'overlapping-claim', 'import-conflict', 'refutes-cross',
    'knowledge-divergence', 'decision-fork', 'outcome-contradiction', 'relation-race'];
  for (const kind of kinds) {
    const fake = {
      conflictId: 'mc_' + kind.replace(/-/g, '').slice(0, 12),
      kind,
      target: 'claim:k',
      witnessEventIds: [e1.eventId, e2.eventId],
      sides: [
        { ref: 'event:' + e1.eventId, digest: 'sha256:' + '1'.repeat(64) },
        { ref: 'event:' + e2.eventId, digest: 'sha256:' + '2'.repeat(64) },
      ],
      rule: kind + '/v1',
      resolution: 'pending',
    };
    const wrapper = conflictNode.conflictNodeFromMergeConflict(fake, options);
    assert.deepStrictEqual(conflictNode.validateConflictNode(wrapper), [], kind + ' wrapper');
    assert.ok(allowed.indexOf(wrapper.node.provenance.kind) !== -1, kind + ' provenance kind');
  }
});

test('conflict node: save/read/list and the open → resolved/dismissed/superseded lifecycle', () => {
  const { pocketDir } = makePocket('conflict-node-lifecycle');
  const a = wid(1);
  const b = wid(2);
  const e1 = makeEvent(a, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'A', strength: 'inferred' } });
  const e2 = makeEvent(b, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'B', strength: 'inferred' } });
  const merged = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, [e1, e2]);
  const wrapper = conflictNode.conflictNodeFromMergeConflict(merged.plan.conflicts[0], {
    planId: PLAN_ID, recordedAt: FIXED_TIME, actor: 'human_owner', trustDomain: 'td:local',
  });

  assert.strictEqual(conflictNode.saveConflictNode(pocketDir, wrapper), wrapper);
  assert.ok(fs.existsSync(conflictNode.conflictNodeFile(pocketDir, wrapper.node.id)));
  assert.deepStrictEqual(conflictNode.readConflictNode(pocketDir, wrapper.node.id), wrapper);
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 1);
  assert.strictEqual(conflictNode.openConflictNodes(pocketDir).length, 1);

  // 非法节点拒绝落盘。
  const bad = JSON.parse(JSON.stringify(wrapper));
  bad.node.type = 'Claim';
  let threw = null;
  try { conflictNode.saveConflictNode(pocketDir, bad); } catch (error) { threw = error; }
  assert.ok(threw && threw.code === 'NOT_CONFLICT');

  // 非法状态转换与缺失节点。
  assert.throws(() => conflictNode.resolveConflictNode(pocketDir, 'conflict:missing', { status: 'resolved' }));
  assert.throws(() => conflictNode.resolveConflictNode(pocketDir, wrapper.node.id, { status: 'open' }));

  // resolved：必须带 chosenSide 或 mergedText，节点仍通过契约校验。
  const resolved = conflictNode.resolveConflictNode(pocketDir, wrapper.node.id, {
    status: 'resolved',
    by: 'human_owner',
    changeId: 'ch_resolve01',
    chosenSide: wrapper.node.provenance.sides[0].ref,
    approvedAt: FIXED_TIME,
  });
  assert.strictEqual(resolved.node.status, 'resolved');
  assert.strictEqual(resolved.node.provenance.resolution.by, 'human_owner');
  assert.strictEqual(resolved.node.provenance.resolution.chosenSide, wrapper.node.provenance.sides[0].ref);
  assert.deepStrictEqual(conflictNode.validateConflictNode(resolved), []);
  assert.strictEqual(conflictNode.openConflictNodes(pocketDir).length, 0);
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 1);

  // dismissed / superseded 状态。
  const dismissed = conflictNode.resolveConflictNode(pocketDir, wrapper.node.id, {
    status: 'dismissed', by: 'human_owner', changeId: 'ch_dismiss01',
  });
  assert.strictEqual(dismissed.node.status, 'dismissed');
  const superseded = conflictNode.resolveConflictNode(pocketDir, wrapper.node.id, {
    status: 'superseded', by: 'human_owner', changeId: 'ch_super01',
  });
  assert.strictEqual(superseded.node.status, 'superseded');
  assert.deepStrictEqual(conflictNode.validateConflictNode(superseded), []);
});

test('conflict node: node-graph/v5 only shows Conflict nodes and conflicts-with edges after merge --apply', () => {
  const { pocketDir } = makePocket('conflict-node-graph');
  const keysDir = tmpProject('conflict-node-graph-keys');
  const agentA = wid(11);
  const agentB = wid(12);
  const scope = { write: { claims: ['claim:topic'], eventTypes: ['assert-claim'] } };
  const a = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir, scope });
  const b = agentMerge.dispatch(pocketDir, { agentId: agentB, role: 'implementer', keysDir, scope });
  assert.strictEqual(a.ok && b.ok, true);
  for (const item of [
    agentMerge.append(pocketDir, {
      capId: a.capId, kind: 'assert-claim', target: 'claim:topic',
      value: { text: 'A value', strength: 'inferred' }, ctx: { [agentA]: 0 }, keysDir,
    }),
    agentMerge.append(pocketDir, {
      capId: b.capId, kind: 'assert-claim', target: 'claim:topic',
      value: { text: 'B value', strength: 'inferred' }, ctx: { [agentB]: 0 }, keysDir,
    }),
  ]) {
    assert.strictEqual(item.ok, true, JSON.stringify(item));
  }

  // 预览阶段：没有 Conflict 节点，图里也没有 Conflict / conflicts-with。
  const preview = agentMerge.merge(pocketDir, { keysDir });
  assert.strictEqual(preview.plan.conflicts.length, 1);
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 0);
  const beforeGraph = buildNodeGraph(pocketDir);
  assert.strictEqual(beforeGraph.schema, 'node-graph/v5');
  assert.strictEqual((beforeGraph.stats.byType.Conflict || 0), 0);
  assert.strictEqual((beforeGraph.stats.edgesByType['conflicts-with'] || 0), 0);

  // 应用后：Conflict 节点与 conflicts-with 边进入 node-graph/v5。
  const applied = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  assert.strictEqual(applied.materializedConflicts.length, 1);
  const conflictId = applied.materializedConflicts[0].conflictId;
  const afterGraph = buildNodeGraph(pocketDir);
  assert.strictEqual(afterGraph.schema, 'node-graph/v5');
  const conflictNodes = afterGraph.nodes.filter((node) => node.type === 'Conflict');
  assert.strictEqual(conflictNodes.length, 1);
  assert.strictEqual(conflictNodes[0].id, conflictId);
  assert.strictEqual(conflictNodes[0].status, 'open');
  const conflictEdges = afterGraph.edges.filter((edge) => edge.type === 'conflicts-with');
  assert.strictEqual(conflictEdges.length, 2);
  for (const edge of conflictEdges) {
    assert.strictEqual(edge.from, conflictId);
    assert.strictEqual(edge.evidenceStrength, 'weak');
  }
  // 节点/边形状与 v5 规范一致。
  const nodeTypes = new Set(['Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision', 'Commit', 'Test', 'Workflow', 'Symbol', 'Hypothesis', 'Impact', 'Rule', 'Conflict']);
  for (const node of afterGraph.nodes) assert.ok(nodeTypes.has(node.type), 'unknown node type ' + node.type);
  assert.ok(afterGraph.stats.byType.Conflict >= 1);
  assert.ok(afterGraph.stats.edgesByType['conflicts-with'] >= 2);
});

// ============================================================
// M5：跨信任域 / 导入冲突映射（import-conflict）
// ============================================================

test('conflict node (M5): cross-trust-domain maps to import-conflict and proof import materializes one truth', () => {
  const proofImport = require(path.join(ROOT, 'shared', 'proof-import'));
  assert.strictEqual(conflictNode.KIND_TO_PROVENANCE['cross-trust-domain'], 'import-conflict');
  assert.ok(conflictNode.CONFLICT_PROV_KINDS.includes('import-conflict'));

  const e1 = makeEvent(wid(1), 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'A', strength: 'inferred' } });
  const e2 = makeEvent(wid(2), 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'B', strength: 'inferred' } });
  const mc = {
    conflictId: 'mc_import000001',
    kind: 'cross-trust-domain',
    target: 'event:T1',
    witnessEventIds: [e1.eventId, e2.eventId],
    sides: [
      { ref: 'event:T1', digest: 'sha256:' + '1'.repeat(64) },
      { ref: 'import:pkt_0123456789abcdef01234567:event:T1', digest: 'sha256:' + '2'.repeat(64) },
    ],
    rule: 'import-conflict/v1',
    resolution: 'pending',
  };
  const wrapper = conflictNode.conflictNodeFromMergeConflict(mc, { planId: PLAN_ID, recordedAt: FIXED_TIME });
  assert.strictEqual(wrapper.node.provenance.kind, 'import-conflict');
  assert.strictEqual(wrapper.node.type, 'Conflict');
  assert.deepStrictEqual(conflictNode.validateConflictNode(wrapper), []);
  assert.deepStrictEqual(contracts.validateConflictNode(wrapper), []);
  assert.strictEqual(wrapper.edges.length, 2);
  for (const edge of wrapper.edges) {
    assert.strictEqual(edge.from, wrapper.node.id, 'conflicts-with edge from must be the Conflict node');
    assert.strictEqual(edge.type, 'conflicts-with');
    assert.strictEqual(edge.basis, 'detected');
    assert.strictEqual(edge.evidenceStrength, 'weak');
    assert.ok(wrapper.node.provenance.sides.some((side) => side.ref === edge.to));
  }
  assert.strictEqual(JSON.stringify(wrapper), JSON.stringify(conflictNode.conflictNodeFromMergeConflict(mc, { planId: PLAN_ID, recordedAt: FIXED_TIME })));
  assert.strictEqual(wrapper.node.id, conflictNode.conflictIdForMergeConflict(mc));

  // 导入路径与物化器同源：provenance.kind=import-conflict、from 恒为 Conflict、边 basis=detected。
  const packetId = 'pkt_0123456789abcdef01234567';
  const packet = {
    createdAt: FIXED_TIME,
    graphRoot: 'sha256:' + 'a'.repeat(64),
    nodes: [{ id: 'event:T1', label: 'incoming T1', contentHash: 'sha256:' + '3'.repeat(64) }],
  };
  const localGraph = { nodes: [{ id: 'event:T1', label: 'local T1', contentHash: 'sha256:' + '4'.repeat(64) }] };
  const conflicts = proofImport.detectImportConflicts(packet, localGraph, packetId);
  assert.strictEqual(conflicts.length, 1);
  const imported = conflicts[0];
  assert.strictEqual(imported.schema, conflictNode.CONFLICT_NODE_SCHEMA);
  assert.strictEqual(imported.node.provenance.kind, 'import-conflict');
  assert.strictEqual(imported.node.provenance.rule, 'import-conflict/v1');
  assert.strictEqual(imported.node.provenance.mergeConflictId, 'mc_0123456789ab_eventT1');
  assert.deepStrictEqual(conflictNode.validateConflictNode(imported), []);
  assert.deepStrictEqual(contracts.validateConflictNode(imported), []);
  assert.ok(imported.edges.every((edge) => edge.from === imported.node.id && edge.type === 'conflicts-with' && edge.basis === 'detected'));
  assert.ok(imported.edges.every((edge) => imported.node.provenance.sides.some((side) => side.ref === edge.to)));
  // 唯一真相表示：导入节点本身不变成 Conflict，也不在普通节点之间直接连 conflicts-with。
  assert.ok(!packet.nodes.some((n) => n.type === 'Conflict'));
});
