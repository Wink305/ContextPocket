'use strict';

/**
 * ContextPocket 4.0 M6 — 账本导出/离线验证、签名默认与 Hai 地基套件
 *
 * 验收口径：
 *   - 三类账本（merge/frames/review）与相关链（revocations/leases/checkpoints）写入哈希链；
 *   - ledger-bundle/v1 导出默认 Ed25519 签名，--no-sign 显式 unsigned（signature:null）；
 *   - 离线 verifyLedgerBundle 不读口袋目录：逐账本篡改、摘要/签名/钉住检查点全部可检出；
 *   - 检查点、撤销条目、账本包签名默认开启；无检查点时无法发现尾部截断/整体回滚（如实边界）；
 *   - Hai 地基：merge/conflicts 的 committer 必须是 human 且具 owner/reviewer 角色；
 *     hub-ready 目录（inbox/agents/ + 各账本固定路径）齐全；
 *   - CLI `agent audit --export/--verify` 与 MCP `context_pocket_agent` 复用同一路径与退出码。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { assert, test, makePocket, makeLinkedPocket, tmpProject, ROOT } = require('./harness');

const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const ledgerBundle = require(path.join(ROOT, 'shared', 'ledger-bundle'));
const mergeLedger = require(path.join(ROOT, 'shared', 'merge-ledger'));
const actorLib = require(path.join(ROOT, 'shared', 'actor'));
const sessionKernel = require(path.join(ROOT, 'shared', 'session-kernel'));
const { prepareChangeSet, applyChangeSet } = require(path.join(ROOT, 'shared', 'memory-changeset'));
const { canonicalJson } = require(path.join(ROOT, 'shared', 'memory-snapshot'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const MCP = path.join(ROOT, 'mcp-server.js');

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function localHumanId() {
  return 'human_' + sha256Hex('local-owner').slice(0, 8);
}

function makeActor(pocketDir, keysDir, roles, actorId) {
  const id = actorId || ('human_' + crypto.randomBytes(4).toString('hex'));
  const key = actorLib.loadOrCreateKey(id, { keysDir });
  const actor = actorLib.createActor({
    actorId: id,
    kind: 'human',
    displayName: 'Test ' + roles.join('-'),
    roles,
    trustDomain: 'td:local',
  }, { privateKey: key.privateKey });
  const dir = path.join(pocketDir, '.contextpocket', 'actors');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(actor, null, 2) + '\n');
  return { actor, key };
}

function agentIdOf(ch) {
  return 'ag_' + ch.repeat(12);
}

function buildFullBundle(tag) {
  const { projectDir, pocketDir } = makeLinkedPocket(tag);
  const keysDir = tmpProject(tag + '-keys');
  const a = agentIdOf('a');
  const b = agentIdOf('b');
  const dA = agentMerge.dispatch(pocketDir, { agentId: a, role: 'implementer', keysDir });
  const dB = agentMerge.dispatch(pocketDir, { agentId: b, role: 'implementer', keysDir });
  assert.strictEqual(dA.ok, true, JSON.stringify(dA));
  assert.strictEqual(dB.ok, true, JSON.stringify(dB));
  assert.ok(fs.existsSync(path.join(pocketDir, 'inbox', 'agents')), 'dispatch creates hub inbox/agents/');

  assert.strictEqual(agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-note', target: 'note:a', value: 'A note', keysDir }).ok, true);
  assert.strictEqual(agentMerge.append(pocketDir, { capId: dB.capId, kind: 'assert-note', target: 'note:b', value: 'B note', keysDir }).ok, true);
  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.ok(merged.checkpoint && merged.checkpoint.signature, 'merge checkpoint is signed by default');
  assert.strictEqual(mergeLedger.verifyCheckpointSignature(merged.checkpoint).ok, true);

  const frame = sessionKernel.checkpoint(pocketDir, { projectDir, goal: 'M6 ledger frame', record: true });
  assert.strictEqual(frame.recorded, true, 'session checkpoint records a capsule');
  const resumed = sessionKernel.resume(pocketDir, { taskId: frame.taskId, record: true });
  assert.strictEqual(resumed.ok, true, JSON.stringify(resumed));

  const state = fs.readFileSync(path.join(pocketDir, 'state.md'), 'utf8');
  const marker = state.split(/\r?\n/).find((line) => line.trim() && !line.startsWith('#'));
  assert.ok(marker, 'state.md marker line');
  const changeSet = prepareChangeSet(pocketDir, [{
    id: 'm6-state',
    file: 'state.md',
    before: marker,
    after: marker + ' — M6 reviewed',
    rationale: 'Record reviewed state change for ledger bundle test.',
    evidence: ['log.md#T1'],
  }], { id: 'cs-m6' });
  const applied = applyChangeSet(pocketDir, changeSet, ['m6-state']);
  assert.strictEqual(applied.appliedIds.length, 1);

  const revoked = agentMerge.capRevoke(pocketDir, { capId: dB.capId, reason: 'done', keysDir });
  assert.strictEqual(revoked.ok, true, JSON.stringify(revoked));
  assert.ok(revoked.revocation.signature, 'revocation is signed by default');

  const exported = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir });
  assert.strictEqual(exported.ok, true, JSON.stringify(exported));
  return { projectDir, pocketDir, keysDir, merged, frame, revoked, exported };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function codesOf(result, scope) {
  return (result.errors || []).filter((e) => !scope || e.scope === scope).map((e) => e.code);
}

function expectError(result, scope, code, label) {
  assert.strictEqual(result.ok, false, label + ' must fail');
  assert.ok(codesOf(result, scope).includes(code), label + ' expected ' + scope + '/' + code + ': ' + JSON.stringify(result.errors));
}

function recomputeDigest(bundle) {
  return 'sha256:' + sha256Hex(canonicalJson({ schema: bundle.schema, createdAt: bundle.createdAt, ledgers: bundle.ledgers }));
}

// ── 1. 导出与离线验证 ───────────────────────────────────────────────────────

test('ledger bundle: exports merge/frames/review/revocations/leases/checkpoints chains and verifies offline pinned', () => {
  const { pocketDir, keysDir, merged, exported } = buildFullBundle('m6-ledger-full');
  const bundle = exported.bundle;
  assert.strictEqual(exported.signed, true);
  assert.strictEqual(exported.trust, 'self-signed');
  assert.deepStrictEqual(exported.counts, { merge: 1, frames: 1, review: 1, revocations: 1, leases: 2, checkpoints: 1 });
  assert.strictEqual(bundle.schema, 'ledger-bundle/v1');
  assert.match(bundle.digest, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(bundle.signature.alg, 'Ed25519');
  assert.strictEqual(bundle.signature.keyId, actorLib.keyIdOfPublicKey(bundle.signature.publicKey));

  const pub = bundle.signature.publicKey;
  const pinned = ledgerBundle.verifyLedgerBundle(bundle, { key: pub });
  assert.strictEqual(pinned.ok, true, JSON.stringify(pinned.errors));
  assert.strictEqual(pinned.trust, 'pinned');
  assert.strictEqual(pinned.okForTrust, true);
  assert.strictEqual(ledgerBundle.exitCodeFor(pinned), 0);
  for (const key of ledgerBundle.LEDGER_KEYS) {
    assert.strictEqual(pinned.ledgers[key].ok, true, key + ' ledger ok');
    assert.strictEqual(pinned.ledgers[key].count, exported.counts[key], key + ' count');
  }
  assert.strictEqual(pinned.ledgers.checkpoints.signed, 1);
  assert.strictEqual(pinned.ledgers.checkpoints.unsigned, 0);
  assert.strictEqual(pinned.ledgers.revocations.signed, 1);
  assert.strictEqual(pinned.ledgers.revocations.epoch, 1);

  const unpinned = ledgerBundle.verifyLedgerBundle(bundle);
  assert.strictEqual(unpinned.ok, true);
  assert.strictEqual(unpinned.trust, 'self-signed');
  assert.strictEqual(unpinned.okForTrust, false);
  assert.strictEqual(ledgerBundle.exitCodeFor(unpinned), 2);

  const withCheckpoint = ledgerBundle.verifyLedgerBundle(bundle, { key: pub, checkpoint: merged.checkpoint });
  assert.strictEqual(withCheckpoint.ok, true, JSON.stringify(withCheckpoint.errors));
  assert.deepStrictEqual(withCheckpoint.checkpoint, { pinned: 1, matched: 1 });

  // 离线：写到干净目录，不依赖口袋目录也能读回验证。
  const clean = tmpProject('m6-ledger-clean-');
  const file = path.join(clean, 'bundle.json');
  const again = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir, out: file });
  assert.strictEqual(again.ok, true, JSON.stringify(again));
  const readBack = ledgerBundle.verifyLedgerBundle(ledgerBundle.readBundleFile(file), { key: pub, checkpoint: merged.checkpoint });
  assert.strictEqual(readBack.ok, true, JSON.stringify(readBack.errors));
  assert.strictEqual(readBack.trust, 'pinned');

  const audit = agentMerge.audit(pocketDir);
  assert.strictEqual(audit.ok, true, JSON.stringify(audit.issues));
  assert.strictEqual(audit.checks.framesLedger, true);
  assert.strictEqual(audit.checks.leasesLedger, true);
  assert.strictEqual(audit.checks.reviewLedger, true);
  assert.strictEqual(audit.checks.revocations, true);
  assert.strictEqual(audit.checks.checkpoints, true);
  assert.strictEqual(audit.checks.hubReady, true);
  assert.strictEqual(audit.hubReady.ready, true);
  assert.strictEqual(audit.summary.mergeLedgerEntries, 1);
  assert.strictEqual(audit.summary.framesLedgerEntries, 1);
  assert.strictEqual(audit.summary.leasesLedgerEntries, 2);
  assert.strictEqual(audit.summary.reviewLedgerEntries, 1);
  assert.strictEqual(audit.summary.signedCheckpoints, 1);
  assert.strictEqual(audit.summary.unsignedCheckpoints, 0);
});

// ── 2. 显式 unsigned ────────────────────────────────────────────────────────

test('ledger bundle: --no-sign checkpoints, revocations and bundles are explicit unsigned and never trusted', () => {
  const { pocketDir } = makeLinkedPocket('m6-ledger-unsigned');
  const keysDir = tmpProject('m6-ledger-unsigned-keys');
  const a = agentIdOf('c');
  const d = agentMerge.dispatch(pocketDir, { agentId: a, role: 'implementer', keysDir });
  assert.strictEqual(d.ok, true);
  assert.strictEqual(agentMerge.append(pocketDir, { capId: d.capId, kind: 'assert-note', target: 'note:u', value: 'unsigned path', keysDir }).ok, true);
  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, noSign: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(merged.checkpoint, 'signature'), true, 'explicit signature field');
  assert.strictEqual(merged.checkpoint.signature, null, '--no-sign records signature:null');
  const cpSig = mergeLedger.verifyCheckpointSignature(merged.checkpoint);
  assert.strictEqual(cpSig.ok, false);
  assert.strictEqual(cpSig.code, 'UNSIGNED');

  const revoked = agentMerge.capRevoke(pocketDir, { capId: d.capId, reason: 'unsigned', noSign: true, keysDir });
  assert.strictEqual(revoked.ok, true, JSON.stringify(revoked));
  assert.strictEqual(revoked.revocation.signature, null);

  const exported = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir, noSign: true });
  assert.strictEqual(exported.ok, true);
  assert.strictEqual(exported.signed, false);
  assert.strictEqual(exported.trust, 'unsigned');
  assert.strictEqual(exported.bundle.signature, null);
  const verified = ledgerBundle.verifyLedgerBundle(exported.bundle);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified.errors));
  assert.strictEqual(verified.signed, false);
  assert.strictEqual(verified.trust, 'unsigned');
  assert.strictEqual(verified.okForTrust, false);
  assert.strictEqual(ledgerBundle.exitCodeFor(verified), 2);
  assert.strictEqual(verified.ledgers.checkpoints.unsigned, 1);
  assert.strictEqual(verified.ledgers.checkpoints.signed, 0);
  assert.strictEqual(verified.ledgers.revocations.unsigned, 1);
  assert.strictEqual(verified.ledgers.revocations.signed, 0);

  const audit = agentMerge.audit(pocketDir);
  assert.strictEqual(audit.ok, true, JSON.stringify(audit.issues));
  assert.strictEqual(audit.summary.signedCheckpoints, 0);
  assert.strictEqual(audit.summary.unsignedCheckpoints, 1);
});

// ── 3. 逐账本篡改与检查点钉住 ────────────────────────────────────────────────

test('ledger bundle: per-ledger tampering, digest/signature tampering and checkpoint pinning are rejected', () => {
  const { exported, merged } = buildFullBundle('m6-ledger-tamper');
  const bundle = exported.bundle;
  const pub = bundle.signature.publicKey;

  const entryMutations = [
    ['merge', (b) => { b.ledgers.merge.entries[0].appliedCount += 1; }, 'BAD_HASH'],
    ['merge', (b) => { b.ledgers.merge.entries[0].hash = 'sha256:' + '0'.repeat(64); }, 'BAD_HASH'],
    ['merge', (b) => { b.ledgers.merge.entries[0].prevHash = 'sha256:' + '1'.repeat(64); }, 'BAD_PREV'],
    ['merge', (b) => { b.ledgers.merge.entries[0].seq = 2; }, 'BAD_SEQ'],
    ['frames', (b) => { b.ledgers.frames.entries[0].frameId = 'frame_tampered'; }, 'BAD_HASH'],
    ['review', (b) => { b.ledgers.review.entries[0].approvedIds.push('extra'); }, 'BAD_HASH'],
    ['revocations', (b) => { b.ledgers.revocations.entries[0].reason = 'rewritten'; }, 'BAD_HASH'],
    ['leases', (b) => { b.ledgers.leases.entries[0].status = 'closed'; }, 'BAD_HASH'],
    ['checkpoints', (b) => { b.ledgers.checkpoints.entries[0].coveredFrontier = { tampered: 1 }; }, 'BAD_HASH'],
  ];
  for (const [scope, mutate, code] of entryMutations) {
    const b = clone(bundle);
    mutate(b);
    b.digest = recomputeDigest(b);
    const res = ledgerBundle.verifyLedgerBundle(b, { key: pub });
    expectError(res, scope, code, scope + ' entry tamper (' + code + ')');
  }

  // 签名域篡改（链哈希不含 signature）：checkpoint / revocation 签名单独校验。
  {
    const b = clone(bundle);
    const sig = b.ledgers.checkpoints.entries[0].signature;
    sig.sig = (sig.sig[0] === 'A' ? 'B' : 'A') + sig.sig.slice(1);
    b.digest = recomputeDigest(b);
    expectError(ledgerBundle.verifyLedgerBundle(b, { key: pub }), 'checkpoints', 'CHECKPOINT_SIGNATURE_INVALID', 'checkpoint signature tamper');
  }
  {
    const b = clone(bundle);
    const sig = b.ledgers.revocations.entries[0].signature;
    sig.sig = (sig.sig[0] === 'A' ? 'B' : 'A') + sig.sig.slice(1);
    b.digest = recomputeDigest(b);
    expectError(ledgerBundle.verifyLedgerBundle(b, { key: pub }), 'revocations', 'REVOCATION_SIGNATURE_INVALID', 'revocation signature tamper');
  }

  const sectionMutations = [
    [(b) => { b.ledgers.merge.count += 1; }, 'merge', 'BAD_COUNT'],
    [(b) => { b.ledgers.merge.head = 'sha256:' + '2'.repeat(64); }, 'merge', 'BAD_HEAD'],
    [(b) => { b.ledgers.frames.schema = 'other/v1'; }, 'frames', 'BAD_SCHEMA'],
    [(b) => { b.ledgers.review.file = 'elsewhere.jsonl'; }, 'review', 'BAD_FILE'],
    [(b) => { delete b.ledgers.leases; }, 'leases', 'MISSING_LEDGER'],
    [(b) => { b.ledgers.extra = { count: 0, head: null, entries: [] }; }, 'ledgers', 'UNKNOWN_LEDGER'],
    [(b) => { b.digest = 'sha256:' + '3'.repeat(64); }, 'bundle', 'BUNDLE_DIGEST'],
    [(b) => { b.extraField = true; }, 'bundle', 'UNKNOWN_FIELD'],
    [(b) => { b.schema = 'ledger-bundle/v2'; }, 'bundle', 'SCHEMA'],
  ];
  for (const [mutate, scope, code] of sectionMutations) {
    const b = clone(bundle);
    mutate(b);
    expectError(ledgerBundle.verifyLedgerBundle(b, { key: pub }), scope, code, 'bundle tamper ' + scope + '/' + code);
  }

  // 签名篡改
  {
    const b = clone(bundle);
    b.signature.sig = (b.signature.sig[0] === 'A' ? 'B' : 'A') + b.signature.sig.slice(1);
    const res = ledgerBundle.verifyLedgerBundle(b, { key: pub });
    expectError(res, 'signature', 'SIGNATURE_INVALID', 'bundle signature tamper');
    assert.strictEqual(res.trust, 'untrusted');
    assert.strictEqual(res.okForTrust, false);
  }
  {
    const b = clone(bundle);
    b.signature.keyId = 'ed25519:' + '0'.repeat(16);
    expectError(ledgerBundle.verifyLedgerBundle(b), 'signature', 'BAD_SIGNATURE', 'signature keyId mismatch');
  }
  {
    const b = clone(bundle);
    b.signature.extra = 'nope';
    expectError(ledgerBundle.verifyLedgerBundle(b), 'signature', 'BAD_SIGNATURE', 'unknown signature field');
  }
  {
    const b = clone(bundle);
    const wrong = actorLib.createActor({ actorId: 'human_' + '9'.repeat(8), kind: 'human' });
    const otherKey = actorLib.loadOrCreateKey('human_' + '8'.repeat(8), { keysDir: tmpProject('m6-other-keys') });
    const otherPub = actorLib.publicKeyOf(otherKey.privateKey);
    assert.ok(wrong && otherPub);
    const res = ledgerBundle.verifyLedgerBundle(b, { key: otherPub });
    expectError(res, 'signature', 'KEY_PIN_MISMATCH', 'wrong key pin');
    assert.strictEqual(res.trust, 'untrusted');
  }
  // signature null / 缺失都按 unsigned 处理
  for (const variant of ['null', 'missing']) {
    const b = clone(bundle);
    if (variant === 'null') b.signature = null;
    else delete b.signature;
    const res = ledgerBundle.verifyLedgerBundle(b, { key: pub });
    assert.strictEqual(res.ok, true, variant + ' unsigned bundle still integrity-ok: ' + JSON.stringify(res.errors));
    assert.strictEqual(res.signed, false);
    assert.strictEqual(res.trust, 'unsigned');
    assert.strictEqual(res.okForTrust, false);
    assert.strictEqual(ledgerBundle.exitCodeFor(res), 2);
  }

  // 钉住检查点：有效 → matched；被改/不在包内/未签名 → 拒绝
  {
    const okRes = ledgerBundle.verifyLedgerBundle(bundle, { key: pub, checkpoint: merged.checkpoint });
    assert.strictEqual(okRes.ok, true);
    assert.deepStrictEqual(okRes.checkpoint, { pinned: 1, matched: 1 });

    const tampered = clone(merged.checkpoint);
    tampered.coveredFrontier = { tampered: 1 };
    const res = ledgerBundle.verifyLedgerBundle(bundle, { key: pub, checkpoint: tampered });
    assert.strictEqual(res.ok, false);
    assert.ok(codesOf(res, 'checkpoint').includes('CHECKPOINT_MISMATCH'), JSON.stringify(res.errors));

    const unsignedCp = clone(merged.checkpoint);
    unsignedCp.signature = null;
    const res2 = ledgerBundle.verifyLedgerBundle(bundle, { key: pub, checkpoint: unsignedCp });
    assert.strictEqual(res2.ok, false);
    assert.ok(codesOf(res2, 'checkpoint').includes('UNSIGNED_CHECKPOINT'), JSON.stringify(res2.errors));

    const missing = clone(bundle);
    missing.signature = null;
    missing.ledgers.checkpoints = { file: '.contextpocket/checkpoints.jsonl', schema: 'journal-checkpoint/v1', count: 0, head: null, entries: [] };
    missing.digest = recomputeDigest(missing);
    const res3 = ledgerBundle.verifyLedgerBundle(missing, { checkpoint: merged.checkpoint });
    assert.strictEqual(res3.ok, false);
    assert.ok(codesOf(res3, 'checkpoint').includes('CHECKPOINT_MISMATCH'), JSON.stringify(res3.errors));
  }
});

test('ledger bundle: tail truncation is only caught with a pinned signed checkpoint (honest boundary)', () => {
  const { pocketDir } = makeLinkedPocket('m6-ledger-truncate');
  const keysDir = tmpProject('m6-ledger-truncate-keys');
  const a = agentIdOf('d');
  const d = agentMerge.dispatch(pocketDir, { agentId: a, role: 'implementer', keysDir });
  assert.strictEqual(d.ok, true);
  const first = agentMerge.append(pocketDir, { capId: d.capId, kind: 'assert-note', target: 'note:t1', value: 'one', keysDir });
  assert.strictEqual(first.ok, true);
  const m1 = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, keysDir });
  assert.strictEqual(m1.ok, true);
  const second = agentMerge.append(pocketDir, { capId: d.capId, kind: 'assert-note', target: 'note:t2', value: 'two', keysDir });
  assert.strictEqual(second.ok, true);
  const m2 = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, keysDir });
  assert.strictEqual(m2.ok, true);
  assert.strictEqual(m2.checkpoint.seq, 2);

  const exported = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir });
  assert.strictEqual(exported.ok, true);
  assert.strictEqual(exported.bundle.ledgers.checkpoints.count, 2);
  assert.strictEqual(exported.bundle.ledgers.merge.count, 2);

  // 尾部截断：删掉最后一条检查点与最后一个合并账本条目，重算 count/head/digest，去掉签名。
  const truncated = clone(exported.bundle);
  truncated.signature = null;
  truncated.ledgers.checkpoints.entries = truncated.ledgers.checkpoints.entries.slice(0, 1);
  truncated.ledgers.checkpoints.count = 1;
  truncated.ledgers.checkpoints.head = truncated.ledgers.checkpoints.entries[0].hash;
  truncated.ledgers.merge.entries = truncated.ledgers.merge.entries.slice(0, 1);
  truncated.ledgers.merge.count = 1;
  truncated.ledgers.merge.head = truncated.ledgers.merge.entries[0].hash;
  truncated.digest = recomputeDigest(truncated);

  const withoutPin = ledgerBundle.verifyLedgerBundle(truncated);
  assert.strictEqual(withoutPin.ok, true, 'internally consistent truncation is invisible without a pinned checkpoint: ' + JSON.stringify(withoutPin.errors));
  assert.strictEqual(withoutPin.trust, 'unsigned');

  const withPin = ledgerBundle.verifyLedgerBundle(truncated, { checkpoint: m2.checkpoint });
  assert.strictEqual(withPin.ok, false);
  assert.ok(codesOf(withPin, 'checkpoint').includes('CHECKPOINT_MISMATCH'), JSON.stringify(withPin.errors));

  const withOldPin = ledgerBundle.verifyLedgerBundle(truncated, { checkpoint: m1.checkpoint });
  assert.strictEqual(withOldPin.ok, true, 'the older checkpoint is still present, so only the latest pin catches the tail');
  assert.deepStrictEqual(withOldPin.checkpoint, { pinned: 1, matched: 1 });
});

// ── 4. Hai 地基：角色强制与签名默认 ─────────────────────────────────────────

test('Hai foundation: merge/conflict committers must be human owner or reviewer; checkpoints sign by default', () => {
  const { pocketDir } = makeLinkedPocket('m6-hai-roles');
  const keysDir = tmpProject('m6-hai-roles-keys');
  const a = agentIdOf('e');
  const b = agentIdOf('f');
  const dA = agentMerge.dispatch(pocketDir, { agentId: a, role: 'implementer', keysDir, scope: { write: { claims: ['claim:x'], eventTypes: ['assert-note', 'assert-claim'] } } });
  const dB = agentMerge.dispatch(pocketDir, { agentId: b, role: 'implementer', keysDir, scope: { write: { claims: ['claim:x'], eventTypes: ['assert-note', 'assert-claim'] } } });
  assert.strictEqual(dA.ok, true);
  assert.strictEqual(dB.ok, true);
  assert.strictEqual(agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-claim', target: 'claim:x', value: { text: 'A', strength: 'inferred' }, ctx: { [a]: 0 }, keysDir }).ok, true);
  assert.strictEqual(agentMerge.append(pocketDir, { capId: dB.capId, kind: 'assert-claim', target: 'claim:x', value: { text: 'B', strength: 'inferred' }, ctx: { [b]: 0 }, keysDir }).ok, true);

  const contributor = makeActor(pocketDir, keysDir, ['contributor']);
  const reviewer = makeActor(pocketDir, keysDir, ['reviewer']);
  const owner = makeActor(pocketDir, keysDir, ['owner']);

  const denied = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, actor: contributor.actor.actorId, keysDir });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.code, 'ROLE_REQUIRED');
  assert.strictEqual(mergeLedger.verifyMergeLedger(pocketDir).count, 0, 'denied merge writes nothing');

  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, actor: reviewer.actor.actorId, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.ok(merged.checkpoint.signature, 'checkpoint signed by reviewer');
  assert.strictEqual(merged.checkpoint.signature.publicKey, actorLib.publicKeyOf(reviewer.key.privateKey));
  assert.strictEqual(mergeLedger.verifyCheckpointSignature(merged.checkpoint).ok, true);
  assert.strictEqual(merged.materializedConflicts.length, 1);
  const conflictId = merged.materializedConflicts[0].conflictId;

  const resolveDenied = agentMerge.conflicts(pocketDir, {
    resolve: conflictId, resolution: 'dismiss', approve: true, actor: contributor.actor.actorId, keysDir,
  });
  assert.strictEqual(resolveDenied.ok, false);
  assert.strictEqual(resolveDenied.code, 'ROLE_REQUIRED');
  const resolved = agentMerge.conflicts(pocketDir, {
    resolve: conflictId, resolution: 'dismiss', approve: true, actor: owner.actor.actorId, keysDir,
  });
  assert.strictEqual(resolved.ok, true, JSON.stringify(resolved));

  // 显式 actor 没有本地密钥：默认签名失败并提示 --no-sign；--no-sign 可显式降级。
  const emptyKeys = tmpProject('m6-hai-empty-keys');
  assert.strictEqual(agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-note', target: 'note:after', value: 'x', keysDir }).ok, true);
  const noKey = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, actor: owner.actor.actorId, keysDir: emptyKeys });
  assert.strictEqual(noKey.ok, false);
  assert.strictEqual(noKey.code, 'SIGNING_KEY_MISSING');
  const unsignedMerge = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, noSign: true, actor: owner.actor.actorId, keysDir: emptyKeys });
  assert.strictEqual(unsignedMerge.ok, true, JSON.stringify(unsignedMerge));
  assert.strictEqual(unsignedMerge.checkpoint.signature, null);

  // 检查点签名被改：verifyCheckpoints / audit 显式失败。
  const cpFile = mergeLedger.checkpointPath(pocketDir);
  const lines = fs.readFileSync(cpFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const sig = lines[0].signature;
  assert.ok(sig && typeof sig.sig === 'string', 'first checkpoint is signed');
  sig.sig = (sig.sig[0] === 'A' ? 'B' : 'A') + sig.sig.slice(1);
  fs.writeFileSync(cpFile, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const checked = mergeLedger.verifyCheckpoints(pocketDir);
  assert.strictEqual(checked.ok, false);
  assert.strictEqual(checked.code, 'CHECKPOINT_SIGNATURE_INVALID');
  const audit = agentMerge.audit(pocketDir);
  assert.strictEqual(audit.ok, false);
  assert.strictEqual(audit.checks.checkpoints, false);
  assert.ok(audit.issues.some((issue) => issue.scope === 'checkpoints' && issue.code === 'CHECKPOINT_SIGNATURE_INVALID'));
});

test('Hai foundation: tampered revocation signature is rejected by ledger reader and bundle verifier', () => {
  const { pocketDir } = makeLinkedPocket('m6-hai-revoke');
  const keysDir = tmpProject('m6-hai-revoke-keys');
  const a = agentIdOf('1');
  const d = agentMerge.dispatch(pocketDir, { agentId: a, role: 'implementer', keysDir });
  assert.strictEqual(d.ok, true);
  const revoked = agentMerge.capRevoke(pocketDir, { capId: d.capId, reason: 'test', keysDir });
  assert.strictEqual(revoked.ok, true);
  const exported = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir });
  assert.strictEqual(exported.ok, true);
  const pub = exported.bundle.signature.publicKey;
  assert.strictEqual(ledgerBundle.verifyLedgerBundle(exported.bundle, { key: pub }).ok, true);

  // 改文件里的撤销签名：读账本与 bundle 校验都拒绝。
  const revFile = path.join(pocketDir, '.contextpocket', 'revocations.jsonl');
  const entries = fs.readFileSync(revFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const sig = entries[0].signature;
  sig.sig = (sig.sig[0] === 'A' ? 'B' : 'A') + sig.sig.slice(1);
  fs.writeFileSync(revFile, entries.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const capLib = require(path.join(ROOT, 'shared', 'agent-cap'));
  assert.throws(() => capLib.readRevocationLedger(pocketDir), (error) => error.code === 'REVOCATION_LEDGER_INVALID');
  const audit = agentMerge.audit(pocketDir);
  assert.strictEqual(audit.ok, false);
  assert.strictEqual(audit.checks.revocations, false);

  const b = clone(exported.bundle);
  b.ledgers.revocations.entries[0].signature.sig = sig.sig;
  b.digest = recomputeDigest(b);
  const res = ledgerBundle.verifyLedgerBundle(b, { key: pub });
  expectError(res, 'revocations', 'REVOCATION_SIGNATURE_INVALID', 'bundle revocation signature');
});

// ── 5. CLI 与 MCP ────────────────────────────────────────────────────────────

function runCli(args, cwd, env) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', timeout: 20000 });
  if (result.error) throw result.error;
  return result;
}

function startMcp(cwd, env) {
  const child = spawn(process.execPath, [MCP], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const messages = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch (e) { continue; }
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (messages.length >= waiters[i].want) { const w = waiters.splice(i, 1)[0]; w.resolve(); }
      }
    }
  });
  return {
    child, messages,
    send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); },
    waitFor(count, timeoutMs = 20000) {
      if (messages.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for MCP message ' + count)), timeoutMs);
        waiters.push({ want: count, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    },
  };
}

async function mcpCall(cwd, env, name, args) {
  const srv = startMcp(cwd, env);
  srv.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tests', version: '0' } } });
  srv.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
  try {
    await srv.waitFor(2);
    const res = srv.messages.find((m) => m.id === 2);
    if (!res) throw new Error('MCP 没有回包：' + name);
    return res.result;
  } finally {
    srv.child.kill();
  }
}

test('M6 CLI: agent audit --export/--verify offline, pinned key, checkpoint pin and --no-sign exit codes', () => {
  const { projectDir } = makePocket('m6-cli-ledger');
  const keysDir = tmpProject('m6-cli-ledger-keys');
  const home = tmpProject('m6-cli-ledger-home');
  const env = Object.assign({}, process.env, { CONTEXTPOCKET_HOME: home });
  const a = agentIdOf('2');

  const dispatch = runCli(['agent', 'dispatch', '--agent', a, '--role', 'implementer', '--keys-dir', keysDir, '--json'], projectDir, env);
  assert.strictEqual(dispatch.status, 0, dispatch.stderr + dispatch.stdout);
  const capId = JSON.parse(dispatch.stdout).capId;
  const append = runCli(['agent', 'append', '--cap-id', capId, '--kind', 'assert-note', '--target', 'note:cli', '--value', 'hello', '--keys-dir', keysDir, '--json'], projectDir, env);
  assert.strictEqual(append.status, 0, append.stderr + append.stdout);
  const merge = runCli(['agent', 'merge', '--apply', '--approve', '--checkpoint', '--keys-dir', keysDir, '--json'], projectDir, env);
  assert.strictEqual(merge.status, 0, merge.stderr + merge.stdout);
  const merged = JSON.parse(merge.stdout);
  assert.ok(merged.checkpoint && merged.checkpoint.signature, 'CLI merge checkpoint signed by default');

  const bundleFile = path.join(projectDir, 'bundle.json');
  const exported = runCli(['agent', 'audit', '--export', bundleFile, '--keys-dir', keysDir, '--json'], projectDir, env);
  assert.strictEqual(exported.status, 0, exported.stderr + exported.stdout);
  const exp = JSON.parse(exported.stdout);
  assert.strictEqual(exp.action, 'audit-export');
  assert.strictEqual(exp.ok, true);
  assert.strictEqual(exp.signed, true);
  assert.ok(fs.existsSync(bundleFile));
  const pub = exp.bundle.signature.publicKey;

  const clean = tmpProject('m6-cli-ledger-clean');
  fs.copyFileSync(bundleFile, path.join(clean, 'bundle.json'));
  const cpFile = path.join(clean, 'checkpoint.json');
  fs.writeFileSync(cpFile, JSON.stringify(merged.checkpoint, null, 2) + '\n');

  const pinned = runCli(['agent', 'audit', '--verify', 'bundle.json', '--offline', '--key', pub, '--json'], clean, env);
  assert.strictEqual(pinned.status, 0, pinned.stdout + pinned.stderr);
  const pinnedJson = JSON.parse(pinned.stdout);
  assert.strictEqual(pinnedJson.ok, true);
  assert.strictEqual(pinnedJson.offline, true);
  assert.strictEqual(pinnedJson.trust, 'pinned');
  assert.strictEqual(pinnedJson.okForTrust, true);

  const withCp = runCli(['agent', 'audit', '--verify', 'bundle.json', '--offline', '--key', pub, '--checkpoint', cpFile, '--json'], clean, env);
  assert.strictEqual(withCp.status, 0, withCp.stdout + withCp.stderr);
  assert.deepStrictEqual(JSON.parse(withCp.stdout).checkpoint, { pinned: 1, matched: 1 });

  const unpinned = runCli(['agent', 'audit', '--verify', 'bundle.json', '--json'], clean, env);
  assert.strictEqual(unpinned.status, 2, unpinned.stdout + unpinned.stderr);
  assert.strictEqual(JSON.parse(unpinned.stdout).trust, 'self-signed');

  const tampered = JSON.parse(fs.readFileSync(bundleFile, 'utf8'));
  tampered.ledgers.merge.entries[0].appliedCount = 99;
  fs.writeFileSync(path.join(clean, 'tampered.json'), JSON.stringify(tampered, null, 2) + '\n');
  const bad = runCli(['agent', 'audit', '--verify', 'tampered.json', '--offline', '--key', pub, '--json'], clean, env);
  assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
  assert.strictEqual(JSON.parse(bad.stdout).ok, false);

  const unsignedExport = runCli(['agent', 'audit', '--export', path.join(clean, 'unsigned.json'), '--no-sign', '--keys-dir', keysDir, '--json'], projectDir, env);
  assert.strictEqual(unsignedExport.status, 0, unsignedExport.stderr + unsignedExport.stdout);
  const unsignedJson = JSON.parse(unsignedExport.stdout);
  assert.strictEqual(unsignedJson.signed, false);
  assert.strictEqual(unsignedJson.bundle.signature, null);
  const unsignedVerify = runCli(['agent', 'audit', '--verify', 'unsigned.json', '--json'], clean, env);
  assert.strictEqual(unsignedVerify.status, 2, unsignedVerify.stdout + unsignedVerify.stderr);
  assert.strictEqual(JSON.parse(unsignedVerify.stdout).trust, 'unsigned');

  const noPocketVerify = runCli(['agent', 'audit', '--verify', 'bundle.json', '--offline', '--key', pub, '--json'], clean, env);
  assert.strictEqual(noPocketVerify.status, 0, 'verify must not require a ContextPocket/ directory');
});

test('M6 MCP: context_pocket_agent audit export/verify works offline and accepts checkpoint boolean|string', async () => {
  const { projectDir } = makePocket('m6-mcp-ledger');
  const keysDir = tmpProject('m6-mcp-ledger-keys');
  const home = tmpProject('m6-mcp-ledger-home');
  const env = Object.assign({}, process.env, { CONTEXTPOCKET_HOME: home });
  const a = agentIdOf('3');

  const tools = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'status' });
  assert.ok(tools, 'MCP responds');
  const dispatch = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'dispatch', agentId: a, role: 'implementer', keysDir });
  const d = dispatch.structuredContent;
  assert.strictEqual(d.ok, true, JSON.stringify(dispatch));
  const append = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'append', capId: d.capId, kind: 'assert-note', target: 'note:mcp', value: 'via mcp', keysDir });
  assert.strictEqual(append.structuredContent.ok, true, JSON.stringify(append));
  const merge = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'merge', apply: true, approve: true, checkpoint: true, keysDir });
  assert.strictEqual(merge.isError, false, JSON.stringify(merge));
  assert.ok(merge.structuredContent.checkpoint && merge.structuredContent.checkpoint.signature, 'MCP merge checkpoint boolean accepted and signed');
  const checkpoint = merge.structuredContent.checkpoint;

  const bundlePath = path.join(projectDir, 'mcp-bundle.json');
  const exported = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'audit', export: bundlePath, keysDir });
  assert.strictEqual(exported.isError, false, JSON.stringify(exported));
  const exp = exported.structuredContent;
  assert.strictEqual(exp.ok, true);
  assert.strictEqual(exp.signed, true);
  const pub = exp.bundle.signature.publicKey;

  // 干净目录（无 ContextPocket/）：MCP 离线 verify 不应依赖口袋。
  const clean = tmpProject('m6-mcp-ledger-clean');
  fs.copyFileSync(bundlePath, path.join(clean, 'bundle.json'));
  fs.writeFileSync(path.join(clean, 'checkpoint.json'), JSON.stringify(checkpoint, null, 2) + '\n');
  const verified = await mcpCall(clean, env, 'context_pocket_agent', { action: 'audit', verify: 'bundle.json', offline: true, key: pub, checkpoint: 'checkpoint.json' });
  assert.strictEqual(verified.isError, false, JSON.stringify(verified));
  assert.strictEqual(verified.structuredContent.ok, true, JSON.stringify(verified.structuredContent.errors));
  assert.strictEqual(verified.structuredContent.trust, 'pinned');
  assert.strictEqual(verified.structuredContent.offline, true);
  assert.deepStrictEqual(verified.structuredContent.checkpoint, { pinned: 1, matched: 1 });

  const tampered = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  tampered.ledgers.leases.entries[0].status = 'tampered';
  fs.writeFileSync(path.join(clean, 'tampered.json'), JSON.stringify(tampered, null, 2) + '\n');
  const rejected = await mcpCall(clean, env, 'context_pocket_agent', { action: 'audit', verify: 'tampered.json', offline: true, key: pub });
  assert.strictEqual(rejected.isError, true, JSON.stringify(rejected));
  assert.strictEqual(rejected.structuredContent.ok, false);
});
