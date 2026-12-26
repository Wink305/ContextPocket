'use strict';

/**
 * ContextPocket 4.0 M3 — Agent Merge（dispatch → context → append → result → merge → audit）
 *
 * 业务编排层：把 actor / agent-cap / agent-journal / merge-kernel / merge-ledger /
 * conflict-node 串成 CLI 与 MCP 共用的操作。所有写入面都在显式参数下才发生：
 *   - append/result 只写自己的分片（提案，不是事实）；
 *   - merge --apply --approve 才在口袋锁内按拓扑序写真相/ChangeSet/Conflict；
 *   - inbox/ 与 .contextpocket/ 都不进入快照与普通读（未合并不可见）。
 *
 * 契约：docs/AGENT-PROTOCOL.md、docs/contracts/agent-result.v1.md
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson, createSnapshot } = require('./memory-snapshot');
const { withPocketLock, writeAtomic, ensureDir, normalizeText } = require('./io');
const actorLib = require('./actor');
const capLib = require('./agent-cap');
const journal = require('./agent-journal');
const kernel = require('./merge-kernel');
const ledger = require('./merge-ledger');
const ledgerBundle = require('./ledger-bundle');
const councilMinutesLib = require('./council-minutes');
const conflictNode = require('./conflict-node');
const intentLib = require('./intent');
const writer = require('./writer');

const AGENT_RESULT_SCHEMA = 'agent-result/v1';
const RESULT_FIELDS = ['schema', 'resultId', 'taskId', 'agentId', 'capId', 'baseSnapshotId', 'status', 'summary', 'claims', 'artifacts', 'proposedChanges', 'testsRun', 'blockedBy', 'notes', 'createdAt'];
const RESULT_STATUSES = ['completed', 'failed', 'blocked', 'partial'];

const AG_RE = /^ag_[0-9a-f]{12}$/;
const CAP_RE = /^cap_[0-9a-f]{16}$/;
const TASK_RE = /^task_[0-9a-f]{12}$/;
const LEASE_RE = /^lease_[0-9a-f]{16}$/;
const RES_RE = /^res_[0-9a-f]{16}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const RUN_RE = /^run_[0-9a-f]{24}$/;
const TESTID_RE = /^test:run_[0-9a-f]{24}\/[0-9a-f]{16}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ZERO_DIGEST = 'sha256:' + '0'.repeat(64);

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStr(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStrArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isIsoTime(value) {
  return typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function safePath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.indexOf('\\') !== -1 || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  if (value.split('/').some((seg) => seg === '..' || seg === '.')) return false;
  return true;
}

function addErr(errors, code, message) {
  errors.push({ code, message });
}

function fieldErrors(errors, doc, allowed) {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(doc)) {
    if (!allowedSet.has(key)) addErr(errors, 'UNKNOWN_FIELD', 'unknown field: ' + key);
  }
}

// ── agent-result/v1 校验 ────────────────────────────────────────────────────

function validateAgentResult(doc) {
  const errors = [];
  if (!isObject(doc)) {
    addErr(errors, 'NOT_OBJECT', 'agent result must be an object');
    return errors;
  }
  fieldErrors(errors, doc, RESULT_FIELDS);
  if (doc.schema !== AGENT_RESULT_SCHEMA) addErr(errors, 'SCHEMA', 'schema must be ' + AGENT_RESULT_SCHEMA);
  if (typeof doc.resultId !== 'string' || !RES_RE.test(doc.resultId)) addErr(errors, 'BAD_ID', 'resultId must be res_<16hex>');
  if (typeof doc.taskId !== 'string' || !TASK_RE.test(doc.taskId)) addErr(errors, 'BAD_ID', 'taskId invalid');
  if (typeof doc.agentId !== 'string' || !AG_RE.test(doc.agentId)) addErr(errors, 'BAD_ID', 'agentId invalid');
  if (typeof doc.capId !== 'string' || !CAP_RE.test(doc.capId)) addErr(errors, 'BAD_ID', 'capId invalid');
  if (typeof doc.baseSnapshotId !== 'string' || !HASH_RE.test(doc.baseSnapshotId)) addErr(errors, 'BAD_HASH', 'baseSnapshotId must be sha256');
  if (RESULT_STATUSES.indexOf(doc.status) === -1) addErr(errors, 'UNKNOWN_STATUS', 'status invalid: ' + doc.status);
  if (!isStr(doc.summary)) addErr(errors, 'MISSING_FIELD', 'summary required');
  if (!Array.isArray(doc.claims)) addErr(errors, 'FIELD_TYPE', 'claims must be an array');
  else {
    doc.claims.forEach((c, i) => {
      const where = 'claims[' + i + ']';
      if (!isObject(c)) {
        addErr(errors, 'FIELD_TYPE', where + ' must be an object');
        return;
      }
      fieldErrors(errors, c, ['id', 'text', 'anchors', 'strength']);
      if (!isStr(c.text)) addErr(errors, 'MISSING_FIELD', where + '.text required');
      if (c.id !== undefined && typeof c.id !== 'string') addErr(errors, 'FIELD_TYPE', where + '.id must be string');
      if (!isStrArray(c.anchors)) addErr(errors, 'FIELD_TYPE', where + '.anchors must be strings');
      if (['inferred', 'weak', 'strong', 'confirmed'].indexOf(c.strength) === -1) addErr(errors, 'FIELD_TYPE', where + '.strength invalid');
      if (Array.isArray(c.anchors) && c.anchors.length === 0 && c.strength !== 'inferred') {
        addErr(errors, 'UNANCHORED_CLAIM', where + ' has no anchor so strength must be inferred');
      }
    });
  }
  if (!Array.isArray(doc.artifacts)) addErr(errors, 'FIELD_TYPE', 'artifacts must be an array');
  else {
    doc.artifacts.forEach((a, i) => {
      const where = 'artifacts[' + i + ']';
      if (!isObject(a)) {
        addErr(errors, 'FIELD_TYPE', where + ' must be an object');
        return;
      }
      fieldErrors(errors, a, ['path', 'sha256', 'change']);
      if (!safePath(a.path)) addErr(errors, 'BAD_PATH', where + '.path invalid');
      if (a.sha256 !== undefined && (typeof a.sha256 !== 'string' || !HASH_RE.test(a.sha256))) addErr(errors, 'BAD_HASH', where + '.sha256 must be sha256');
      if (['added', 'modified', 'deleted'].indexOf(a.change) === -1) addErr(errors, 'FIELD_TYPE', where + '.change invalid');
    });
  }
  if (!Array.isArray(doc.proposedChanges)) addErr(errors, 'FIELD_TYPE', 'proposedChanges must be an array');
  else {
    doc.proposedChanges.forEach((p, i) => {
      const where = 'proposedChanges[' + i + ']';
      if (!isObject(p)) {
        addErr(errors, 'FIELD_TYPE', where + ' must be an object');
        return;
      }
      fieldErrors(errors, p, ['changeId', 'target', 'diffHash', 'summary']);
      if (!isStr(p.target) || !isStr(p.summary)) addErr(errors, 'MISSING_FIELD', where + ' needs target/summary');
      if (p.diffHash !== undefined && (typeof p.diffHash !== 'string' || !HASH_RE.test(p.diffHash))) addErr(errors, 'BAD_HASH', where + '.diffHash must be sha256');
    });
  }
  if (!Array.isArray(doc.testsRun)) addErr(errors, 'FIELD_TYPE', 'testsRun must be an array');
  else {
    doc.testsRun.forEach((t, i) => {
      const where = 'testsRun[' + i + ']';
      if (!isObject(t)) {
        addErr(errors, 'FIELD_TYPE', where + ' must be an object');
        return;
      }
      if ('result' in t) addErr(errors, 'SELF_REPORTED_PASS', where + ' may not self-report result; use claimedResult');
      fieldErrors(errors, t, ['testId', 'runId', 'reportFile', 'artifactDigest', 'sourceFile', 'sourceHash', 'claimedResult', 'verification', 'verifiedBy', 'hostRunId']);
      if (typeof t.testId !== 'string' || !TESTID_RE.test(t.testId)) addErr(errors, 'BAD_TESTS_RUN', where + '.testId invalid');
      if (typeof t.runId !== 'string' || !RUN_RE.test(t.runId)) addErr(errors, 'BAD_TESTS_RUN', where + '.runId invalid');
      if (!safePath(t.reportFile)) addErr(errors, 'BAD_PATH', where + '.reportFile invalid');
      if (!safePath(t.sourceFile)) addErr(errors, 'BAD_PATH', where + '.sourceFile invalid');
      if (typeof t.artifactDigest !== 'string' || !HASH_RE.test(t.artifactDigest)) addErr(errors, 'BAD_HASH', where + '.artifactDigest invalid');
      if (typeof t.sourceHash !== 'string' || !HASH_RE.test(t.sourceHash)) addErr(errors, 'BAD_HASH', where + '.sourceHash invalid');
      if (['passed', 'failed', 'error', 'skipped'].indexOf(t.claimedResult) === -1) addErr(errors, 'BAD_TESTS_RUN', where + '.claimedResult invalid');
      if (['pending', 'host-verified'].indexOf(t.verification) === -1) addErr(errors, 'BAD_TESTS_RUN', where + '.verification invalid');
      if (t.verification === 'host-verified') {
        if (!isStr(t.verifiedBy) || t.verifiedBy.indexOf('host:') !== 0 || typeof t.hostRunId !== 'string' || !RUN_RE.test(t.hostRunId)) {
          addErr(errors, 'VERIFICATION_MISSING', where + ' host-verified needs verifiedBy host: and hostRunId');
        }
      }
    });
  }
  if (!isStrArray(doc.blockedBy)) addErr(errors, 'FIELD_TYPE', 'blockedBy must be strings');
  if (doc.notes !== undefined && typeof doc.notes !== 'string') addErr(errors, 'FIELD_TYPE', 'notes must be string');
  if (!isIsoTime(doc.createdAt)) addErr(errors, 'FIELD_TYPE', 'createdAt invalid');
  return errors;
}

// ── 落盘辅助 ────────────────────────────────────────────────────────────────

function actorsDir(pocketDir) { return path.join(pocketDir, '.contextpocket', 'actors'); }
function actorFile(pocketDir, actorId) { return path.join(actorsDir(pocketDir), actorId + '.json'); }
function leasesDir(pocketDir) { return path.join(pocketDir, '.contextpocket', 'leases'); }
function leaseFile(pocketDir, leaseId) { return path.join(leasesDir(pocketDir), leaseId + '.json'); }
function resultsDir(pocketDir) { return path.join(pocketDir, '.contextpocket', 'results'); }
function resultFile(pocketDir, resultId) { return path.join(resultsDir(pocketDir), resultId + '.json'); }
function mergeStateFile(pocketDir) { return path.join(pocketDir, '.contextpocket', 'merge-state.json'); }

function saveActorRecord(pocketDir, actor) {
  ensureDir(actorsDir(pocketDir));
  writeAtomic(actorFile(pocketDir, actor.actorId), JSON.stringify(actor, null, 2) + '\n');
  return actor;
}

function readActorRecord(pocketDir, actorId) {
  try {
    return JSON.parse(fs.readFileSync(actorFile(pocketDir, actorId), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function listActorRecords(pocketDir) {
  let names = [];
  try {
    names = fs.readdirSync(actorsDir(pocketDir)).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const out = [];
  for (const name of names) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(actorsDir(pocketDir), name), 'utf8'))); } catch (e) { /* skip */ }
  }
  return out;
}

