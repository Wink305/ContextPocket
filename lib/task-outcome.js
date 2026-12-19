'use strict';

/**
 * ContextPocket — 3.10 M3 · 任务结果反馈（`task-outcome/v1`）与维护提案（`maintenance-proposal/v1`）
 *
 * 事实边界（docs/PLAN-3.10.md §5）：
 *   - 输入只能来自显式用户动作或外部工具结果，不是模型自评；
 *   - 来源级别：user-report / ci-artifact / tool-observed；
 *     * user-report 只保留为报告，不冒充工具实测；
 *     * ci-artifact 是外部产物（可附证据文件），真实性边界写清；
 *     * tool-observed 必须带 ContextPocket 显式批准的观察（observedBy），否则拒绝；
 *   - 「未使用」不等于「无用」：一次任务结果不能单独触发归档或降级；
 *   - 3.10 不执行任何命令、不跑测试。
 *
 * 提案（`maintenance-proposal/v1`）带基础快照、来源、影响文件与审批 ID；
 * 基线变化后旧提案拒绝应用（STALE_PROPOSAL）；写回一律走 ChangeSet 的 before/after
 * 审批，且仅支持有确定性文本编辑的动作（mark-stale / mark-conflict / supersede 指向 K 笔记）。
 *
 * 零依赖；不反向 require lib/。
 */

const crypto = require('crypto');

const OUTCOME_SCHEMA = 'task-outcome/v1';
const FEEDBACK_SCHEMA = 'task-feedback/v1';
const PROPOSAL_SCHEMA = 'maintenance-proposal/v1';

const SOURCE_KINDS = ['user-report', 'ci-artifact', 'tool-observed'];
const PROPOSAL_ACTIONS = ['distill', 'add-relation', 'mark-stale', 'mark-conflict', 'supersede', 'adjust-capsule-policy', 'keep-open'];

const OUTCOME_FIELDS = [
  'schema', 'capsuleId', 'snapshotId', 'task', 'changedFiles', 'tests', 'usedSources',
  'missingEvidence', 'corrections', 'relationsSupported', 'relationsDenied', 'staleSources',
  'userConfirmed', 'observedBy',
];

function outcomeError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter((item) => item.trim().length > 0);
}

// ============================================================
// task-outcome/v1 校验
// ============================================================

