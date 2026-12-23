'use strict';

/**
 * ContextPocket 4.0 M3 — 合并内核性质测试（P1–P12，固定种子）。
 *
 * 性质来自 docs/dev-notes/research/12-memory-merge-algebra-causality.md §7：
 *   P1 集合函数性、P2 结合律、P3 守恒、P4 因果支配、P5 无静默选边、P6 CAS/旧基线、
 *   P7 T 号、P8 跨 clone、P9 分片分区、P10 不变量、P11 检查点等价、P12 证明可重放。
 *
 * 所有事件都由内容寻址的 journal-event/v1 构造；recordedAt 固定为同一个值，
 * 用来证明结果不依赖墙钟（需要时钟偏斜的场景单独改 recordedAt）。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, tmpProject, ROOT } = require('./harness');
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const kernel = require(path.join(ROOT, 'shared', 'merge-kernel'));
const ledger = require(path.join(ROOT, 'shared', 'merge-ledger'));
const { canonicalJson } = require(path.join(ROOT, 'shared', 'memory-snapshot'));

const BASE = 'sha256:' + 'a'.repeat(64);
const OTHER_BASE = 'sha256:' + 'b'.repeat(64);
const FIXED_TIME = '2026-12-19T10:00:00+08:00';

function writer(n) {
  return 'ag_' + n.toString(16).padStart(12, '0');
}

/** 固定种子 PRNG（mulberry32），保证随机性可复现。 */
function rng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/** 构造一条合法的 journal-event/v1（prevEventHash 不参与内核形状校验）。 */
function makeEvent(spec) {
  const writerId = spec.writerId;
  const seq = spec.seq;
  const ctx = Object.assign({}, spec.ctx || {});
  ctx[writerId] = seq - 1;
  const base = spec.base || BASE;
  const op = Object.assign({ schema: 'memory-op/v1' }, spec.op);
  const eventId = journal.eventIdOf({ writerId, seq, ctx, base, op });
  const event = {
    schema: 'journal-event/v1',
    eventId,
    writerId,
    seq,
    ctx,
    base,
    leaseId: null,
    capId: null,
    recordedAt: spec.recordedAt || FIXED_TIME,
    prevEventHash: null,
    op,
    eventSig: null,
  };
  return event;
}

function assertValidEvent(event) {
  const errors = journal.validateJournalEvent(event);
  assert.deepStrictEqual(errors, [], 'fixture event must be valid: ' + JSON.stringify(errors));
}

function mergeAll(events, options = {}) {
  return kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, events, options);
}

function stateJson(state) {
  return canonicalJson(state);
}

/** 构造一组混合事件：因果链 + 并发 + 单调/非单调 + 冲突候选。 */
function mixedEvents() {
  const w1 = writer(1);
  const w2 = writer(2);
  const w3 = writer(3);
  const events = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:a', value: { text: 'alpha' } } }),
    makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, op: { kind: 'annotate', target: 'claim:alpha', value: { annotationId: 'a1', text: 'first' } } }),
    makeEvent({ writerId: w1, seq: 3, ctx: { [w1]: 2 }, op: { kind: 'add-evidence', target: 'claim:alpha', value: { polarity: 'support', strength: 'weak' }, evidence: ['log.md#T1'] } }),
    makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:alpha', value: { text: 'alpha claim', strength: 'inferred' } } }),
    makeEvent({ writerId: w2, seq: 2, ctx: { [w2]: 1 }, op: { kind: 'annotate', target: 'claim:alpha', value: { annotationId: 'a2', text: 'second' } } }),
    makeEvent({ writerId: w2, seq: 3, ctx: { [w2]: 2 }, op: { kind: 'propose-knowledge', target: 'knowledge:k1', value: { baseSnapshotId: BASE, summary: 'k1 proposal' } } }),
    makeEvent({ writerId: w3, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:b', value: { text: 'beta' } } }),
    makeEvent({ writerId: w3, seq: 2, ctx: { [w3]: 1 }, op: { kind: 'set-status', target: 'claim:beta', value: { status: 'active' } } }),
    makeEvent({ writerId: w3, seq: 3, ctx: { [w3]: 2 }, op: { kind: 'record-outcome', target: 'task:' + '1'.repeat(12), value: { outcomeId: 'out_1', taskId: 'task_' + '1'.repeat(12), result: 'completed' } } }),
    makeEvent({ writerId: w3, seq: 4, ctx: { [w3]: 3 }, op: { kind: 'claim-lease', target: 'lease:one', value: { leaseId: 'lease_' + '1'.repeat(16), agentId: w3 } } }),
  ];
  events.forEach(assertValidEvent);
  return events;
}