function keyringOf(pocketDir) {
  const map = {};
  for (const actor of listActorRecords(pocketDir)) {
    if (actor && actor.keyId && actor.publicKey) map[actor.keyId] = actor.publicKey;
  }
  return map;
}

function readMergeState(pocketDir) {
  try {
    const state = JSON.parse(fs.readFileSync(mergeStateFile(pocketDir), 'utf8'));
    if (isObject(state)) {
      return {
        coveredFrontier: isObject(state.coveredFrontier) ? state.coveredFrontier : {},
        seen: Array.isArray(state.seen) ? state.seen : [],
        mergedEventIds: Array.isArray(state.mergedEventIds) ? state.mergedEventIds : [],
        changesets: Array.isArray(state.changesets) ? state.changesets : [],
        decisions: Array.isArray(state.decisions) ? state.decisions : [],
        batches: Array.isArray(state.batches) ? state.batches : [],
        lastPlanId: state.lastPlanId || null,
        lastProofDigest: state.lastProofDigest || null,
        updatedAt: state.updatedAt || null,
      };
    }
  } catch (e) { /* 缺失或损坏按空处理 */ }
  return { coveredFrontier: {}, seen: [], mergedEventIds: [], changesets: [], decisions: [], batches: [], lastPlanId: null, lastProofDigest: null, updatedAt: null };
}

function saveMergeState(pocketDir, state) {
  writeAtomic(mergeStateFile(pocketDir), JSON.stringify(state, null, 2) + '\n');
  return state;
}

function ensureLocalHuman(pocketDir, options = {}) {
  const actorId = options.actorId || ('human_' + sha256Hex('local-owner').slice(0, 8));
  const existing = readActorRecord(pocketDir, actorId);
  if (existing) {
    const key = actorLib.readKeyFile(actorLib.keyFilePath(actorId, { keysDir: options.keysDir }));
    return { actor: existing, privateKey: key.privateKey };
  }
  const key = actorLib.loadOrCreateKey(actorId, { keysDir: options.keysDir });
  const actor = actorLib.createActor({
    actorId,
    kind: 'human',
    displayName: options.displayName || 'Pocket Owner',
    roles: ['owner', 'reviewer'],
    trustDomain: options.trustDomain || 'td:local',
  }, { privateKey: key.privateKey });
  saveActorRecord(pocketDir, actor);
  return { actor, privateKey: key.privateKey };
}

function snapshotDigestOf(pocketDir) {
  return createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId;
}

function readRevocationsSafe(pocketDir) {
  try {
    return capLib.readRevocationLedger(pocketDir);
  } catch (error) {
    return { entries: [], epoch: 0, head: null, error: error.message };
  }
}

function verifyCapForUse(pocketDir, cap, options = {}) {
  const caps = capLib.listCaps(pocketDir);
  const publicKeys = keyringOf(pocketDir);
  const revocations = readRevocationsSafe(pocketDir);
  return capLib.verifyCapChain(cap, {
    caps,
    publicKeys,
    now: options.now || new Date().toISOString(),
    revocations,
    strict: options.strict === true,
  });
}

function resolveCap(pocketDir, options = {}) {
  if (options.capId) {
    const cap = capLib.readCap(pocketDir, options.capId);
    if (!cap) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'cap not found: ' + options.capId };
    return { ok: true, cap };
  }
  const agentId = options.agentId;
  if (!agentId) return { ok: false, code: 'BAD_SUBJECT', reason: 'agentId or capId is required' };
  const caps = capLib.listCaps(pocketDir).filter((cap) => cap.subject && cap.subject.agentId === agentId);
  if (!caps.length) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'no cap for agent ' + agentId };
  caps.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return { ok: true, cap: caps[0] };
}

// ── 1. dispatch ─────────────────────────────────────────────────────────────

