'use strict';

/**
 * ContextPocket 4.0 M3 — Agent Merge 套件。
 *
 * 覆盖：
 *   1. 冲突矩阵（C1–C6、C9、C11、C12、A1、A2、C8 拒绝、pending、tentative）；
 *   2. 真实口袋端到端：dispatch → append → 预览 → 审批 → 应用 → 冲突裁决 → 审计；
 *   3. 越界 / 过期 / 旧基线边界；
 *   4. 结果信封（agent-result/v1）只提案、不写真相，自述通过被拒绝。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const kernel = require(path.join(ROOT, 'shared', 'merge-kernel'));
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const ledger = require(path.join(ROOT, 'shared', 'merge-ledger'));
const conflictNode = require(path.join(ROOT, 'shared', 'conflict-node'));
const contracts = require('./contracts-40');
const { parseLog } = require(path.join(ROOT, 'lib', 'parser'));

const BASE = 'sha256:' + 'e'.repeat(64);
const OTHER_BASE = 'sha256:' + 'f'.repeat(64);
const FIXED_TIME = '2026-12-19T10:00:00+08:00';
const EVT = 'evt_' + 'a'.repeat(24);
const H1 = 'sha256:' + '1'.repeat(64);
const H2 = 'sha256:' + '2'.repeat(64);

function wid(n) {
  return 'ag_' + (0x200000 + n).toString(16).padStart(12, '0');
}

function makeEvent(writer, seq, op, options = {}) {
  const ctx = options.ctx || { [writer]: seq - 1 };
  const base = options.base || BASE;
  const fullOp = Object.assign({ schema: 'memory-op/v1' }, op, { actor: op.actor || writer });
  const eventId = journal.eventIdOf({ writerId: writer, seq, ctx, base, op: fullOp });
  return {
    schema: 'journal-event/v1',
    eventId,
    writerId: writer,
    seq,
    ctx,
    base,
    leaseId: null,
    capId: options.capId === undefined ? null : options.capId,
    recordedAt: FIXED_TIME,
    prevEventHash: null,
    op: fullOp,
    eventSig: null,
  };
}

function mergeEvents(events, options = {}) {
  return kernel.mergeKernel(options.base || { snapshotDigest: BASE, frontier: {}, seen: [] }, events, options.kernel || {});
}

function assertConservation(result, label, options = {}) {
  const c = result.plan.conservation;
  assert.strictEqual(c.input, c.applied + c.changesets + c.conflicts + c.rejects + c.pending,
    label + ' conservation: ' + JSON.stringify(c));
  assert.strictEqual(c.input, result.plan.input.eventCount, label + ' input count');
  assert.deepStrictEqual(contracts.validateMergePlan(result.plan), [], label + ' plan contract');
  assert.deepStrictEqual(contracts.validateMergeProof(result.proof), [], label + ' proof contract');
  const replayed = kernel.verifyMergeProof(result.proof, {
    base: options.base || { snapshotDigest: BASE, frontier: {}, seen: [] },
    events: options.events || [],
    mergeOptions: options.kernel || {},
  });
  assert.strictEqual(replayed.ok, true, label + ' proof replay: ' + JSON.stringify(replayed));
}

function conflictKinds(result) {
  return result.plan.conflicts.map((item) => item.kind);
}

// ── 1. 冲突矩阵 ──────────────────────────────────────────────────────────────

test('agent merge matrix: C1 divergent-assert keeps both candidates and reports an explicit conflict', () => {
  const a = wid(1);
  const b = wid(2);
  const e1 = makeEvent(a, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'A value', strength: 'inferred' } });
  const e2 = makeEvent(b, 1, { kind: 'assert-claim', target: 'claim:x', value: { text: 'B value', strength: 'inferred' } });
  const result = mergeEvents([e1, e2]);
  assertConservation(result, 'C1', { events: [e1, e2] });
  assert.ok(conflictKinds(result).indexOf('divergent-assert') !== -1);
  assert.strictEqual(result.state.claims['claim:x'].candidates.length, 2, 'both candidates stay visible');
  const conflict = result.plan.conflicts.find((item) => item.kind === 'divergent-assert');
  assert.deepStrictEqual(conflict.witnessEventIds, [e1.eventId, e2.eventId].sort());
  assert.strictEqual(conflict.resolution, 'pending', 'no silent winner');
});

test('agent merge matrix: C2 retract-vs-assert is auto-retract-wins and keeps the retracted evidence', () => {
  const a = wid(1);
  const b = wid(2);
  const e1 = makeEvent(a, 1, { kind: 'assert-note', target: 'note:x', value: 'kept evidence' });
  const e2 = makeEvent(b, 1, { kind: 'retract', target: 'note:x', value: null });
  const result = mergeEvents([e1, e2]);
  assertConservation(result, 'C2', { events: [e1, e2] });
  const conflict = result.plan.conflicts.find((item) => item.kind === 'retract-vs-assert');
  assert.ok(conflict, 'retract-vs-assert conflict');
  assert.strictEqual(conflict.resolution, 'auto-retract-wins');
  assert.ok(result.state.retracted['note:x'], 'tombstone recorded');
  assert.deepStrictEqual(result.state.notes['note:x'].texts, ['kept evidence'], 'evidence is not deleted');
});

test('agent merge matrix: C3 concurrent-correction, C4 knowledge-divergence and C5 decision-fork stay explicit', () => {
  const a = wid(1);
  const b = wid(2);

  const c1 = makeEvent(a, 1, { kind: 'correct', target: 'claim:y', value: { text: 'fix A', correctsEventId: EVT } });
  const c2 = makeEvent(b, 1, { kind: 'correct', target: 'claim:y', value: { text: 'fix B', correctsEventId: EVT } });
  const corr = mergeEvents([c1, c2]);
  assertConservation(corr, 'C3', { events: [c1, c2] });
  assert.ok(conflictKinds(corr).indexOf('concurrent-correction') !== -1);

  const k1 = makeEvent(a, 1, {
    kind: 'propose-knowledge', target: 'knowledge:login',
    value: { baseSnapshotId: BASE, summary: 'doc A', diffHash: H1 },
  });
  const k2 = makeEvent(b, 1, {
    kind: 'propose-knowledge', target: 'knowledge:login',
    value: { baseSnapshotId: BASE, summary: 'doc B', diffHash: H2 },
  });
  const know = mergeEvents([k1, k2]);
  assertConservation(know, 'C4', { events: [k1, k2] });
  assert.ok(conflictKinds(know).indexOf('knowledge-divergence') !== -1);
  assert.strictEqual(know.plan.conservation.changesets, 1, 'the non-conflicting side still becomes a ChangeSet');
  assert.strictEqual(know.plan.conservation.conflicts, 1);

  const d1 = makeEvent(a, 1, { kind: 'supersede', target: 'adr:D1', value: { newRef: 'adr:D2' } });
  const d2 = makeEvent(b, 1, { kind: 'supersede', target: 'adr:D1', value: { newRef: 'adr:D3' } });
  const dec = mergeEvents([d1, d2]);
  assertConservation(dec, 'C5', { events: [d1, d2] });
  assert.ok(conflictKinds(dec).indexOf('decision-fork') !== -1);
});

test('agent merge matrix: C6 approval-race, C11 outcome-contradiction and C12 relation-race are reported', () => {
  const a = wid(1);
  const b = wid(2);

  const ap1 = makeEvent(a, 1, { kind: 'approve', target: 'chg', value: { changeId: 'ch_01', actor: 'human_a', kind: 'human' } });
  const ap2 = makeEvent(b, 1, { kind: 'reject', target: 'chg', value: { changeId: 'ch_01', actor: 'human_b', kind: 'human' } });
  const race = mergeEvents([ap1, ap2]);
  assertConservation(race, 'C6', { events: [ap1, ap2] });
  const raceConflict = race.plan.conflicts.find((item) => item.kind === 'approval-race');
  assert.ok(raceConflict);
  assert.strictEqual(raceConflict.resolution, 'needs-human');

  const runId = 'run_' + 'b'.repeat(24);
  const testId = 'test:' + runId + '/' + 'c'.repeat(16);
  const t1 = makeEvent(a, 1, {
    kind: 'record-test', target: testId,
    value: { runId, testId, result: 'passed', artifactDigest: H1, sourceFile: 'tests/a.test.js', sourceHash: H2 },
  });
  const t2 = makeEvent(b, 1, {
    kind: 'record-test', target: testId,
    value: { runId, testId, result: 'failed', artifactDigest: H1, sourceFile: 'tests/a.test.js', sourceHash: H2 },
  });
  const outcome = mergeEvents([t1, t2]);
  assertConservation(outcome, 'C11', { events: [t1, t2] });
  assert.ok(conflictKinds(outcome).indexOf('outcome-contradiction') !== -1);
  assert.strictEqual(outcome.state.tests[testId + '|' + H1].records.length, 2, 'both records are kept');

  const l1 = makeEvent(a, 1, { kind: 'link', target: 'rel', value: { from: 'a', to: 'b', type: 'related' } });
  const l2 = makeEvent(b, 1, {
    kind: 'unlink', target: 'rel', value: { from: 'a', to: 'b', type: 'related' }, seenTags: ['evt:' + 'd'.repeat(24)],
  });
  const rel = mergeEvents([l1, l2]);
  assertConservation(rel, 'C12', { events: [l1, l2] });
  assert.ok(conflictKinds(rel).indexOf('relation-race') !== -1);
});

test('agent merge matrix: A1 writer-fork, A2 causal-anomaly, C9 stale-overlap and stale-base-ok', () => {
  const a = wid(1);
  const b = wid(2);

  // A1：同一 (writerId, seq) 两个不同 eventId → 按 fork 限定，报 writer-fork。
  const f1 = makeEvent(a, 1, { kind: 'assert-note', target: 'note:fork', value: 'one' });
  const f2 = makeEvent(a, 1, { kind: 'assert-note', target: 'note:fork', value: 'two' });
  assert.notStrictEqual(f1.eventId, f2.eventId);
  const fork = mergeEvents([f1, f2]);
  assertConservation(fork, 'A1', { events: [f1, f2] });
  assert.ok(conflictKinds(fork).indexOf('writer-fork') !== -1);
  assert.strictEqual(fork.plan.conservation.applied, 1);
  assert.strictEqual(fork.plan.conservation.conflicts, 1);

  // A2：base.seen 显示已读 e1，但 e2 的 ctx 没包含 A#1 → 隐瞒依赖。
  const s1 = makeEvent(a, 1, { kind: 'assert-note', target: 'note:base', value: 'base fact' });
  const s2 = makeEvent(b, 1, { kind: 'assert-note', target: 'note:hidden', value: 'hides dependency' });
  const anomalyBase = { snapshotDigest: BASE, frontier: {}, seen: [s1.eventId] };
  const anomaly = mergeEvents([s1, s2], { base: anomalyBase });
  assertConservation(anomaly, 'A2', { base: anomalyBase, events: [s1, s2] });
  const anomalyConflict = anomaly.plan.conflicts.find((item) => item.kind === 'causal-anomaly');
  assert.ok(anomalyConflict);
  assert.strictEqual(anomaly.state.notes['note:hidden'], undefined, 'isolated as conflict, not applied');

  // C9：旧基线且目标与期间变更重叠 → stale-overlap；不重叠 → stale-base-ok。
  const staleTarget = makeEvent(a, 1, { kind: 'assert-claim', target: 'claim:overlap', value: { text: 'stale', strength: 'inferred' } });
  const staleClean = makeEvent(a, 2, { kind: 'assert-note', target: 'note:clean', value: 'clean' }, { ctx: { [a]: 1 } });
  const staleBase = { snapshotDigest: OTHER_BASE, frontier: {}, seen: [] };
  const staleKernel = { changedTargets: ['claim:overlap'] };
  const stale = mergeEvents([staleTarget, staleClean], { base: staleBase, kernel: staleKernel });
  assertConservation(stale, 'C9', { base: staleBase, kernel: staleKernel, events: [staleTarget, staleClean] });
  assert.ok(conflictKinds(stale).indexOf('stale-overlap') !== -1);
  assert.ok(stale.state.notes['note:clean'], 'non-overlapping stale event is applied');
  assert.ok(stale.proof.ruleTrace.some((entry) => entry.rule === 'stale-base-ok'));
});

test('agent merge matrix: C8 authority breaches are rejected, late predecessors pending, assume-concurrent is tentative', () => {
  const a = wid(1);
  const b = wid(2);

  // 无 cap 直接写红线 → 拒绝，不进入真相。
  const redline = makeEvent(a, 1, { kind: 'assert-note', target: 'knowledge.md', value: 'direct write' });
  const red = mergeEvents([redline]);
  assertConservation(red, 'C8-redline', { events: [redline] });
  assert.strictEqual(red.plan.conservation.rejects, 1);
  assert.strictEqual(red.plan.rejects[0].code, 'SCOPE_VIOLATION');
  assert.strictEqual(red.state.notes['knowledge.md'], undefined);

  // 引用不存在的 cap → CAP_CHAIN_BROKEN。
  const ghostCap = makeEvent(a, 1, { kind: 'assert-note', target: 'note:ghost', value: 'x' }, { capId: 'cap_' + '9'.repeat(16) });
  const ghostKernel = { caps: [], now: FIXED_TIME };
  const ghost = mergeEvents([ghostCap], { kernel: ghostKernel });
  assertConservation(ghost, 'C8-cap', { kernel: ghostKernel, events: [ghostCap] });
  assert.strictEqual(ghost.plan.rejects[0].code, 'CAP_CHAIN_BROKEN');

  // 晚到前驱：retract 的 ctx 引用了尚未收到的 A#1 → pending，不写真相。
  const late = makeEvent(b, 1, { kind: 'retract', target: 'note:late', value: null }, { ctx: { [a]: 1 } });
  const pending = mergeEvents([late]);
  assertConservation(pending, 'pending', { events: [late] });
  assert.strictEqual(pending.plan.conservation.pending, 1);
  assert.strictEqual(pending.plan.pending[0].eventId, late.eventId);
  assert.deepStrictEqual(pending.plan.pending[0].missingDeps, ['evt:' + a + '#1']);
  assert.strictEqual(pending.state.retracted['note:late'], undefined);

  // --assume-concurrent：只产出 tentative 计划，缺前驱也不再 pending。
  const tentativeKernel = { assumeConcurrent: true };
  const tentative = mergeEvents([late], { kernel: tentativeKernel });
  assert.strictEqual(tentative.plan.tentative, true);
  assert.strictEqual(tentative.plan.conservation.pending, 0);
  assert.ok(tentative.plan.assumptions.indexOf('assume-concurrent') !== -1);
  assertConservation(tentative, 'tentative', { kernel: tentativeKernel, events: [late] });
});

// ── 2. 真实口袋端到端 ────────────────────────────────────────────────────────

test('agent merge flow: preview is read-only, apply requires human approval, conflicts and changesets materialize once', () => {
  const { pocketDir } = makePocket('agent-merge-flow');
  const keysDir = tmpProject('agent-merge-flow-keys');
  const agentA = wid(11);
  const agentB = wid(12);
  const scope = {
    write: { claims: ['claim:topic'], eventTypes: ['assert-note', 'assert-claim', 'propose-knowledge'] },
  };
  const a = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir, scope });
  const b = agentMerge.dispatch(pocketDir, { agentId: agentB, role: 'implementer', keysDir, scope });
  assert.strictEqual(a.ok && b.ok, true, JSON.stringify([a, b]));
  const base = a.cap.base.snapshotId;

  // 显式 ctx 只含自己：两条写者的事件真正并发，而不是顺序追加（顺序追加会自动带上全前沿）。
  const appends = [
    agentMerge.append(pocketDir, {
      capId: a.capId, kind: 'assert-claim', target: 'claim:topic',
      value: { text: 'A value', strength: 'inferred' }, ctx: { [agentA]: 0 }, keysDir,
    }),
    agentMerge.append(pocketDir, {
      capId: b.capId, kind: 'assert-claim', target: 'claim:topic',
      value: { text: 'B value', strength: 'inferred' }, ctx: { [agentB]: 0 }, keysDir,
    }),
    agentMerge.append(pocketDir, {
      capId: a.capId, kind: 'propose-knowledge', target: 'knowledge:login',
      value: { baseSnapshotId: base, summary: 'A knowledge', diffHash: H1 }, ctx: { [agentA]: 1 }, keysDir,
    }),
    agentMerge.append(pocketDir, {
      capId: b.capId, kind: 'propose-knowledge', target: 'knowledge:login',
      value: { baseSnapshotId: base, summary: 'B knowledge', diffHash: H2 }, ctx: { [agentB]: 1 }, keysDir,
    }),
  ];
  for (const item of appends) assert.strictEqual(item.ok, true, JSON.stringify(item));

  const beforeLog = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const beforeBlocks = parseLog(pocketDir).blocks.length;
  const beforeStatus = agentMerge.status(pocketDir);
  assert.strictEqual(beforeStatus.unmerged, 4);
  assert.strictEqual(beforeStatus.shards.length, 2);
  assert.strictEqual(beforeStatus.conflicts.open, 0);

  // 预览：只读，不写 T-block / Conflict / 账本。
  const preview = agentMerge.merge(pocketDir, { keysDir });
  assert.strictEqual(preview.ok, true, JSON.stringify(preview));
  assert.strictEqual(preview.applied, false);
  assert.strictEqual(preview.plan.conservation.input, 4);
  assert.strictEqual(preview.plan.conservation.applied, 1);
  assert.strictEqual(preview.plan.conservation.changesets, 1);
  assert.strictEqual(preview.plan.conservation.conflicts, 2);
  assert.strictEqual(preview.plan.conservation.rejects, 0);
  assert.strictEqual(preview.plan.conservation.pending, 0);
  assert.deepStrictEqual(contracts.validateMergePlan(preview.plan), []);
  assert.deepStrictEqual(contracts.validateMergeProof(preview.proof), []);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), beforeLog, 'preview never writes');
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 0);
  assert.strictEqual(ledger.verifyMergeLedger(pocketDir).count, 0);

  // apply 不带 approve → APPROVAL_REQUIRED，且不写任何东西。
  const noApprove = agentMerge.merge(pocketDir, { apply: true, keysDir });
  assert.strictEqual(noApprove.ok, false);
  assert.strictEqual(noApprove.code, 'APPROVAL_REQUIRED');
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), beforeLog);

  // apply + approve → 写 T-block、ChangeSet、Conflict 节点与合并账本。
  const applied = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  assert.strictEqual(applied.applied, true);
  assert.strictEqual(applied.appliedEvents.length, 2, 'one append-block + one changeset action');
  assert.strictEqual(applied.changesets.length, 1);
  assert.strictEqual(applied.changesets[0].target, 'knowledge.md');
  assert.ok(['A knowledge', 'B knowledge'].indexOf(applied.changesets[0].summary) !== -1);
  assert.strictEqual(applied.materializedConflicts.length, 2);
  assert.strictEqual(parseLog(pocketDir).blocks.length, beforeBlocks + 1);
  assert.ok(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8').startsWith(beforeLog), 'only appends');
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 2);
  assert.strictEqual(conflictNode.openConflictNodes(pocketDir).length, 2);
  assert.strictEqual(ledger.verifyMergeLedger(pocketDir).ok, true);
  assert.strictEqual(ledger.verifyMergeLedger(pocketDir).count, 1);

  const after = agentMerge.status(pocketDir);
  assert.strictEqual(after.unmerged, 0);
  assert.strictEqual(after.merged, 4);
  assert.strictEqual(after.conflicts.open, 2);
  assert.strictEqual(after.conflicts.total, 2);
  assert.strictEqual(after.ledger.count, 1);
  assert.strictEqual(after.mergeState.lastPlanId, preview.plan.planId);

  // 重复合并：无新事件 → 幂等，不追加 T-block、账本或空批次。
  const logAfterApply = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const second = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  assert.strictEqual(second.idempotent, true);
  assert.strictEqual(second.plan.conservation.input, 0);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), logAfterApply);
  assert.strictEqual(ledger.verifyMergeLedger(pocketDir).count, 1);
  assert.strictEqual(agentMerge.readMergeState(pocketDir).batches.length, 1);

  // 冲突裁决：无 approve 拒绝；人类审批后可解决/驳回，不可重复裁决。
  const open = agentMerge.conflicts(pocketDir).conflicts;
  assert.strictEqual(open.length, 2);
  const claimConflict = open.find((item) => item.kind === 'divergent-assert');
  const knowledgeConflict = open.find((item) => item.kind === 'knowledge-divergence');
  assert.ok(claimConflict && knowledgeConflict);
  assert.strictEqual(agentMerge.conflicts(pocketDir, { resolve: claimConflict.conflictId, resolution: 'choose-a' }).code, 'APPROVAL_REQUIRED');
  const resolved = agentMerge.conflicts(pocketDir, { resolve: claimConflict.conflictId, resolution: 'choose-a', approve: true, keysDir });
  assert.strictEqual(resolved.ok, true, JSON.stringify(resolved));
  assert.strictEqual(resolved.conflict.status, 'resolved');
  assert.strictEqual(agentMerge.conflicts(pocketDir, { resolve: claimConflict.conflictId, resolution: 'dismiss', approve: true, keysDir }).code, 'ALREADY_RESOLVED');
  const dismissed = agentMerge.conflicts(pocketDir, { resolve: knowledgeConflict.conflictId, resolution: 'dismiss', approve: true, keysDir });
  assert.strictEqual(dismissed.ok, true, JSON.stringify(dismissed));
  assert.strictEqual(dismissed.conflict.status, 'dismissed');
  assert.strictEqual(agentMerge.conflicts(pocketDir).open, 0);
  assert.strictEqual(agentMerge.conflicts(pocketDir, { all: true }).total, 2);

  const audit = agentMerge.audit(pocketDir, { keysDir });
  assert.strictEqual(audit.ok, true, JSON.stringify(audit.issues));
  assert.strictEqual(audit.checks.mergeLedger, true);
  assert.strictEqual(audit.checks.conflicts, true);
  assert.strictEqual(audit.summary.openConflicts, 0);
});

test('agent merge flow: result envelope is a proposal and refuses self-reported pass or unanchored strong claims', () => {
  const { pocketDir } = makePocket('agent-merge-result');
  const keysDir = tmpProject('agent-merge-result-keys');
  const agentId = wid(21);
  const dispatched = agentMerge.dispatch(pocketDir, {
    agentId, role: 'implementer', keysDir,
    scope: { write: { claims: ['claim:c1', 'claim:c2'] } },
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));
  const base = dispatched.cap.base.snapshotId;

  const doc = {
    schema: 'agent-result/v1',
    resultId: 'res_' + '1'.repeat(16),
    taskId: dispatched.taskId,
    agentId,
    capId: dispatched.capId,
    baseSnapshotId: base,
    status: 'completed',
    summary: 'implemented timeout handling',
    claims: [
      { id: 'c1', text: 'timeout returns 504', anchors: ['evt:' + EVT], strength: 'weak' },
      { id: 'c2', text: 'mobile may be affected', anchors: [], strength: 'inferred' },
    ],
    artifacts: [],
    proposedChanges: [],
    testsRun: [],
    blockedBy: [],
    notes: 'proposal only',
    createdAt: FIXED_TIME,
  };
  assert.deepStrictEqual(contracts.validateAgentResult(doc), []);

  // 自述 passed 的结果信封被拒绝。
  const selfReported = JSON.parse(JSON.stringify(doc));
  selfReported.testsRun = [{
    testId: 'test:run_' + 'b'.repeat(24) + '/' + 'c'.repeat(16),
    runId: 'run_' + 'b'.repeat(24),
    reportFile: 'reports/junit.xml',
    artifactDigest: H1,
    sourceFile: 'tests/a.test.js',
    sourceHash: H2,
    result: 'passed',
  }];
  const rejectedSelf = agentMerge.result(pocketDir, { result: selfReported, keysDir });
  assert.strictEqual(rejectedSelf.ok, false);
  assert.ok(rejectedSelf.errors.some((error) => error.code === 'SELF_REPORTED_PASS'));

  // 无锚点强 claim 被拒绝。
  const unanchored = JSON.parse(JSON.stringify(doc));
  unanchored.claims[1].strength = 'strong';
  const rejectedClaim = agentMerge.result(pocketDir, { result: unanchored, keysDir });
  assert.strictEqual(rejectedClaim.ok, false);
  assert.ok(rejectedClaim.errors.some((error) => error.code === 'UNANCHORED_CLAIM'));

  // 合法结果信封：只追加到自己的分片，不写真相；合并后才进入 T-block。
  const beforeBlocks = parseLog(pocketDir).blocks.length;
  const accepted = agentMerge.result(pocketDir, { result: doc, keysDir });
  assert.strictEqual(accepted.ok, true, JSON.stringify(accepted));
  assert.strictEqual(accepted.events.length, 3, '2 claims + 1 result note');
  assert.ok(fs.existsSync(path.join(pocketDir, '.contextpocket', 'results', doc.resultId + '.json')));
  assert.strictEqual(parseLog(pocketDir).blocks.length, beforeBlocks, 'result does not write truth');
  assert.strictEqual(agentMerge.status(pocketDir).unmerged, 3);

  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.plan.conservation.input, 3);
  assert.strictEqual(merged.plan.conservation.rejects, 0);
  assert.strictEqual(parseLog(pocketDir).blocks.length, beforeBlocks + 3);
});

// ── 3. 边界：过期 / 越界 / 旧基线 ────────────────────────────────────────────

test('agent merge boundaries: expired caps, out-of-scope files and stale bases are explicit, never silently applied', () => {
  const { pocketDir } = makePocket('agent-merge-boundary');
  const keysDir = tmpProject('agent-merge-boundary-keys');
  const agentId = wid(31);
  const dispatched = agentMerge.dispatch(pocketDir, {
    agentId, role: 'implementer', keysDir,
    scope: { write: { files: ['src/allowed.js'] } },
    ttlMinutes: 1,
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));

  // 越界文件：append 阶段即被拒绝。
  const outOfScope = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-note', target: 'note:oob', value: 'x', files: ['src/other.js'], keysDir,
  });
  assert.strictEqual(outOfScope.ok, false);
  assert.strictEqual(outOfScope.code, 'SCOPE_VIOLATION');

  // 合法事件落盘后，cap 过期：合并时按当前时间重验 → CAP_EXPIRED 拒绝。
  const ok = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-note', target: 'note:ok', value: 'allowed', keysDir,
  });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  const late = new Date(Date.parse(dispatched.cap.validity.expiresAt) + 60000).toISOString();
  const blocksBefore = parseLog(pocketDir).blocks.length;
  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir, now: late });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.plan.conservation.rejects, 1);
  assert.strictEqual(merged.plan.rejects[0].code, 'CAP_EXPIRED');
  assert.strictEqual(merged.plan.conservation.applied, 0);
  assert.strictEqual(parseLog(pocketDir).blocks.length, blocksBefore, 'rejected events never write truth');

  // 旧基线：手写一个事件 base 指向旧快照，目标与期间变更重叠 → stale-overlap 冲突。
  const staleAgent = wid(32);
  const staleCap = agentMerge.dispatch(pocketDir, { agentId: staleAgent, role: 'implementer', keysDir });
  const staleBase = 'sha256:' + '0'.repeat(64);
  const event = makeEvent(staleAgent, 1, {
    kind: 'assert-note', target: 'note:overlap', value: 'from old base',
  }, { base: staleBase, capId: staleCap.capId });
  journal.appendEvent(pocketDir, {
    writerId: staleAgent, seq: 1, ctx: event.ctx, base: event.base, capId: staleCap.capId,
    recordedAt: FIXED_TIME, op: event.op,
  });
  const staleMerge = agentMerge.merge(pocketDir, {
    apply: true, approve: true, keysDir, changedTargets: ['note:overlap'],
  });
  assert.strictEqual(staleMerge.ok, true, JSON.stringify(staleMerge));
  assert.ok(staleMerge.plan.conflicts.some((item) => item.kind === 'stale-overlap'));
  assert.strictEqual(staleMerge.materializedConflicts.length, 1);
  assert.strictEqual(conflictNode.openConflictNodes(pocketDir).length, 1);

  // assume-concurrent 只给 tentative 计划，即使带 --apply 也不写真相。
  const agentC = wid(33);
  const c = agentMerge.dispatch(pocketDir, { agentId: agentC, role: 'implementer', keysDir });
  const unmergedBefore = agentMerge.status(pocketDir).unmerged;
  const appended = agentMerge.append(pocketDir, {
    capId: c.capId, kind: 'assert-note', target: 'note:tentative', value: 'not committed yet', keysDir,
  });
  assert.strictEqual(appended.ok, true, JSON.stringify(appended));
  const tentative = agentMerge.merge(pocketDir, { apply: true, approve: true, assumeConcurrent: true, keysDir });
  assert.strictEqual(tentative.ok, true, JSON.stringify(tentative));
  assert.strictEqual(tentative.applied, false);
  assert.strictEqual(tentative.tentative, true);
  assert.strictEqual(agentMerge.status(pocketDir).unmerged, unmergedBefore + 1);
});