// ── P1 集合函数性 ────────────────────────────────────────────────────────────

test('P1 set-functionality: order, duplication and clock skew never change the plan or output digest', () => {
  const events = mixedEvents();
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const reference = kernel.mergeKernel(base, events);
  const random = rng(20261219);

  for (let round = 0; round < 8; round++) {
    const shuffled = shuffle(events, random);
    const duplicated = shuffled.concat(shuffled.filter((_, i) => i % 3 === 0));
    const skewed = duplicated.map((event, i) => Object.assign({}, event, {
      recordedAt: i % 2 === 0 ? '2020-01-01T00:00:00Z' : '2030-01-01T00:00:00Z',
    }));
    const result = kernel.mergeKernel(base, skewed);
    assert.strictEqual(result.plan.planId, reference.plan.planId, 'planId must be set-defined');
    assert.strictEqual(result.proof.proofDigest, reference.proof.proofDigest, 'proofDigest must be set-defined');
    assert.strictEqual(result.proof.outputDigest, reference.proof.outputDigest, 'outputDigest must be set-defined');
    assert.strictEqual(stateJson(result.state), stateJson(reference.state), 'state must be set-defined');
    assert.strictEqual(canonicalJson(result.conflicts), canonicalJson(reference.conflicts), 'conflicts must be set-defined');
    assert.strictEqual(canonicalJson(result.plan.conservation), canonicalJson(reference.plan.conservation));
  }

  const replay = kernel.verifyMergeProof(reference.proof, { base, events });
  assert.strictEqual(replay.ok, true, replay.reason || 'proof replay must pass');
  assert.strictEqual(replay.method, 'replay');
});

// ── P2 结合律 ────────────────────────────────────────────────────────────────

test('P2 associativity: composing split merges keeps every witness and matches the single merge', () => {
  const w1 = writer(1);
  const w2 = writer(2);
  const o1 = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:o1', value: 'one' } }),
    makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, op: { kind: 'annotate', target: 'claim:o1', value: { annotationId: 'x1', text: 'o1' } } }),
  ];
  const o2 = [
    makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:o2', value: 'two' } }),
    makeEvent({ writerId: w2, seq: 2, ctx: { [w2]: 1 }, op: { kind: 'annotate', target: 'claim:o2', value: { annotationId: 'x2', text: 'o2' } } }),
  ];
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const r1 = kernel.mergeKernel(base, o1);
  const r2 = kernel.mergeKernel(base, o2);
  const all = kernel.mergeKernel(base, o1.concat(o2));

  // 目标互不相交时，先各自合并再并状态与一次合并全量必须一致。
  const composed = {};
  for (const section of Object.keys(all.state)) {
    composed[section] = Object.assign({}, r1.state[section], r2.state[section]);
  }
  assert.strictEqual(canonicalJson(composed), canonicalJson(all.state), 'split merge state must compose');
  assert.strictEqual(canonicalJson(r1.conflicts.concat(r2.conflicts)), canonicalJson(all.conflicts));

  // 见证保留：每个目标的 eventIds 必须列出所有写入该目标的事件。
  assert.deepStrictEqual(all.state.notes['note:o1'].eventIds, [o1[0].eventId]);
  assert.deepStrictEqual(all.state.notes['note:o2'].eventIds, [o2[0].eventId]);
  assert.deepStrictEqual(all.state.annotations['claim:o1'].eventIds, [o1[1].eventId]);
  assert.deepStrictEqual(all.state.annotations['claim:o2'].eventIds, [o2[1].eventId]);

  // 反过来先 O2 后 O1 也必须得到同一份状态与计划。
  const reversed = kernel.mergeKernel(base, o2.concat(o1));
  assert.strictEqual(reversed.plan.planId, all.plan.planId);
  assert.strictEqual(stateJson(reversed.state), stateJson(all.state));
});