function dispatch(pocketDir, options = {}) {
  const agentId = options.agentId || actorLib.generateActorId('agent');
  if (!AG_RE.test(agentId)) return { ok: false, code: 'BAD_SUBJECT', reason: 'agentId must be ag_<12hex>' };
  // 4.0-yuan-wb：显式传入 subagentEdition（或环境变量 CONTEXT_POCKET_SUBAGENT_EDITION）时强制必须是 Yuan。
  // 未传该参数的 Quan / 测试直连 dispatch 保持核心向后兼容。
  const subagentEdition = options.subagentEdition !== undefined && options.subagentEdition !== null
    ? options.subagentEdition
    : (process.env.CONTEXT_POCKET_SUBAGENT_EDITION || undefined);
  if (subagentEdition !== undefined && subagentEdition !== 'yuan') {
    return {
      ok: false,
      code: 'SUBAGENT_EDITION_MISMATCH',
      reason: 'subagent edition must be yuan for the WorkBuddy plugin (got ' + String(subagentEdition) + '); only Yuan CLI and Yuan MCP context_pocket_pocket_* are allowed',
    };
  }
  const role = options.role || 'implementer';
  const taskId = options.taskId || ('task_' + crypto.randomBytes(6).toString('hex'));
  if (!TASK_RE.test(taskId)) return { ok: false, code: 'BAD_ID', reason: 'taskId must be task_<12hex>' };
  const leaseId = options.leaseId || ('lease_' + crypto.randomBytes(8).toString('hex'));
  if (!LEASE_RE.test(leaseId)) return { ok: false, code: 'BAD_ID', reason: 'leaseId must be lease_<16hex>' };

  // 签发人：根 cap 必须人类；委托 cap 由父 cap 的 subject agent 签发
  let issuer;
  let issuerPrivateKey;
  let parentCap = null;
  if (options.parentCapId) {
    parentCap = capLib.readCap(pocketDir, options.parentCapId);
    if (!parentCap) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'parent cap not found: ' + options.parentCapId };
    const parentKey = actorLib.loadOrCreateKey(parentCap.subject.agentId, { keysDir: options.keysDir });
    issuer = {
      actorId: parentCap.subject.agentId,
      kind: 'agent',
      keyId: actorLib.keyIdOfPublicKey(parentKey.publicKey),
    };
    issuerPrivateKey = parentKey.privateKey;
  } else {
    const human = ensureLocalHuman(pocketDir, options);
    issuer = { actorId: human.actor.actorId, kind: 'human', keyId: human.actor.keyId };
    issuerPrivateKey = human.privateKey;
  }

  const agentKey = actorLib.loadOrCreateKey(agentId, { keysDir: options.keysDir });
  const agentActor = actorLib.createActor({
    actorId: agentId,
    kind: 'agent',
    displayName: options.displayName || ('Agent ' + agentId.slice(3, 11)),
    roles: ['contributor'],
    trustDomain: options.trustDomain || 'td:local',
    parentActorId: issuer.actorId,
  }, { privateKey: agentKey.privateKey });
  saveActorRecord(pocketDir, agentActor);

  const snapshotId = options.snapshotId || snapshotDigestOf(pocketDir);
  const frameId = options.frameId || ('frame_' + sha256Hex(snapshotId).slice(0, 24));
  const now = new Date();
  const ttlMinutes = Number.isFinite(Number(options.ttlMinutes)) && Number(options.ttlMinutes) > 0 ? Number(options.ttlMinutes) : 240;
  const expiresAt = options.expiresAt || new Date(now.getTime() + ttlMinutes * 60000).toISOString();
  const notBefore = options.notBefore || new Date(now.getTime() - 60000).toISOString();

  const baseScope = {
    pockets: [path.basename(pocketDir) || 'main'],
    read: { pages: ['log.md', 'state.md', 'requirements.md', 'decisions.md', 'knowledge.md'], globs: ['*.md'], exclude: ['.contextpocket/**', 'inbox/**'] },
    write: { shard: 'inbox/agents/' + agentId + '.md', files: [], claims: [], eventTypes: [] },
    merge: { allow: false, targets: [], requiresApproval: true },
    readOnly: ['knowledge.md', 'decisions.md', 'absolute.md'],
  };
  const scope = options.scope ? Object.assign({}, baseScope, options.scope, {
    read: Object.assign({}, baseScope.read, options.scope.read || {}),
    write: Object.assign({}, baseScope.write, options.scope.write || {}, { shard: 'inbox/agents/' + agentId + '.md' }),
    merge: Object.assign({}, baseScope.merge, options.scope.merge || {}),
  }) : baseScope;

  const cap = capLib.createCap({
    parentCapId: parentCap ? parentCap.capId : null,
    leaseId,
    issuer,
    subject: { agentId, actorId: agentId, role },
    taskId,
    scope,
    trust: Object.assign({ domain: 'td:local', ceiling: 'team', canImport: false }, options.trust || {}),
    budget: Object.assign({ events: 200, bytes: 262144, tokens: 8000, toolCalls: 40 }, options.budget || {}),
    validity: {
      notBefore,
      expiresAt,
      maxDepth: options.maxDepth === undefined ? 1 : options.maxDepth,
      delegable: options.delegable === undefined ? true : options.delegable,
    },
    base: { snapshotId, frameId },
    caveats: (options.caveats || [{ type: 'require-human-approval', targets: ['knowledge.md', 'decisions.md', 'absolute.md'] }]).concat(
      subagentEdition === 'yuan'
        ? [{ type: 'yuan-only-tools', targets: ['context_pocket_pocket_*', 'context-pocket-yuan'] }]
        : []
    ),
    revocation: { minEpoch: readRevocationsSafe(pocketDir).epoch || 0, ledger: '.contextpocket/revocations.jsonl' },
    createdAt: now.toISOString(),
  }, { privateKey: issuerPrivateKey });

  const capErrors = capLib.validateAgentCap(cap);
  if (capErrors.length) return { ok: false, code: capErrors[0].code, reason: capErrors[0].message, errors: capErrors };
  capLib.saveCap(pocketDir, cap);

  const lease = {
    schema: 'agent-lease/v1',
    leaseId,
    agentId,
    taskId,
    capId: cap.capId,
    baseSnapshotId: snapshotId,
    createdAt: now.toISOString(),
    expiresAt,
    status: 'open',
  };
  ensureDir(leasesDir(pocketDir));
  ensureDir(journal.shardDir(pocketDir));
  writeAtomic(leaseFile(pocketDir, leaseId), JSON.stringify(lease, null, 2) + '\n');
  ledgerBundle.appendLeaseEntry(pocketDir, lease);
  const intent = intentLib.openIntent(pocketDir, {
    claimId: null,
    author: agentId,
    files: scope.write.files || [],
    baseSnapshotId: snapshotId,
    ttlMinutes,
  });

  return Object.assign({
    ok: true,
    agentId,
    taskId,
    leaseId,
    capId: cap.capId,
    shard: scope.write.shard,
    role,
    cap,
    lease,
    intent: intent.intent ? { intentId: intent.intent.intentId, conflicts: intent.conflicts || [] } : null,
  }, subagentEdition === 'yuan' ? { subagentEdition: 'yuan' } : {});
}

// ── 2. context（EP-READ：只编译 scope 内页，范围外整页剔除） ────────────────

function context(pocketDir, options = {}) {
  const resolved = resolveCap(pocketDir, options);
  if (!resolved.ok) return resolved;
  const cap = resolved.cap;
  const verified = verifyCapForUse(pocketDir, cap, options);
  if (!verified.ok) return { ok: false, code: verified.code, reason: verified.reason };

  const root = path.resolve(pocketDir);
  const maxBytes = Number.isFinite(Number(options.maxBytes)) ? Number(options.maxBytes) : (cap.budget.bytes || 262144);
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    return { ok: false, code: 'IO_ERROR', reason: error.message };
  }
  const pages = [];
  let used = 0;
  for (const name of names) {
    if (!capLib.pageAllowed(cap, name)) continue;
    const content = normalizeText(fs.readFileSync(path.join(root, name), 'utf8'));
    const bytes = Buffer.byteLength(content, 'utf8');
    if (used + bytes > maxBytes) continue;
    used += bytes;
    pages.push({ path: name, content });
  }
  return {
    ok: true,
    agentId: cap.subject.agentId,
    taskId: cap.taskId,
    capId: cap.capId,
    shard: cap.scope.write.shard,
    budget: { bytes: maxBytes, used },
    pages,
  };
}

// ── 3. append（EP-WRITE：只写自己的分片） ───────────────────────────────────

function buildOp(options) {
  if (options.op) return options.op;
  const op = {
    schema: 'memory-op/v1',
    kind: options.kind,
    target: options.target,
    value: options.value,
  };
  for (const key of ['evidence', 'anchors', 'files', 'seenTags']) {
    if (options[key] !== undefined) op[key] = options[key];
  }
  if (options.reason !== undefined) op.reason = options.reason;
  if (options.actor !== undefined) op.actor = options.actor;
  return op;
}

function append(pocketDir, options = {}) {
  const resolved = resolveCap(pocketDir, options);
  if (!resolved.ok) return resolved;
  const cap = resolved.cap;
  const verified = verifyCapForUse(pocketDir, cap, options);
  if (!verified.ok) return { ok: false, code: verified.code, reason: verified.reason };

  const op = buildOp(options);
  const opErrors = journal.validateMemoryOp(op);
  if (opErrors.length) return { ok: false, code: opErrors[0].code, reason: opErrors[0].message, errors: opErrors };
  if (!op.actor) op.actor = cap.subject.agentId;

  const check = capLib.checkCapAtPoint(cap, 'EP-WRITE', {
    path: cap.scope.write.shard,
    eventType: op.kind,
    claim: op.target,
    op,
  });
  if (!check.ok) return { ok: false, code: check.code, reason: check.reason };

  // 预算：分片内已有事件数不得超过 cap.budget.events
  const shard = journal.readShard(pocketDir, cap.subject.agentId);
  if (shard.events.length >= cap.budget.events) {
    return { ok: false, code: 'BUDGET_EXCEEDED', reason: 'event budget exhausted (' + cap.budget.events + ')' };
  }

  try {
    const appended = journal.appendEvent(pocketDir, {
      writerId: cap.subject.agentId,
      op,
      base: options.base,
      ctx: options.ctx,
      leaseId: cap.leaseId,
      capId: cap.capId,
      recordedAt: options.recordedAt,
      eventSig: options.eventSig,
    });
    return {
      ok: true,
      agentId: cap.subject.agentId,
      capId: cap.capId,
      duplicate: appended.duplicate,
      event: appended.event,
    };
  } catch (error) {
    return { ok: false, code: error.code || 'APPEND_FAILED', reason: error.message, errors: error.errors };
  }
}

// ── 4. result（结果信封是提案；只追加到自己的分片） ─────────────────────────

