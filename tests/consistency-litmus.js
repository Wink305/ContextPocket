'use strict';

/**
 * ContextPocket 4.0 M3 — 读一致性 litmus（consistency/v1）。
 *
 * 四种模式：
 *   committed（默认）：只读已合并快照；未合并事件 0 次进入 pack/capsule/search/preflight/图。
 *   own-writes：读己之写，仅限自己的分片；他人未合并事件不可见。
 *   causal：看到 e 就看到 e 的全部因果前驱（ctx 闭包）。
 *   bounded-stale(k)：最多落后 k 个合并批次，并显式报告滞后量。
 */

const path = require('path');
const { spawnSync } = require('child_process');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');

function runCli(args, dir) {
  return spawnSync(process.execPath, [CLI].concat(args, ['--dir', dir]), {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function ids(result) {
  return result.events.map((event) => event.eventId).sort();
}

test('consistency litmus: committed default hides unmerged events from inbox and every normal read', () => {
  const { pocketDir } = makePocket('litmus-committed');
  const keysDir = tmpProject('litmus-committed-keys');
  const agentA = 'ag_0000000000a1';
  const dispatched = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));

  const appended = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-note',
    target: 'note:luminous-ZQX_UNMERGED_A1',
    value: { text: 'luminous ZQX_UNMERGED_A1' },
    keysDir,
  });
  assert.strictEqual(appended.ok, true, JSON.stringify(appended));

  const committed = agentMerge.inbox(pocketDir, { consistency: 'committed' });
  assert.strictEqual(committed.ok, true);
  assert.strictEqual(committed.events.length, 0, 'unmerged events must not be committed');

  // 普通读（pack / search / preflight / graph）一律看不到未合并事件。
  for (const args of [
    ['pack', 'luminous', '--json'],
    ['search', 'luminous', '--json'],
    ['preflight', 'luminous', '--json'],
    ['graph', '--json'],
  ]) {
    const out = runCli(args, pocketDir);
    assert.strictEqual(out.stdout.indexOf('ZQX_UNMERGED_A1'), -1,
      args[0] + ' must not expose unmerged content: ' + out.stdout.slice(0, 400));
  }
});

test('consistency litmus: own-writes shows only the reader\'s own shard prefix', () => {
  const { pocketDir } = makePocket('litmus-own-writes');
  const keysDir = tmpProject('litmus-own-writes-keys');
  const agentA = 'ag_0000000000b1';
  const agentB = 'ag_0000000000b2';
  const a = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir });
  const b = agentMerge.dispatch(pocketDir, { agentId: agentB, role: 'implementer', keysDir });
  assert.strictEqual(a.ok && b.ok, true);

  const a1 = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:own-a1', value: 'A private observation', keysDir,
  });
  assert.strictEqual(a1.ok, true, JSON.stringify(a1));

  const viewA = agentMerge.inbox(pocketDir, { consistency: 'own-writes', capId: a.capId });
  assert.strictEqual(viewA.ok, true);
  assert.deepStrictEqual(ids(viewA), [a1.event.eventId], 'writer sees its own append');
  assert.strictEqual(viewA.reader, agentA);

  const viewB = agentMerge.inbox(pocketDir, { consistency: 'own-writes', agentId: agentB });
  assert.deepStrictEqual(ids(viewB), [], 'other agent must not see unmerged writes');

  const committed = agentMerge.inbox(pocketDir, { consistency: 'committed' });
  assert.deepStrictEqual(ids(committed), [], 'committed reader sees nothing before merge');

  // 合并后所有人可见，own-writes 不再额外增加事件。
  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  const afterB = agentMerge.inbox(pocketDir, { consistency: 'own-writes', agentId: agentB });
  assert.deepStrictEqual(ids(afterB), [a1.event.eventId]);
  const afterCommitted = agentMerge.inbox(pocketDir, { consistency: 'committed' });
  assert.deepStrictEqual(ids(afterCommitted), [a1.event.eventId]);
});