// ── P3 守恒 ──────────────────────────────────────────────────────────────────

test('P3 conservation: every input event lands in exactly one bucket', () => {
  const w1 = writer(1);
  const w2 = writer(2);
  const w3 = writer(3);
  const w4 = writer(4);
  const w5 = writer(5);
  const missingWriter = writer(9);
  const events = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:ok', value: 'ok' } }),
    makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, op: { kind: 'propose-knowledge', target: 'knowledge:k', value: { baseSnapshotId: BASE, summary: 'proposal' } } }),
    makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:race', value: { text: 'left', strength: 'inferred' } } }),
    makeEvent({ writerId: w3, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:race', value: { text: 'right', strength: 'inferred' } } }),
    // 无锚点却声明 strong → INVALID_OP（reject）
    makeEvent({ writerId: w4, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:bad', value: { text: 'bad', strength: 'strong' } } }),
    // 晚到前驱：非单调 retract 引用了尚未收到的 missingWriter#1 → pending
    makeEvent({ writerId: w5, seq: 1, ctx: { [missingWriter]: 1 }, op: { kind: 'retract', target: 'claim:late', value: null } }),
  ];

  const result = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, events);
  const c = result.plan.conservation;
  assert.strictEqual(c.input, events.length);
  assert.strictEqual(c.input, c.applied + c.changesets + c.conflicts + c.rejects + c.pending);
  assert.strictEqual(c.rejects, 1);
  assert.strictEqual(c.pending, 1);
  assert.strictEqual(c.changesets, 1);
  assert.ok(c.conflicts >= 1);
  assert.strictEqual(result.plan.rejects[0].code, 'INVALID_OP');
  assert.strictEqual(result.plan.pending[0].missingDeps[0], 'evt:' + missingWriter + '#1');

  // 每个事件 ID 恰好出现一次：action 或 reject 或 pending。
  const buckets = [];
  for (const action of result.plan.actions) buckets.push(action.eventId);
  for (const reject of result.plan.rejects) buckets.push(reject.eventId);
  for (const pending of result.plan.pending) buckets.push(pending.eventId);
  assert.strictEqual(buckets.length, events.length, 'every input event must be accounted for once');
  assert.deepStrictEqual(buckets.slice().sort(), events.map((event) => event.eventId).sort());
  assert.strictEqual(new Set(buckets).size, events.length, 'no event may appear in two buckets');
});

// ── P4 因果支配 ──────────────────────────────────────────────────────────────