function resultEventsOf(doc, verifiedTestEvents) {
  const events = [];
  const base = doc.baseSnapshotId;
  for (const claim of doc.claims) {
    const target = 'claim:' + (claim.id || sha256Hex(claim.text).slice(0, 12));
    events.push({
      kind: 'assert-claim',
      target,
      value: { text: claim.text, strength: claim.strength },
      anchors: claim.anchors.slice(),
      actor: doc.agentId,
    });
  }
  for (const change of doc.proposedChanges) {
    const kind = /decision/i.test(change.target) ? 'propose-decision' : 'propose-knowledge';
    const target = change.changeId || ('change:' + sha256Hex(change.target + '\u0000' + change.summary).slice(0, 12));
    const value = { baseSnapshotId: base, summary: change.summary };
    if (change.diffHash) value.diffHash = change.diffHash;
    events.push({ kind, target, value, actor: doc.agentId });
  }
  if (Array.isArray(verifiedTestEvents)) {
    for (const item of verifiedTestEvents) events.push(item);
  } else {
    for (const test of doc.testsRun) {
      events.push({
        kind: 'record-test',
        target: test.testId,
        value: {
          runId: test.runId,
          testId: test.testId,
          result: test.claimedResult,
          artifactDigest: test.artifactDigest,
          sourceFile: test.sourceFile,
          sourceHash: test.sourceHash,
        },
        actor: doc.agentId,
      });
    }
  }
  events.push({
    kind: 'assert-note',
    target: 'result:' + doc.resultId,
    value: { text: '[' + doc.status + '] ' + doc.summary },
    actor: doc.agentId,
  });
  return events;
}

function resultEvidenceFile(pocketDir, resultId) {
  return path.join(resultsDir(pocketDir), resultId + '.evidence.json');
}

/**
 * M4 §4.4：不信任子智能体自述 claimedResult。逐 run 在宿主重读 reportFile：
 * 必须在 cap.scope.write.files 内、字节 sha256 等于 artifactDigest，再用 test-evidence
 * 同一解析器与 buildTestEvidence 生成规范化证据与 Test testId/result。
 */
function prepareVerifiedTestRuns(pocketDir, doc, cap, options) {
  if (!doc.testsRun || doc.testsRun.length === 0) return { ok: true, events: [], evidenceDocs: [] };
  const testEvidence = require('./test-evidence');
  const projectRoot = options.projectRoot || options.root || path.dirname(pocketDir);
  const allowedFiles = (cap.scope && cap.scope.write && cap.scope.write.files) || [];
  const groups = new Map();
  doc.testsRun.forEach((t, idx) => {
    if (!groups.has(t.runId)) groups.set(t.runId, []);
    groups.get(t.runId).push({ item: t, idx });
  });
  const byIndex = new Map();
  const evidenceDocs = [];
  for (const runId of Array.from(groups.keys()).sort()) {
    const group = groups.get(runId);
    const first = group[0].item;
    for (const entry of group) {
      if (entry.item.reportFile !== first.reportFile || entry.item.artifactDigest !== first.artifactDigest) {
        return { ok: false, code: 'REPORT_RUN_MISMATCH', reason: 'testsRun items sharing runId must reference the same reportFile and artifactDigest: ' + runId };
      }
    }
    const scopeHit = allowedFiles.indexOf(first.reportFile) !== -1 ||
      allowedFiles.some((f) => typeof f === 'string' && f.endsWith('/') && first.reportFile.indexOf(f) === 0);
    if (!scopeHit) {
      return { ok: false, code: 'SCOPE_VIOLATION', reason: 'reportFile ' + first.reportFile + ' is outside cap scope.write.files' };
    }
    const reportPath = path.resolve(projectRoot, first.reportFile);
    const rootResolved = path.resolve(projectRoot);
    if (reportPath !== rootResolved && reportPath.indexOf(rootResolved + path.sep) !== 0) {
      return { ok: false, code: 'REPORT_OUT_OF_SCOPE', reason: 'reportFile escapes project root: ' + first.reportFile };
    }
    let reportBytes;
    try { reportBytes = fs.readFileSync(reportPath); }
    catch (e) { return { ok: false, code: 'REPORT_UNREADABLE', reason: 'cannot read reportFile ' + first.reportFile + ': ' + e.message }; }
    const actualDigest = 'sha256:' + crypto.createHash('sha256').update(reportBytes).digest('hex');
    if (actualDigest !== first.artifactDigest) {
      return { ok: false, code: 'REPORT_DIGEST_MISMATCH', reason: 'report bytes sha256 ' + actualDigest + ' != claimed artifactDigest ' + first.artifactDigest };
    }
    const ext = path.extname(first.reportFile).toLowerCase();
    const format = options.reportFormat || (ext === '.xml' ? 'junit' : ext === '.tap' ? 'tap' : ext === '.json' ? 'coverage' : 'junit');
    const parsed = testEvidence.parseReport(format, reportBytes.toString('utf8'));
    if (!parsed.ok) return { ok: false, code: parsed.code || 'E_EVIDENCE_FORMAT', reason: parsed.message };
    let evidence;
    try {
      evidence = testEvidence.buildTestEvidence(parsed.parsed, {
        runId,
        actor: options.actor || ('host:' + doc.agentId),
        artifactDigest: first.artifactDigest,
        sourceFile: first.sourceFile,
        sourceHash: first.sourceHash,
        format,
        recordedAt: options.recordedAt || doc.createdAt,
        claimIds: [],
      });
    } catch (e) {
      return { ok: false, code: e.code || 'E_EVIDENCE_SCHEMA', reason: e.message };
    }
    evidenceDocs.push(evidence);
    group.forEach((entry, pos) => {
      const item = entry.item;
      const matched = evidence.tests.find((et) => et.testId === item.testId) ||
        (evidence.tests.length === 1 ? evidence.tests[0] : evidence.tests[pos]) ||
        evidence.tests.find((et) => et.result === item.claimedResult) || null;
      if (!matched) throw Object.assign(new Error('no matching testcase in report for ' + item.testId), { code: 'TEST_NOT_IN_REPORT' });
      byIndex.set(entry.idx, {
        kind: 'record-test',
        target: matched.testId,
        value: {
          runId,
          testId: matched.testId,
          result: matched.result,
          artifactDigest: first.artifactDigest,
          sourceFile: item.sourceFile,
          sourceHash: item.sourceHash,
          claimedResult: item.claimedResult,
          resultId: doc.resultId,
        },
        actor: doc.agentId,
      });
    });
  }
  const verifiedEvents = doc.testsRun.map((_, idx) => byIndex.get(idx));
  return { ok: true, events: verifiedEvents, evidenceDocs };
}

function result(pocketDir, options = {}) {
  let doc = options.result;
  if (!doc && options.file) {
    try {
      doc = JSON.parse(fs.readFileSync(options.file, 'utf8'));
    } catch (error) {
      return { ok: false, code: 'BAD_JSON', reason: error.message };
    }
  }
  if (!doc && options.resultId) {
    try {
      doc = JSON.parse(fs.readFileSync(resultFile(pocketDir, options.resultId), 'utf8'));
    } catch (error) {
      return { ok: false, code: 'NOT_FOUND', reason: 'result not found: ' + options.resultId };
    }
  }
  if (!isObject(doc)) return { ok: false, code: 'NOT_OBJECT', reason: 'result envelope is required' };
  const errors = validateAgentResult(doc);
  if (errors.length) return { ok: false, code: errors[0].code, reason: errors[0].message, errors };

  const resolved = resolveCap(pocketDir, { capId: doc.capId, agentId: doc.agentId });
  if (!resolved.ok) return resolved;
  const cap = resolved.cap;
  if (cap.subject.agentId !== doc.agentId) return { ok: false, code: 'BAD_SUBJECT', reason: 'result agentId does not match cap subject' };
  const verified = verifyCapForUse(pocketDir, cap, options);
  if (!verified.ok) return { ok: false, code: verified.code, reason: verified.reason };

  let verifiedTests;
  try { verifiedTests = prepareVerifiedTestRuns(pocketDir, doc, cap, options); }
  catch (e) { return { ok: false, code: e.code || 'REPORT_VERIFY_FAILED', reason: e.message }; }
  if (!verifiedTests.ok) return verifiedTests;

  const appendedEvents = [];
  const derived = resultEventsOf(doc, verifiedTests.events);
  for (const spec of derived) {
    const op = { schema: 'memory-op/v1', kind: spec.kind, target: spec.target, value: spec.value, actor: spec.actor };
    if (spec.anchors) op.anchors = spec.anchors;
    const opErrors = journal.validateMemoryOp(op);
    if (opErrors.length) return { ok: false, code: opErrors[0].code, reason: opErrors[0].message, errors: opErrors };
    const check = capLib.checkCapAtPoint(cap, 'EP-WRITE', {
      path: cap.scope.write.shard,
      eventType: op.kind,
      claim: op.target,
      op,
    });
    if (!check.ok) return { ok: false, code: check.code, reason: check.reason };
    try {
      const appended = journal.appendEvent(pocketDir, {
        writerId: doc.agentId,
        op,
        base: doc.baseSnapshotId,
        leaseId: cap.leaseId,
        capId: cap.capId,
        recordedAt: options.recordedAt,
      });
      appendedEvents.push(appended.event);
    } catch (error) {
      return { ok: false, code: error.code || 'APPEND_FAILED', reason: error.message };
    }
  }
  ensureDir(resultsDir(pocketDir));
  writeAtomic(resultFile(pocketDir, doc.resultId), JSON.stringify(doc, null, 2) + '\n');
  if (verifiedTests.evidenceDocs.length > 0) {
    writeAtomic(resultEvidenceFile(pocketDir, doc.resultId), JSON.stringify({
      schema: 'agent-result-evidence/v1', resultId: doc.resultId, evidence: verifiedTests.evidenceDocs,
    }, null, 2) + '\n');
  }
  return { ok: true, resultId: doc.resultId, result: doc, events: appendedEvents, storedAt: '.contextpocket/results/' + doc.resultId + '.json' };
}

