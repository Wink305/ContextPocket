'use strict';

/**
 * ContextPocket — 稳定事件身份（3.7）
 *
 * 3.6 之前，一条记忆的身份是它的 T 号。T 号是**显示序号**：归档会搬走它、
 * merge 会重排它、repair 会为了消除撞号改掉它。于是"这条引用指向哪条事实"
 * 在跨机器写回之后无法证明 —— 这正是 3.7 要修的第一件事。
 *
 * 现在每个 T-block / fix block 可以带一行独立的结构行：
 *
 *     --- CP-EVENT: evt_<32 hex> | parent: evt_<32 hex> | at: 2026-12-03T20:30:00+08:00 ---
 *
 * 设计取舍：
 * - **宽化而不是替换**：T 号照旧写、照旧读，行加在块头后面。旧版 reader 遇到
 *   认不出的 `--- XXX ---` 行会走它原有的"不在小节里就忽略"分支，所以新版写出的
 *   pocket 用旧版读只是看不到身份，不会读坏 —— 与 3.0 引入 WHEN 行同一策略。
 * - **没有就派生，不补写**：旧事件没有 CP-EVENT，用内容确定性派生一个
 *   `legacy-derived` 身份。工具绝不悄悄改写用户的既有 Markdown。
 * - **身份与内容分开**：eventId 由随机 128-bit 生成，内容相同的两次独立事件
 *   因此不会在合并时被误判成同一条；legacy 事件没有这个信息，只能按内容回退。
 *
 * Zero-dependency. Works in Node.js 14+.
 */

const crypto = require('crypto');

const EVENT_ID_PREFIX = 'evt_';
const EVENT_ID_RE = /^evt_[0-9a-f]{32}$/;
const TASK_ID_RE = /^task_[0-9a-f]{12}$/;
const TASK_KINDS = ['task-open', 'checkpoint', 'resume', 'block', 'gap-accept', 'abandon'];

/**
 * 结构行本体。
 * 字段用 ` | ` 分隔，键值用 `: `；未知字段忽略（前向兼容），顺序固定为
 * eventId → parent → at，写出时稳定。
 */
const CP_EVENT_RE = /^---\s*CP-EVENT:\s*(.+?)\s*---\s*$/;
const CP_TASK_RE = /^---\s*CP-TASK:\s*(.+?)\s*---\s*$/;

const IDENTITY_EXPLICIT = 'explicit';
const IDENTITY_LEGACY = 'legacy-derived';

/** 128-bit 随机身份。碰撞概率可忽略；不依赖时间或 T 号，重编号不影响它。 */
function generateEventId() {
  return EVENT_ID_PREFIX + crypto.randomBytes(16).toString('hex');
}

function isValidEventId(value) {
  return typeof value === 'string' && EVENT_ID_RE.test(value);
}

/** 确定性的派生身份：同样的输入永远得到同一个 ID（跨机器、跨次运行）。 */
function deriveEventId(parts) {
  const digest = crypto.createHash('sha256')
    .update((parts || []).map((part) => String(part === undefined || part === null ? '' : part)).join('\u0000'), 'utf8')
    .digest('hex');
  return EVENT_ID_PREFIX + digest.slice(0, 32);
}

/** 本地时区的 ISO 8601（带偏移），例如 2026-12-03T20:30:00+08:00 */
function isoLocal(date) {
  const d = date || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const offsetMinutes = -d.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * 解析 `--- CP-EVENT: … ---`。
 * 认不出就返回 null —— 宁可当"没有身份"，也不把半截字符串当 ID。
 *
 * @param {string} line
 * @returns {{eventId:string, parentEventId:string|null, at:string|null, raw:string}|null}
 */
function parseEventLine(line) {
  const match = CP_EVENT_RE.exec(String(line || ''));
  if (!match) return null;
  // 第一段就是 ID 本身（正则里的 `CP-EVENT:` 是字面前缀，不在捕获组里），
  // 其余段落是 key: value。
  const chunks = match[1].split('|');
  const eventId = chunks.shift().trim();
  if (!isValidEventId(eventId)) return null;
  const fields = {};
  for (const chunk of chunks) {
    const idx = chunk.indexOf(':');
    if (idx === -1) continue;
    const key = chunk.slice(0, idx).trim().toLowerCase();
    const value = chunk.slice(idx + 1).trim();
    if (key) fields[key] = value;
  }
  const parent = fields.parent || '';
  const at = fields.at || '';
  return {
    eventId,
    parentEventId: isValidEventId(parent) ? parent : null,
    // 时间只当字符串保留：解析成 Date 是 temporal 的事，这里不做推断。
    at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:[+-]\d{2}:\d{2}|Z)?$/.test(at) ? at : null,
    raw: match[1].trim(),
  };
}

/** 写出结构行；没有 eventId 时返回空串（调用方据此跳过）。 */
function eventLine(meta) {
  const data = meta || {};
  if (!isValidEventId(data.eventId)) return '';
  const parts = ['CP-EVENT: ' + data.eventId];
  if (isValidEventId(data.parentEventId)) parts.push('parent: ' + data.parentEventId);
  if (data.at) parts.push('at: ' + data.at);
  return '--- ' + parts.join(' | ') + ' ---';
}