test('P4 causal dominance: a causal successor wins a register; concurrent different values conflict', () => {
  const w1 = writer(1);
  const w2 = writer(2);
  const target = 'claim:causal';
  const retractEvent = makeEvent({
    writerId: w1, seq: 1, ctx: {}, recordedAt: '2026-12-19T10:05:00+08:00',
    op: { kind: 'retract', target, value: null },
  });
  const correctEvent = makeEvent({
    writerId: w2, seq: 1, ctx: { [w1]: 1 }, recordedAt: '2026-12-19T09:59:00+08:00',
    op: { kind: 'correct', target, value: { text: 'fix after retract', correctsEventId: retractEvent.eventId } },
  });
  const skewed = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, [correctEvent, retractEvent]);
  // 时钟更晚的撤回必须保持；因果更晚的 correct 只进 corrections，不复活 retracted。
  assert.ok(skewed.state.retracted[target], 'retract tombstone must survive clock skew');
  assert.strictEqual(skewed.state.retracted[target].eventId, retractEvent.eventId);
  assert.strictEqual(skewed.state.corrections[target].value.eventId, correctEvent.eventId);
  assert.strictEqual(skewed.conflicts.length, 0, 'causal successor is not a conflict');

  // 同一写者链上的 set-status：因果极大值胜出。
  const s1 = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'set-status', target: 'claim:s', value: { status: 'active' } } });
  const s2 = makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, op: { kind: 'set-status', target: 'claim:s', value: { status: 'superseded' } } });
  const chain = mergeAll([s2, s1]);
  assert.strictEqual(chain.state.statuses['claim:s'].value.status, 'superseded');
  assert.strictEqual(chain.state.statuses['claim:s'].value.eventId, s2.eventId);
  assert.strictEqual(chain.conflicts.length, 0);

  // 并发不同值：不能静默选边。
  const c1 = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'set-status', target: 'claim:race', value: { status: 'active' } } });
  const c2 = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'set-status', target: 'claim:race', value: { status: 'needs-review' } } });
  const race = mergeAll([c1, c2]);
  assert.strictEqual(race.state.statuses['claim:race'].items.length, 2, 'both concurrent values stay visible');
  assert.strictEqual(race.conflicts.length, 1, 'concurrent different values must be explicit');
  assert.strictEqual(race.conflicts[0].kind, 'divergent-assert');
  assert.strictEqual(race.conflicts[0].resolution, 'pending');
  assert.deepStrictEqual(race.conflicts[0].witnessEventIds, [c1.eventId, c2.eventId].sort());
});

// ── P5 无静默选边 ────────────────────────────────────────────────────────────

test('P5 no silent side-picking: every concurrent divergent operation yields an explicit conflict', () => {
  const w1 = writer(1);
  const w2 = writer(2);

  // C1 并发断言不同文本
  const a1 = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:div', value: { text: 'alpha', strength: 'inferred' } } });
  const a2 = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:div', value: { text: 'beta', strength: 'inferred' } } });
  const div = mergeAll([a1, a2]);
  assert.ok(div.conflicts.some((c) => c.kind === 'divergent-assert' && c.target === 'claim:div'));
  assert.strictEqual(div.state.claims['claim:div'].candidates.length, 2, 'both candidates stay visible');

  // C2 并发 retract vs assert
  const retract = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'retract', target: 'claim:ret', value: null } });
  const claim = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-claim', target: 'claim:ret', value: { text: 'still here', strength: 'inferred' } } });
  for (const order of [[retract, claim], [claim, retract]]) {
    const result = mergeAll(order);
    const conflict = result.conflicts.find((c) => c.kind === 'retract-vs-assert');
    assert.ok(conflict, 'retract-vs-assert must be explicit');
    assert.strictEqual(conflict.resolution, 'auto-retract-wins');
    assert.ok(result.state.retracted['claim:ret'], 'retracted state must win');
  }

  // C3 并发 correction
  const corr1 = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'correct', target: 'event:T1', value: { text: 'fix A', correctsEventId: a1.eventId } } });
  const corr2 = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'correct', target: 'event:T1', value: { text: 'fix B', correctsEventId: a1.eventId } } });
  const corr = mergeAll([corr1, corr2]);
  assert.ok(corr.conflicts.some((c) => c.kind === 'concurrent-correction'));
  assert.strictEqual(corr.state.corrections['event:T1'].items.length, 2);

  // C4 并发知识提案
  const k1 = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'propose-knowledge', target: 'knowledge:k', value: { baseSnapshotId: BASE, summary: 'A' } } });
  const k2 = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'propose-knowledge', target: 'knowledge:k', value: { baseSnapshotId: BASE, summary: 'B' } } });
  const know = mergeAll([k1, k2]);
  assert.ok(know.conflicts.some((c) => c.kind === 'knowledge-divergence'));

  // C12 并发 link / unlink（unlink 未观察到 link 标签）
  const link = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'link', target: 'edge:1', value: { from: 'claim:a', to: 'file:a.js', type: 'affects' } } });
  const unlink = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'unlink', target: 'edge:1', value: { from: 'claim:a', to: 'file:a.js', type: 'affects' }, seenTags: ['evt:other'] } });
  const rel = mergeAll([link, unlink]);
  assert.ok(rel.conflicts.some((c) => c.kind === 'relation-race'));
});