function validateOutcome(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'outcome must be an object'); return errors; }
  for (const key of Object.keys(doc)) {
    if (OUTCOME_FIELDS.indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown task-outcome field: ' + key);
  }
  if (doc.schema !== OUTCOME_SCHEMA) add('SCHEMA', 'schema must be ' + OUTCOME_SCHEMA);
  for (const field of ['capsuleId', 'snapshotId', 'task']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  for (const field of ['changedFiles', 'usedSources', 'missingEvidence', 'corrections',
    'relationsSupported', 'relationsDenied', 'staleSources']) {
    if (doc[field] !== undefined && !Array.isArray(doc[field])) add('BAD_FIELD_VALUE', field + ' must be an array');
  }
  if (doc.userConfirmed !== undefined && typeof doc.userConfirmed !== 'boolean') {
    add('BAD_FIELD_VALUE', 'userConfirmed must be a boolean');
  }
  if (doc.observedBy !== undefined && typeof doc.observedBy !== 'string') {
    add('BAD_FIELD_VALUE', 'observedBy must be a string');
  }
  if (doc.tests !== undefined && !Array.isArray(doc.tests)) add('BAD_FIELD_VALUE', 'tests must be an array');

  for (const [index, test] of (Array.isArray(doc.tests) ? doc.tests : []).entries()) {
    const where = 'tests[' + index + ']';
    if (!isPlainObject(test)) { add('NOT_OBJECT', where + ' must be an object'); continue; }
    if (typeof test.id !== 'string' || !test.id.trim()) add('MISSING_FIELD', where + '.id is required');
    if (SOURCE_KINDS.indexOf(test.sourceKind) === -1) {
      add('SOURCE_KIND', where + '.sourceKind must be one of ' + SOURCE_KINDS.join('/'));
      continue;
    }
    if (test.reportedExit !== null && test.reportedExit !== undefined && !Number.isInteger(test.reportedExit)) {
      add('BAD_FIELD_VALUE', where + '.reportedExit must be an integer or null');
    }
    if (test.sourceKind === 'tool-observed') {
      // 只有 ContextPocket 在显式批准下亲自观察到的结果才可用；模型生成文本不是证据。
      const approved = doc.observedBy === 'context-packet' || (typeof test.approvedBy === 'string' && test.approvedBy.trim());
      if (!approved || typeof test.evidence !== 'string' || !test.evidence.trim()) {
        add('OBSERVATION_UNVERIFIED', where + ': tool-observed requires an explicit ContextPocket observation (observedBy + evidence)');
      }
    }
    if (test.sourceKind === 'ci-artifact' && (typeof test.evidence !== 'string' || !test.evidence.trim())) {
      add('MISSING_FIELD', where + ': ci-artifact requires an evidence file reference');
    }
  }
  return errors;
}

// ============================================================
// 反馈分析（只读）
// ============================================================

function capsuleTexts(capsule) {
  const items = [];
  for (const block of ['hardConstraints', 'directEvidence', 'decisions', 'gaps', 'conflicts']) {
    for (const item of (capsule && capsule[block]) || []) {
      items.push({ block, text: String(item.text || item.what || ''), anchor: item.anchor || null });
    }
  }
  for (const item of (capsule && capsule.testsAndFiles) || []) {
    items.push({ block: 'testsAndFiles', text: String(item.path || ''), path: String(item.path || ''), anchor: null });
  }
  return items;
}

function itemMatchesEntry(item, entry) {
  const needle = String(entry || '').trim().toLowerCase();
  if (!needle) return false;
  if (item.text.toLowerCase().indexOf(needle) !== -1) return true;
  if (item.anchor && item.anchor.file && item.anchor.file.toLowerCase() === needle) return true;
  if (item.path && item.path.toLowerCase() === needle) return true;
  return false;
}

/**
 * 导入后只读比较：哪些来源被用、哪些没用、缺了什么、改了哪些文件、测试证据是什么级别。
 *
 * @param {object} outcome task-outcome/v1（假设已通过校验；未校验则此处再校验一次）
 * @param {object} context { capsule, projectRoot? }
 */
function analyzeOutcome(outcome, context = {}) {
  const errors = validateOutcome(outcome);
  if (errors.length > 0) throw outcomeError(errors[0].code, errors[0].message, { errors });
  const capsule = context.capsule;
  if (!capsule || capsule.schema !== 'context-capsule/v1') {
    throw outcomeError('CAPSULE_REQUIRED', 'a context-capsule/v1 is required to analyze an outcome');
  }

  const items = capsuleTexts(capsule);
  const usedSources = stringList(outcome.usedSources);
  const matchedUsed = [];
  const unmatchedUsed = [];
  for (const entry of usedSources) {
    const hits = items.filter((item) => itemMatchesEntry(item, entry));
    if (hits.length > 0) matchedUsed.push(entry); else unmatchedUsed.push(entry);
  }
  const usedItemKeys = new Set();
  for (const item of items) {
    if (usedSources.some((entry) => itemMatchesEntry(item, entry))) usedItemKeys.add(item.block + '\u0000' + item.text);
  }
  const unusedSources = items
    .filter((item) => !usedItemKeys.has(item.block + '\u0000' + item.text))
    .map((item) => ({ block: item.block, text: item.text.slice(0, 160) }));

  const changedFiles = stringList(outcome.changedFiles);
  const predictedPaths = new Set(((capsule && capsule.testsAndFiles) || []).map((item) => String(item.path || '')));
  const changedSet = new Set(changedFiles);
  const fileDelta = {
    changed: changedFiles,
    inCapsule: changedFiles.filter((file) => predictedPaths.has(file)),
    notInCapsule: changedFiles.filter((file) => !predictedPaths.has(file)),
    predictedNotChanged: Array.from(predictedPaths).filter((file) => !changedSet.has(file)).sort(compareStrings),
  };

  const tests = (outcome.tests || []).map((test) => {
    const entry = {
      id: test.id,
      sourceKind: test.sourceKind,
      reportedExit: test.reportedExit === undefined ? null : test.reportedExit,
      evidence: test.evidence || null,
    };
    if (test.sourceKind === 'user-report') {
      entry.treatedAs = 'report-only';
      entry.note = '用户报告保留为报告，不冒充工具实测';
      entry.independentEvidence = false;
    } else if (test.sourceKind === 'ci-artifact') {
      entry.treatedAs = 'external-artifact';
      entry.note = '外部 CI 产物：可附文件哈希，但不等于 ContextPocket 亲自观察';
      entry.independentEvidence = true;
    } else {
      entry.treatedAs = 'tool-observed';
      entry.note = 'ContextPocket 显式批准下观察到的结果';
      entry.independentEvidence = true;
    }
    if (entry.evidence && context.projectRoot) {
      try {
        const fs = require('fs');
        const path = require('path');
        const target = path.resolve(context.projectRoot, entry.evidence);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) {
          entry.evidenceSha256 = 'sha256:' + sha256(fs.readFileSync(target));
        } else {
          entry.evidenceFound = false;
        }
      } catch (e) {
        entry.evidenceFound = false;
      }
    }
    return entry;
  });

  return {
    schema: FEEDBACK_SCHEMA,
    capsuleId: outcome.capsuleId,
    snapshotId: outcome.snapshotId,
    task: outcome.task,
    userConfirmed: outcome.userConfirmed === true,
    usedSources: { declared: usedSources, matched: matchedUsed, unmatched: unmatchedUsed },
    unusedSources,
    unusedIsNotUseless: true,
    missingEvidence: stringList(outcome.missingEvidence),
    corrections: stringList(outcome.corrections),
    fileDelta,
    tests,
    // 关系支持 / 否定需要显式声明；未声明时为空，不猜
    relationsSupported: stringList(outcome.relationsSupported),
    relationsDenied: stringList(outcome.relationsDenied),
    staleSources: stringList(outcome.staleSources),
  };
}

