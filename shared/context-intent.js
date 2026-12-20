'use strict';

/**
 * ContextPocket 4.0 M1 — 意图规范化（P1 lower 的输入部分）。
 * 纯函数：同任务文本/意图参数 → 同 intentDigest / taskId / queryDigest。
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');

const TASK_KINDS = ['fix', 'implement', 'research', 'review', 'test', 'docs', 'other'];
const ROLES = ['researcher', 'implementer', 'reviewer', 'tester', 'planner'];

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function normalizeText(text) {
  return String(text === undefined || text === null ? '' : text).normalize('NFC').replace(/\r\n?/g, '\n').trim();
}

function inferTaskKind(task) {
  const text = String(task || '').toLowerCase();
  if (/fix|bug|修复|错误|崩溃/.test(text)) return 'fix';
  if (/review|审查|评审/.test(text)) return 'review';
  if (/test|测试/.test(text)) return 'test';
  if (/doc|文档|readme/.test(text)) return 'docs';
  if (/research|调研|调查/.test(text)) return 'research';
  if (/implement|实现|新增|开发|add/.test(text)) return 'implement';
  return 'other';
}

function buildIntent(task, options = {}) {
  const goal = normalizeText(task);
  if (!goal) {
    const error = new Error('EMPTY_TASK: task is required');
    error.code = 'EMPTY_TASK';
    throw error;
  }
  const input = options.intent || {};
  const taskKind = TASK_KINDS.indexOf(input.taskKind) !== -1 ? input.taskKind : inferTaskKind(goal);
  const role = ROLES.indexOf(input.role) !== -1 ? input.role : undefined;
  const body = { taskKind, goal };
  if (role) body.role = role;
  const intentDigest = sha256(canonicalJson(body));
  return {
    intent: Object.assign({ intentDigest }, body),
    intentDigest,
    taskId: 'task_' + sha256(goal).slice(7, 19),
    queryDigest: sha256(goal),
  };
}

module.exports = {
  TASK_KINDS,
  ROLES,
  normalizeText,
  inferTaskKind,
  buildIntent,
};