// ── P6 CAS / 旧基线 ──────────────────────────────────────────────────────────

test('P6 stale base: overlapping changes conflict while non-overlapping changes apply as stale-base-ok', () => {
  const w1 = writer(1);
  const staleTarget = makeEvent({
    writerId: w1, seq: 1, ctx: {}, base: OTHER_BASE,
    op: { kind: 'assert-note', target: 'claim:overlap', value: 'stale overlap' },
  });
  const staleOk = makeEvent({
    writerId: w1, seq: 2, ctx: { [w1]: 1 }, base: OTHER_BASE,
    op: { kind: 'assert-note', target: 'claim:clean', value: 'stale but safe' },
  });
  const result = kernel.mergeKernel(
    { snapshotDigest: BASE, frontier: {}, seen: [] },
    [staleTarget, staleOk],
    { changedTargets: ['claim:overlap'] }
  );
  const overlap = result.conflicts.find((c) => c.kind === 'stale-overlap');
  assert.ok(overlap, 'overlapping stale base must conflict');
  assert.strictEqual(overlap.resolution, 'pending');
  assert.deepStrictEqual(overlap.witnessEventIds, [staleTarget.eventId]);
  assert.ok(result.proof.ruleTrace.some((entry) => entry.rule === 'stale-overlap' && entry.target === 'claim:overlap'));
  assert.ok(result.proof.ruleTrace.some((entry) => entry.rule === 'stale-base-ok' && entry.target === 'claim:clean'));
  assert.ok(result.state.notes['claim:clean'], 'non-overlapping stale base still applies');

  // 从新基线直接合并：事件基线与当前基线一致时不再判 stale，两条都应用。
  const fromNewBase = kernel.mergeKernel({ snapshotDigest: OTHER_BASE, frontier: {}, seen: [] }, [staleTarget, staleOk]);
  assert.strictEqual(fromNewBase.conflicts.length, 0, 'events based on the new snapshot are not stale');
  assert.ok(fromNewBase.state.notes['claim:overlap']);
  assert.ok(fromNewBase.state.notes['claim:clean']);

  // 把事件 rebase 到新基线后重算：与从新基线直接合并得到相同的效果与零冲突。
  const rebased = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, base: BASE, op: { kind: 'assert-note', target: 'claim:overlap', value: 'stale overlap' } }),
    makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, base: BASE, op: { kind: 'assert-note', target: 'claim:clean', value: 'stale but safe' } }),
  ];
  const rebasedResult = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, rebased);
  assert.strictEqual(rebasedResult.conflicts.length, 0);
  assert.deepStrictEqual(rebasedResult.state.notes['claim:overlap'].texts, fromNewBase.state.notes['claim:overlap'].texts);
  assert.deepStrictEqual(rebasedResult.state.notes['claim:clean'].texts, fromNewBase.state.notes['claim:clean'].texts);
  assert.notStrictEqual(result.proof.baseDigest, fromNewBase.proof.baseDigest);
});

// ── P7 T 号 / 重放不重复追加 ─────────────────────────────────────────────────