// ============================================================
// maintenance-proposal/v1
// ============================================================

/**
 * @param {object} outcome
 * @param {object} feedback analyzeOutcome 的结果
 * @param {object} options { snapshotId, graphRoot?, sources? }
 */
function generateProposal(outcome, feedback, options = {}) {
  const actions = [];
  const seen = new Set();
  const push = (action, target, reason, sources) => {
    const key = action + '\u0000' + String(target);
    if (seen.has(key)) return;
    seen.add(key);
    actions.push({
      id: 'a' + (actions.length + 1),
      action,
      target: String(target),
      reason,
      sources: (sources || []).map(String),
    });
  };

  for (const missing of feedback.missingEvidence || []) {
    push('keep-open', missing, 'missing evidence reported during the task; keep the question open', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const correction of feedback.corrections || []) {
    push('distill', correction, 'explicit correction is a new knowledge candidate; distill requires approval', ['task-outcome:' + outcome.capsuleId]);
    push('supersede', correction, 'user explicitly corrected this during the task; supersede requires explicit approval', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const relation of feedback.relationsSupported || []) {
    push('add-relation', relation, 'real task supported this relation; suggest recording it explicitly', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const relation of feedback.relationsDenied || []) {
    push('mark-conflict', relation, 'real task contradicted this relation; record the conflict for review', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const source of feedback.staleSources || []) {
    push('mark-stale', source, 'explicit stale report from the task outcome; requires approval', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const file of (feedback.fileDelta && feedback.fileDelta.notInCapsule) || []) {
    push('add-relation', file, 'file was changed by the task but was not covered by the capsule', ['task-outcome:' + outcome.capsuleId]);
  }
  for (const test of feedback.tests || []) {
    if (test.reportedExit !== null && test.reportedExit !== 0) {
      push('mark-conflict', test.id, 'reported non-zero exit (' + test.reportedExit + ', ' + test.sourceKind + ')', ['task-outcome:' + outcome.capsuleId]);
    }
  }
  if ((feedback.unusedSources || []).length >= 3) {
    push('adjust-capsule-policy', 'capsule-policy', 'several capsule items were reported unused; review supply policy (never auto-tune weights)', ['task-outcome:' + outcome.capsuleId]);
  }
  if (actions.length === 0) {
    push('keep-open', feedback.task || outcome.task, 'no actionable signal in this outcome; keep open', ['task-outcome:' + outcome.capsuleId]);
  }

  const body = {
    schema: PROPOSAL_SCHEMA,
    baseSnapshotId: options.snapshotId || outcome.snapshotId,
    capsuleId: outcome.capsuleId,
    task: outcome.task,
    affectedFiles: ((feedback.fileDelta && feedback.fileDelta.changed) || []).slice().sort(compareStrings),
    sources: (options.sources || []).slice().sort(compareStrings),
    actions,
  };
  const id = 'mp:' + sha256(JSON.stringify(body)).slice(0, 16);
  return Object.assign({ id, approvalId: 'approval:' + id }, body);
}

function validateProposal(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'proposal must be an object'); return errors; }
  if (doc.schema !== PROPOSAL_SCHEMA) add('SCHEMA', 'schema must be ' + PROPOSAL_SCHEMA);
  for (const field of ['id', 'approvalId', 'baseSnapshotId', 'capsuleId', 'task']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  if (!Array.isArray(doc.affectedFiles)) add('AFFECTED_FILES', 'affectedFiles must be an array');
  if (!Array.isArray(doc.sources)) add('SOURCES', 'sources must be an array');
  if (!Array.isArray(doc.actions) || doc.actions.length === 0) { add('ACTIONS', 'actions must be a non-empty array'); return errors; }
  for (const action of doc.actions) {
    if (!action || PROPOSAL_ACTIONS.indexOf(action.action) === -1) {
      add('ACTION', 'unknown maintenance action: ' + (action && action.action));
    }
    if (!action || typeof action.target !== 'string' || !action.target) add('TARGET', 'every action needs a target');
    if (!action || typeof action.reason !== 'string' || !action.reason) add('REASON', 'every action needs a reason');
  }
  return errors;
}

// ============================================================
// 提案 → ChangeSet（审批写回）
// ============================================================

/** 在 knowledge.md 文本里定位某个 K 笔记块（heading .. 块尾）。 */
function knowledgeBlocks(text) {
  const lines = String(text).split('\n');
  const blocks = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const match = /^##\s+(K-?\d+)\b/i.exec(lines[i]);
    if (match) {
      if (current) current.end = i - 1;
      current = { id: match[1].toUpperCase().replace(/^K-?/, 'K'), rawId: match[1], start: i, end: lines.length - 1 };
      blocks.push(current);
    } else if (/^##\s+/.test(lines[i]) && current) {
      current.end = i - 1;
      current = null;
    }
  }
  return { lines, blocks };
}

function knowledgeEvidenceRef(noteId) {
  const digits = String(noteId).toUpperCase().replace(/^K-?/, '');
  return 'knowledge.md#K' + Number(digits);
}

function buildMetaEdit(text, noteId, fieldLabel, newValue) {
  const parsed = knowledgeBlocks(text);
  const block = parsed.blocks.find((item) => item.id === String(noteId).toUpperCase().replace(/^K-?/, 'K'));
  if (!block) return { ok: false, code: 'NOTE_NOT_FOUND', message: 'knowledge note ' + noteId + ' not found in knowledge.md' };
  const fieldRe = new RegExp('^-\\s*' + fieldLabel + '\\s*:', 'i');
  let fieldIndex = -1;
  for (let i = block.start; i <= block.end; i++) {
    if (fieldRe.test(parsed.lines[i])) { fieldIndex = i; break; }
  }
  if (fieldIndex === -1) return { ok: false, code: 'FIELD_NOT_FOUND', message: 'note ' + noteId + ' has no ' + fieldLabel + ' line' };
  const beforeLines = parsed.lines.slice(block.start, fieldIndex + 1);
  const afterLines = beforeLines.slice();
  afterLines[afterLines.length - 1] = parsed.lines[fieldIndex].replace(/:.*$/, ': ' + newValue);
  const before = beforeLines.join('\n');
  const after = afterLines.join('\n');
  if (before === after) return { ok: false, code: 'NO_CHANGE', message: 'note ' + noteId + ' already has ' + fieldLabel + '=' + newValue };
  const fileText = parsed.lines.join('\n');
  const occurrences = fileText.split(before).length - 1;
  if (occurrences !== 1) return { ok: false, code: 'AMBIGUOUS_EDIT', message: 'before text for ' + noteId + ' matched ' + occurrences + ' times' };
  return { ok: true, before, after };
}

const ACTION_FIELD_EDIT = {
  'mark-stale': { field: 'Status', value: 'stale' },
  supersede: { field: 'Status', value: 'superseded' },
  'mark-conflict': { field: 'Confidence', value: 'disputed' },
};

/**
 * 把提案里**有确定性文本编辑**的动作转成 ChangeSet（只做预览物，不写盘）。
 * 需要调用方随后走 `review --changeset <file> --apply --approve ...`。
 *
 * 基线快照不一致 → STALE_PROPOSAL。
 */
function proposalToChangeSet(pocketDir, proposal, options = {}) {
  const errors = validateProposal(proposal);
  if (errors.length > 0) throw outcomeError(errors[0].code, errors[0].message, { errors });
  const snapshotIdentity = require('./memory-snapshot').snapshotIdentity(pocketDir);
  const currentId = snapshotIdentity.snapshotId;
  if (proposal.baseSnapshotId !== currentId) {
    throw outcomeError('STALE_PROPOSAL', 'proposal baseline ' + proposal.baseSnapshotId + ' does not match current snapshot ' + currentId);
  }
  const fs = require('fs');
  const path = require('path');
  const changesMod = require('./memory-changeset');
  const knowledgePath = path.join(pocketDir, 'knowledge.md');
  const text = fs.existsSync(knowledgePath) ? fs.readFileSync(knowledgePath, 'utf8') : '';

  const changes = [];
  const applied = [];
  const skipped = [];
  for (const action of proposal.actions) {
    const edit = ACTION_FIELD_EDIT[action.action];
    if (!edit) {
      skipped.push({ id: action.id, action: action.action, reason: 'NO_DIRECT_EDIT' });
      continue;
    }
    const noteId = action.target;
    const result = buildMetaEdit(text, noteId, edit.field, edit.value);
    if (!result.ok) {
      skipped.push({ id: action.id, action: action.action, reason: result.code, message: result.message });
      continue;
    }
    changes.push({
      id: 'change-' + action.id,
      file: 'knowledge.md',
      before: result.before,
      after: result.after,
      rationale: action.reason,
      evidence: [knowledgeEvidenceRef(noteId)],
    });
    applied.push({ id: action.id, action: action.action, target: noteId });
  }
  if (changes.length === 0) {
    return {
      ok: false,
      code: 'NO_APPLICABLE_ACTIONS',
      message: 'no proposal action maps to a deterministic ChangeSet edit',
      changeSet: null,
      applied,
      skipped,
    };
  }
  const changeSet = changesMod.prepareChangeSet(pocketDir, changes, {
    id: 'cs-' + String(proposal.id || '').replace(/^mp:/, ''),
  });
  return { ok: true, changeSet, applied, skipped };
}

module.exports = {
  OUTCOME_SCHEMA,
  FEEDBACK_SCHEMA,
  PROPOSAL_SCHEMA,
  SOURCE_KINDS,
  PROPOSAL_ACTIONS,
  OUTCOME_FIELDS,
  validateOutcome,
  analyzeOutcome,
  generateProposal,
  validateProposal,
  proposalToChangeSet,
};