// ── 5. merge ────────────────────────────────────────────────────────────────

function applyPlan(pocketDir, plan, proof, options, approver) {
  const state = readMergeState(pocketDir);
  const mergedIds = new Set(state.mergedEventIds);
  const appliedEvents = [];
  const materializedConflicts = [];
  const recordedChangesets = [];
  const recordedDecisions = [];
  const logBlocks = [];

  for (const action of plan.actions) {
    if (action.action === 'conflict') {
      const mc = plan.conflicts.find((item) => item.conflictId === (action.details && action.details.conflictId));
      if (!mc) continue;
      const existing = conflictNode.readConflictNode(pocketDir, conflictNode.conflictIdForMergeConflict(mc));
      if (existing) {
        materializedConflicts.push(existing);
        continue;
      }
      const wrapper = conflictNode.conflictNodeFromMergeConflict(mc, {
        planId: plan.planId,
        recordedAt: options.recordedAt || new Date().toISOString(),
        actor: approver ? approver.actorId : 'unknown',
        trustDomain: approver ? approver.trustDomain : 'td:local',
      });
      conflictNode.saveConflictNode(pocketDir, wrapper);
      materializedConflicts.push(wrapper);
      continue;
    }
    if (action.action === 'changeset') {
      const details = action.details || {};
      if (details.decision) {
        recordedDecisions.push({ eventId: action.eventId, changeId: details.changeId, decision: details.decision, actor: details.actor, actorKind: details.actorKind, planId: plan.planId });
        appliedEvents.push(action.eventId);
        continue;
      }
      const recordedChange = {
        eventId: action.eventId,
        changeId: details.changeId || null,
        target: action.target,
        summary: details.summary || null,
        diffHash: details.diffHash || null,
        baseSnapshotId: details.baseSnapshotId || null,
        planId: plan.planId,
        status: 'proposed',
      };
      // WB2/WB3：留言与会商纪要只落 merge-state 的提案审计清单，不写 log.md、不进快照/图。
      for (const key of ['proposalOnly', 'councilMinutesId', 'councilDigest', 'message', 'messageKind', 'from', 'to']) {
        if (details[key] !== undefined) recordedChange[key] = details[key];
      }
      recordedChangesets.push(recordedChange);
      appliedEvents.push(action.eventId);
      continue;
    }
    if (action.action === 'coordinate') {
      const details = action.details || {};
      if (details.leaseId) {
        let lease = null;
        try { lease = JSON.parse(fs.readFileSync(leaseFile(pocketDir, details.leaseId), 'utf8')); } catch (e) { lease = null; }
        if (lease) {
          if (details.action === 'revoke') { lease.status = 'revoked'; lease.revokedAt = new Date().toISOString(); }
          else if (details.action === 'claim-lease') { lease.status = 'open'; }
          writeAtomic(leaseFile(pocketDir, details.leaseId), JSON.stringify(lease, null, 2) + '\n');
        }
      }
      appliedEvents.push(action.eventId);
      continue;
    }
    if (action.action === 'append-block') {
      const details = action.details || {};
      const op = plan.__ops && plan.__ops.get(action.eventId);
      const gist = op ? (op.kind + ' · ' + op.target) : ('agent event ' + action.eventId);
      logBlocks.push({
        gist: gist.slice(0, 120),
        tags: ['agent', 'merge'],
        author: approver ? approver.actorId : 'agent-merge',
        user: approver ? approver.actorId : 'agent-merge',
        action: 'merged event ' + action.eventId + (details.block ? ' (' + details.block + ')' : ''),
        conflicts: 'merged by plan ' + plan.planId,
        conflictCheck: false,
      });
      appliedEvents.push(action.eventId);
    }
  }
  // 批量落盘：一次 parseLog / 一次 fsync / 一次 index 刷新，避免 O(n²) 追加。
  if (logBlocks.length) writer.appendLogBlocks(pocketDir, logBlocks);

  for (const id of plan.order) mergedIds.add(id);
  state.mergedEventIds = Array.from(mergedIds).sort();
  state.seen = Array.from(new Set(state.seen.concat(plan.input.eventIds))).sort();
  state.coveredFrontier = Object.assign({}, state.coveredFrontier);
  for (const eventId of plan.input.eventIds) {
    const action = plan.actions.find((a) => a.eventId === eventId);
    if (!action) continue;
    // frontier 由调用方基于事件集合补齐（见 merge）
  }
  state.changesets = state.changesets.concat(recordedChangesets);
  state.decisions = state.decisions.concat(recordedDecisions);
  // 合并批次：bounded-stale(k) 读模式按批次号回放可见事件集合。
  // 没有进入 order 的合并（全是拒绝/pending）不产生空批次。
  if (plan.order.length > 0) {
    const batches = Array.isArray(state.batches) ? state.batches : [];
    batches.push({
      batch: batches.length + 1,
      planId: plan.planId,
      eventIds: plan.order.slice(),
      appliedAt: new Date().toISOString(),
    });
    state.batches = batches;
  }
  state.lastPlanId = plan.planId;
  state.lastProofDigest = proof.proofDigest;
  state.updatedAt = new Date().toISOString();
  saveMergeState(pocketDir, state);

  return { appliedEvents, conflicts: materializedConflicts, changesets: recordedChangesets, decisions: recordedDecisions, state };
}