test('P7 T numbers: order is stable, new batches only contain new events and never regress', () => {
  const w1 = writer(1);
  const first = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:1', value: 'one' } }),
    makeEvent({ writerId: w1, seq: 2, ctx: { [w1]: 1 }, op: { kind: 'assert-note', target: 'note:2', value: 'two' } }),
  ];
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const p1 = kernel.mergeKernel(base, first);
  const p1again = kernel.mergeKernel(base, first);
  assert.strictEqual(p1.plan.planId, p1again.plan.planId);
  assert.deepStrictEqual(p1.plan.order, p1again.plan.order);
  assert.deepStrictEqual(p1.plan.order, first.map((event) => event.eventId));

  const second = [
    makeEvent({ writerId: w1, seq: 3, ctx: { [w1]: 2 }, op: { kind: 'assert-note', target: 'note:3', value: 'three' } }),
  ];
  const p2 = kernel.mergeKernel(base, second);
  for (const id of first.map((event) => event.eventId)) {
    assert.strictEqual(p2.plan.order.indexOf(id), -1, 'replayed events must not be re-appended');
  }
  assert.deepStrictEqual(p2.plan.order, [second[0].eventId]);
  const block = p2.plan.actions[0].details.block;
  assert.strictEqual(block, 'T3', 'T number follows the writer seq, never reused or regressed');
});

// ── P8 跨 clone ──────────────────────────────────────────────────────────────

test('P8 cross-clone: merging A then B and B then A converges to the same state and conflicts', () => {
  const w1 = writer(1);
  const w2 = writer(2);
  const cloneA = [
    makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:a', value: 'from A' } }),
  ];
  const cloneB = [
    makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-note', target: 'note:b', value: 'from B' } }),
  ];
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const full = kernel.mergeKernel(base, cloneA.concat(cloneB));
  const firstA = kernel.mergeKernel(base, cloneA);
  const firstB = kernel.mergeKernel(base, cloneB);

  // 两 clone 各自先合并自己的分片，再收到完整事件集合：最终结果与一次合并一致。
  const afterA = kernel.mergeKernel(base, cloneA.concat(cloneB));
  const afterB = kernel.mergeKernel(base, cloneB.concat(cloneA));
  for (const result of [afterA, afterB]) {
    assert.strictEqual(result.plan.planId, full.plan.planId);
    assert.strictEqual(stateJson(result.state), stateJson(full.state));
    assert.strictEqual(canonicalJson(result.conflicts), canonicalJson(full.conflicts));
  }
  assert.ok(firstA.state.notes['note:a']);
  assert.strictEqual(firstA.state.notes['note:b'], undefined, 'clone A cannot see B before merge');
  assert.ok(firstB.state.notes['note:b']);
  assert.strictEqual(firstB.state.notes['note:a'], undefined, 'clone B cannot see A before merge');
});

// ── P9 分片分区 ──────────────────────────────────────────────────────────────

test('P9 shard partitions: 1/2/4/8 chunkings of the same event set are byte-identical', () => {
  const events = mixedEvents();
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const reference = kernel.mergeKernel(base, events);
  const random = rng(7);
  for (const parts of [1, 2, 4, 8]) {
    const chunks = Array.from({ length: parts }, () => []);
    events.forEach((event, index) => chunks[index % parts].push(event));
    // 每个分片内部打乱，再按不同分片顺序拼接；集合语义下结果必须相同。
    const reordered = shuffle(chunks, random).reduce((acc, chunk) => acc.concat(shuffle(chunk, random)), []);
    const result = kernel.mergeKernel(base, reordered);
    assert.strictEqual(result.plan.planId, reference.plan.planId, 'partition ' + parts + ' changed planId');
    assert.strictEqual(result.proof.outputDigest, reference.proof.outputDigest, 'partition ' + parts + ' changed outputDigest');
    assert.strictEqual(stateJson(result.state), stateJson(reference.state));
  }
});

// ── P10 不变量 ───────────────────────────────────────────────────────────────

