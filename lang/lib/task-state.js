'use strict';

/**
 * ContextPocket 4.0 M2 — deterministic projection of explicit task events.
 * Markdown T-blocks remain the source of truth; this module never persists state.
 */

const crypto = require('crypto');
const path = require('path');
const { createSnapshot, canonicalJson } = require('./memory-snapshot');
const { graphRootOf } = require('./merkle');
const { parseLogAll, parseRequirements, parseDecisions } = require('./parser');
const { deriveObligations } = require('./context-cover');
const { generateEventId, isValidEventId, TASK_ID_RE, TASK_KINDS } = require('./event-id');
const { appendLogBlock } = require('./writer');

const TASK_STATE_SCHEMA = 'task-state/v1';
const TASK_FIELDS = [
  'schema', 'taskId', 'projection', 'snapshot', 'lifecycle', 'goal', 'acceptance',
  'obligations', 'plan', 'decisions', 'openQuestions', 'attempts', 'artifacts',
  'filesInPlay', 'nextActions', 'causal', 'gaps', 'budget',
];
const TASK_STATE_NAMES = ['created', 'running', 'checkpointed', 'blocked', 'completed', 'abandoned'];
const ANCHOR_RE = /^(evt:evt_[0-9a-f]{24}(#[A-Za-z0-9._-]+)?|req:R\d+|adr:[A-Za-z0-9._-]+|abs:[A-Za-z0-9._-]+|state:next#\d+|t:evt_[0-9a-f]{24}\/T\d+|file:.+@sha256:[0-9a-f]{64})$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const CKPT_RE = /^ckpt_[0-9a-f]{16}$/;

function taskError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function shortEventId(eventId) {
  return 'evt_' + String(eventId || '').slice(4, 28);
}

function pocketIdOf(pocketDir) {
  return path.basename(path.resolve(pocketDir));
}

function deriveTaskId(pocketDir, openEventId, pocketId) {
  if (!isValidEventId(openEventId)) throw taskError('BAD_EVENT_ID', 'task-open requires a valid CP-EVENT id');
  const identity = String(pocketId || pocketIdOf(pocketDir));
  return 'task_' + crypto.createHash('sha256')
    .update(identity + ':' + openEventId, 'utf8')
    .digest('hex').slice(0, 12);
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isString(value) {
  return typeof value === 'string';
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isString);
}

function safePocketPath(value) {
  return isString(value) && value.length > 0 && !value.includes('\\')
    && !value.startsWith('/') && value.split('/').indexOf('..') === -1;
}

function validateTaskState(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isObject(doc)) return [{ code: 'NOT_OBJECT', message: 'task state must be an object' }];
  for (const key of Object.keys(doc)) if (!TASK_FIELDS.includes(key)) add('UNKNOWN_FIELD', 'unknown task-state field: ' + key);
  if (doc.schema !== TASK_STATE_SCHEMA) add('SCHEMA', 'schema must be task-state/v1');
  if (!TASK_ID_RE.test(String(doc.taskId || ''))) add('BAD_ID', 'taskId must be task_<12hex>');
  if (doc.projection !== 'task-state/1') add('SCHEMA', 'projection must be task-state/1');
  if (!isObject(doc.snapshot)) add('MISSING_FIELD', 'snapshot required');
  else {
    if (!HASH_RE.test(String(doc.snapshot.sourceSnapshotHash || ''))) add('BAD_HASH', 'snapshot.sourceSnapshotHash must be sha256');
    if (!HASH_RE.test(String(doc.snapshot.graphRoot || ''))) add('BAD_HASH', 'snapshot.graphRoot must be sha256');
    if (!/^evt_[0-9a-f]{24}$/.test(String(doc.snapshot.cursor || ''))) add('BAD_ID', 'snapshot.cursor must be evt_<24hex>');
  }
  if (!isObject(doc.lifecycle)) add('MISSING_FIELD', 'lifecycle required');
  else {
    if (!TASK_STATE_NAMES.includes(doc.lifecycle.state)) add('UNKNOWN_STATE', 'lifecycle.state invalid');
    if (!/^evt_[0-9a-f]{24}$/.test(String(doc.lifecycle.lastEvent || ''))) add('BAD_ID', 'lifecycle.lastEvent must be evt_<24hex>');
    if (!isString(doc.lifecycle.actor) || !doc.lifecycle.actor) add('MISSING_FIELD', 'lifecycle.actor required');
    if (doc.lifecycle.checkpointId !== null && !CKPT_RE.test(String(doc.lifecycle.checkpointId))) add('CHECKPOINT_FORMAT', 'lifecycle.checkpointId invalid');
    if (doc.lifecycle.state === 'checkpointed' && !doc.lifecycle.checkpointId) add('LIFECYCLE_MISMATCH', 'checkpointed requires checkpointId');
    if (doc.lifecycle.state === 'created' && doc.lifecycle.checkpointId) add('LIFECYCLE_MISMATCH', 'created must not carry checkpointId');
  }
  const checkAnchor = (item, where) => {
    if (!isObject(item)) { add('FIELD_TYPE', where + ' must be an object'); return; }
    if (!isString(item.anchor) || !item.anchor) add('UNANCHORED', where + ' has no anchor');
    else if (!ANCHOR_RE.test(item.anchor)) add('BAD_ANCHOR', where + '.anchor is invalid');
  };
  if (!isObject(doc.goal)) add('MISSING_FIELD', 'goal required');
  else {
    checkAnchor(doc.goal, 'goal');
    if (!isString(doc.goal.text) || !doc.goal.text.trim()) add('MISSING_FIELD', 'goal.text required');
  }
  const checkList = (field, callback) => {
    if (!Array.isArray(doc[field])) { add('FIELD_TYPE', field + ' must be an array'); return; }
    doc[field].forEach((item, index) => {
      const where = field + '[' + index + ']';
      checkAnchor(item, where);
      if (isObject(item)) callback(item, where);
    });
  };
  checkList('acceptance', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
    if (!['open', 'done', 'blocked'].includes(item.status)) add('FIELD_TYPE', where + '.status invalid');
    if (!isStringArray(item.evidence)) add('FIELD_TYPE', where + '.evidence must be strings');
  });
  checkList('obligations', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
    if (!['hard', 'decision', 'soft'].includes(item.kind)) add('FIELD_TYPE', where + '.kind invalid');
    if (!['active', 'satisfied', 'gap'].includes(item.status)) add('FIELD_TYPE', where + '.status invalid');
    if (typeof item.pinned !== 'boolean') add('FIELD_TYPE', where + '.pinned must be boolean');
  });
  if (!isObject(doc.plan) || !Array.isArray(doc.plan.nodes)) add('MISSING_FIELD', 'plan.nodes required');
  else {
    const ids = new Set();
    doc.plan.nodes.forEach((node, index) => {
      const where = 'plan.nodes[' + index + ']';
      checkAnchor(node, where);
      if (!isObject(node)) return;
      if (!isString(node.id) || !isString(node.text)) add('MISSING_FIELD', where + ' needs id/text');
      else ids.add(node.id);
      if (!['todo', 'doing', 'done', 'blocked'].includes(node.status)) add('FIELD_TYPE', where + '.status invalid');
      if (!isStringArray(node.deps)) add('FIELD_TYPE', where + '.deps must be strings');
    });
    for (const node of doc.plan.nodes) {
      if (isObject(node) && Array.isArray(node.deps)) {
        for (const dep of node.deps) if (!ids.has(dep)) add('DANGLING_DEP', 'unknown plan dependency: ' + dep);
      }
    }
  }
  checkList('decisions', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
    if (!['proposed', 'accepted', 'superseded'].includes(item.status)) add('FIELD_TYPE', where + '.status invalid');
    if (!isStringArray(item.affects)) add('FIELD_TYPE', where + '.affects must be strings');
  });
  checkList('openQuestions', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
    if (typeof item.blocking !== 'boolean') add('FIELD_TYPE', where + '.blocking must be boolean');
  });
  checkList('attempts', (item, where) => {
    if (!isString(item.id) || !isString(item.text) || !isString(item.reason)) add('MISSING_FIELD', where + ' needs id/text/reason');
    if (!['failed', 'rejected', 'passed'].includes(item.outcome)) add('FIELD_TYPE', where + '.outcome invalid');
  });
  checkList('artifacts', (item, where) => {
    if (!safePocketPath(item.path)) add('BAD_ANCHOR', where + '.path must be a safe pocket-relative path');
    if (!HASH_RE.test(String(item.sha256 || ''))) add('BAD_HASH', where + '.sha256 invalid');
  });
  checkList('filesInPlay', (item, where) => {
    if (!safePocketPath(item.path)) add('BAD_ANCHOR', where + '.path must be a safe pocket-relative path');
    if (!['added', 'modified', 'deleted'].includes(item.change)) add('FIELD_TYPE', where + '.change invalid');
  });
  checkList('nextActions', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
  });
  if (!isObject(doc.causal)) add('MISSING_FIELD', 'causal required');
  else {
    if (!/^evt_[0-9a-f]{24}$/.test(String(doc.causal.openEvent || ''))) add('BAD_ID', 'causal.openEvent invalid');
    if (doc.causal.lastCheckpoint !== null && !/^evt_[0-9a-f]{24}$/.test(String(doc.causal.lastCheckpoint))) add('CHECKPOINT_FORMAT', 'causal.lastCheckpoint invalid');
    if (doc.causal.resumeOf !== null && !CKPT_RE.test(String(doc.causal.resumeOf))) add('CHECKPOINT_FORMAT', 'causal.resumeOf invalid');
    if (!isStringArray(doc.causal.frames) || !isStringArray(doc.causal.leases)) add('FIELD_TYPE', 'causal.frames and leases must be strings');
  }
  checkList('gaps', (item, where) => {
    if (!isString(item.id) || !isString(item.text)) add('MISSING_FIELD', where + ' needs id/text');
    if (!['missing-evidence', 'unanchored', 'accepted-omission'].includes(item.kind)) add('FIELD_TYPE', where + '.kind invalid');
    if (typeof item.accepted !== 'boolean') add('FIELD_TYPE', where + '.accepted must be boolean');
    if (item.blocking !== undefined && typeof item.blocking !== 'boolean') add('FIELD_TYPE', where + '.blocking must be boolean');
    if (item.accepted && (!isString(item.acceptReason) || !item.acceptReason)) add('ACCEPT_REASON_MISSING', where + ' accepted gap needs acceptReason');
  });
  if (!isObject(doc.budget)) add('MISSING_FIELD', 'budget required');
  else {
    if (!Number.isInteger(doc.budget.pinnedTokens) || doc.budget.pinnedTokens < 0
      || !Number.isInteger(doc.budget.frameTokens) || doc.budget.frameTokens < 0) {
      add('FIELD_TYPE', 'budget token counts must be non-negative integers');
    }
    if (doc.budget.cost !== null && (!Number.isInteger(doc.budget.cost) || doc.budget.cost < 0)) add('FIELD_TYPE', 'budget.cost must be an integer or null');
  }
  return errors;
}