/**
 * Encode task-event data in a forward-compatible structural line. Older parsers
 * ignore the line; newer readers treat it as metadata attached to its T-block.
 */
function taskEventLine(meta) {
  const data = meta || {};
  if (typeof data.taskId !== 'string' || !TASK_ID_RE.test(data.taskId)) {
    throw new TypeError('CP-TASK requires a task_<12hex> taskId');
  }
  if (TASK_KINDS.indexOf(data.kind) === -1) {
    throw new TypeError('CP-TASK kind is invalid');
  }
  const payload = data.data === undefined ? {} : data.data;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('CP-TASK data must be an object');
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return '--- CP-TASK: ' + data.taskId + ' | kind: ' + data.kind + ' | data: ' + encoded + ' ---';
}

/**
 * Parse a CP-TASK line. Malformed or unknown events are ignored, matching the
 * CP-EVENT forward-compatibility rule.
 */
function parseTaskEventLine(line) {
  const match = CP_TASK_RE.exec(String(line || ''));
  if (!match) return null;
  const chunks = match[1].split('|');
  const taskId = chunks.shift().trim();
  if (!TASK_ID_RE.test(taskId)) return null;
  const fields = {};
  for (const chunk of chunks) {
    const idx = chunk.indexOf(':');
    if (idx === -1) continue;
    const key = chunk.slice(0, idx).trim().toLowerCase();
    const value = chunk.slice(idx + 1).trim();
    if (key) fields[key] = value;
  }
  if (TASK_KINDS.indexOf(fields.kind) === -1 || typeof fields.data !== 'string') return null;
  try {
    const data = JSON.parse(Buffer.from(fields.data, 'base64url').toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return { taskId, kind: fields.kind, data };
  } catch (e) {
    return null;
  }
}

/**
 * 旧事件的确定性身份。
 *
 * 输入刻意包含"这一块写了什么"而不包含它在文件里的位置：归档前后、重排前后
 * 同一块必须得到同一个 legacy ID。代价是内容完全相同的两块会撞 ID —— 这是
 * legacy 的已知边界，merge 对 legacy 事件仍回退到内容键去重，不假装它能分辨。
 */
function legacyEventIdForBlock(block) {
  const b = block || {};
  const kind = b.kind || (b.fixId ? 'fix' : 'T');
  const normalizeLegacyRefs = (value) => String(value || '')
    .replace(/(?<![\w])T\d+(?=[-.]\w)/g, 'T#')
    .replace(/(?<![\w/.\\])T\d+(?![\w-])(?!\.\w{2,4}\b)/g, 'T#');
  const sections = Object.keys(b.sections || {}).sort()
    .map((name) => name + ':' + (b.sections[name] || []).map(normalizeLegacyRefs).join('\u0001'))
    .join('\u0002');
  return deriveEventId([
    'legacy',
    kind,
    normalizeLegacyRefs(b.gist || ''),
    b.when ? JSON.stringify(b.when) : '',
    b.session || '',
    sections,
  ]);
}

/**
 * 给解析出来的块补上身份字段。parser 在 finalize 时调用一次。
 *
 * 返回值不写文件、不改 Markdown —— 身份对旧事件是"算出来的视图"。
 *
 * @param {object} block
 * @param {object|null} explicit parseEventLine 的结果
 */
function applyIdentity(block, explicit) {
  if (explicit && explicit.eventId) {
    block.eventId = explicit.eventId;
    block.parentEventId = explicit.parentEventId;
    block.eventAt = explicit.at;
    block.identity = IDENTITY_EXPLICIT;
    return block;
  }
  block.eventId = legacyEventIdForBlock(block);
  block.parentEventId = null;
  block.eventAt = null;
  block.identity = IDENTITY_LEGACY;
  return block;
}

/** 同一个 eventId 出现两次就是身份冲突：报告，不自动裁决。 */
function findDuplicateEventIds(blocks) {
  const seen = new Map();
  const duplicates = [];
  for (const block of blocks || []) {
    if (!block || !block.eventId) continue;
    if (!seen.has(block.eventId)) {
      seen.set(block.eventId, block);
      continue;
    }
    duplicates.push({
      eventId: block.eventId,
      first: describeBlock(seen.get(block.eventId)),
      second: describeBlock(block),
    });
  }
  return duplicates;
}

function describeBlock(block) {
  return {
    kind: block.kind || (block.fixId ? 'fix' : 'T'),
    id: block.fixId || block.id,
    source: block.source || null,
    gist: block.gist || '',
  };
}

module.exports = {
  EVENT_ID_PREFIX,
  EVENT_ID_RE,
  CP_EVENT_RE,
  CP_TASK_RE,
  TASK_ID_RE,
  TASK_KINDS,
  IDENTITY_EXPLICIT,
  IDENTITY_LEGACY,
  generateEventId,
  isValidEventId,
  deriveEventId,
  isoLocal,
  parseEventLine,
  eventLine,
  taskEventLine,
  parseTaskEventLine,
  legacyEventIdForBlock,
  applyIdentity,
  findDuplicateEventIds,
};