test('P10 invariants: retracted claims stay retracted, conflicts are explicit and inputs are untouched', () => {
  const w1 = writer(1);
  const w2 = writer(2);
  const target = 'claim:inv';
  const retract = makeEvent({ writerId: w1, seq: 1, ctx: {}, op: { kind: 'retract', target, value: null } });
  const assertAfter = makeEvent({ writerId: w2, seq: 1, ctx: {}, op: { kind: 'assert-claim', target, value: { text: 'revived?', strength: 'inferred' } } });
  const evidence = makeEvent({ writerId: w2, seq: 2, ctx: { [w2]: 1 }, op: { kind: 'add-evidence', target, value: { polarity: 'support', strength: 'weak' }, evidence: ['log.md#T1'] } });
  const events = [retract, assertAfter, evidence];
  const before = canonicalJson(events);
  const result = mergeAll(events);

  // INV-2：撤回后目标保持 retracted，并发断言/证据不能把它变成支持结论。
  assert.ok(result.state.retracted[target], 'retract tombstone must exist');
  assert.strictEqual(result.state.retracted[target].eventId, retract.eventId);
  const retractConflicts = result.conflicts.filter((c) => c.kind === 'retract-vs-assert');
  assert.ok(retractConflicts.length >= 1, 'concurrent assert/evidence against a retract must be explicit');
  for (const conflict of retractConflicts) {
    assert.strictEqual(conflict.resolution, 'auto-retract-wins');
    assert.ok(conflict.witnessEventIds.indexOf(retract.eventId) !== -1);
    assert.ok(conflict.witnessEventIds.length >= 2);
  }
  // INV-4 / D5：内核不改写输入事件。
  assert.strictEqual(canonicalJson(events), before, 'kernel must not mutate input events');
  // 每个冲突都有可解释的 witness，且 witness 属于输入集合。
  const inputIds = new Set(events.map((event) => event.eventId));
  for (const conflict of result.conflicts) {
    assert.ok(conflict.witnessEventIds.length >= 2);
    for (const id of conflict.witnessEventIds) assert.ok(inputIds.has(id), 'witness must come from input');
    assert.ok(kernel.CONFLICT_RESOLUTIONS.indexOf(conflict.resolution) !== -1);
  }
  assert.ok(result.proof.ruleTrace.every((entry) => kernel.RULE_NAMES.indexOf(entry.rule) !== -1));
});

// ── P11 检查点等价 ───────────────────────────────────────────────────────────

test('P11 checkpoint equivalence: checkpoint metadata does not change the merged state or conflicts', () => {
  const events = mixedEvents();
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const full = kernel.mergeKernel(base, events);
  const pocketDir = tmpProject('merge-p11');

  const frontier = journal.frontierOf(events);
  const checkpoint = ledger.appendCheckpoint(pocketDir, {
    coveredFrontier: frontier,
    shardDigest: journal.shardDigest(events),
    resolved: full.state.resolved,
    openConflicts: full.conflicts.map((conflict) => conflict.conflictId),
    tombstones: events.filter((event) => event.op.kind === 'retract').map((event) => ({ eventId: event.eventId, target: event.op.target })),
  });
  assert.strictEqual(checkpoint.schema, 'journal-checkpoint/v1');
  assert.strictEqual(ledger.frontierCovers(checkpoint.coveredFrontier, frontier), true);
  assert.strictEqual(ledger.frontierCovers(checkpoint.coveredFrontier, { [writer(1)]: 99 }), false);
  const verified = ledger.verifyCheckpoints(pocketDir);
  assert.strictEqual(verified.ok, true, verified.reason);
  assert.strictEqual(verified.count, 1);
  assert.strictEqual(verified.head, checkpoint.hash);

  // 以检查点 frontier 为基线（换一个基线摘要，避免把「已合并事件」误判成隐瞒依赖）重放全量事件：
  // 状态与未决冲突必须与无检查点合并逐字节一致。
  const checkpointed = kernel.mergeKernel(
    { snapshotDigest: OTHER_BASE, frontier: checkpoint.coveredFrontier, seen: [] },
    events
  );
  assert.strictEqual(stateJson(checkpointed.state), stateJson(full.state));
  assert.strictEqual(canonicalJson(checkpointed.conflicts), canonicalJson(full.conflicts));
  assert.strictEqual(checkpointed.proof.outputDigest, full.proof.outputDigest);

  // 检查点被篡改必须被发现。
  const file = ledger.checkpointPath(pocketDir);
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const tampered = JSON.parse(lines[0]);
  tampered.coveredFrontier = { [writer(1)]: 999 };
  fs.writeFileSync(file, JSON.stringify(tampered) + '\n', 'utf8');
  const broken = ledger.verifyCheckpoints(pocketDir);
  assert.strictEqual(broken.ok, false);
  assert.strictEqual(broken.code, 'LEDGER_INVALID');
});

