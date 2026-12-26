'use strict';

/**
 * ContextPocket 4.0 M3 — 统一合并内核（merge-kernel/1）
 *
 * merge(base, ops[], kernelVersion) 是纯函数：只依赖 canonical(base) 与事件集合，
 * 与输入顺序、重复次数、墙钟无关（D1/D2）；每个输入事件恰落入
 * applied | changeset | conflict | reject | pending 之一（D3 守恒）；
 * 非单调目标并发不同值必显式冲突、不选边（D4）；不改写既有 T-block（D5）。
 *
 * 契约：docs/contracts/memory-op.v1.md、merge-plan.v1.md、merge-proof.v1.md
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');
const journal = require('./agent-journal');
const { checkCapAtPoint, isCapRevoked } = require('./agent-cap');

const KERNEL_VERSION = 'merge-kernel/1';
const PLAN_SCHEMA = 'merge-plan/v1';
const PROOF_SCHEMA = 'merge-proof/v1';
const ZERO_DIGEST = 'sha256:' + '0'.repeat(64);

const CONFLICT_KINDS = [
  'divergent-assert', 'retract-vs-assert', 'concurrent-correction', 'knowledge-divergence',
  'decision-fork', 'approval-race', 'cross-trust-domain', 'authority-breach', 'stale-overlap',
  'orphan-ref', 'outcome-contradiction', 'relation-race', 'writer-fork', 'causal-anomaly',
  'projection-divergence',
];
const PLAN_ACTIONS = ['append-block', 'changeset', 'conflict', 'coordinate'];
const CONFLICT_RESOLUTIONS = ['pending', 'auto-retract-wins', 'rejected', 'needs-human'];
const RULE_NAMES = [
  'monotone-join', 'causal-max', 'conflict-detect', 'retract-wins', 'stale-base-ok',
  'stale-overlap', 'writer-fork', 'causal-anomaly', 'pending-late-predecessor', 'projection-union',
];

/** 单调分量：集合并半格；缺前驱仍可 join。 */
const MONOTONE_KINDS = ['assert-note', 'assert-claim', 'add-evidence', 'annotate', 'link', 'unlink', 'propose-knowledge', 'propose-decision', 'record-test', 'record-outcome'];
/** 非单调分量：按因果极大值（MV-Register）解析；缺前驱进入 pending。 */
const CAUSAL_KINDS = ['correct', 'retract', 'supersede', 'set-status', 'approve', 'reject', 'resolve-conflict'];
/** 协调元数据：不入真相合并。 */
const COORDINATE_KINDS = ['claim-lease', 'renew', 'revoke'];

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function digestOf(value) {
  return 'sha256:' + sha256Hex(canonicalJson(value));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 事件的内容视图：`recordedAt` 只做显示、租约过期与报告，
 * 不参与去重判同、opsDigest 或冲突两侧的摘要（F2：与墙钟、时区无关）。
 */
function contentOfEvent(event) {
  if (!isObject(event)) return event;
  const copy = Object.assign({}, event);
  delete copy.recordedAt;
  return copy;
}

function eventDigest(event) {
  return 'sha256:' + sha256Hex(canonicalJson(contentOfEvent(event)));
}

function normalizeBase(baseInput) {
  const raw = typeof baseInput === 'string' ? { snapshotDigest: baseInput } : (baseInput || {});
  const base = {
    snapshotDigest: typeof raw.snapshotDigest === 'string' && /^sha256:[0-9a-f]{64}$/.test(raw.snapshotDigest)
      ? raw.snapshotDigest
      : ZERO_DIGEST,
    frontier: {},
    seen: [],
  };
  if (isObject(raw.frontier)) {
    for (const key of Object.keys(raw.frontier).sort()) {
      if (Number.isInteger(raw.frontier[key]) && raw.frontier[key] >= 0) base.frontier[key] = raw.frontier[key];
    }
  }
  if (Array.isArray(raw.seen)) base.seen = raw.seen.filter((id) => typeof id === 'string').slice().sort();
  if (isObject(raw.resolved)) base.resolved = raw.resolved;
  return base;
}

function opsDigestOf(events) {
  const lines = (events || []).map((event) => canonicalJson(contentOfEvent(event))).sort();
  return 'sha256:' + sha256Hex(lines.join('\n'));
}

function planIdOf(plan) {
  const without = Object.assign({}, plan);
  delete without.planId;
  return 'plan_' + sha256Hex(canonicalJson(without)).slice(0, 16);
}

function conflictIdOf(kind, target, witnessEventIds, actionEventId) {
  return 'mc_' + sha256Hex(canonicalJson({ kind, target, witnessEventIds, actionEventId })).slice(0, 16);
}

function buildSides(witnessEventIds, eventById, base) {
  const sides = [];
  const seen = new Set();
  for (const id of witnessEventIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const event = eventById.get(id);
    sides.push({
      ref: 'evt:' + id,
      digest: event ? eventDigest(event) : digestOf({ eventId: id }),
    });
  }
  if (sides.length < 2) {
    const baseSide = { ref: 'base:' + base.snapshotDigest, digest: base.snapshotDigest };
    if (!seen.has(baseSide.ref)) sides.push(baseSide);
  }
  while (sides.length < 2) sides.push({ ref: 'base:' + base.snapshotDigest, digest: base.snapshotDigest });
  return sides;
}

function createEmptyState() {
  return {
    notes: {},
    claims: {},
    evidence: {},
    annotations: {},
    links: {},
    unlinks: {},
    corrections: {},
    retracted: {},
    superseded: {},
    statuses: {},
    proposals: {},
    approvals: {},
    tests: {},
    outcomes: {},
    taskOutcomes: {},
    resolved: {},
    leases: {},
  };
}

function fallbackEventId(raw) {
  if (raw && typeof raw.eventId === 'string' && journal.EVT_RE.test(raw.eventId)) return raw.eventId;
  return 'evt_' + sha256Hex(canonicalJson(raw === undefined ? null : raw)).slice(0, 24);
}

function normalizeCaps(caps) {
  if (!caps) return null;
  if (caps instanceof Map) return caps;
  const map = new Map();
  if (Array.isArray(caps)) {
    for (const cap of caps) if (cap && cap.capId) map.set(cap.capId, cap);
  } else if (isObject(caps)) {
    for (const key of Object.keys(caps)) {
      const cap = caps[key];
      if (cap && cap.capId) map.set(cap.capId, cap);
    }
  }
  return map;
}

function authorityReject(event, options, capMap) {
  const op = event.op;
  if (!isObject(op)) return null;
  if (event.capId) {
    if (capMap) {
      const cap = capMap.get(event.capId);
      if (!cap) return { code: 'CAP_CHAIN_BROKEN', message: 'cap not found: ' + event.capId };
      const nowMs = options.now === undefined ? null : (options.now instanceof Date ? options.now.getTime() : Date.parse(options.now));
      if (nowMs !== null && Number.isFinite(nowMs)) {
        if (nowMs < Date.parse(cap.validity.notBefore) || nowMs > Date.parse(cap.validity.expiresAt)) {
          return { code: 'CAP_EXPIRED', message: 'cap expired or not yet valid: ' + cap.capId };
        }
      }
      if (options.revocations) {
        const entries = Array.isArray(options.revocations) ? options.revocations : (options.revocations.entries || []);
        if (isCapRevoked(entries, cap)) return { code: 'CAP_REVOKED', message: 'cap revoked: ' + cap.capId };
      }
      // 红线目标：即使持 cap 也不能直接写 knowledge.md / decisions.md / absolute.md，
      // 必须走 propose-* ChangeSet + 人类审批。
      const redlineNames = ['knowledge.md', 'decisions.md', 'absolute.md'];
      if (typeof op.target === 'string' &&
          redlineNames.some((name) => op.target === name || op.target.startsWith(name + '#')) &&
          MONOTONE_KINDS.indexOf(op.kind) !== -1 && op.kind.indexOf('propose-') !== 0) {
        return { code: 'REDLINE_WRITE_DENIED', message: 'redline target requires ChangeSet approval: ' + op.target };
      }
      const check = checkCapAtPoint(cap, 'EP-WRITE', {
        path: cap.scope.write.shard,
        eventType: op.kind,
        claim: op.target,
        op,
      });
      if (!check.ok) return { code: check.code, message: check.reason || 'cap scope violation' };
    }
  }
  // 无 cap 时的结构性红线：直接写 knowledge.md/decisions.md/absolute.md 必须走 propose-* ChangeSet
  const redline = ['knowledge.md', 'decisions.md', 'absolute.md'];
  if (typeof op.target === 'string') {
    const hit = redline.some((name) => op.target === name || op.target.startsWith(name + '#'));
    if (hit && MONOTONE_KINDS.indexOf(op.kind) !== -1 && op.kind.indexOf('propose-') !== 0) {
      return { code: 'SCOPE_VIOLATION', message: 'direct write to redline target requires propose-* changeset: ' + op.target };
    }
  }
  return null;
}

function buildRuleTrace(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const witnessIds = Array.from(new Set(entry.witnessIds || [])).sort();
    const normalized = { rule: entry.rule, target: entry.target, witnessIds };
    const key = canonicalJson(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  out.sort((a, b) => {
    if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
    if (a.target !== b.target) return a.target < b.target ? -1 : 1;
    const aw = a.witnessIds.join(',');
    const bw = b.witnessIds.join(',');
    return aw < bw ? -1 : aw > bw ? 1 : 0;
  });
  return out;
}

function sortConflicts(conflicts) {
  return conflicts.slice().sort((a, b) => (a.conflictId < b.conflictId ? -1 : a.conflictId > b.conflictId ? 1 : 0));
}

/**
 * 纯函数合并内核。
 * @param {object|string} baseInput {snapshotDigest, frontier, seen, resolved?}
 * @param {Array} inputEvents journal-event/v1 事件集合（可乱序、可重复）
 * @param {object} options {assumeConcurrent, caps, now, revocations, changedTargets, changedFiles, prevLedgerHash}
 * @returns {{ok:true, plan, proof, state, conflicts, rejects, pending, proofs}}
 */
function mergeKernel(baseInput, inputEvents, options = {}) {
  const base = normalizeBase(baseInput);
  const events = Array.isArray(inputEvents) ? inputEvents : [];
  const capMap = normalizeCaps(options.caps);
  const changedTargets = Array.isArray(options.changedTargets) ? options.changedTargets : [];
  const changedFiles = Array.isArray(options.changedFiles) ? options.changedFiles : [];

  // 1) 按 eventId 去重（集合语义）；同 ID 异内容拒绝
  const byId = new Map();
  const idConflicts = new Set();
  for (const raw of events) {
    const id = fallbackEventId(raw);
    if (!byId.has(id)) {
      byId.set(id, raw);
    } else if (canonicalJson(contentOfEvent(byId.get(id))) !== canonicalJson(contentOfEvent(raw))) {
      idConflicts.add(id);
    }
  }
  const allIds = Array.from(byId.keys()).sort();
  const inputIds = allIds.slice();

  // 2) 形状校验 + 权威校验 + 写者分叉检测
  const eventById = new Map();
  const rejects = [];
  const rejectSet = new Set();
  for (const id of allIds) {
    const raw = byId.get(id);
    if (idConflicts.has(id)) {
      rejects.push({ eventId: id, code: 'EVENT_ID_CONFLICT', message: 'same eventId with different content' });
      rejectSet.add(id);
      continue;
    }
    const errors = journal.validateJournalEvent(raw);
    if (errors.length) {
      rejects.push({ eventId: id, code: errors[0].code, message: errors[0].message });
      rejectSet.add(id);
      continue;
    }
    eventById.set(id, raw);
  }

  const forkGroups = new Map();
  for (const id of Array.from(eventById.keys()).sort()) {
    const event = eventById.get(id);
    const key = event.writerId + '#' + event.seq;
    if (!forkGroups.has(key)) forkGroups.set(key, []);
    forkGroups.get(key).push(id);
  }
  const forkConflicts = new Map();
  for (const key of Array.from(forkGroups.keys()).sort()) {
    const ids = forkGroups.get(key).slice().sort();
    if (ids.length < 2) continue;
    const [writerId, seqText] = key.split('#');
    for (const extra of ids.slice(1)) {
      forkConflicts.set(extra, {
        kind: 'writer-fork',
        target: 'writer:' + writerId + '#' + seqText,
        witnessEventIds: ids.slice(),
        rule: 'writer-fork/v1',
        resolution: 'pending',
      });
    }
  }

  // 3) 权威 / 因果异常 / 旧基线 预判
  const validEvents = Array.from(eventById.values());
  const anomalyConflicts = new Map();
  const staleOverlapConflicts = new Map();
  const staleOk = new Set();
  const pending = [];
  const pendingSet = new Set();

  for (const id of Array.from(eventById.keys()).sort()) {
    const event = eventById.get(id);
    const op = event.op;

    if (!forkConflicts.has(id)) {
      const authError = authorityReject(event, options, capMap);
      if (authError) {
        rejects.push({ eventId: id, code: authError.code, message: authError.message });
        rejectSet.add(id);
        continue;
      }
    }

    if (!forkConflicts.has(id) && !options.assumeConcurrent) {
      if (CAUSAL_KINDS.indexOf(op.kind) !== -1) {
        const missing = journal.missingDepsOf(event, { base, events: validEvents });
        if (missing.length) {
          pending.push({ eventId: id, missingDeps: missing });
          pendingSet.add(id);
          continue;
        }
      }
    }

    // A2：base 显示已读 x 但 ctx 未包含 x（隐瞒依赖）
    if (!forkConflicts.has(id) && event.base === base.snapshotDigest && base.seen.length > 0) {
      const uncovered = [];
      for (const seenId of base.seen) {
        const seenEvent = eventById.get(seenId);
        if (!seenEvent || seenEvent.writerId === event.writerId) continue;
        if ((event.ctx[seenEvent.writerId] || 0) < seenEvent.seq) uncovered.push(seenId);
      }
      if (uncovered.length > 0) {
        anomalyConflicts.set(id, {
          kind: 'causal-anomaly',
          target: op.target,
          witnessEventIds: Array.from(new Set([id].concat(uncovered))).sort(),
          rule: 'causal-anomaly/v1',
          resolution: 'pending',
        });
        continue;
      }
    }

    // C9：基线过期且目标/文件与期间变更重叠 → 要求 rebase；不重叠则 stale-base-ok
    if (!forkConflicts.has(id) && event.base !== base.snapshotDigest) {
      const files = Array.isArray(op.files) ? op.files : [];
      const overlap = changedTargets.indexOf(op.target) !== -1 || files.some((file) => changedFiles.indexOf(file) !== -1);
      if (overlap) {
        staleOverlapConflicts.set(id, {
          kind: 'stale-overlap',
          target: op.target,
          witnessEventIds: [id],
          rule: 'stale-overlap/v1',
          resolution: 'pending',
        });
      } else {
        staleOk.add(id);
      }
    }
  }

  // 4) Kahn 拓扑序：零入度按 eventId 十六进制最小优先
  const nodeIds = Array.from(eventById.keys()).filter((id) => !rejectSet.has(id) && !pendingSet.has(id)).sort();
  const nodeSet = new Set(nodeIds);
  const indegree = new Map();
  const adj = new Map();
  for (const id of nodeIds) {
    indegree.set(id, 0);
    adj.set(id, []);
  }
  for (const a of nodeIds) {
    for (const b of nodeIds) {
      if (a === b) continue;
      if (journal.causalBefore(eventById.get(a), eventById.get(b))) {
        adj.get(a).push(b);
        indegree.set(b, indegree.get(b) + 1);
      }
    }
  }
  let ready = nodeIds.filter((id) => indegree.get(id) === 0).sort();
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    let inserted = false;
    for (const next of adj.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) {
        ready.push(next);
        inserted = true;
      }
    }
    if (inserted) ready.sort();
  }
  // 理论上因果图无环（seq 递增）；若出现环，把剩余节点按 eventId 追加，保证守恒
  if (order.length !== nodeIds.length) {
    const placed = new Set(order);
    for (const id of nodeIds) if (!placed.has(id)) order.push(id);
  }

  // 5) 按拓扑序应用操作
  const state = createEmptyState();
  const actionByEvent = new Map();
  const conflicts = [];
  const ruleTrace = [];

  const isConcurrent = (idA, idB) => journal.concurrentWith(eventById.get(idA), eventById.get(idB));
  const shardOf = (event) => 'inbox/agents/' + event.writerId + '.md';

  function addAction(event, action, target, details) {
    actionByEvent.set(event.eventId, { eventId: event.eventId, action, target, details });
  }

  function addConflict(event, spec) {
    const witnessEventIds = Array.from(new Set(spec.witnessEventIds || [])).sort();
    const conflictId = conflictIdOf(spec.kind, spec.target, witnessEventIds, event.eventId);
    const conflict = {
      conflictId,
      kind: spec.kind,
      target: spec.target,
      witnessEventIds,
      sides: spec.sides || buildSides(witnessEventIds, eventById, base),
      rule: spec.rule || (spec.kind + '/v1'),
      resolution: spec.resolution || 'pending',
    };
    conflicts.push(conflict);
    ruleTrace.push({ rule: 'conflict-detect', target: conflict.target, witnessIds: witnessEventIds });
    addAction(event, 'conflict', conflict.target, { conflictId, kind: conflict.kind });
    return conflict;
  }

  function conflictAction(event, spec) {
    return addConflict(event, spec);
  }

  function retractRace(event, target) {
    const rec = state.retracted[target];
    if (!rec) return null;
    if (!isConcurrent(rec.eventId, event.eventId)) return null;
    return rec;
  }

  for (const id of order) {
    const event = eventById.get(id);
    const op = event.op;
    const v = op.value;
    const target = op.target;

    if (forkConflicts.has(id)) {
      const spec = forkConflicts.get(id);
      addConflict(event, spec);
      ruleTrace.push({ rule: 'writer-fork', target: spec.target, witnessIds: spec.witnessEventIds });
      continue;
    }
    if (anomalyConflicts.has(id)) {
      const spec = anomalyConflicts.get(id);
      addConflict(event, spec);
      ruleTrace.push({ rule: 'causal-anomaly', target: spec.target, witnessIds: spec.witnessEventIds });
      continue;
    }
    if (staleOverlapConflicts.has(id)) {
      const spec = staleOverlapConflicts.get(id);
      addConflict(event, spec);
      ruleTrace.push({ rule: 'stale-overlap', target: spec.target, witnessIds: spec.witnessEventIds });
      continue;
    }

    switch (op.kind) {
      case 'assert-note': {
        const text = typeof v === 'string' ? v : (isObject(v) ? String(v.text || '') : '');
        // WB2 口袋留言：msg:* 目标只进 proposed ChangeSet 审计清单，不写 log.md、不进 state.notes/图。
        if (typeof target === 'string' && target.indexOf('msg:') === 0) {
          const msgChangeId = 'ch_' + sha256Hex(canonicalJson({ eventId: id, message: target, text })).slice(0, 12);
          addAction(event, 'changeset', target, {
            changeId: msgChangeId,
            eventId: id,
            target,
            summary: ('message: ' + text).slice(0, 120),
            message: true,
            messageKind: 'note',
            from: event.writerId,
            to: target.indexOf('msg:to:') === 0 ? target.slice(7) : null,
            proposalOnly: true,
          });
          ruleTrace.push({ rule: 'message-not-truth', target, witnessIds: [id] });
          break;
        }
        const rec = state.notes[target] || (state.notes[target] = { eventIds: [], texts: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        if (rec.texts.indexOf(text) === -1) rec.texts.push(text);
        rec.texts.sort();
        const race = retractRace(event, target);
        if (race) {
          addConflict(event, {
            kind: 'retract-vs-assert',
            target,
            witnessEventIds: [race.eventId, id],
            rule: 'retract-vs-assert/v1',
            resolution: 'auto-retract-wins',
          });
          ruleTrace.push({ rule: 'retract-wins', target, witnessIds: [race.eventId] });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        }
        break;
      }
      case 'assert-claim': {
        const value = typeof v === 'string' ? { text: v, strength: 'inferred' } : v;
        const text = String(value.text || '');
        const strength = value.strength || 'inferred';
        const rec = state.claims[target] || (state.claims[target] = { eventIds: [], candidates: [], value: null });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.candidates.push({ eventId: id, text, strength });
        rec.candidates.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const race = retractRace(event, target);
        if (race) {
          addConflict(event, {
            kind: 'retract-vs-assert',
            target,
            witnessEventIds: [race.eventId, id],
            rule: 'retract-vs-assert/v1',
            resolution: 'auto-retract-wins',
          });
          ruleTrace.push({ rule: 'retract-wins', target, witnessIds: [race.eventId] });
          break;
        }
        const holder = rec.value ? eventById.get(rec.value.eventId) : null;
        if (!holder) {
          rec.value = { text, strength, eventId: id };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        } else if (journal.causalBefore(holder, event)) {
          rec.value = { text, strength, eventId: id };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'causal-max', target, witnessIds: [id] });
        } else {
          const concurrentDiff = rec.candidates.filter((c) => c.eventId !== id && isConcurrent(c.eventId, id) && (c.text !== text || c.strength !== strength));
          if (concurrentDiff.length > 0) {
            addConflict(event, {
              kind: 'divergent-assert',
              target,
              witnessEventIds: [concurrentDiff[0].eventId, id],
              rule: 'divergent-assert/v1',
              resolution: 'pending',
            });
          } else {
            addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
            ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
          }
        }
        break;
      }
      case 'add-evidence': {
        const rec = state.evidence[target] || (state.evidence[target] = { eventIds: [], edges: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.edges.push({
          eventId: id,
          polarity: v.polarity,
          strength: v.strength,
          evidence: Array.isArray(op.evidence) ? op.evidence.slice().sort() : [],
        });
        rec.edges.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const race = retractRace(event, target);
        if (race) {
          addConflict(event, {
            kind: 'retract-vs-assert',
            target,
            witnessEventIds: [race.eventId, id],
            rule: 'retract-vs-assert/v1',
            resolution: 'auto-retract-wins',
          });
          ruleTrace.push({ rule: 'retract-wins', target, witnessIds: [race.eventId] });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        }
        break;
      }
      case 'annotate': {
        // WB3 会商提案：council-minutes/v1 只进 proposed ChangeSet 审计资产，不写 log.md / knowledge.md，不进图。
        if (op.value && op.value.councilMinutes && op.value.councilMinutes.schema === 'council-minutes/v1') {
          const cm = op.value.councilMinutes;
          const changeId = 'ch_' + sha256Hex(canonicalJson({ eventId: id, councilDigest: cm.digest || null })).slice(0, 12);
          addAction(event, 'changeset', target, {
            changeId,
            eventId: id,
            target,
            summary: cm.topic,
            councilMinutesId: cm.councilId,
            councilDigest: cm.digest || null,
            proposalOnly: true,
          });
          ruleTrace.push({ rule: 'council-proposal-only', target, witnessIds: [id] });
          break;
        }
        // WB2 口袋留言（annotate 形态）：同样只进 proposed ChangeSet，不改目标注解、不写真相。
        if (typeof target === 'string' && target.indexOf('msg:') === 0) {
          const annText = isObject(v) ? String(v.text || '') : String(v || '');
          const annChangeId = 'ch_' + sha256Hex(canonicalJson({ eventId: id, message: target, text: annText })).slice(0, 12);
          addAction(event, 'changeset', target, {
            changeId: annChangeId,
            eventId: id,
            target,
            summary: ('message: ' + annText).slice(0, 120),
            message: true,
            messageKind: 'annotate',
            from: event.writerId,
            to: target.indexOf('msg:to:') === 0 ? target.slice(7) : null,
            proposalOnly: true,
          });
          ruleTrace.push({ rule: 'message-not-truth', target, witnessIds: [id] });
          break;
        }
        const rec = state.annotations[target] || (state.annotations[target] = { eventIds: [], items: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({ annotationId: v.annotationId, text: v.text, eventId: id });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
        ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        break;
      }
      case 'link': {
        const key = [v.from, v.type, v.to].join('\u0000');
        const rec = state.links[key] || (state.links[key] = { eventIds: [], addTags: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.addTags.push(id);
        rec.addTags.sort();
        const concurrentUnlinks = ((state.unlinks[key] && state.unlinks[key].eventIds) || []).filter((eid) => isConcurrent(eid, id));
        if (concurrentUnlinks.length > 0) {
          addConflict(event, {
            kind: 'relation-race',
            target: v.from + ' ' + v.type + ' ' + v.to,
            witnessEventIds: [concurrentUnlinks[0], id],
            rule: 'relation-race/v1',
            resolution: 'pending',
          });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        }
        break;
      }
      case 'unlink': {
        const key = [v.from, v.type, v.to].join('\u0000');
        const rec = state.unlinks[key] || (state.unlinks[key] = { eventIds: [], tombstones: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.tombstones.push({ eventId: id, seenTags: (op.seenTags || []).slice().sort() });
        const seenTags = op.seenTags || [];
        const concurrentLinks = ((state.links[key] && state.links[key].eventIds) || [])
          .filter((eid) => isConcurrent(eid, id) && seenTags.indexOf('evt:' + eid) === -1 && seenTags.indexOf(eid) === -1);
        if (concurrentLinks.length > 0) {
          addConflict(event, {
            kind: 'relation-race',
            target: v.from + ' ' + v.type + ' ' + v.to,
            witnessEventIds: [concurrentLinks[0], id],
            rule: 'relation-race/v1',
            resolution: 'pending',
          });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        }
        break;
      }
      case 'correct': {
        const rec = state.corrections[target] || (state.corrections[target] = { eventIds: [], items: [], value: null });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({ eventId: id, text: v.text, correctsEventId: v.correctsEventId });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentDiff = rec.items.filter((it) => it.eventId !== id && isConcurrent(it.eventId, id) && it.text !== v.text);
        if (concurrentDiff.length > 0) {
          addConflict(event, {
            kind: 'concurrent-correction',
            target,
            witnessEventIds: [concurrentDiff[0].eventId, id],
            rule: 'concurrent-correction/v1',
            resolution: 'pending',
          });
        } else {
          rec.value = { eventId: id, text: v.text, correctsEventId: v.correctsEventId };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'causal-max', target, witnessIds: [id] });
        }
        break;
      }
      case 'retract': {
        const witnesses = [];
        const claimRec = state.claims[target];
        if (claimRec) {
          for (const c of claimRec.candidates) if (isConcurrent(c.eventId, id)) witnesses.push(c.eventId);
        }
        const evRec = state.evidence[target];
        if (evRec) {
          for (const edge of evRec.edges) if (isConcurrent(edge.eventId, id)) witnesses.push(edge.eventId);
        }
        const noteRec = state.notes[target];
        if (noteRec) {
          for (const eid of noteRec.eventIds) if (isConcurrent(eid, id)) witnesses.push(eid);
        }
        const existing = state.retracted[target];
        const reason = isObject(v) ? (v.reason || null) : (typeof v === 'string' ? v : null);
        state.retracted[target] = {
          eventId: existing ? existing.eventId : id,
          eventIds: Array.from(new Set(((existing && existing.eventIds) || []).concat([id]))).sort(),
          reason,
          witnessEventIds: witnesses.slice().sort(),
        };
        if (witnesses.length > 0) {
          addConflict(event, {
            kind: 'retract-vs-assert',
            target,
            witnessEventIds: [id].concat(witnesses),
            rule: 'retract-vs-assert/v1',
            resolution: 'auto-retract-wins',
          });
          ruleTrace.push({ rule: 'retract-wins', target, witnessIds: [id] });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'retract-wins', target, witnessIds: [id] });
        }
        break;
      }
      case 'supersede': {
        const rec = state.superseded[target] || (state.superseded[target] = { eventIds: [], items: [], value: null });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({ eventId: id, newRef: v.newRef });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentDiff = rec.items.filter((it) => it.eventId !== id && isConcurrent(it.eventId, id) && it.newRef !== v.newRef);
        if (concurrentDiff.length > 0) {
          addConflict(event, {
            kind: 'decision-fork',
            target,
            witnessEventIds: [concurrentDiff[0].eventId, id],
            rule: 'supersede-fork/v1',
            resolution: 'pending',
          });
        } else {
          rec.value = { eventId: id, newRef: v.newRef };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'causal-max', target, witnessIds: [id] });
        }
        break;
      }
      case 'set-status': {
        const rec = state.statuses[target] || (state.statuses[target] = { eventIds: [], items: [], value: null });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({ eventId: id, status: v.status });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentDiff = rec.items.filter((it) => it.eventId !== id && isConcurrent(it.eventId, id) && it.status !== v.status);
        if (concurrentDiff.length > 0) {
          addConflict(event, {
            kind: 'divergent-assert',
            target,
            witnessEventIds: [concurrentDiff[0].eventId, id],
            rule: 'status-race/v1',
            resolution: 'pending',
          });
        } else {
          rec.value = { eventId: id, status: v.status };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'causal-max', target, witnessIds: [id] });
        }
        break;
      }
      case 'propose-knowledge':
      case 'propose-decision': {
        const file = op.kind === 'propose-knowledge' ? 'knowledge.md' : 'decisions.md';
        const rec = state.proposals[target] || (state.proposals[target] = { eventIds: [], items: [] });
        const changeId = 'ch_' + sha256Hex(canonicalJson({
          eventId: id,
          kind: op.kind,
          target,
          summary: v.summary,
          diffHash: v.diffHash || null,
        })).slice(0, 12);
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({
          eventId: id,
          kind: op.kind,
          target,
          summary: v.summary,
          diffHash: v.diffHash || null,
          baseSnapshotId: v.baseSnapshotId,
          changeId,
        });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentDiff = rec.items.filter((it) => it.eventId !== id && isConcurrent(it.eventId, id) &&
          (it.summary !== v.summary || (it.diffHash || null) !== (v.diffHash || null)));
        if (concurrentDiff.length > 0) {
          addConflict(event, {
            kind: op.kind === 'propose-knowledge' ? 'knowledge-divergence' : 'decision-fork',
            target,
            witnessEventIds: [concurrentDiff[0].eventId, id],
            rule: (op.kind === 'propose-knowledge' ? 'knowledge-divergence' : 'decision-fork') + '/v1',
            resolution: 'pending',
          });
        } else {
          addAction(event, 'changeset', file, {
            changeId,
            eventId: id,
            target,
            baseSnapshotId: v.baseSnapshotId,
            summary: v.summary,
            diffHash: v.diffHash || null,
          });
          ruleTrace.push({ rule: 'monotone-join', target, witnessIds: [id] });
        }
        break;
      }
      case 'approve':
      case 'reject': {
        const rec = state.approvals[v.changeId] || (state.approvals[v.changeId] = { eventIds: [], decisions: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.decisions.push({ eventId: id, decision: op.kind, actor: v.actor, kind: v.kind });
        rec.decisions.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentOpposite = rec.decisions.filter((d) => d.eventId !== id && isConcurrent(d.eventId, id) && d.decision !== op.kind);
        if (concurrentOpposite.length > 0) {
          addConflict(event, {
            kind: 'approval-race',
            target: v.changeId,
            witnessEventIds: [concurrentOpposite[0].eventId, id],
            rule: 'approval-race/v1',
            resolution: 'needs-human',
          });
        } else {
          addAction(event, 'changeset', v.changeId, {
            changeId: v.changeId,
            decision: op.kind,
            actor: v.actor,
            actorKind: v.kind,
          });
          ruleTrace.push({ rule: 'monotone-join', target: v.changeId, witnessIds: [id] });
        }
        break;
      }
      case 'record-test': {
        const key = v.testId + '|' + v.artifactDigest;
        const rec = state.tests[key] || (state.tests[key] = { eventIds: [], records: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        const contradicting = rec.records.filter((r) => r.result !== v.result);
        rec.records.push({
          eventId: id,
          testId: v.testId,
          runId: v.runId,
          result: v.result,
          artifactDigest: v.artifactDigest,
          sourceFile: v.sourceFile,
          sourceHash: v.sourceHash,
        });
        rec.records.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        if (contradicting.length > 0) {
          addConflict(event, {
            kind: 'outcome-contradiction',
            target: key,
            witnessEventIds: [contradicting[0].eventId, id],
            rule: 'outcome-contradiction/v1',
            resolution: 'pending',
          });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target: key, witnessIds: [id] });
        }
        break;
      }
      case 'record-outcome': {
        const rec = state.outcomes[v.outcomeId] || (state.outcomes[v.outcomeId] = { eventIds: [], records: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.records.push({ eventId: id, taskId: v.taskId, result: v.result });
        const taskRec = state.taskOutcomes[v.taskId] || (state.taskOutcomes[v.taskId] = { eventIds: [], records: [] });
        const contradicting = taskRec.records.filter((r) => r.result !== v.result);
        taskRec.eventIds.push(id);
        taskRec.eventIds.sort();
        taskRec.records.push({ eventId: id, outcomeId: v.outcomeId, result: v.result });
        taskRec.records.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        if (contradicting.length > 0) {
          addConflict(event, {
            kind: 'outcome-contradiction',
            target: v.taskId,
            witnessEventIds: [contradicting[0].eventId, id],
            rule: 'outcome-contradiction/v1',
            resolution: 'pending',
          });
        } else {
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'monotone-join', target: v.taskId, witnessIds: [id] });
        }
        break;
      }
      case 'resolve-conflict': {
        const rec = state.resolved[v.conflictId] || (state.resolved[v.conflictId] = { eventIds: [], items: [], value: null });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.items.push({ eventId: id, resolution: v.resolution, reason: v.reason });
        rec.items.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        const concurrentDiff = rec.items.filter((it) => it.eventId !== id && isConcurrent(it.eventId, id) && it.resolution !== v.resolution);
        if (concurrentDiff.length > 0) {
          addConflict(event, {
            kind: 'divergent-assert',
            target: v.conflictId,
            witnessEventIds: [concurrentDiff[0].eventId, id],
            rule: 'resolve-conflict/v1',
            resolution: 'pending',
          });
        } else {
          rec.value = { eventId: id, resolution: v.resolution, reason: v.reason };
          addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
          ruleTrace.push({ rule: 'causal-max', target: v.conflictId, witnessIds: [id] });
        }
        break;
      }
      case 'claim-lease':
      case 'renew':
      case 'revoke': {
        const rec = state.leases[v.leaseId] || (state.leases[v.leaseId] = { eventIds: [], events: [] });
        rec.eventIds.push(id);
        rec.eventIds.sort();
        rec.events.push({ eventId: id, action: op.kind, agentId: v.agentId, expiresAt: v.expiresAt || null });
        rec.events.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
        addAction(event, 'coordinate', v.leaseId, { leaseId: v.leaseId, agentId: v.agentId, action: op.kind });
        break;
      }
      default:
        addAction(event, 'append-block', shardOf(event), { block: 'T' + event.seq });
        break;
    }
  }

  // stale-base-ok 规则见证：仅对实际应用的旧基线事件记录
  for (const id of Array.from(staleOk).sort()) {
    const action = actionByEvent.get(id);
    if (!action) continue;
    if (action.action === 'append-block' || action.action === 'changeset' || action.action === 'coordinate') {
      ruleTrace.push({ rule: 'stale-base-ok', target: eventById.get(id).op.target, witnessIds: [] });
    }
  }
  for (const entry of pending) {
    ruleTrace.push({ rule: 'pending-late-predecessor', target: entry.eventId, witnessIds: [entry.eventId] });
  }

  // 6) 守恒 + 计划对象
  const actions = order.map((id) => actionByEvent.get(id)).filter(Boolean);
  const sortedConflicts = sortConflicts(conflicts);
  const sortedRejects = rejects.slice().sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
  const sortedPending = pending.slice().sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));

  let appliedCount = 0;
  let changesetCount = 0;
  let conflictActionCount = 0;
  for (const action of actions) {
    if (action.action === 'append-block' || action.action === 'coordinate') appliedCount++;
    else if (action.action === 'changeset') changesetCount++;
    else if (action.action === 'conflict') conflictActionCount++;
  }

  const input = {
    eventIds: inputIds,
    opsDigest: opsDigestOf(inputIds.map((id) => byId.get(id))),
    eventCount: inputIds.length,
  };

  const plan = {
    schema: PLAN_SCHEMA,
    kernelVersion: KERNEL_VERSION,
    base,
    input,
    order: order.slice(),
    actions,
    conflicts: sortedConflicts,
    rejects: sortedRejects,
    pending: sortedPending,
    conservation: {
      input: inputIds.length,
      applied: appliedCount,
      changesets: changesetCount,
      conflicts: conflictActionCount,
      rejects: sortedRejects.length,
      pending: sortedPending.length,
    },
    tentative: options.assumeConcurrent === true,
    assumptions: options.assumeConcurrent === true
      ? ['assume-concurrent', 'recordedAt is display-only; causal order is derived from ctx closure']
      : ['recordedAt is display-only; causal order is derived from ctx closure'],
  };
  plan.planId = planIdOf(plan);

  // 7) 证明：公开规则 + 重放可验证的输出摘要
  const ruleTraceSorted = buildRuleTrace(ruleTrace);
  const outputDigest = digestOf({
    applied: actions.filter((a) => a.action === 'append-block' || a.action === 'coordinate' || a.action === 'changeset').map((a) => a.eventId),
    state,
  });
  const proof = {
    schema: PROOF_SCHEMA,
    kernelVersion: KERNEL_VERSION,
    baseDigest: digestOf(base),
    opsDigest: input.opsDigest,
    eventIds: inputIds.slice(),
    ruleTrace: ruleTraceSorted,
    outputDigest,
    prevLedgerHash: options.prevLedgerHash === undefined ? null : options.prevLedgerHash,
    verification: { method: 'replay', ok: true },
  };
  proof.proofDigest = digestOf(proof);

  return {
    ok: true,
    plan,
    proof,
    proofs: [proof],
    state,
    conflicts: sortedConflicts,
    rejects: sortedRejects,
    pending: sortedPending,
  };
}