function merge(pocketDir, options = {}) {
  return withPocketLock(pocketDir, () => {
    const snapshot = createSnapshot(pocketDir, { withNodeGraph: false });
    const mergeState = readMergeState(pocketDir);
    const base = {
      snapshotDigest: snapshot.snapshotId,
      frontier: mergeState.coveredFrontier || {},
      seen: mergeState.seen || [],
    };

    const all = journal.readAllShards(pocketDir);
    const broken = all.shards.filter((shard) => !shard.ok);
    if (broken.length) {
      return {
        ok: false,
        code: 'SHARD_CHAIN_BROKEN',
        reason: broken[0].errors[0] ? broken[0].errors[0].message : 'shard chain broken',
        shards: broken.map((shard) => ({ writerId: shard.writerId, errors: shard.errors })),
      };
    }
    const mergedSet = new Set(mergeState.mergedEventIds);
    const events = all.events.filter((event) => !mergedSet.has(event.eventId));

    const caps = capLib.listCaps(pocketDir);
    const revocations = readRevocationsSafe(pocketDir);
    const prevLedgerHash = ledger.ledgerHead(pocketDir);
    const result = kernel.mergeKernel(base, events, {
      assumeConcurrent: options.assumeConcurrent === true,
      caps,
      now: options.now,
      revocations,
      changedTargets: options.changedTargets || [],
      changedFiles: options.changedFiles || [],
      prevLedgerHash,
    });
    const plan = result.plan;
    const proof = result.proof;
    plan.__ops = new Map(events.map((event) => [event.eventId, event.op]));

    const needsApproval = plan.actions.some((action) => action.action === 'changeset' || action.action === 'conflict');
    const baseResponse = {
      ok: true,
      applied: false,
      plan,
      proof,
      preview: {
        applied: plan.conservation.applied,
        changesets: plan.conservation.changesets,
        conflicts: plan.conservation.conflicts,
        rejects: plan.conservation.rejects,
        pending: plan.conservation.pending,
      },
      base: snapshot.snapshotId,
    };
    delete plan.__ops;

    if (!options.apply) return baseResponse;
    // 重复合并幂等：没有新事件时不追加 T-block、账本条目或空批次。
    if (events.length === 0) {
      return Object.assign(baseResponse, {
        ok: true,
        applied: true,
        idempotent: true,
        appliedEvents: [],
        materializedConflicts: [],
        changesets: [],
        decisions: [],
        approver: null,
        ledger: null,
        checkpoint: null,
      });
    }
    if (plan.tentative) {
      return Object.assign(baseResponse, { ok: true, applied: false, tentative: true, note: 'tentative plan (--assume-concurrent) is never applied' });
    }
    if (!options.approve) {
      return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_REQUIRED', reason: 'merge --apply requires --approve' });
    }

    // 审批人：只认人类签名（敏感目标/ChangeSet/Conflict）
    let approver = null;
    let approverPrivateKey = null;
    if (options.actor) {
      const record = readActorRecord(pocketDir, options.actor);
      if (!record) return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_ACTOR_MISMATCH', reason: 'unknown approver: ' + options.actor });
      const actorErrors = actorLib.validateActor(record);
      if (actorErrors.length) return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_SIG_INVALID', reason: actorErrors[0].message });
      if (record.kind !== 'human') return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'sensitive merge requires a human approver' });
      const sig = actorLib.verifyActorSignature(record);
      if (!sig.ok) return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_SIG_INVALID', reason: sig.reason || 'approver signature invalid' });
      approver = record;
      if (options.checkpoint && options.noSign !== true) {
        try { approverPrivateKey = actorLib.readKeyFile(actorLib.keyFilePath(approver.actorId, { keysDir: options.keysDir })).privateKey; }
        catch (e) { return Object.assign(baseResponse, { ok: false, code: 'SIGNING_KEY_MISSING', reason: 'no local signing key for approver ' + approver.actorId + ' (pass --no-sign to record an unsigned checkpoint)' }); }
      }
    } else {
      const local = ensureLocalHuman(pocketDir, options);
      approver = local.actor;
      approverPrivateKey = local.privateKey;
    }
    if (needsApproval && approver.kind !== 'human') {
      return Object.assign(baseResponse, { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'changesets/conflicts require human approval' });
    }
    // Hai 地基：committer 只能是 owner / reviewer；contributor / reader 只能提议，走评审队列。
    if (!Array.isArray(approver.roles) || (approver.roles.indexOf('owner') === -1 && approver.roles.indexOf('reviewer') === -1)) {
      return Object.assign(baseResponse, { ok: false, code: 'ROLE_REQUIRED', reason: 'merge committer requires owner or reviewer role' });
    }

    // 重算 prevLedgerHash 后应用
    const proofForLedger = Object.assign({}, proof, { prevLedgerHash: ledger.ledgerHead(pocketDir) });
    const withoutDigest = Object.assign({}, proofForLedger);
    delete withoutDigest.proofDigest;
    proofForLedger.proofDigest = kernel.digestOf(withoutDigest);

    const applied = applyPlan(pocketDir, plan, proofForLedger, options, approver);
    // M4 §4.4：record-test 经主线程重解析的证据在合并落地后进入 Evidence Fabric（生成 Test 节点）。
    const evidenceMerged = { stored: 0, skipped: 0 };
    if (applied.appliedEvents.length > 0) {
      const appliedSet = new Set(applied.appliedEvents);
      const resultIds = new Set();
      for (const ev of events) {
        if (appliedSet.has(ev.eventId) && ev.op && ev.op.kind === 'record-test' && ev.op.value && ev.op.value.resultId) {
          resultIds.add(ev.op.value.resultId);
        }
      }
      if (resultIds.size > 0) {
        const fabric = require('./evidence-fabric');
        for (const rid of Array.from(resultIds).sort()) {
          const r = fabric.storeAgentResultEvidence(pocketDir, rid);
          evidenceMerged.stored += r.stored;
          evidenceMerged.skipped += r.skipped;
        }
      }
    }
    // 更新 frontier：按事件集合的写者最大 seq
    const frontier = Object.assign({}, mergeState.coveredFrontier);
    for (const event of events) {
      if (plan.order.indexOf(event.eventId) === -1) continue;
      if (!frontier[event.writerId] || event.seq > frontier[event.writerId]) frontier[event.writerId] = event.seq;
    }
    const updatedState = readMergeState(pocketDir);
    updatedState.coveredFrontier = frontier;
    saveMergeState(pocketDir, updatedState);

    const ledgerEntry = ledger.appendMergeLedger(pocketDir, {
      planId: plan.planId,
      proofDigest: proofForLedger.proofDigest,
      outputDigest: proofForLedger.outputDigest,
      appliedCount: applied.appliedEvents.length,
      extra: {
        conflictCount: applied.conflicts.length,
        changesetCount: applied.changesets.length,
        rejected: plan.conservation.rejects,
        pending: plan.conservation.pending,
      },
    });

    let checkpoint = null;
    if (options.checkpoint) {
      const openConflicts = conflictNode.openConflictNodes(pocketDir).map((wrapper) => wrapper.node.id);
      const allEvents = journal.readAllEvents(pocketDir);
      const tombstones = [];
      for (const event of allEvents) if (event.op.kind === 'retract') tombstones.push({ eventId: event.eventId, target: event.op.target });
      checkpoint = ledger.appendCheckpoint(pocketDir, {
        coveredFrontier: frontier,
        shardDigest: journal.shardDigest(allEvents),
        resolved: result.state.resolved || {},
        openConflicts,
        tombstones,
        signer: options.noSign === true ? null : approverPrivateKey,
      });
    }

    return Object.assign(baseResponse, {
      ok: true,
      applied: true,
      proof: proofForLedger,
      approver: approver.actorId,
      appliedEvents: applied.appliedEvents,
      materializedConflicts: applied.conflicts.map((wrapper) => ({ conflictId: wrapper.node.id, mergeConflictId: wrapper.node.provenance.mergeConflictId, status: wrapper.node.status })),
      changesets: applied.changesets,
      decisions: applied.decisions,
      ledger: ledgerEntry,
      checkpoint,
      evidence: evidenceMerged,
    });
  });
}

// ── 读一致性（consistency/v1）：committed / own-writes / causal / bounded-stale(k) ──
//
// 默认 committed：只返回已合并（merge --apply 且进入 plan.order）的事件，未合并事件不可见。
// own-writes：在 committed 之上追加读者自己分片里的未合并事件（读己之写只限自己的分片）。
// causal：在 own-writes 之上做因果闭包——看到 e 就看到 ctx 引用的全部前驱。
// bounded-stale(k)：回放到 currentBatch - k 个合并批次为止的事件，并显式报告滞后量。

const CONSISTENCY_MODES = ['committed', 'own-writes', 'causal', 'bounded-stale'];

function messageViewOf(event, committedSet) {
  const op = (event && event.op) || {};
  if (typeof op.target !== 'string' || op.target.indexOf('msg:') !== 0) return null;
  if (!op.value || typeof op.value === 'object' && op.value.councilMinutes) return null;
  const text = typeof op.value === 'string' ? op.value : String(op.value.text || '');
  if (!text) return null;
  return {
    eventId: event.eventId,
    from: event.writerId,
    to: op.target.indexOf('msg:to:') === 0 ? op.target.slice(7) : null,
    target: op.target,
    kind: op.kind === 'annotate' ? 'annotate' : 'note',
    text,
    recordedAt: event.recordedAt || null,
    merged: committedSet.has(event.eventId),
  };
}

function inbox(pocketDir, options = {}) {
  const mode = options.consistency || options.mode || 'committed';
  if (CONSISTENCY_MODES.indexOf(mode) === -1) {
    return { ok: false, code: 'BAD_VALUE', reason: 'consistency must be one of ' + CONSISTENCY_MODES.join('/') };
  }
  const all = journal.readAllShards(pocketDir);
  const broken = all.shards.filter((shard) => !shard.ok);
  if (broken.length) {
    return { ok: false, code: 'SHARD_CHAIN_BROKEN', reason: broken[0].errors[0] ? broken[0].errors[0].message : 'shard chain broken' };
  }
  const events = all.events;
  const byKey = new Map(events.map((event) => [event.writerId + '#' + event.seq, event]));
  const state = readMergeState(pocketDir);
  const committed = new Set(state.mergedEventIds);
  let readerId = options.agentId || null;
  if (!readerId && options.capId) {
    const cap = capLib.readCap(pocketDir, options.capId);
    if (!cap) return { ok: false, code: 'CAP_CHAIN_BROKEN', reason: 'cap not found: ' + options.capId };
    readerId = cap.subject.agentId;
  }

  let visible = new Set();
  let staleInfo = null;
  if (mode === 'committed') {
    for (const id of committed) visible.add(id);
  } else if (mode === 'own-writes' || mode === 'causal') {
    for (const id of committed) visible.add(id);
    if (readerId) {
      for (const event of events) if (event.writerId === readerId) visible.add(event.eventId);
    }
    if (mode === 'causal') {
      let changed = true;
      while (changed) {
        changed = false;
        for (const event of events) {
          if (!visible.has(event.eventId)) continue;
          for (const writerId of Object.keys(event.ctx || {})) {
            const upTo = event.ctx[writerId];
            for (let seq = 1; seq <= upTo; seq++) {
              const dep = byKey.get(writerId + '#' + seq);
              if (dep && !visible.has(dep.eventId)) {
                visible.add(dep.eventId);
                changed = true;
              }
            }
          }
        }
      }
    }
  } else {
    const batches = state.batches || [];
    const currentBatch = batches.length;
    const k = Number.isFinite(Number(options.k)) ? Math.max(0, Math.floor(Number(options.k))) : 0;
    if (batches.length === 0) {
      // 没有批次记录（旧状态或尚未合并）：committed 集合原样可见。
      for (const id of committed) visible.add(id);
      staleInfo = { k, batch: 0, currentBatch: 0, stale: 0 };
    } else {
      const viewedBatch = Math.max(0, currentBatch - k);
      const allowed = new Set();
      for (const batch of batches) {
        if (batch.batch <= viewedBatch) for (const id of batch.eventIds || []) allowed.add(id);
      }
      visible = allowed;
      staleInfo = { k, batch: viewedBatch, currentBatch, stale: currentBatch - viewedBatch };
    }
  }

  const visibleEvents = events.filter((event) => visible.has(event.eventId));
  const visibleMessages = visibleEvents.map((event) => messageViewOf(event, committed)).filter(Boolean);
  const response = {
    ok: true,
    consistency: mode,
    reader: readerId,
    events: visibleEvents,
    messages: readerId ? visibleMessages.filter((m) => m.to === readerId || m.to === '*') : visibleMessages,
    sent: readerId ? visibleMessages.filter((m) => m.from === readerId) : visibleMessages,
    batch: (state.batches || []).length,
    committed: Array.from(committed).filter((id) => visible.has(id)).length,
  };
  if (staleInfo) response.stale = staleInfo;
  return response;
}

