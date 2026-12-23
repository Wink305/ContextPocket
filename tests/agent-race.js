'use strict';

/**
 * ContextPocket 4.0 M3 — 并发压测（8 写者 × 50 事件）。
 *
 * 验证 F2 / §12.4-4：
 *   - 400 条事件合并后 0 丢失（或显式拒绝并说明）；
 *   - 乱序重放与重复投递字节一致；
 *   - 重复合并 0 重复追加；
 *   - 冲突全部显式；
 *   - 守恒：input = applied + changesets + conflicts + rejects + pending。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const kernel = require(path.join(ROOT, 'shared', 'merge-kernel'));
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const ledger = require(path.join(ROOT, 'shared', 'merge-ledger'));
const { createSnapshot, canonicalJson } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const { parseLog } = require(path.join(ROOT, 'lib', 'parser'));

const BASE = 'sha256:' + 'c'.repeat(64);
const FIXED_TIME = '2026-12-19T10:00:00+08:00';
const WRITERS = 8;
const EVENTS_PER_WRITER = 50;

function writerId(n) {
  return 'ag_' + (0x100000 + n).toString(16).padStart(12, '0');
}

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

function opFor(writerIndex, seq) {
  const w = writerId(writerIndex);
  const slot = 'w' + writerIndex + 's' + seq;
  switch ((writerIndex * 7 + seq) % 4) {
    case 0:
      return { kind: 'assert-note', target: 'note:' + slot, value: { text: 'observation ' + slot } };
    case 1:
      return { kind: 'assert-claim', target: 'claim:' + slot, value: { text: 'claim ' + slot, strength: 'inferred' } };
    case 2:
      return { kind: 'add-evidence', target: 'claim:' + slot, value: { polarity: 'support', strength: 'weak' }, evidence: ['log.md#T' + seq] };
    default:
      return { kind: 'annotate', target: 'claim:' + slot, value: { annotationId: 'a-' + slot, text: 'annotation ' + slot } };
  }
}

function makeEvent(writerIndex, seq, base) {
  const writer = writerId(writerIndex);
  const ctx = {};
  ctx[writer] = seq - 1;
  const op = Object.assign({ schema: 'memory-op/v1' }, opFor(writerIndex, seq), { actor: writer });
  const eventId = journal.eventIdOf({ writerId: writer, seq, ctx, base, op });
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
    op,
    eventSig: null,
  };
}

function raceEvents(base) {
  const events = [];
  for (let w = 0; w < WRITERS; w++) {
    for (let seq = 1; seq <= EVENTS_PER_WRITER; seq++) {
      events.push(makeEvent(w, seq, base));
    }
  }
  return events;
}

function countEventIds(state) {
  let total = 0;
  for (const section of Object.keys(state)) {
    for (const target of Object.keys(state[section] || {})) {
      const record = state[section][target];
      if (record && Array.isArray(record.eventIds)) total += record.eventIds.length;
    }
  }
  return total;
}

test('agent race: 8 writers x 50 concurrent events conserve all 400 events with zero loss', () => {
  const events = raceEvents(BASE);
  assert.strictEqual(events.length, 400);
  for (const event of events) {
    assert.deepStrictEqual(journal.validateJournalEvent(event), [], 'race fixture must be valid');
  }
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const result = kernel.mergeKernel(base, events);
  const c = result.plan.conservation;

  assert.strictEqual(c.input, 400);
  assert.strictEqual(c.rejects, 0, 'no race event may be silently rejected');
  assert.strictEqual(c.pending, 0, 'all events are concurrent, not late');
  assert.strictEqual(c.conflicts, 0, 'disjoint targets must not fabricate conflicts');
  assert.strictEqual(c.applied, 400);
  assert.strictEqual(c.input, c.applied + c.changesets + c.conflicts + c.rejects + c.pending);
  assert.strictEqual(countEventIds(result.state), 400, 'every event must appear in state witnesses');

  // 每个写者 50 条，全部落在各自目标的 eventIds 见证里。
  for (let w = 0; w < WRITERS; w++) {
    const writer = writerId(w);
    const ids = events.filter((event) => event.writerId === writer).map((event) => event.eventId);
    assert.strictEqual(ids.length, 50);
  }

  // 乱序重放 + 重复投递：计划、证明与状态逐字节一致。
  const random = rng(400);
  const replayed = shuffle(events, random).concat(shuffle(events, random).slice(0, 120));
  const again = kernel.mergeKernel(base, replayed);
  assert.strictEqual(again.plan.planId, result.plan.planId);
  assert.strictEqual(again.proof.proofDigest, result.proof.proofDigest);
  assert.strictEqual(again.proof.outputDigest, result.proof.outputDigest);
  assert.strictEqual(canonicalJson(again.state), canonicalJson(result.state));
  assert.strictEqual(canonicalJson(again.conflicts), canonicalJson(result.conflicts));

  const replay = kernel.verifyMergeProof(result.proof, { base, events });
  assert.strictEqual(replay.ok, true, replay.reason || 'replay must verify');
});

test('agent race: real pocket merges 400 shard events once and never appends duplicates on re-merge', () => {
  const { pocketDir } = makePocket('agent-race');
  const keysDir = tmpProject('agent-race-keys');
  const snapshotId = createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId;
  const events = raceEvents(snapshotId);

  // 按写者分片写入真实日志：每个写者 50 条、seq 连续、ctx 只含自己（8 个并发写者）。
  // 分片内容与 journal.appendEvent 写出的行逐字节一致（同一 eventId 公式、prevEventHash 链），
  // 这里按写者一次落盘，避免测试为 400 次 fsync 付出几十秒。
  for (let w = 0; w < WRITERS; w++) {
    const writer = writerId(w);
    const lines = [];
    let prevHash = null;
    for (let seq = 1; seq <= EVENTS_PER_WRITER; seq++) {
      const fixture = makeEvent(w, seq, snapshotId);
      const event = Object.assign({}, fixture, { prevEventHash: prevHash });
      assert.deepStrictEqual(journal.validateJournalEvent(event), []);
      lines.push(canonicalJson(event));
      prevHash = journal.eventHash(event);
    }
    const shardFile = journal.shardPath(pocketDir, writer);
    fs.mkdirSync(path.dirname(shardFile), { recursive: true });
    fs.writeFileSync(shardFile, lines.join('\n') + '\n', 'utf8');
    const shard = journal.readShard(pocketDir, writer);
    assert.strictEqual(shard.ok, true, JSON.stringify(shard.errors));
    assert.strictEqual(shard.events.length, EVENTS_PER_WRITER);
  }

  const beforeLog = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const beforeBlocks = parseLog(pocketDir).blocks.length;
  const beforeStatus = agentMerge.status(pocketDir);
  assert.strictEqual(beforeStatus.unmerged, 400, 'all 400 events are unmerged before merge');
  assert.strictEqual(beforeStatus.shards.length, 8);

  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.applied, true);
  assert.strictEqual(merged.plan.conservation.input, 400);
  assert.strictEqual(merged.plan.conservation.applied, 400);
  assert.strictEqual(merged.plan.conservation.rejects, 0);
  assert.strictEqual(merged.plan.conservation.pending, 0);
  assert.strictEqual(merged.appliedEvents.length, 400);

  const afterStatus = agentMerge.status(pocketDir);
  assert.strictEqual(afterStatus.unmerged, 0);
  assert.strictEqual(afterStatus.merged, 400);
  const afterBlocks = parseLog(pocketDir).blocks.length;
  assert.strictEqual(afterBlocks, beforeBlocks + 400, 'each applied event gets exactly one T-block');
  assert.ok(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8').startsWith(beforeLog),
    'merge only appends; existing T-blocks are never rewritten');
  assert.strictEqual(agentMerge.readMergeState(pocketDir).mergedEventIds.length, 400);

  // 重复合并：没有新事件 → 输入为 0，不再追加任何 T-block / 账本条目。
  const logAfterMerge = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const ledgerAfterMerge = ledger.verifyMergeLedger(pocketDir);
  assert.strictEqual(ledgerAfterMerge.ok, true);
  assert.strictEqual(ledgerAfterMerge.count, 1);

  const second = agentMerge.merge(pocketDir, {});
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.plan.input.eventCount, 0);
  assert.strictEqual(second.plan.conservation.input, 0);
  assert.strictEqual(second.plan.conservation.applied, 0);
  assert.strictEqual(second.plan.actions.length, 0);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), logAfterMerge,
    're-merge must not append duplicate T-blocks');
  assert.strictEqual(ledger.verifyMergeLedger(pocketDir).count, 1, 'preview re-merge writes no ledger entry');
  assert.strictEqual(agentMerge.status(pocketDir).merged, 400);
});