/** 契约别名：merge(base, ops[], kernelVersion) → { state, conflicts, proofs, rejects, pending } */
function merge(base, ops, options) {
  return mergeKernel(base, ops, options);
}

/** 重放验证：相同 (base, ops) 重算 outputDigest 与 ruleTrace 必须逐字节一致。 */
function verifyMergeProof(proof, options = {}) {
  if (!isObject(proof) || proof.schema !== PROOF_SCHEMA) {
    return { ok: false, code: 'SCHEMA', reason: 'proof schema must be ' + PROOF_SCHEMA };
  }
  if (proof.kernelVersion !== KERNEL_VERSION) {
    return { ok: false, code: 'SCHEMA', reason: 'unknown kernelVersion: ' + proof.kernelVersion };
  }
  const without = Object.assign({}, proof);
  delete without.proofDigest;
  if (proof.proofDigest !== digestOf(without)) {
    return { ok: false, code: 'PROOF_ID_MISMATCH', reason: 'proofDigest does not match content' };
  }
  const ids = Array.isArray(proof.eventIds) ? proof.eventIds : [];
  for (let i = 0; i < ids.length; i++) {
    if (i > 0 && !(ids[i - 1] < ids[i])) {
      return { ok: false, code: 'EVENT_ORDER', reason: 'eventIds must be strictly sorted and unique' };
    }
  }
  if (options.base === undefined || options.events === undefined) {
    return { ok: true, method: 'self-consistency', note: 'no base/events supplied; replay skipped' };
  }
  const recomputed = mergeKernel(options.base, options.events, options.mergeOptions || {});
  const expected = recomputed.proof;
  if (proof.baseDigest !== expected.baseDigest) {
    return { ok: false, code: 'REPLAY_MISMATCH', reason: 'baseDigest mismatch' };
  }
  if (proof.opsDigest !== expected.opsDigest) {
    return { ok: false, code: 'REPLAY_MISMATCH', reason: 'opsDigest mismatch' };
  }
  if (canonicalJson(proof.eventIds) !== canonicalJson(expected.eventIds)) {
    return { ok: false, code: 'REPLAY_MISMATCH', reason: 'eventIds mismatch' };
  }
  if (proof.outputDigest !== expected.outputDigest) {
    return { ok: false, code: 'REPLAY_MISMATCH', reason: 'outputDigest mismatch' };
  }
  if (canonicalJson(proof.ruleTrace) !== canonicalJson(expected.ruleTrace)) {
    return { ok: false, code: 'REPLAY_MISMATCH', reason: 'ruleTrace mismatch' };
  }
  return { ok: true, method: 'replay', plan: recomputed.plan, proof: expected, state: recomputed.state };
}

module.exports = {
  KERNEL_VERSION,
  PLAN_SCHEMA,
  PROOF_SCHEMA,
  CONFLICT_KINDS,
  PLAN_ACTIONS,
  CONFLICT_RESOLUTIONS,
  RULE_NAMES,
  MONOTONE_KINDS,
  CAUSAL_KINDS,
  COORDINATE_KINDS,
  mergeKernel,
  merge,
  verifyMergeProof,
  normalizeBase,
  opsDigestOf,
  planIdOf,
  conflictIdOf,
  digestOf,
};