// ── P12 证明可重放 + 账本链 ──────────────────────────────────────────────────

test('P12 proof replay: proofs replay to the same outputDigest and the merge ledger chain verifies', () => {
  const events = mixedEvents();
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const result = kernel.mergeKernel(base, events);
  const proof = result.proof;

  assert.strictEqual(proof.schema, 'merge-proof/v1');
  assert.strictEqual(proof.kernelVersion, 'merge-kernel/1');
  const replay = kernel.verifyMergeProof(proof, { base, events });
  assert.strictEqual(replay.ok, true, replay.reason);
  assert.strictEqual(replay.proof.outputDigest, proof.outputDigest);

  // 自洽性校验：篡改 outputDigest 并重算 proofDigest 后，重放必须报 REPLAY_MISMATCH。
  const tampered = JSON.parse(JSON.stringify(proof));
  tampered.outputDigest = 'sha256:' + 'f'.repeat(64);
  const without = Object.assign({}, tampered);
  delete without.proofDigest;
  tampered.proofDigest = kernel.digestOf(without);
  const mismatch = kernel.verifyMergeProof(tampered, { base, events });
  assert.strictEqual(mismatch.ok, false);
  assert.strictEqual(mismatch.code, 'REPLAY_MISMATCH');

  // 账本链：genesis → 两条记录，链头可核。
  const pocketDir = tmpProject('merge-p12');
  assert.strictEqual(ledger.ledgerHead(pocketDir), null);
  const e1 = ledger.appendMergeLedger(pocketDir, {
    planId: result.plan.planId,
    proofDigest: proof.proofDigest,
    outputDigest: proof.outputDigest,
    appliedCount: result.plan.conservation.applied,
  });
  assert.strictEqual(e1.seq, 1);
  assert.strictEqual(e1.prevHash, ledger.GENESIS_HASH);
  const e2 = ledger.appendMergeLedger(pocketDir, {
    planId: 'plan_second',
    proofDigest: proof.proofDigest,
    outputDigest: proof.outputDigest,
    appliedCount: 0,
  });
  assert.strictEqual(e2.seq, 2);
  assert.strictEqual(e2.prevHash, e1.hash);
  assert.strictEqual(ledger.ledgerHead(pocketDir), e2.hash);
  const checked = ledger.verifyMergeLedger(pocketDir);
  assert.strictEqual(checked.ok, true, checked.reason);
  assert.strictEqual(checked.count, 2);

  // 账本任何一行被改，链校验必须失败（tamper-evident）。
  const file = ledger.mergeLedgerPath(pocketDir);
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const changed = JSON.parse(lines[0]);
  changed.appliedCount = 999;
  fs.writeFileSync(file, JSON.stringify(changed) + '\n' + lines.slice(1).join('\n') + '\n', 'utf8');
  const broken = ledger.verifyMergeLedger(pocketDir);
  assert.strictEqual(broken.ok, false);
  assert.strictEqual(broken.code, 'LEDGER_INVALID');
});