// ── 6. status / conflicts / audit ───────────────────────────────────────────

function status(pocketDir) {
  const caps = capLib.listCaps(pocketDir);
  const revocations = readRevocationsSafe(pocketDir);
  const all = journal.readAllShards(pocketDir);
  const mergeState = readMergeState(pocketDir);
  const mergedSet = new Set(mergeState.mergedEventIds);
  const unmerged = all.events.filter((event) => !mergedSet.has(event.eventId)).length;
  const openConflicts = conflictNode.openConflictNodes(pocketDir);
  const allConflicts = conflictNode.listConflictNodes(pocketDir);
  let leases = [];
  try {
    leases = fs.readdirSync(leasesDir(pocketDir))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => JSON.parse(fs.readFileSync(path.join(leasesDir(pocketDir), name), 'utf8')));
  } catch (e) { leases = []; }
  const nowMs = Date.now();
  const capSummaries = caps.map((cap) => {
    const revoked = capLib.isCapRevoked(revocations.entries, cap);
    const expired = nowMs > Date.parse(cap.validity.expiresAt) || nowMs < Date.parse(cap.validity.notBefore);
    return {
      capId: cap.capId,
      agentId: cap.subject.agentId,
      role: cap.subject.role,
      taskId: cap.taskId,
      parentCapId: cap.parentCapId,
      issuer: cap.issuer.actorId,
      expiresAt: cap.validity.expiresAt,
      status: revoked ? 'revoked' : expired ? 'expired' : 'active',
    };
  });
  const ledgerInfo = ledger.verifyMergeLedger(pocketDir);
  return {
    ok: true,
    agents: Array.from(new Set(caps.map((cap) => cap.subject.agentId))).sort(),
    caps: capSummaries,
    leases: leases.map((lease) => ({ leaseId: lease.leaseId, agentId: lease.agentId, taskId: lease.taskId, status: lease.status, expiresAt: lease.expiresAt })),
    shards: all.shards.map((shard) => ({ writerId: shard.writerId, events: shard.events.length, lastSeq: shard.events.length ? shard.events[shard.events.length - 1].seq : 0, ok: shard.ok, errors: shard.errors })),
    unmerged,
    merged: all.events.length - unmerged,
    conflicts: { open: openConflicts.length, total: allConflicts.length },
    mergeState: { coveredFrontier: mergeState.coveredFrontier, lastPlanId: mergeState.lastPlanId, lastProofDigest: mergeState.lastProofDigest, updatedAt: mergeState.updatedAt },
    ledger: { ok: ledgerInfo.ok, count: ledgerInfo.count || 0, head: ledgerInfo.head || null },
    revocations: { count: revocations.entries.length, epoch: revocations.epoch, head: revocations.head || null },
  };
}

function conflictSummary(wrapper) {
  return {
    conflictId: wrapper.node.id,
    status: wrapper.node.status,
    kind: wrapper.node.provenance.kind,
    mergeKind: wrapper.node.provenance.rule,
    label: wrapper.node.label,
    mergeConflictId: wrapper.node.provenance.mergeConflictId,
    planId: wrapper.node.provenance.planId,
    sides: wrapper.node.provenance.sides.map((side) => ({ ref: side.ref, actor: side.actor, trustDomain: side.trustDomain })),
    resolution: wrapper.node.provenance.resolution || null,
  };
}

function conflicts(pocketDir, options = {}) {
  if (options.resolve) {
    const wrapper = conflictNode.readConflictNode(pocketDir, options.resolve);
    if (!wrapper) return { ok: false, code: 'NOT_FOUND', reason: 'conflict not found: ' + options.resolve };
    if (wrapper.node.status !== 'open') return { ok: false, code: 'ALREADY_RESOLVED', reason: 'conflict is ' + wrapper.node.status };
    if (!options.approve) return { ok: false, code: 'APPROVAL_REQUIRED', reason: 'resolving a conflict requires --approve' };
    const resolutionKind = options.resolution || 'dismiss';
    if (['choose-a', 'choose-b', 'merge', 'dismiss'].indexOf(resolutionKind) === -1) {
      return { ok: false, code: 'BAD_VALUE', reason: 'resolution must be choose-a/choose-b/merge/dismiss' };
    }
    let approver = null;
    if (options.actor) {
      const record = readActorRecord(pocketDir, options.actor);
      if (!record) return { ok: false, code: 'APPROVAL_ACTOR_MISMATCH', reason: 'unknown approver: ' + options.actor };
      if (record.kind !== 'human') return { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'conflict resolution requires a human approver' };
      const sig = actorLib.verifyActorSignature(record);
      if (!sig.ok) return { ok: false, code: 'APPROVAL_SIG_INVALID', reason: sig.reason || 'approver signature invalid' };
      approver = record;
    } else {
      approver = ensureLocalHuman(pocketDir, options).actor;
    }
    if (!Array.isArray(approver.roles) || (approver.roles.indexOf('owner') === -1 && approver.roles.indexOf('reviewer') === -1)) {
      return { ok: false, code: 'ROLE_REQUIRED', reason: 'conflict resolution requires owner or reviewer role' };
    }
    if (resolutionKind === 'dismiss') {
      const updated = conflictNode.resolveConflictNode(pocketDir, options.resolve, {
        status: 'dismissed',
        by: approver.actorId,
        changeId: options.changeId || ('ch_' + sha256Hex(options.resolve + '\u0000dismiss').slice(0, 12)),
        approvedAt: new Date().toISOString(),
      });
      return { ok: true, conflict: conflictSummary(updated) };
    }
    const sides = wrapper.node.provenance.sides;
    const resolution = {
      by: approver.actorId,
      changeId: options.changeId || ('ch_' + sha256Hex(options.resolve + '\u0000' + resolutionKind).slice(0, 12)),
      approvedAt: new Date().toISOString(),
    };
    if (resolutionKind === 'choose-a') resolution.chosenSide = sides[0].ref;
    else if (resolutionKind === 'choose-b') resolution.chosenSide = sides[1].ref;
    else resolution.mergedText = options.text || sides.map((side) => side.ref).join(' + ');
    const updated = conflictNode.resolveConflictNode(pocketDir, options.resolve, Object.assign({ status: 'resolved' }, resolution));
    return { ok: true, conflict: conflictSummary(updated) };
  }
  const list = (options.all ? conflictNode.listConflictNodes(pocketDir) : conflictNode.openConflictNodes(pocketDir)).map(conflictSummary);
  return { ok: true, conflicts: list, open: conflictNode.openConflictNodes(pocketDir).length, total: conflictNode.listConflictNodes(pocketDir).length };
}

