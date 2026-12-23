'use strict';

/**
 * ContextPocket 4.0 M3 — MemCap 能力令牌安全套件。
 *
 * 覆盖 PLAN §12.1 的 8 组：越权 / 衰减 / 过期 / 重放 / 伪造 / 账本 / 污点 / 脱敏 / 旁路 / 并发。
 * 所有签名都用临时 keysDir，不触碰用户主目录。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');
const actorLib = require(path.join(ROOT, 'shared', 'actor'));
const capLib = require(path.join(ROOT, 'shared', 'agent-cap'));
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const kernel = require(path.join(ROOT, 'shared', 'merge-kernel'));
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));

const BASE = 'sha256:' + 'd'.repeat(64);
const NOW = '2026-06-01T00:00:00.000Z';
const NOT_BEFORE = '2026-01-01T00:00:00.000Z';
const EXPIRES = '2027-01-01T00:00:00.000Z';
const HUMAN_ID = 'human_' + 'a1b2c3d4';

function agentId(n) {
  return 'ag_' + n.toString(16).padStart(12, '0');
}

function makeHuman(keysDir, actorId) {
  const id = actorId || HUMAN_ID;
  const key = actorLib.loadOrCreateKey(id, { keysDir });
  const actor = actorLib.createActor({
    actorId: id,
    kind: 'human',
    displayName: 'Test Owner',
    roles: ['owner', 'reviewer'],
    trustDomain: 'td:local',
  }, { privateKey: key.privateKey });
  return { actor, key, keyId: actorLib.keyIdOfPublicKey(key.publicKey) };
}

function makeAgent(keysDir, id) {
  const key = actorLib.loadOrCreateKey(id, { keysDir });
  return { key, keyId: actorLib.keyIdOfPublicKey(key.publicKey) };
}

function baseScope(agent) {
  return {
    pockets: ['main'],
    read: { pages: ['log.md', 'state.md'], globs: ['*.md'], exclude: ['.contextpocket/**', 'inbox/**'] },
    write: {
      shard: 'inbox/agents/' + agent + '.md',
      files: ['src/allowed.js'],
      claims: ['claim:allowed'],
      eventTypes: ['assert-note'],
    },
    merge: { allow: false, targets: [], requiresApproval: true },
    readOnly: ['knowledge.md', 'decisions.md', 'absolute.md'],
  };
}

function capSpec(options = {}) {
  const human = options.human;
  const agent = options.agent || agentId(1);
  const scope = options.scope || baseScope(agent);
  return {
    parentCapId: options.parentCapId === undefined ? null : options.parentCapId,
    leaseId: options.leaseId || ('lease_' + '1'.repeat(16)),
    issuer: options.issuer || { actorId: human.actor.actorId, kind: 'human', keyId: human.keyId },
    subject: options.subject || { agentId: agent, actorId: agent, role: 'implementer' },
    taskId: options.taskId || ('task_' + '1'.repeat(12)),
    scope,
    trust: options.trust || { domain: 'td:local', ceiling: 'team', canImport: false },
    budget: options.budget || { events: 10, bytes: 65536, tokens: 2000, toolCalls: 20 },
    validity: options.validity || { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 2, delegable: true },
    base: options.base || { snapshotId: BASE, frameId: 'frame_' + 'a'.repeat(24) },
    caveats: options.caveats || [{ type: 'require-human-approval', targets: ['knowledge.md', 'decisions.md', 'absolute.md'] }],
    revocation: options.revocation || { minEpoch: 0, ledger: '.contextpocket/revocations.jsonl' },
    createdAt: options.createdAt || '2026-01-01T00:00:00.000Z',
  };
}

function issueRootCap(human, options = {}) {
  return capLib.createCap(capSpec(Object.assign({}, options, { human })), { privateKey: human.key.privateKey });
}

function issueChildCap(parent, parentAgentKey, human, options = {}) {
  const agent = options.agent || agentId(2);
  const spec = capSpec(Object.assign({
    human,
    agent,
    parentCapId: parent.capId,
    issuer: {
      actorId: parent.subject.agentId,
      kind: 'agent',
      keyId: actorLib.keyIdOfPublicKey(parentAgentKey.publicKey),
    },
    subject: { agentId: agent, actorId: agent, role: 'implementer' },
    scope: baseScope(agent),
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 1, delegable: true },
  }, options));
  return capLib.createCap(spec, { privateKey: parentAgentKey.privateKey });
}

function keyring(...keys) {
  const map = {};
  for (const key of keys) {
    const publicKey = key.publicKey || key;
    map[actorLib.keyIdOfPublicKey(publicKey)] = publicKey;
  }
  return map;
}

// ── 1. 越权 ──────────────────────────────────────────────────────────────────

test('agent cap 1/8 scope: out-of-scope reads, writes, redlines, merge, approve and unknown points are denied', () => {
  const keysDir = tmpProject('cap-scope-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(1);
  const cap = issueRootCap(human, { agent });
  assert.deepStrictEqual(capLib.validateAgentCap(cap), []);

  // EP-READ
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-READ', { page: 'log.md' }).ok, true);
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-READ', { page: 'notes.md' }).ok, true, '*.md glob allows markdown pages');
  const readDenied = capLib.checkCapAtPoint(cap, 'EP-READ', { page: 'notes.txt' });
  assert.strictEqual(readDenied.ok, false);
  assert.strictEqual(readDenied.code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-READ', { page: '.contextpocket/state.md' }).code, 'SCOPE_VIOLATION', 'exclude wins over glob');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-READ', { page: 'inbox/agents/x.md' }).code, 'SCOPE_VIOLATION', 'exclude wins over glob');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-READ', {}).code, 'SCOPE_VIOLATION');

  // EP-WRITE
  const shard = cap.scope.write.shard;
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: shard, eventType: 'assert-note' }).ok, true);
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: 'inbox/agents/' + agentId(9) + '.md' }).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: 'src/other.js' }).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: '../escape.md' }).code, 'PATH_ESCAPE');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: 'knowledge.md' }).code, 'REDLINE_WRITE_DENIED');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: shard, eventType: 'assert-claim' }).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', { path: shard, eventType: 'assert-note', claim: 'claim:other' }).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-WRITE', {
    path: shard, eventType: 'assert-note', op: { files: ['src/other.js'] },
  }).code, 'SCOPE_VIOLATION');

  // EP-MERGE / EP-APPROVE
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-MERGE', { target: 'log.md' }).code, 'SCOPE_VIOLATION');
  const mergeCap = issueRootCap(human, {
    agent,
    scope: Object.assign({}, baseScope(agent), { merge: { allow: true, targets: ['log.md'], requiresApproval: true } }),
  });
  assert.strictEqual(capLib.checkCapAtPoint(mergeCap, 'EP-MERGE', { target: 'log.md' }).code, 'APPROVAL_REQUIRED');
  assert.strictEqual(capLib.checkCapAtPoint(mergeCap, 'EP-MERGE', { target: 'log.md', approvedByHuman: true }).ok, true);
  assert.strictEqual(capLib.checkCapAtPoint(mergeCap, 'EP-MERGE', { target: 'other.md', approvedByHuman: true }).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-APPROVE', { actorKind: 'agent', signed: true }).code, 'APPROVAL_NOT_HUMAN');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-APPROVE', { actorKind: 'human', signed: false }).code, 'APPROVAL_SIG_INVALID');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-APPROVE', { actorKind: 'human', signed: true }).ok, true);

  // EP-DELEGATE / EP-REVOKE / 未知点
  const nonDelegable = issueRootCap(human, {
    agent,
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 1, delegable: false },
  });
  assert.strictEqual(capLib.checkCapAtPoint(nonDelegable, 'EP-DELEGATE', {}).code, 'CAP_DEPTH_EXCEEDED');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-REVOKE', {}).ok, true);
  const agentIssued = issueChildCap(cap, makeAgent(keysDir, agent).key, human, { agent: agentId(3) });
  assert.strictEqual(capLib.checkCapAtPoint(agentIssued, 'EP-REVOKE', {}).code, 'CAP_UNTRUSTED_ISSUER');
  assert.strictEqual(capLib.checkCapAtPoint(cap, 'EP-UNKNOWN', {}).code, 'SCOPE_VIOLATION');
  assert.strictEqual(capLib.checkCapAtPoint(null, 'EP-READ', { page: 'log.md' }).code, 'CAP_CHAIN_BROKEN');

  // 执行点之外，agentMerge.append 也必须拒绝越界操作。
  // 用 dispatch 签发一条同形 scope 的 cap，确保 keyring 里有人类签发者公钥。
  const { pocketDir } = makePocket('cap-scope');
  const dispatched = agentMerge.dispatch(pocketDir, {
    agentId: agent, role: 'implementer', keysDir,
    scope: {
      write: { files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    },
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));
  const badKind = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-claim', target: 'claim:allowed', value: { text: 'nope', strength: 'inferred' },
  });
  assert.strictEqual(badKind.ok, false);
  assert.strictEqual(badKind.code, 'SCOPE_VIOLATION');
  const badFile = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-note', target: 'claim:allowed', value: 'x', files: ['src/other.js'],
  });
  assert.strictEqual(badFile.ok, false);
  assert.strictEqual(badFile.code, 'SCOPE_VIOLATION');
  const badClaim = agentMerge.append(pocketDir, {
    capId: dispatched.capId, kind: 'assert-note', target: 'claim:other', value: 'x',
  });
  assert.strictEqual(badClaim.ok, false);
  assert.strictEqual(badClaim.code, 'SCOPE_VIOLATION');
});

// ── 2. 衰减 ──────────────────────────────────────────────────────────────────

test('agent cap 2/8 attenuation: delegation can only narrow scope, trust, budget, time and caveats', () => {
  const keysDir = tmpProject('cap-attenuate-keys');
  const human = makeHuman(keysDir);
  const parentAgent = agentId(1);
  const childAgent = agentId(2);
  const parent = issueRootCap(human, {
    agent: parentAgent,
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 2, delegable: true },
    scope: Object.assign({}, baseScope(parentAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + parentAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
  });
  const parentAgentKey = makeAgent(keysDir, parentAgent).key;
  const publicKeys = keyring(human.key, parentAgentKey);

  const child = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    budget: { events: 5, bytes: 4096, tokens: 500, toolCalls: 5 },
    validity: { notBefore: NOT_BEFORE, expiresAt: '2026-12-31T00:00:00.000Z', maxDepth: 1, delegable: true },
  });
  const ok = capLib.verifyCapChain(child, {
    caps: [parent, child], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(ok.ok, true, ok.reason);
  assert.strictEqual(ok.depth, 1);
  assert.strictEqual(ok.root.capId, parent.capId);

  // 各类放宽都必须被 attenuationViolation 或链验证拒绝。
  const widenRead = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      // notes.txt 既不等于父 pages，也不匹配父 globs(*.md) → 越权读
      read: { pages: ['log.md', 'notes.txt'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
    }),
  });
  assert.ok(/read\.pages/.test(capLib.attenuationViolation(parent, widenRead) || ''));

  const widenFile = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/other.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
  });
  assert.ok(/write\.files/.test(capLib.attenuationViolation(parent, widenFile) || ''));

  const widenBudget = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    budget: { events: 999, bytes: 4096, tokens: 500, toolCalls: 5 },
  });
  assert.ok(/budget\.events/.test(capLib.attenuationViolation(parent, widenBudget) || ''));

  const laterExpiry = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    validity: { notBefore: NOT_BEFORE, expiresAt: '2028-01-01T00:00:00.000Z', maxDepth: 1, delegable: true },
  });
  assert.ok(/expiresAt/.test(capLib.attenuationViolation(parent, laterExpiry) || ''));

  const tooDeep = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 2, delegable: true },
  });
  assert.ok(/maxDepth/.test(capLib.attenuationViolation(parent, tooDeep) || ''));
  assert.strictEqual(capLib.verifyCapChain(tooDeep, {
    caps: [parent, tooDeep], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 },
  }).code, 'CAP_DEPTH_EXCEEDED');

  const wrongDomain = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    trust: { domain: 'td:other', ceiling: 'team', canImport: false },
  });
  assert.strictEqual(capLib.verifyCapChain(wrongDomain, {
    caps: [parent, wrongDomain], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 },
  }).code, 'TRUST_DOMAIN_VIOLATION');

  const lostCaveat = issueChildCap(parent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    caveats: [],
  });
  assert.strictEqual(capLib.verifyCapChain(lostCaveat, {
    caps: [parent, lostCaveat], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 },
  }).code, 'CAP_ATTENUATION_VIOLATION');

  // 父 cap 不可委托时，子 cap 不能成立。
  const lockedParent = issueRootCap(human, {
    agent: parentAgent,
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 1, delegable: false },
    scope: Object.assign({}, baseScope(parentAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + parentAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
  });
  const childOfLocked = issueChildCap(lockedParent, parentAgentKey, human, {
    agent: childAgent,
    scope: Object.assign({}, baseScope(childAgent), {
      read: { pages: ['log.md'], globs: ['*.md'], exclude: ['.contextpocket/**'] },
      write: { shard: 'inbox/agents/' + childAgent + '.md', files: ['src/allowed.js'], claims: ['claim:allowed'], eventTypes: ['assert-note'] },
    }),
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 0, delegable: false },
  });
  assert.strictEqual(capLib.verifyCapChain(childOfLocked, {
    caps: [lockedParent, childOfLocked], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 },
  }).code, 'CAP_DEPTH_EXCEEDED');
});

// ── 3. 过期 ──────────────────────────────────────────────────────────────────

test('agent cap 3/8 expiry: expired or not-yet-valid caps are rejected at every execution point', () => {
  const keysDir = tmpProject('cap-expiry-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(1);
  const cap = issueRootCap(human, {
    agent,
    validity: { notBefore: NOT_BEFORE, expiresAt: '2026-06-02T00:00:00.000Z', maxDepth: 1, delegable: true },
  });
  const publicKeys = keyring(human.key);
  const valid = capLib.verifyCapChain(cap, { caps: [cap], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(valid.ok, true, valid.reason);

  const expired = capLib.verifyCapChain(cap, { caps: [cap], publicKeys, now: '2026-06-03T00:00:00.000Z', revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(expired.ok, false);
  assert.strictEqual(expired.code, 'CAP_EXPIRED');
  const future = capLib.verifyCapChain(cap, { caps: [cap], publicKeys, now: '2025-12-31T00:00:00.000Z', revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(future.code, 'CAP_EXPIRED');

  // agentMerge 的读写执行点同样在 now 超过 expiresAt 后拒绝。
  const { pocketDir } = makePocket('cap-expiry');
  capLib.saveCap(pocketDir, cap);
  const late = '2026-06-03T00:00:00.000Z';
  const contextResult = agentMerge.context(pocketDir, { capId: cap.capId, now: late });
  assert.strictEqual(contextResult.ok, false);
  assert.strictEqual(contextResult.code, 'CAP_EXPIRED');
  const appendResult = agentMerge.append(pocketDir, {
    capId: cap.capId, now: late, kind: 'assert-note', target: 'claim:allowed', value: 'too late',
  });
  assert.strictEqual(appendResult.ok, false);
  assert.strictEqual(appendResult.code, 'CAP_EXPIRED');

  // 父 cap 过期、子 cap 尚未过期：整条链仍必须拒绝。
  const parent = issueRootCap(human, {
    agent: agentId(2),
    validity: { notBefore: NOT_BEFORE, expiresAt: '2026-06-02T00:00:00.000Z', maxDepth: 2, delegable: true },
  });
  const parentAgentKey = makeAgent(keysDir, parent.subject.agentId).key;
  const child = issueChildCap(parent, parentAgentKey, human, {
    agent: agentId(3),
    scope: baseScope(agentId(3)),
    validity: { notBefore: NOT_BEFORE, expiresAt: EXPIRES, maxDepth: 1, delegable: true },
  });
  const chain = capLib.verifyCapChain(child, {
    caps: [parent, child], publicKeys: keyring(human.key, parentAgentKey), now: '2026-06-03T00:00:00.000Z', revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(chain.code, 'CAP_EXPIRED');
});

// ── 4. 重放 / 篡改 ───────────────────────────────────────────────────────────

test('agent cap 4/8 replay: tampered caps, stale revocation epochs and replayed signatures are rejected', () => {
  const keysDir = tmpProject('cap-replay-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(1);
  const cap = issueRootCap(human, { agent });
  const publicKeys = keyring(human.key);
  const options = { caps: [cap], publicKeys, now: NOW, revocations: { entries: [], epoch: 0 } };

  // 改内容不重签 → 签名失效。
  const tamperedRole = JSON.parse(JSON.stringify(cap));
  tamperedRole.subject.role = 'reviewer';
  assert.strictEqual(capLib.verifyCapChain(tamperedRole, options).code, 'CAP_SIG_INVALID');
  const tamperedScope = JSON.parse(JSON.stringify(cap));
  tamperedScope.scope.write.files.push('src/evil.js');
  assert.strictEqual(capLib.verifyCapChain(tamperedScope, options).code, 'CAP_SIG_INVALID');
  // 重放：把旧签名换到另一个 capId 上。
  const replayed = JSON.parse(JSON.stringify(cap));
  replayed.capId = 'cap_' + 'f'.repeat(16);
  assert.strictEqual(capLib.verifyCapChain(replayed, Object.assign({}, options, { caps: [replayed] })).code, 'CAP_SIG_INVALID');
  // 篡改签名字节。
  const tamperedSig = JSON.parse(JSON.stringify(cap));
  tamperedSig.signature.sig = (tamperedSig.signature.sig[0] === 'A' ? 'B' : 'A') + tamperedSig.signature.sig.slice(1);
  assert.strictEqual(capLib.verifyCapChain(tamperedSig, options).code, 'CAP_SIG_INVALID');

  // 撤销账本 epoch 前进后，仍带旧 minEpoch 的 cap 在 strict 模式下必须报 stale。
  const pocketDir = tmpProject('cap-replay-pocket');
  capLib.appendRevocation(pocketDir, { capId: 'cap_' + '9'.repeat(16), reason: 'other', revokedBy: human.actor.actorId });
  const ledger = capLib.readRevocationLedger(pocketDir);
  assert.strictEqual(ledger.epoch, 1);
  const strict = capLib.verifyCapChain(cap, Object.assign({}, options, { revocations: ledger, strict: true }));
  assert.strictEqual(strict.ok, false);
  assert.strictEqual(strict.code, 'REVOCATION_STALE');
  const nonStrict = capLib.verifyCapChain(cap, Object.assign({}, options, { revocations: ledger, strict: false }));
  assert.strictEqual(nonStrict.ok, true, nonStrict.reason);

  // actor 签名同样有域分离，改一个字段就失效。
  const actor = human.actor;
  assert.strictEqual(actorLib.verifyActorSignature(actor).ok, true);
  const changedActor = JSON.parse(JSON.stringify(actor));
  changedActor.displayName = 'Someone Else';
  assert.strictEqual(actorLib.verifyActorSignature(changedActor).ok, false);
});

// ── 5. 伪造 ──────────────────────────────────────────────────────────────────

test('agent cap 5/8 forgery: agent roots, mismatched issuers, wrong keys and missing signatures are refused', () => {
  const keysDir = tmpProject('cap-forge-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(1);
  const agentKey = makeAgent(keysDir, agent).key;

  // 根 cap 必须由人类签发。
  const agentRoot = capLib.createCap(capSpec({
    human,
    agent,
    issuer: { actorId: agent, kind: 'agent', keyId: actorLib.keyIdOfPublicKey(agentKey.publicKey) },
  }), { privateKey: agentKey.privateKey });
  assert.ok(capLib.validateAgentCap(agentRoot).some((error) => error.code === 'CAP_NO_ROOT'));

  // issuer.kind 与 actorId 前缀不一致。
  const mismatched = capLib.createCap(capSpec({
    human,
    agent,
    issuer: { actorId: HUMAN_ID, kind: 'agent', keyId: human.keyId },
  }), { privateKey: human.key.privateKey });
  assert.ok(capLib.validateAgentCap(mismatched).some((error) => error.code === 'BAD_ISSUER'));

  // 用错私钥签名：signature.keyId 与 issuer.keyId 不一致 → BAD_SIGNATURE；改回 keyId 后验签失败。
  const wrongKey = capLib.createCap(capSpec({ human, agent }), { privateKey: agentKey.privateKey });
  assert.ok(capLib.validateAgentCap(wrongKey).some((error) => error.code === 'BAD_SIGNATURE'));
  const patched = JSON.parse(JSON.stringify(wrongKey));
  patched.signature.keyId = human.keyId;
  const verifyWrong = capLib.verifyCapSignature(patched, human.key.publicKey);
  assert.strictEqual(verifyWrong.ok, false);
  assert.strictEqual(verifyWrong.code, 'CAP_SIG_INVALID');

  // 未签名 cap 与未知签发者密钥。
  const unsigned = capLib.createCap(capSpec({ human, agent }));
  assert.ok(capLib.validateAgentCap(unsigned).some((error) => error.code === 'MISSING_SIGNATURE'));
  const valid = issueRootCap(human, { agent });
  const unknownKey = capLib.verifyCapChain(valid, {
    caps: [valid], publicKeys: {}, now: NOW, revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(unknownKey.code, 'CAP_UNTRUSTED_ISSUER');

  // 伪造的 capId 引用（事件指向不存在的 cap）在内核合并时被拒绝。
  const event = {
    schema: 'journal-event/v1',
    eventId: journal.eventIdOf({
      writerId: agent,
      seq: 1,
      ctx: { [agent]: 0 },
      base: BASE,
      op: { schema: 'memory-op/v1', kind: 'assert-note', target: 'note:x', value: 'x' },
    }),
    writerId: agent,
    seq: 1,
    ctx: { [agent]: 0 },
    base: BASE,
    leaseId: null,
    capId: 'cap_' + 'f'.repeat(16),
    recordedAt: NOW,
    prevEventHash: null,
    op: { schema: 'memory-op/v1', kind: 'assert-note', target: 'note:x', value: 'x' },
    eventSig: null,
  };
  const merged = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, [event], {
    caps: [valid], now: NOW, revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(merged.plan.conservation.rejects, 1);
  assert.strictEqual(merged.plan.rejects[0].code, 'CAP_CHAIN_BROKEN');
});

// ── 6. 账本 ──────────────────────────────────────────────────────────────────

test('agent cap 6/8 ledger: revocations are hash-chained, revocation is enforced and tampering is audited', () => {
  const keysDir = tmpProject('cap-ledger-keys');
  const { pocketDir } = makePocket('cap-ledger');
  const dispatched = agentMerge.dispatch(pocketDir, {
    agentId: agentId(7), role: 'implementer', keysDir,
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));
  const capId = dispatched.capId;

  const appended = agentMerge.append(pocketDir, {
    capId, kind: 'assert-note', target: 'note:before-revoke', value: 'ok before revoke', keysDir,
  });
  assert.strictEqual(appended.ok, true, JSON.stringify(appended));

  const revoked = agentMerge.capRevoke(pocketDir, { capId, reason: 'compromised', keysDir });
  assert.strictEqual(revoked.ok, true, JSON.stringify(revoked));
  const ledger = capLib.readRevocationLedger(pocketDir);
  assert.strictEqual(ledger.entries.length, 1);
  assert.strictEqual(ledger.entries[0].capId, capId);
  assert.strictEqual(ledger.entries[0].prevHash, capLib.GENESIS_HASH);
  assert.strictEqual(ledger.head, revoked.revocation.hash);
  assert.strictEqual(ledger.epoch, 1);

  const after = agentMerge.append(pocketDir, {
    capId, kind: 'assert-note', target: 'note:after-revoke', value: 'must fail', keysDir,
  });
  assert.strictEqual(after.ok, false);
  assert.strictEqual(after.code, 'CAP_REVOKED');
  const listed = agentMerge.capList(pocketDir);
  assert.strictEqual(listed.caps.find((item) => item.capId === capId).status, 'revoked');

  const cleanAudit = agentMerge.audit(pocketDir, { keysDir });
  assert.strictEqual(cleanAudit.ok, true, JSON.stringify(cleanAudit.issues));
  assert.strictEqual(cleanAudit.checks.revocations, true);

  // 篡改撤销账本的一行 → 读取即报 LEDGER_INVALID，审计标红。
  const file = capLib.revocationLedgerPath(pocketDir);
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const tampered = JSON.parse(lines[0]);
  tampered.reason = 'tampered';
  fs.writeFileSync(file, JSON.stringify(tampered) + '\n', 'utf8');
  let threw = null;
  try {
    capLib.readRevocationLedger(pocketDir);
  } catch (error) {
    threw = error;
  }
  assert.ok(threw, 'tampered revocation ledger must throw');
  assert.strictEqual(threw.code, 'LEDGER_INVALID');
  const dirtyAudit = agentMerge.audit(pocketDir, { keysDir });
  assert.strictEqual(dirtyAudit.ok, false);
  assert.ok(dirtyAudit.issues.some((issue) => issue.scope === 'revocations' && issue.code === 'LEDGER_INVALID'));
});

// ── 7. 污点 ──────────────────────────────────────────────────────────────────

test('agent cap 7/8 taint: import capability and imported evidence cannot be strengthened silently', () => {
  const keysDir = tmpProject('cap-taint-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(1);
  const noImport = issueRootCap(human, { agent, trust: { domain: 'td:local', ceiling: 'team', canImport: false } });
  const denied = capLib.checkCapAtPoint(noImport, 'EP-IMPORT', { target: 'claim:foreign', targetStrength: 'unknown' });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.code, 'TRUST_DOMAIN_VIOLATION');

  const canImport = issueRootCap(human, {
    agent, trust: { domain: 'td:local', ceiling: 'team', canImport: true },
  });
  assert.strictEqual(capLib.checkCapAtPoint(canImport, 'EP-IMPORT', { target: 'claim:foreign', targetStrength: 'unknown' }).ok, true);
  assert.strictEqual(capLib.checkCapAtPoint(canImport, 'EP-IMPORT', { target: 'claim:foreign', targetStrength: 'inferred', tainted: true }).ok, true);
  const strengthened = capLib.checkCapAtPoint(canImport, 'EP-IMPORT', {
    target: 'claim:foreign', targetStrength: 'strong', tainted: true,
  });
  assert.strictEqual(strengthened.ok, false);
  assert.strictEqual(strengthened.code, 'TAINTED_TO_STRONG_DENIED');
  assert.strictEqual(capLib.checkCapAtPoint(canImport, 'EP-IMPORT', { target: 'claim:local', targetStrength: 'strong', tainted: false }).ok, true);

  // 污点事件进入合并内核时，来自未授权域的证据不得作为强证据应用：
  // 直接构造带 cap 的事件，EP-WRITE 的 scope 限制先把它拒掉。
  const restricted = issueRootCap(human, {
    agent,
    scope: Object.assign({}, baseScope(agent), {
      write: { shard: 'inbox/agents/' + agent + '.md', files: ['src/allowed.js'], claims: [], eventTypes: ['add-evidence'] },
    }),
  });
  const event = {
    schema: 'journal-event/v1',
    eventId: journal.eventIdOf({
      writerId: agent, seq: 1, ctx: { [agent]: 0 }, base: BASE,
      op: { schema: 'memory-op/v1', kind: 'add-evidence', target: 'claim:foreign', value: { polarity: 'support', strength: 'strong' }, evidence: ['import:other-pocket'] },
    }),
    writerId: agent,
    seq: 1,
    ctx: { [agent]: 0 },
    base: BASE,
    leaseId: null,
    capId: restricted.capId,
    recordedAt: NOW,
    prevEventHash: null,
    op: { schema: 'memory-op/v1', kind: 'add-evidence', target: 'claim:foreign', value: { polarity: 'support', strength: 'strong' }, evidence: ['import:other-pocket'] },
    eventSig: null,
  };
  const merged = kernel.mergeKernel({ snapshotDigest: BASE, frontier: {}, seen: [] }, [event], {
    caps: [restricted], now: NOW, revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(merged.plan.conservation.rejects, 1);
  assert.strictEqual(merged.plan.rejects[0].code, 'SCOPE_VIOLATION');
  assert.strictEqual(merged.state.evidence['claim:foreign'], undefined, 'rejected tainted evidence must not enter truth');
});

// ── 8. 脱敏 / 密钥卫生 ───────────────────────────────────────────────────────

test('agent cap 8/8 redaction: private keys never enter pocket records or audit output', () => {
  const keysDir = tmpProject('cap-redact-keys');
  const { pocketDir } = makePocket('cap-redact');
  const dispatched = agentMerge.dispatch(pocketDir, {
    agentId: agentId(4), role: 'implementer', keysDir,
  });
  assert.strictEqual(dispatched.ok, true, JSON.stringify(dispatched));

  const keyFile = actorLib.keyFilePath(agentId(4), { keysDir });
  const privateKeyRaw = fs.readFileSync(keyFile, 'utf8');
  assert.ok(privateKeyRaw.length > 0, 'private key file must exist');
  if (process.platform !== 'win32') {
    const mode = fs.statSync(keyFile).mode & 0o777;
    assert.strictEqual(mode & 0o077, 0, 'private key file must not be group/world readable, got ' + mode.toString(8));
  }

  // actor 与 cap 记录只含公钥/签名，不含私钥材料。
  const actor = agentMerge.readActorRecord(pocketDir, agentId(4));
  assert.ok(actor.publicKey);
  assert.strictEqual(actor.privateKey, undefined);
  const cap = capLib.readCap(pocketDir, dispatched.capId);
  assert.ok(cap.signature && cap.signature.sig);
  const capText = fs.readFileSync(capLib.capPath(pocketDir, dispatched.capId), 'utf8');
  const actorText = fs.readFileSync(path.join(pocketDir, '.contextpocket', 'actors', agentId(4) + '.json'), 'utf8');
  for (const text of [capText, actorText]) {
    assert.ok(!/PRIVATE KEY/.test(text), 'pocket record must not contain PEM private key');
    assert.ok(text.indexOf(privateKeyRaw.trim()) === -1, 'pocket record must not contain raw private key');
  }

  const audit = agentMerge.audit(pocketDir, { keysDir });
  const auditText = JSON.stringify(audit);
  assert.strictEqual(audit.ok, true, JSON.stringify(audit.issues));
  assert.ok(auditText.indexOf(privateKeyRaw.trim()) === -1, 'audit output must not leak private key material');
  assert.ok(!/privateKey/.test(auditText), 'audit output must not include privateKey fields');

  // 签名载荷域分离：cap 与 actor 的签名输入不同前缀。
  assert.ok(capLib.SIGNATURE_DOMAIN.startsWith('CP-CAP-V1'));
  const actorModule = actorLib;
  assert.ok(actorModule.createActor && capLib.signCap);
});

// ── 旁路 + 并发隔离 ──────────────────────────────────────────────────────────

test('agent cap bypass: direct shard events still obey cap scope, expiry, revocation and redline rules at merge', () => {
  const keysDir = tmpProject('cap-bypass-keys');
  const human = makeHuman(keysDir);
  const agent = agentId(6);
  const cap = issueRootCap(human, { agent });
  const base = { snapshotDigest: BASE, frontier: {}, seen: [] };
  const makeEvent = (seq, op, capId, extra = {}) => ({
    schema: 'journal-event/v1',
    eventId: journal.eventIdOf({
      writerId: agent, seq, ctx: Object.assign({ [agent]: seq - 1 }, extra.ctx || {}), base: BASE, op,
    }),
    writerId: agent,
    seq,
    ctx: Object.assign({ [agent]: seq - 1 }, extra.ctx || {}),
    base: BASE,
    leaseId: null,
    capId: capId === undefined ? cap.capId : capId,
    recordedAt: NOW,
    prevEventHash: null,
    op,
    eventSig: null,
  });

  // 合法事件：应用。
  const okEvent = makeEvent(1, { schema: 'memory-op/v1', kind: 'assert-note', target: 'claim:allowed', value: 'allowed' });
  const okResult = kernel.mergeKernel(base, [okEvent], { caps: [cap], now: NOW, revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(okResult.plan.conservation.applied, 1);
  assert.ok(okResult.state.notes['claim:allowed']);

  // 过期 cap：直接写分片也逃不过合并时的权威校验。
  const expiredCap = issueRootCap(human, {
    agent,
    validity: { notBefore: NOT_BEFORE, expiresAt: '2026-02-01T00:00:00.000Z', maxDepth: 1, delegable: true },
  });
  const expiredEvent = makeEvent(1, { schema: 'memory-op/v1', kind: 'assert-note', target: 'claim:allowed', value: 'late' }, expiredCap.capId);
  const expiredResult = kernel.mergeKernel(base, [expiredEvent], {
    caps: [expiredCap], now: NOW, revocations: { entries: [], epoch: 0 },
  });
  assert.strictEqual(expiredResult.plan.rejects[0].code, 'CAP_EXPIRED');
  assert.strictEqual(expiredResult.state.notes['claim:allowed'], undefined);

  // 撤销后：拒绝。
  const revokedResult = kernel.mergeKernel(base, [okEvent], {
    caps: [cap], now: NOW, revocations: { entries: [{ capId: cap.capId }], epoch: 1 },
  });
  assert.strictEqual(revokedResult.plan.rejects[0].code, 'CAP_REVOKED');

  // 无 cap 直写红线：SCOPE_VIOLATION。
  const redline = makeEvent(2, { schema: 'memory-op/v1', kind: 'assert-note', target: 'knowledge.md', value: 'bypass' }, null);
  const redlineResult = kernel.mergeKernel(base, [redline], { caps: [cap], now: NOW, revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(redlineResult.plan.rejects[0].code, 'SCOPE_VIOLATION');

  // 有 cap 但越界文件：拒绝。
  const outOfScope = makeEvent(3, {
    schema: 'memory-op/v1', kind: 'assert-note', target: 'claim:allowed', value: 'x', files: ['src/other.js'],
  });
  const outResult = kernel.mergeKernel(base, [outOfScope], { caps: [cap], now: NOW, revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(outResult.plan.rejects[0].code, 'SCOPE_VIOLATION');

  // 红线目标即使有 cap 但没有写权限：REDLINE_WRITE_DENIED。
  const redlineWithCap = makeEvent(4, { schema: 'memory-op/v1', kind: 'assert-note', target: 'knowledge.md', value: 'x' });
  const redlineCapResult = kernel.mergeKernel(base, [redlineWithCap], { caps: [cap], now: NOW, revocations: { entries: [], epoch: 0 } });
  assert.strictEqual(redlineCapResult.plan.rejects[0].code, 'REDLINE_WRITE_DENIED');
});

test('agent cap concurrency: independent caps, budgets and revocation stay isolated per agent', () => {
  const keysDir = tmpProject('cap-concurrency-keys');
  const { pocketDir } = makePocket('cap-concurrency');
  const a = agentMerge.dispatch(pocketDir, {
    agentId: agentId(10), role: 'implementer', keysDir,
    budget: { events: 1, bytes: 65536, tokens: 1000, toolCalls: 10 },
  });
  const b = agentMerge.dispatch(pocketDir, {
    agentId: agentId(11), role: 'implementer', keysDir,
    budget: { events: 5, bytes: 65536, tokens: 1000, toolCalls: 10 },
  });
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.strictEqual(b.ok, true, JSON.stringify(b));

  const aFirst = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:a1', value: 'A first', keysDir,
  });
  assert.strictEqual(aFirst.ok, true, JSON.stringify(aFirst));
  const aSecond = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:a2', value: 'A second', keysDir,
  });
  assert.strictEqual(aSecond.ok, false);
  assert.strictEqual(aSecond.code, 'BUDGET_EXCEEDED');

  const bFirst = agentMerge.append(pocketDir, {
    capId: b.capId, kind: 'assert-note', target: 'note:b1', value: 'B first', keysDir,
  });
  assert.strictEqual(bFirst.ok, true, JSON.stringify(bFirst));

  // 撤销 A 的 cap 不影响 B 的 cap 与分片。
  const revoked = agentMerge.capRevoke(pocketDir, { capId: a.capId, reason: 'A done', keysDir });
  assert.strictEqual(revoked.ok, true, JSON.stringify(revoked));
  const bSecond = agentMerge.append(pocketDir, {
    capId: b.capId, kind: 'assert-note', target: 'note:b2', value: 'B second', keysDir,
  });
  assert.strictEqual(bSecond.ok, true, JSON.stringify(bSecond));
  const aBlocked = agentMerge.append(pocketDir, {
    capId: a.capId, kind: 'assert-note', target: 'note:a3', value: 'A blocked', keysDir,
  });
  assert.strictEqual(aBlocked.ok, false);
  assert.strictEqual(aBlocked.code, 'CAP_REVOKED');

  // 两个写者的事件在合并时互不干扰：B 的两条应用，A 的一条应用且分片独立。
  const merged = agentMerge.merge(pocketDir, { keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.plan.conservation.input, 3);
  // A 的事件在撤销前写入分片，但合并时按当前撤销账本重验 → 拒绝；B 的两条照常应用。
  assert.strictEqual(merged.plan.conservation.applied, 2);
  assert.strictEqual(merged.plan.conservation.rejects, 1);
  assert.strictEqual(merged.plan.rejects[0].code, 'CAP_REVOKED');
  assert.strictEqual(merged.plan.rejects[0].eventId, aFirst.event.eventId);
  const status = agentMerge.status(pocketDir);
  assert.strictEqual(status.shards.length, 2);
  assert.strictEqual(status.unmerged, 3);
});