test('consistency litmus: causal mode closes over every ctx predecessor of every visible event', () => {
  const { pocketDir } = makePocket('litmus-causal');
  const keysDir = tmpProject('litmus-causal-keys');
  const agentA = 'ag_0000000000c1';
  const agentB = 'ag_0000000000c2';
  const a = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir });
  const b = agentMerge.dispatch(pocketDir, { agentId: agentB, role: 'implementer', keysDir });
  assert.strictEqual(a.ok && b.ok, true);

  const e1 = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:causal-e1', value: 'root observation', keysDir,
  });
  assert.strictEqual(e1.ok, true, JSON.stringify(e1));

  // B 的 e2 声明读过 A 的 e1：ctx[A] = 1。
  const e2 = agentMerge.append(pocketDir, {
    capId: b.capId, kind: 'assert-note', target: 'note:causal-e2', value: 'follow-up on e1',
    ctx: { [agentA]: 1 }, keysDir,
  });
  assert.strictEqual(e2.ok, true, JSON.stringify(e2));
  assert.strictEqual(journal.causalBefore(e1.event, e2.event), true, 'e1 ≺ e2');

  // own-writes 只看到自己的 e2，看不到它依赖的 e1 —— 这正是 causal 要补齐的缺口。
  const ownB = agentMerge.inbox(pocketDir, { consistency: 'own-writes', capId: b.capId });
  assert.deepStrictEqual(ids(ownB), [e2.event.eventId]);

  const causalB = agentMerge.inbox(pocketDir, { consistency: 'causal', capId: b.capId });
  assert.strictEqual(causalB.ok, true);
  assert.deepStrictEqual(ids(causalB), [e1.event.eventId, e2.event.eventId].sort(),
    'seeing e2 must also show its causal predecessor e1');

  // 闭包的一般性质：对每个可见事件，ctx 引用的全部前驱都可见。
  const visibleSet = new Set(ids(causalB));
  const all = journal.readAllEvents(pocketDir);
  for (const event of causalB.events) {
    for (const writerId of Object.keys(event.ctx || {})) {
      const upTo = event.ctx[writerId];
      for (const candidate of all) {
        if (candidate.writerId === writerId && candidate.seq <= upTo) {
          assert.ok(visibleSet.has(candidate.eventId),
            'visible event ' + event.eventId + ' is missing predecessor ' + candidate.eventId);
        }
      }
    }
  }

  // A 的视图不应被 B 的未合并事件污染：A 只看到自己的 e1（e2 不是 e1 的前驱）。
  const causalA = agentMerge.inbox(pocketDir, { consistency: 'causal', capId: a.capId });
  assert.deepStrictEqual(ids(causalA), [e1.event.eventId]);
});

test('consistency litmus: bounded-stale(k) lags at most k merge batches and reports the lag', () => {
  const { pocketDir } = makePocket('litmus-bounded-stale');
  const keysDir = tmpProject('litmus-bounded-stale-keys');
  const agentA = 'ag_0000000000d1';
  const agentB = 'ag_0000000000d2';
  const a = agentMerge.dispatch(pocketDir, { agentId: agentA, role: 'implementer', keysDir });
  const b = agentMerge.dispatch(pocketDir, { agentId: agentB, role: 'implementer', keysDir });
  assert.strictEqual(a.ok && b.ok, true);

  // 批次 1：A 的 e1 + B 的 e2（e2 因果依赖 e1）
  const e1 = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:batch1-a', value: 'batch one A', keysDir,
  });
  assert.strictEqual(e1.ok, true, JSON.stringify(e1));
  const e2 = agentMerge.append(pocketDir, {
    capId: b.capId, kind: 'assert-note', target: 'note:batch1-b', value: 'batch one B',
    ctx: { [agentA]: 1 }, keysDir,
  });
  assert.strictEqual(e2.ok, true, JSON.stringify(e2));
  let merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));

  // 批次 2：A 的 e3
  const e3 = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:batch2-a', value: 'batch two A', keysDir,
  });
  assert.strictEqual(e3.ok, true, JSON.stringify(e3));
  merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));

  // 批次 3：B 的 e4
  const e4 = agentMerge.append(pocketDir, {
    capId: b.capId, kind: 'assert-note', target: 'note:batch3-b', value: 'batch three B', keysDir,
  });
  assert.strictEqual(e4.ok, true, JSON.stringify(e4));
  merged = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));

  const latest = agentMerge.inbox(pocketDir, { consistency: 'committed' });
  assert.strictEqual(latest.events.length, 4);
  assert.strictEqual(latest.batch, 3);

  const fresh = agentMerge.inbox(pocketDir, { consistency: 'bounded-stale', k: 0 });
  assert.deepStrictEqual(ids(fresh), ids(latest));
  assert.deepStrictEqual(fresh.stale, { k: 0, batch: 3, currentBatch: 3, stale: 0 });

  const lag1 = agentMerge.inbox(pocketDir, { consistency: 'bounded-stale', k: 1 });
  assert.deepStrictEqual(ids(lag1), [e1.event.eventId, e2.event.eventId, e3.event.eventId].sort(),
    'k=1 must hide only the last merge batch');
  assert.deepStrictEqual(lag1.stale, { k: 1, batch: 2, currentBatch: 3, stale: 1 });
  assert.ok(lag1.stale.stale <= lag1.stale.k);

  const lag2 = agentMerge.inbox(pocketDir, { consistency: 'bounded-stale', k: 2 });
  assert.deepStrictEqual(ids(lag2), [e1.event.eventId, e2.event.eventId].sort());
  assert.deepStrictEqual(lag2.stale, { k: 2, batch: 1, currentBatch: 3, stale: 2 });

  const lagAll = agentMerge.inbox(pocketDir, { consistency: 'bounded-stale', k: 99 });
  assert.deepStrictEqual(ids(lagAll), []);
  assert.strictEqual(lagAll.stale.batch, 0);
  assert.ok(lagAll.stale.stale <= lagAll.stale.k, 'lag must never exceed k');

  assert.strictEqual(agentMerge.inbox(pocketDir, { consistency: 'nope' }).code, 'BAD_VALUE');
});