function audit(pocketDir, options = {}) {
  const issues = [];
  const checks = {};
  const ledgerCheck = ledger.verifyMergeLedger(pocketDir);
  checks.mergeLedger = ledgerCheck.ok;
  if (!ledgerCheck.ok) issues.push({ scope: 'merge-ledger', code: ledgerCheck.code || 'LEDGER_INVALID', message: ledgerCheck.reason });

  let revocationCheck = { ok: true };
  try {
    const data = capLib.readRevocationLedger(pocketDir);
    revocationCheck = { ok: true, count: data.entries.length, epoch: data.epoch, head: data.head };
  } catch (error) {
    revocationCheck = { ok: false, code: error.code || 'LEDGER_INVALID', reason: error.message };
    issues.push({ scope: 'revocations', code: revocationCheck.code, message: error.message });
  }
  checks.revocations = revocationCheck.ok;

  const shards = journal.readAllShards(pocketDir);
  const brokenShards = shards.shards.filter((shard) => !shard.ok);
  checks.shards = brokenShards.length === 0;
  for (const shard of brokenShards) {
    for (const error of shard.errors) issues.push({ scope: 'shard:' + shard.writerId, code: error.code, message: error.message });
  }

  const checkpoints = ledger.verifyCheckpoints(pocketDir);
  checks.checkpoints = checkpoints.ok;
  if (!checkpoints.ok) issues.push({ scope: 'checkpoints', code: checkpoints.code || 'CHECKPOINT_MISMATCH', message: checkpoints.reason });

  const ledgerChecks = { frames: { ok: true, count: 0, head: null }, leases: { ok: true, count: 0, head: null }, review: { ok: true, count: 0, head: null } };
  const ledgerReaders = [
    ['frames', 'frames-ledger', () => ledgerBundle.readFramesLedger(pocketDir)],
    ['leases', 'leases-ledger', () => ledgerBundle.readLeasesLedger(pocketDir)],
    ['review', 'review-ledger', () => ledgerBundle.readReviewLedger(pocketDir)],
  ];
  for (const [key, scope, read] of ledgerReaders) {
    try {
      const data = read();
      ledgerChecks[key] = { ok: true, count: data.count, head: data.head };
    } catch (error) {
      ledgerChecks[key] = { ok: false, code: error.code || 'LEDGER_INVALID', reason: error.message };
      issues.push({ scope, code: error.code || 'LEDGER_INVALID', message: error.message });
    }
    checks[key + 'Ledger'] = ledgerChecks[key].ok;
  }

  const caps = capLib.listCaps(pocketDir);
  const keyring = keyringOf(pocketDir);
  const capsCheck = { ok: true, count: caps.length, active: 0, revoked: 0, expired: 0 };
  for (const cap of caps) {
    const verified = capLib.verifyCapChain(cap, {
      caps,
      publicKeys: keyring,
      now: options.now || new Date().toISOString(),
      revocations: readRevocationsSafe(pocketDir),
      strict: options.strict === true,
    });
    if (!verified.ok) {
      // 撤销与过期是 cap 的正常生命周期状态，不是完整性缺陷；
      // 但仍要求形状与签名本身成立，避免把被篡改的 cap 误当成"只是过期"。
      if (verified.code === 'CAP_REVOKED' || verified.code === 'CAP_EXPIRED') {
        const pub = keyring[cap.issuer.keyId];
        const shapeOk = capLib.validateAgentCap(cap).length === 0;
        const sigOk = pub ? capLib.verifyCapSignature(cap, pub).ok : false;
        if (shapeOk && sigOk) {
          if (verified.code === 'CAP_REVOKED') capsCheck.revoked += 1;
          else capsCheck.expired += 1;
          continue;
        }
      }
      capsCheck.ok = false;
      issues.push({ scope: 'cap:' + cap.capId, code: verified.code, message: verified.reason });
    } else {
      capsCheck.active += 1;
    }
  }
  checks.caps = capsCheck.ok;

  const actors = listActorRecords(pocketDir);
  const actorsCheck = { ok: true, count: actors.length };
  for (const actor of actors) {
    const errors = actorLib.validateActor(actor);
    if (errors.length) {
      actorsCheck.ok = false;
      issues.push({ scope: 'actor:' + (actor && actor.actorId), code: errors[0].code, message: errors[0].message });
      continue;
    }
    if (actor.signature) {
      const sig = actorLib.verifyActorSignature(actor);
      if (!sig.ok) {
        actorsCheck.ok = false;
        issues.push({ scope: 'actor:' + actor.actorId, code: sig.code || 'BAD_SIGNATURE', message: sig.reason || 'actor signature invalid' });
      }
    }
  }
  checks.actors = actorsCheck.ok;

  const conflictsAll = conflictNode.listConflictNodes(pocketDir);
  const conflictCheck = { ok: true, count: conflictsAll.length };
  for (const wrapper of conflictsAll) {
    const errors = conflictNode.validateConflictNode(wrapper);
    if (errors.length) {
      conflictCheck.ok = false;
      issues.push({ scope: 'conflict:' + (wrapper && wrapper.node && wrapper.node.id), code: errors[0].code, message: errors[0].message });
    }
  }
  checks.conflicts = conflictCheck.ok;

  // Hai 地基：hub-ready 目录布局（inbox/agents/ + 各账本固定路径；格式可被 git/共享目录搬运）
  const hubReady = {
    inboxAgents: fs.existsSync(journal.shardDir(pocketDir)),
    ledgers: {
      frames: ledgerChecks.frames.ok,
      leases: ledgerChecks.leases.ok,
      merge: ledgerCheck.ok,
      revocations: revocationCheck.ok,
      review: ledgerChecks.review.ok,
      checkpoints: checkpoints.ok,
    },
  };
  hubReady.ready = hubReady.inboxAgents && Object.keys(hubReady.ledgers).every((key) => hubReady.ledgers[key] === true);
  checks.hubReady = hubReady.ready;

  return {
    ok: issues.length === 0,
    issues,
    checks,
    hubReady,
    summary: {
      mergeLedgerEntries: ledgerCheck.count || 0,
      mergeLedgerHead: ledgerCheck.head || null,
      framesLedgerEntries: ledgerChecks.frames.count || 0,
      leasesLedgerEntries: ledgerChecks.leases.count || 0,
      reviewLedgerEntries: ledgerChecks.review.count || 0,
      shards: shards.shards.length,
      events: shards.events.length,
      caps: caps.length,
      actors: actors.length,
      conflicts: conflictsAll.length,
      openConflicts: conflictsAll.filter((wrapper) => wrapper.node.status === 'open').length,
      checkpoints: checkpoints.count || 0,
      signedCheckpoints: checkpoints.signed || 0,
      unsignedCheckpoints: checkpoints.unsigned || 0,
    },
  };
}

// ── cap 管理 ────────────────────────────────────────────────────────────────

function capIssue(pocketDir, options = {}) {
  if (!options.agentId) return { ok: false, code: 'BAD_SUBJECT', reason: 'agentId is required' };
  return dispatch(pocketDir, options);
}

function capRevoke(pocketDir, options = {}) {
  if (!options.capId) return { ok: false, code: 'BAD_ID', reason: 'capId is required' };
  const cap = capLib.readCap(pocketDir, options.capId);
  if (!cap) return { ok: false, code: 'NOT_FOUND', reason: 'cap not found: ' + options.capId };
  let actorId = options.actor;
  let privateKey = null;
  if (!actorId) {
    const local = ensureLocalHuman(pocketDir, options);
    actorId = local.actor.actorId;
    privateKey = local.privateKey;
  } else if (options.noSign !== true) {
    try { privateKey = actorLib.readKeyFile(actorLib.keyFilePath(actorId, { keysDir: options.keysDir })).privateKey; }
    catch (e) { return { ok: false, code: 'SIGNING_KEY_MISSING', reason: 'no local signing key for actor ' + actorId + ' (pass --no-sign to record an unsigned revocation)' }; }
  }
  const record = readActorRecord(pocketDir, actorId);
  if (!record) return { ok: false, code: 'APPROVAL_ACTOR_MISMATCH', reason: 'unknown actor: ' + actorId };
  if (record.kind !== 'human') return { ok: false, code: 'APPROVAL_NOT_HUMAN', reason: 'only a human owner may revoke a cap' };
  const sig = actorLib.verifyActorSignature(record);
  if (!sig.ok) return { ok: false, code: 'APPROVAL_SIG_INVALID', reason: sig.reason || 'actor signature invalid' };
  if (record.roles.indexOf('owner') === -1 && record.roles.indexOf('reviewer') === -1) {
    return { ok: false, code: 'CAP_UNTRUSTED_ISSUER', reason: 'actor lacks owner/reviewer role' };
  }
  try {
    const entry = capLib.appendRevocation(pocketDir, {
      capId: options.capId,
      reason: options.reason || 'revoked',
      revokedBy: record.actorId,
      signer: options.noSign === true ? null : privateKey,
    });
    return { ok: true, revocation: entry };
  } catch (error) {
    return { ok: false, code: error.code || 'LEDGER_INVALID', reason: error.message };
  }
}

function capList(pocketDir, options = {}) {
  const caps = capLib.listCaps(pocketDir);
  const revocations = readRevocationsSafe(pocketDir);
  const nowMs = options.now ? Date.parse(options.now) : Date.now();
  const items = caps.map((cap) => {
    const revoked = capLib.isCapRevoked(revocations.entries, cap);
    const expired = nowMs > Date.parse(cap.validity.expiresAt) || nowMs < Date.parse(cap.validity.notBefore);
    return {
      capId: cap.capId,
      agentId: cap.subject.agentId,
      role: cap.subject.role,
      taskId: cap.taskId,
      parentCapId: cap.parentCapId,
      issuer: cap.issuer,
      status: revoked ? 'revoked' : expired ? 'expired' : 'active',
      expiresAt: cap.validity.expiresAt,
    };
  });
  return { ok: true, caps: items, total: items.length };
}

module.exports = {
  AGENT_RESULT_SCHEMA,
  validateAgentResult,
  dispatch,
  context,
  append,
  result,
  merge,
  status,
  inbox,
  conflicts,
  audit,
  capIssue,
  capRevoke,
  capList,
  CONSISTENCY_MODES,
  readMergeState,
  listActorRecords,
  readActorRecord,
  ensureLocalHuman,
  snapshotDigestOf,
};