function fileAnchor(file, snapshot) {
  const source = (snapshot.sources || []).find((item) => item.path === file);
  return source ? 'file:' + file + '@' + source.sha256 : null;
}

function blockAnchor(block) {
  return 'evt:' + shortEventId(block.eventId);
}

function obligationAnchor(obligation, snapshot, blocks) {
  const value = String((obligation.match && obligation.match.value) || '');
  const req = value.match(/^requirements\.md#R(\d+)$/);
  if (req) return 'req:R' + req[1];
  const adr = value.match(/^decisions\.md#(ADR-[A-Za-z0-9._-]+)$/);
  if (adr) return 'adr:D' + adr[1].replace(/^ADR-/i, '');
  const turn = value.match(/^(?:log(?:-archive)?\.md#)?T(\d+)$/);
  if (turn) {
    const block = blocks.find((item) => item.id === Number(turn[1]) && item.eventId);
    if (block) return 't:' + shortEventId(block.eventId) + '/T' + turn[1];
  }
  const file = (obligation.source && obligation.source.file) || value.split('#')[0];
  return fileAnchor(file, snapshot);
}

function isAnchorResolvable(anchor, snapshot, blocks, requirements, decisions) {
  if (!ANCHOR_RE.test(String(anchor || ''))) return false;
  const event = String(anchor).match(/^(?:evt:|t:)(evt_[0-9a-f]{24})/);
  if (event) return blocks.some((block) => shortEventId(block.eventId) === event[1]);
  const req = String(anchor).match(/^req:R(\d+)$/);
  if (req) return (requirements.items || []).some((item) => String(item.id) === req[1]);
  const adr = String(anchor).match(/^adr:(.+)$/);
  if (adr) {
    const id = adr[1].replace(/^D/i, '').replace(/^ADR-/i, '');
    return (decisions.adrs || []).some((item) => String(item.id) === id);
  }
  const file = String(anchor).match(/^file:(.+)@(sha256:[0-9a-f]{64})$/);
  if (file) return (snapshot.sources || []).some((item) => item.path === file[1] && item.sha256 === file[2]);
  if (/^abs:/.test(anchor)) return !!fileAnchor('absolute.md', snapshot);
  return /^state:next#\d+$/.test(anchor);
}

function addUnanchoredGap(gaps, openBlock, text) {
  let index = 1;
  let id = 'G-UNANCHORED-' + index;
  while (gaps.some((gap) => isObject(gap) && gap.id === id)) {
    index++;
    id = 'G-UNANCHORED-' + index;
  }
  gaps.push({
    id,
    kind: 'unanchored',
    text,
    accepted: false,
    anchor: blockAnchor(openBlock),
  });
}

function normalizeAcceptance(items, openBlock, snapshot, blocks, requirements, decisions, gaps) {
  const rows = [];
  const source = Array.isArray(items) ? items : [];
  source.forEach((item, index) => {
    const entry = typeof item === 'string' ? { text: item } : item;
    if (!isObject(entry) || !isString(entry.text) || !entry.text.trim()) {
      addUnanchoredGap(gaps, openBlock, 'Acceptance item was omitted because it is malformed.');
      return;
    }
    const id = isString(entry.id) && entry.id ? entry.id : 'A' + (index + 1);
    const anchor = entry.anchor || (blockAnchor(openBlock) + '#' + id);
    if (!isAnchorResolvable(anchor, snapshot, blocks, requirements, decisions)) {
      addUnanchoredGap(gaps, openBlock, 'Acceptance item was omitted because its anchor could not be resolved.');
      return;
    }
    rows.push({
      id,
      text: entry.text.trim(),
      status: ['open', 'done', 'blocked'].includes(entry.status) ? entry.status : 'open',
      anchor,
      evidence: isStringArray(entry.evidence) ? entry.evidence.slice() : [],
    });
  });
  return rows;
}

function deriveTaskState(pocketDir, taskId, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir: options.projectDir });
  const logs = options.logs || parseLogAll(pocketDir);
  const blocks = logs.blocks || [];
  const events = blocks.filter((block) => block.taskMeta && block.taskMeta.taskId);
  const requested = taskId || options.taskId || null;
  let selectedId = requested;
  if (!selectedId) {
    const lastByTask = new Map();
    for (const block of events) lastByTask.set(block.taskMeta.taskId, block);
    const active = [...lastByTask.values()].filter((block) => !['abandon'].includes(block.taskMeta.kind));
    if (active.length > 0) {
      active.sort((a, b) => a.id - b.id);
      selectedId = active[active.length - 1].taskMeta.taskId;
    }
  }
  if (!TASK_ID_RE.test(String(selectedId || ''))) throw taskError('TASK_NOT_FOUND', 'no task event found; create one with session checkpoint --goal ... --record');
  const taskEvents = events.filter((block) => block.taskMeta.taskId === selectedId).sort((a, b) => a.id - b.id);
  const openEvents = taskEvents.filter((block) => block.taskMeta.kind === 'task-open');
  if (openEvents.length === 0) throw taskError('TASK_NOT_FOUND', 'task has no task-open event: ' + selectedId);
  if (openEvents.length !== 1) throw taskError('TASK_OPEN_DUPLICATE', 'task has more than one task-open event: ' + selectedId);
  const openBlock = openEvents[0];
  const openData = openBlock.taskMeta.data || {};
  if (deriveTaskId(pocketDir, openBlock.eventId, openData.pocketId) !== selectedId) {
    throw taskError('TASK_ID_MISMATCH', 'taskId does not match the task-open event identity');
  }
  const goalText = String(openData.goal || openBlock.gist || '').trim();
  if (!goalText) throw taskError('TASK_GOAL_MISSING', 'task-open event has no goal');

  const requirements = parseRequirements(pocketDir);
  const decisions = parseDecisions(pocketDir);
  const latest = taskEvents[taskEvents.length - 1];
  let lifecycleState = 'running';
  let checkpointId = null;
  let lastCheckpoint = null;
  let resumeOf = null;
  let actor = String(openData.actor || 'human');
  let latestCheckpointData = null;
  const frames = [];
  const gaps = [];
  const attempts = [];
  const recordedDecisions = [];
  const recordedQuestions = [];
  const resumedCheckpoints = new Set();

  for (let index = 0; index < taskEvents.length; index++) {
    const block = taskEvents[index];
    const meta = block.taskMeta;
    const data = meta.data || {};
    if (data.actor) actor = String(data.actor);
    if (meta.kind === 'task-open') {
      if (index !== 0) throw taskError('TASK_OPEN_DUPLICATE', 'task-open must be the first event');
      lifecycleState = 'running';
    } else if (meta.kind === 'checkpoint') {
      if (lifecycleState !== 'running') {
        throw taskError('TASK_STATE_TRANSITION', 'checkpoint is only valid while running');
      }
      if (typeof data.checkpointId !== 'string' || !CKPT_RE.test(data.checkpointId)) {
        throw taskError('CHECKPOINT_FORMAT', 'checkpoint event is missing a valid checkpointId');
      }
      checkpointId = data.checkpointId;
      lastCheckpoint = shortEventId(block.eventId);
      latestCheckpointData = data;
      lifecycleState = 'checkpointed';
      if (data.frameId && typeof data.frameId === 'string') frames.push(data.frameId);
    } else if (meta.kind === 'resume') {
      if (data.resumeOf && resumedCheckpoints.has(data.resumeOf)) {
        throw taskError('TASK_FORKED', 'multiple resume events descend from checkpoint ' + data.resumeOf);
      }
      if (lifecycleState === 'checkpointed') {
        if (!checkpointId || data.resumeOf !== checkpointId) {
          throw taskError('RESUME_CHECKPOINT_MISMATCH', 'resume event must reference the latest checkpoint');
        }
        if (resumedCheckpoints.has(checkpointId)) {
          throw taskError('TASK_FORKED', 'multiple resume events descend from checkpoint ' + checkpointId);
        }
        resumedCheckpoints.add(checkpointId);
        resumeOf = checkpointId;
      } else if (lifecycleState === 'blocked' && (data.resumeOf === undefined || data.resumeOf === null)) {
        resumeOf = null;
      } else {
        throw taskError('TASK_STATE_TRANSITION', 'resume is only valid from checkpointed or blocked');
      }
      lifecycleState = 'running';
      if (data.frameId && typeof data.frameId === 'string') frames.push(data.frameId);
    } else if (meta.kind === 'block') {
      if (lifecycleState !== 'running') throw taskError('TASK_STATE_TRANSITION', 'block is only valid while running');
      lifecycleState = 'blocked';
      if (data.attempt && isObject(data.attempt)) attempts.push(data.attempt);
    } else if (meta.kind === 'gap-accept') {
      if (data.gap && isObject(data.gap)) {
        if (typeof data.reason !== 'string' || !data.reason.trim()) {
          throw taskError('GAP_ACCEPT_REASON_MISSING', 'gap-accept requires a non-empty reason');
        }
        const acceptedGap = Object.assign({}, data.gap, { accepted: true, acceptReason: data.reason.trim() });
        const existingIndex = gaps.findIndex((gap) => gap.id === acceptedGap.id);
        if (existingIndex === -1) gaps.push(acceptedGap);
        else gaps[existingIndex] = acceptedGap;
      }
    } else if (meta.kind === 'abandon') {
      if (['abandoned', 'completed'].includes(lifecycleState)) {
        throw taskError('TASK_STATE_TRANSITION', 'cannot abandon a terminal task');
      }
      lifecycleState = 'abandoned';
    }
    if (lifecycleState === 'abandoned' && index !== taskEvents.length - 1) {
      throw taskError('TASK_STATE_TRANSITION', 'no task events may follow abandon');
    }
    if (Array.isArray(data.decisions)) recordedDecisions.push(...data.decisions);
    if (Array.isArray(data.openQuestions)) recordedQuestions.push(...data.openQuestions);
    if (Array.isArray(data.attempts)) attempts.push(...data.attempts);
    if (Array.isArray(data.gaps)) gaps.push(...data.gaps);
  }
  const stateSnapshot = {
    sourceSnapshotHash: snapshot.memoryDigest,
    graphRoot: graphRootOf(snapshot.nodeGraph || { nodes: [], edges: [] }).root,
    cursor: shortEventId(latest.eventId),
  };
  const derivedObligations = deriveObligations(pocketDir, snapshot, { task: goalText }, {
    changedFiles: options.changedFiles || [],
  });
  const obligations = [];
  const unanchored = [];
  for (const item of derivedObligations) {
    const anchor = obligationAnchor(item, snapshot, blocks);
    if (!anchor || !isAnchorResolvable(anchor, snapshot, blocks, requirements, decisions)) {
      unanchored.push(item);
      continue;
    }
    obligations.push({
      id: item.id,
      kind: item.priority === 'P0' || item.kind === 'redline' ? 'hard'
        : item.kind === 'decision' ? 'decision' : 'soft',
      pinned: item.priority === 'P0',
      status: 'active',
      text: item.statement,
      anchor,
    });
  }
  const rawGaps = gaps.splice(0, gaps.length);
  for (const gap of rawGaps) {
    if (isObject(gap) && isString(gap.id) && isString(gap.text)
      && ['missing-evidence', 'unanchored', 'accepted-omission'].includes(gap.kind)
      && typeof gap.accepted === 'boolean'
      && (!gap.accepted || (isString(gap.acceptReason) && gap.acceptReason))
      && isAnchorResolvable(gap.anchor, snapshot, blocks, requirements, decisions)) {
      const cleanGap = {
        id: gap.id,
        kind: gap.kind,
        text: gap.text,
        accepted: gap.accepted,
        blocking: gap.blocking !== false,
        anchor: gap.anchor,
      };
      if (gap.accepted) cleanGap.acceptReason = gap.acceptReason;
      gaps.push(cleanGap);
    } else {
      addUnanchoredGap(gaps, openBlock, 'Gap record was omitted because its anchor could not be resolved.');
    }
  }
  for (let i = 0; i < unanchored.length; i++) {
    const fallback = fileAnchor(unanchored[i].source && unanchored[i].source.file, snapshot);
    addUnanchoredGap(
      gaps,
      openBlock,
      'Derived obligation was omitted because its source could not be resolved' + (fallback ? ' at ' + fallback : '') + '.'
    );
  }
  const acceptance = normalizeAcceptance(openData.acceptance, openBlock, snapshot, blocks, requirements, decisions, gaps);
  const planNodes = [];
  for (const node of Array.isArray(openData.planNodes) ? openData.planNodes : []) {
    const valid = isObject(node) && isString(node.id) && isString(node.text)
      && isStringArray(node.deps) && ['todo', 'doing', 'done', 'blocked'].includes(node.status)
      && isAnchorResolvable(node.anchor, snapshot, blocks, requirements, decisions);
    if (!valid) {
      addUnanchoredGap(gaps, openBlock, 'Plan node was omitted because its fields or anchor could not be resolved.');
      continue;
    }
    planNodes.push({
      id: node.id,
      text: node.text,
      deps: node.deps.slice(),
      status: node.status,
      anchor: node.anchor,
    });
  }
  const decisionsOut = [];
  for (const item of recordedDecisions) {
    const valid = isObject(item) && isString(item.id) && isString(item.text)
      && ['proposed', 'accepted', 'superseded'].includes(item.status)
      && isStringArray(item.affects)
      && isAnchorResolvable(item.anchor, snapshot, blocks, requirements, decisions);
    if (!valid) {
      addUnanchoredGap(gaps, openBlock, 'Decision was omitted because its fields or anchor could not be resolved.');
      continue;
    }
    decisionsOut.push({
      id: item.id,
      status: item.status,
      text: item.text,
      anchor: item.anchor,
      affects: item.affects.slice(),
    });
  }
  const questionsOut = [];
  for (const item of recordedQuestions) {
    const valid = isObject(item) && isString(item.id) && isString(item.text)
      && typeof item.blocking === 'boolean'
      && isAnchorResolvable(item.anchor, snapshot, blocks, requirements, decisions);
    if (!valid) {
      addUnanchoredGap(gaps, openBlock, 'Open question was omitted because its fields or anchor could not be resolved.');
      continue;
    }
    questionsOut.push({
      id: item.id,
      blocking: item.blocking,
      text: item.text,
      anchor: item.anchor,
    });
  }
  const nextActions = [];
  if (Array.isArray(latestCheckpointData && latestCheckpointData.nextActions)) {
    latestCheckpointData.nextActions.forEach((item, index) => {
      if (!isObject(item) || !isString(item.text) || !item.text.trim()) {
        addUnanchoredGap(gaps, openBlock, 'Next action was omitted because it is malformed.');
        return;
      }
      const anchor = item.anchor || 'state:next#' + (index + 1);
      if (!isAnchorResolvable(anchor, snapshot, blocks, requirements, decisions)) {
        addUnanchoredGap(gaps, openBlock, 'Next action was omitted because its anchor could not be resolved.');
        return;
      }
      nextActions.push({
        id: String(item.id || 'N' + (index + 1)),
        text: item.text,
        anchor,
      });
    });
  }
  if (nextActions.length === 0) {
    nextActions.push({ id: 'N1', text: 'Continue: ' + goalText, anchor: 'state:next#1' });
  }
  const attemptsOut = [];
  for (const item of attempts) {
    const valid = isObject(item) && isString(item.id) && isString(item.text)
      && isString(item.reason) && ['failed', 'rejected', 'passed'].includes(item.outcome)
      && isAnchorResolvable(item.anchor, snapshot, blocks, requirements, decisions);
    if (!valid) {
      addUnanchoredGap(gaps, openBlock, 'Attempt was omitted because its fields or anchor could not be resolved.');
      continue;
    }
    attemptsOut.push({
      id: item.id,
      outcome: item.outcome,
      text: item.text,
      reason: item.reason,
      anchor: item.anchor,
    });
  }
  const sourceFiles = new Map((snapshot.sources || []).map((item) => [item.path, item]));
  const filesInPlay = (snapshot.git && snapshot.git.changedFiles || [])
    .filter((file) => sourceFiles.has(file))
    .map((file) => ({
      path: file,
      change: 'modified',
      anchor: 'file:' + file + '@' + sourceFiles.get(file).sha256,
    }));
  const frameTokens = Number.isInteger(latestCheckpointData && latestCheckpointData.frameTokens)
    ? latestCheckpointData.frameTokens : 0;
  const pinnedTokens = Number.isInteger(latestCheckpointData && latestCheckpointData.pinnedTokens)
    ? latestCheckpointData.pinnedTokens : 0;
  const state = {
    schema: TASK_STATE_SCHEMA,
    taskId: selectedId,
    projection: 'task-state/1',
    snapshot: stateSnapshot,
    lifecycle: {
      state: lifecycleState,
      lastEvent: shortEventId(latest.eventId),
      checkpointId,
      actor,
    },
    goal: { text: goalText, anchor: blockAnchor(openBlock) },
    acceptance,
    obligations,
    plan: { nodes: planNodes },
    decisions: decisionsOut,
    openQuestions: questionsOut,
    attempts: attemptsOut,
    artifacts: [],
    filesInPlay,
    nextActions,
    causal: {
      openEvent: shortEventId(openBlock.eventId),
      lastCheckpoint,
      resumeOf,
      frames: [...new Set(frames)],
      leases: [],
    },
    gaps,
    budget: {
      pinnedTokens,
      frameTokens,
      cost: Number.isInteger(latestCheckpointData && latestCheckpointData.cost) ? latestCheckpointData.cost : null,
    },
  };
  const errors = validateTaskState(state);
  if (errors.length > 0) throw taskError('TASK_STATE_INVALID', errors[0].code + ': ' + errors[0].message);
  return state;
}

function appendTaskEvent(pocketDir, event) {
  const value = event || {};
  if (!TASK_ID_RE.test(String(value.taskId || ''))) throw taskError('BAD_ID', 'taskId must be task_<12hex>');
  if (!TASK_KINDS.includes(value.kind)) throw taskError('UNKNOWN_EVENT', 'task event kind is invalid');
  const eventId = value.eventId || generateEventId();
  if (!isValidEventId(eventId)) throw taskError('BAD_EVENT_ID', 'eventId must be evt_<32hex>');
  const data = isObject(value.data) ? value.data : {};
  const actor = String(data.actor || value.actor || 'human');
  const prior = parseLogAll(pocketDir).blocks
    .filter((block) => block.taskMeta && block.taskMeta.taskId === value.taskId)
    .sort((a, b) => a.id - b.id);
  const parentEventId = value.parentEventId || (prior.length ? prior[prior.length - 1].eventId : null);
  const result = appendLogBlock(pocketDir, {
    eventId,
    parentEventId,
    gist: String(value.gist || value.kind).replace(/[\r\n]/g, ' '),
    tags: [value.kind],
    user: [String(value.user || 'Explicit session command')],
    action: [String(value.action || ('session ' + value.kind + ' for ' + value.taskId))],
    decisions: Array.isArray(value.decisions) ? value.decisions : [],
    uncertain: Array.isArray(value.uncertain) ? value.uncertain : [],
    conflictCheck: false,
    taskMeta: { taskId: value.taskId, kind: value.kind, data: Object.assign({}, data, { actor }) },
  });
  return { taskId: value.taskId, eventId: result.eventId, tId: result.tId };
}

function createTask(pocketDir, options = {}) {
  const goal = String(options.goal || '').trim();
  if (!goal) throw taskError('TASK_GOAL_MISSING', 'goal is required');
  const eventId = options.eventId || generateEventId();
  const pocketId = pocketIdOf(pocketDir);
  const taskId = deriveTaskId(pocketDir, eventId, pocketId);
  const created = appendTaskEvent(pocketDir, {
    taskId,
    eventId,
    kind: 'task-open',
    gist: goal,
    user: options.user || goal,
    action: options.action || goal,
    data: {
      goal,
      pocketId,
      acceptance: Array.isArray(options.acceptance) ? options.acceptance : [],
      planNodes: Array.isArray(options.planNodes) ? options.planNodes : [],
      openQuestions: Array.isArray(options.openQuestions) ? options.openQuestions : [],
      gaps: Array.isArray(options.gaps) ? options.gaps : [],
      actor: options.actor || 'human',
    },
  });
  return Object.assign({ taskId }, created);
}

function checkpointIdFor(input) {
  const digest = crypto.createHash('sha256').update(canonicalJson({
    taskId: input.taskId,
    cursor: input.cursor,
    sourceSnapshotHash: input.sourceSnapshotHash,
    profileId: input.profileId,
    capsuleHash: input.capsuleHash,
  }), 'utf8').digest('hex');
  return 'ckpt_' + digest.slice(0, 16);
}

module.exports = {
  TASK_STATE_SCHEMA,
  TASK_FIELDS,
  TASK_KINDS,
  deriveTaskId,
  pocketIdOf,
  checkpointIdFor,
  validateTaskState,
  deriveTaskState,
  appendTaskEvent,
  createTask,
  shortEventId,
  taskError,
};
