'use strict';

/**
 * memory-lifecycle/v1（3.10 M1）
 *
 * 生命周期是只读派生视图：
 *   - Status（draft/active/stale/superseded/archived）与 Confidence（confirmed/inferred/disputed）分离；
 *   - 漂移六类原因码，每条都带依据；
 *   - mtime 变化不算漂移；不写任何 Markdown、不改图；
 *   - 相同快照 → 相同视图、相同顺序。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makeLinkedPocket, ROOT } = require('./harness');

const lifecycle = require(path.join(ROOT, 'lib', 'memory-lifecycle'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

const HASH_A = 'sha256:' + 'a'.repeat(64);
const HASH_B = 'sha256:' + 'b'.repeat(64);

function snapshotMarkdownHashes(pocketDir) {
  const out = {};
  for (const file of fs.readdirSync(pocketDir).sort()) {
    if (!file.endsWith('.md')) continue;
    out[file] = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(pocketDir, file))).digest('hex');
  }
  return out;
}

function entryOf(view, id) {
  return view.items.find((item) => item.id === id);
}

test('lifecycle: a real pocket view is read-only, deterministic, and passes its validator', () => {
  const { pocketDir } = makeLinkedPocket('lifecycle-real');
  const before = snapshotMarkdownHashes(pocketDir);

  const first = lifecycle.buildLifecycleView(pocketDir);
  const second = lifecycle.buildLifecycleView(pocketDir);

  assert.deepStrictEqual(lifecycle.validateLifecycleView(first), []);
  assert.strictEqual(first.schema, 'memory-lifecycle/v1');
  assert.strictEqual(first.readOnly, true);
  assert.strictEqual(first.summary.total, first.items.length);
  assert.ok(first.summary.claims > 0, 'linked pocket must expose Claim nodes');
  assert.strictEqual(first.summary.claims + first.summary.knowledge, first.summary.total);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(second)), 'same snapshot => identical view and order');
  assert.deepStrictEqual(snapshotMarkdownHashes(pocketDir), before, 'lifecycle view must never rewrite markdown');
});

test('lifecycle: time-expired / explicitly-superseded / conflict-unresolved / source-missing each get their own drift code', () => {
  const snapshot = {
    snapshotId: 'snap-test-1',
    sources: [{ path: 'log.md', sha256: HASH_A }],
    nodeGraph: {
      nodes: [
        { id: 'claim:expired', type: 'Claim', label: '到期决策', status: 'active', validTo: 100 },
        { id: 'claim:settled', type: 'Claim', label: '已结案', status: 'superseded', validTo: 100 },
        { id: 'claim:old', type: 'Claim', label: '被取代', status: 'active' },
        { id: 'claim:new', type: 'Claim', label: '取代者', status: 'active' },
        { id: 'claim:refuted', type: 'Claim', label: '有争议', status: 'active' },
        { id: 'claim:rival', type: 'Claim', label: '反驳者', status: 'active' },
        { id: 'claim:missing', type: 'Claim', label: '无来源', status: 'active', source: 'gone.md' },
        { id: 'claim:ok', type: 'Claim', label: '健康', status: 'active', source: 'log.md' },
        { id: 'event:k:K1', type: 'Event', label: '知识 K1', provenance: { legacyType: 'K', legacyId: 'k:K1' } },
      ],
      edges: [
        { from: 'claim:new', to: 'claim:old', type: 'supersedes' },
        { from: 'claim:rival', to: 'claim:refuted', type: 'refutes' },
      ],
    },
    legacyGraph: {
      nodes: [{ id: 'k:K1', type: 'K', status: 'active', confidence: 'disputed' }],
    },
  };

  const view = lifecycle.lifecycleViewFromSnapshot(snapshot, { asOf: 200 });
  assert.deepStrictEqual(lifecycle.validateLifecycleView(view), []);

  const expired = entryOf(view, 'claim:expired');
  assert.deepStrictEqual(expired.drift.map((d) => d.code), ['time-expired']);
  assert.strictEqual(expired.proposedStatus, 'stale');
  assert.strictEqual(expired.status, 'active', 'view reports, never mutates');

  assert.strictEqual(entryOf(view, 'claim:settled').drift.length, 0, 'already settled claim must not drift');

  const old = entryOf(view, 'claim:old');
  assert.deepStrictEqual(old.drift.map((d) => d.code), ['explicitly-superseded']);
  assert.strictEqual(old.proposedStatus, 'superseded');

  const refuted = entryOf(view, 'claim:refuted');
  assert.deepStrictEqual(refuted.drift.map((d) => d.code), ['conflict-unresolved']);
  assert.strictEqual(refuted.disputed, true);

  const missing = entryOf(view, 'claim:missing');
  assert.deepStrictEqual(missing.drift.map((d) => d.code), ['source-missing']);

  const ok = entryOf(view, 'claim:ok');
  assert.strictEqual(ok.drift.length, 0);

  const knowledge = entryOf(view, 'event:k:K1');
  assert.strictEqual(knowledge.kind, 'knowledge');
  assert.strictEqual(knowledge.noteId, 'K1');
  assert.strictEqual(knowledge.confidence, 'disputed');
  assert.strictEqual(knowledge.disputed, true);
  assert.ok(knowledge.drift.some((d) => d.code === 'conflict-unresolved'));

  assert.strictEqual(view.summary.drifted, 5);
  assert.strictEqual(view.summary.disputed, 2);
});

test('lifecycle: touching mtime without content changes triggers nothing', () => {
  const { pocketDir } = makeLinkedPocket('lifecycle-mtime');
  const before = lifecycle.buildLifecycleView(pocketDir);
  const logPath = path.join(pocketDir, 'log.md');
  const future = new Date(Date.now() + 86400000);
  fs.utimesSync(logPath, future, future);
  const after = lifecycle.buildLifecycleView(pocketDir);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(after)), JSON.parse(JSON.stringify(before)),
    'mtime is not evidence: no drift may be reported from a timestamp touch alone');
});

test('lifecycle: source-changed needs a baseline hash and is cleared by newer support events', () => {
  const baseSnapshot = {
    snapshotId: 'snap-base',
    sources: [{ path: 'log.md', sha256: HASH_B }],
    nodeGraph: {
      nodes: [
        { id: 'claim:c1', type: 'Claim', label: '缓存策略', status: 'active', source: 'log.md' },
        { id: 'event:T1', type: 'Event', label: '旧支持', occurredAt: 120 },
        { id: 'event:T9', type: 'Event', label: '新支持', occurredAt: 180 },
      ],
      edges: [{ from: 'event:T1', to: 'claim:c1', type: 'supports' }],
    },
    legacyGraph: { nodes: [] },
  };
  const baseline = { sourceHashes: { 'log.md': HASH_A }, asOf: 150 };

  const changed = lifecycle.lifecycleViewFromSnapshot(baseSnapshot, { asOf: 200, baseline });
  assert.ok(entryOf(changed, 'claim:c1').drift.some((d) => d.code === 'source-changed'),
    'hash changed and only an older support event exists => source-changed');

  const withNewerSupport = JSON.parse(JSON.stringify(baseSnapshot));
  withNewerSupport.nodeGraph.edges.push({ from: 'event:T9', to: 'claim:c1', type: 'supports' });
  const cleared = lifecycle.lifecycleViewFromSnapshot(withNewerSupport, { asOf: 200, baseline });
  assert.strictEqual(entryOf(cleared, 'claim:c1').drift.filter((d) => d.code === 'source-changed').length, 0,
    'a newer support event clears source-changed');

  const noBaseline = lifecycle.lifecycleViewFromSnapshot(baseSnapshot, { asOf: 200 });
  assert.strictEqual(entryOf(noBaseline, 'claim:c1').drift.filter((d) => d.code === 'source-changed').length, 0,
    'without a baseline we stay silent instead of guessing');
});

test('lifecycle: stale relations from the caller map to relation-stale', () => {
  const snapshot = {
    snapshotId: 'snap-rel',
    sources: [],
    nodeGraph: {
      nodes: [{ id: 'claim:c1', type: 'Claim', label: 'x', status: 'active' }],
      edges: [],
    },
    legacyGraph: { nodes: [] },
  };
  const view = lifecycle.lifecycleViewFromSnapshot(snapshot, {
    asOf: 10,
    relations: [{ from: 'claim:c1', to: 'claim:other', status: 'stale', reason: 'file moved' }],
  });
  const item = entryOf(view, 'claim:c1');
  assert.deepStrictEqual(item.drift.map((d) => d.code), ['relation-stale']);
  assert.ok(item.drift[0].detail.includes('file moved'));
});

test('lifecycle: baseline accepts snapshot sources shape and view-level missingSources is reported', () => {
  const { pocketDir } = makeLinkedPocket('lifecycle-baseline');
  const snapshot = createSnapshot(pocketDir);
  const baseline = { sources: snapshot.sources.concat([{ path: 'retired.md', sha256: HASH_A }]) };
  const view = lifecycle.lifecycleViewFromSnapshot(snapshot, { baseline });
  assert.deepStrictEqual(view.missingSources, ['retired.md']);
  assert.strictEqual(view.baseline.files, snapshot.sources.length + 1);
  assert.strictEqual(view.snapshotId, snapshot.snapshotId || (snapshot.identity && snapshot.identity.snapshotId) || view.snapshotId);
});

test('lifecycle: parseAsOf handles epoch days and ISO dates, unknown drift codes are rejected', () => {
  assert.strictEqual(lifecycle.parseAsOf(1234), 1234);
  assert.strictEqual(lifecycle.parseAsOf('2026-11-01'), require(path.join(ROOT, 'lib', 'graph-primitives')).toEpochDay('2026-11-01'));
  assert.strictEqual(lifecycle.parseAsOf(null), null);

  const broken = {
    schema: 'memory-lifecycle/v1',
    asOf: 1,
    readOnly: true,
    summary: { total: 1 },
    items: [{ id: 'claim:x', drift: [{ code: 'made-up-code', detail: 'nope' }] }],
  };
  assert.ok(lifecycle.validateLifecycleView(broken).some((e) => e.code === 'UNKNOWN_CODE'));
});