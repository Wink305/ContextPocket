'use strict';

/**
 * ContextPocket — 3.9 M3 · Distill Candidate（`distill-candidate/v1`）
 *
 * 实现 `docs/contracts/distill-candidate.v1.md` 与 `docs/PLAN-3.9.md` §6：
 * 从事件与证据产生**有来源的沉淀候选**。它不是事实来源，也不是知识层：
 *
 *   - 候选默认只读；未批准不落盘；
 *   - 知识层（knowledge.md）不存在时只返回候选，绝不自动创建；
 *   - 批准复用 memory-changeset 的 ID 选择、源哈希检查与哈希链审计；
 *   - 无合法来源的候选只能建议 draft（ACTIVE_WITHOUT_SOURCE）；
 *   - 文本相似只能提示可能重复，不单独触发 active 晋升；
 *   - 不删除原始日志，不把候选内容反写成「曾发生过的原话」。
 *
 * 确定性触发信号（M3）：
 *   1. 同一决策 / 坑点文本在 ≥2 个独立事件里重复确认；
 *   2. ADR 的 Supersedes 谱系（旧 ADR 仍存在时）；
 *   3. ADR 与它被决定的那一轮 T-block 形成完整来源链。
 *
 * 边界：零运行时依赖；只读（ChangeSet 由调用方显式 apply）；不反向 require `lib/`。
 */

const fs = require('fs');
const path = require('path');

const { createSnapshot, sha256 } = require('./memory-snapshot');
const { parseLogAll, parseDecisions } = require('./parser');
const { extractFilesFromBlock } = require('./files');
const { createAnchorFactory, validateAnchor } = require('./context-capsule');
const {
  parseKnowledgeText,
  createKnowledgeNote,
  renderKnowledgeBlock,
  nextKnowledgeNumber,
  normalizeTopic,
} = require('./knowledge-core');
const { prepareChangeSet, previewChangeSet } = require('./memory-changeset');
const { normalizeText } = require('./io');
const { getProjectRoot } = require('./core');

const CANDIDATE_SCHEMA = 'distill-candidate/v1';
const CANDIDATE_KINDS = ['decision', 'how-to', 'pitfall', 'reference', 'concept'];
const CANDIDATE_STATUSES = ['draft', 'active'];
const CANDIDATE_FIELDS = [
  'schema', 'kind', 'title', 'summary', 'sources', 'supports', 'refutes',
  'files', 'validity', 'supersedes', 'conflicts', 'proposedStatus', 'baseMemoryDigest',
];
const KNOWLEDGE_FILE = 'knowledge.md';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const DEFAULT_LIMIT = 20;

function candidateError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

// ============================================================
// 校验（与 docs/contracts/distill-candidate.v1.md 对齐）
// ============================================================

function validateCandidate(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'candidate must be an object');
    return errors;
  }
  for (const key of Object.keys(doc)) {
    if (CANDIDATE_FIELDS.indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown candidate field: ' + key);
  }
  if (doc.schema !== CANDIDATE_SCHEMA) add('SCHEMA_MISMATCH', 'schema must be ' + CANDIDATE_SCHEMA);
  if (CANDIDATE_KINDS.indexOf(doc.kind) === -1) add('UNKNOWN_KIND', 'unknown candidate kind: ' + doc.kind);
  if (CANDIDATE_STATUSES.indexOf(doc.proposedStatus) === -1) {
    add('UNKNOWN_STATUS', 'proposedStatus must be draft or active, got ' + doc.proposedStatus);
  }
  for (const field of ['title', 'summary']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  if (typeof doc.baseMemoryDigest !== 'string') add('MISSING_FIELD', 'baseMemoryDigest is required');
  else if (!HASH_RE.test(doc.baseMemoryDigest)) add('INVALID_DIGEST', 'baseMemoryDigest must be sha256:<64 hex>');

  if (!Array.isArray(doc.sources)) {
    add('FIELD_TYPE', 'sources must be an array');
  } else {
    doc.sources.forEach((anchor, index) => {
      const anchorErrors = validateAnchor(anchor);
      if (anchorErrors.length > 0) {
        add('INVALID_SOURCE', 'sources[' + index + '] is not a valid source-anchor/v1: '
          + anchorErrors.map((e) => e.code).join(', '));
      }
    });
    if (doc.sources.length === 0 && doc.proposedStatus === 'active') {
      add('ACTIVE_WITHOUT_SOURCE', 'a candidate without valid sources can only be draft');
    }
  }

  for (const field of ['supports', 'refutes', 'files', 'supersedes', 'conflicts']) {
    if (doc[field] === undefined) continue;
    if (!Array.isArray(doc[field]) || doc[field].some((item) => typeof item !== 'string')) {
      add('FIELD_TYPE', field + ' must be an array of strings');
    }
  }
  if (Array.isArray(doc.files)) {
    for (const file of doc.files) {
      if (typeof file !== 'string' || !file || file.indexOf('\\') !== -1 || file.startsWith('/') ||
          file.split('/').indexOf('..') !== -1) {
        add('INVALID_FILE_PATH', 'files must be repo-relative posix paths without "..": ' + file);
      }
    }
  }
  if (doc.validity !== undefined) {
    if (!isPlainObject(doc.validity)) {
      add('INVALID_VALIDITY', 'validity must be an object');
    } else {
      const { from, to } = doc.validity;
      const okDate = (value) => value === null || value === undefined || DATE_RE.test(String(value));
      if (!okDate(from) || !okDate(to)) add('INVALID_VALIDITY', 'validity dates must be YYYY-MM-DD or null');
      else if (typeof from === 'string' && typeof to === 'string' && from > to) {
        add('INVALID_VALIDITY', 'validity.from must not be later than validity.to');
      }
    }
  }
  return errors;
}

// ============================================================
// 候选生成（确定性）
// ============================================================

function cleanText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/^[-*]\s*/, '')
    .replace(/^❓\s*/, '')
    .trim();
}

function normalizeStatement(text) {
  return cleanText(text).toLowerCase().replace(/\s+/g, ' ').replace(/[。.;；,，]+$/g, '');
}

function truncateTitle(text, fallback) {
  const value = cleanText(text) || cleanText(fallback) || '';
  return value.length > 60 ? value.slice(0, 57).trim() + '...' : value;
}

function truncateSummary(text, max) {
  const value = cleanText(text);
  const limit = max || 240;
  return value.length > limit ? value.slice(0, limit - 3).trim() + '...' : value;
}

function blockDateOf(block) {
  if (!block || !block.when) return null;
  const date = block.when.date || block.when.from || null;
  return typeof date === 'string' && DATE_RE.test(date) ? date : null;
}

function earliestDate(dates) {
  const valid = dates.filter((date) => typeof date === 'string' && DATE_RE.test(date)).sort(compareStrings);
  return valid.length > 0 ? valid[0] : null;
}

function dedupeAnchors(anchors) {
  const seen = new Set();
  const out = [];
  for (const anchor of anchors) {
    if (!anchor) continue;
    const key = [anchor.file, anchor.block || '', anchor.eventId || '', anchor.sourceHash].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(anchor);
  }
  return out;
}

function sortedUnique(list) {
  return [...new Set(list.filter(Boolean))].sort(compareStrings);
}

function turnSortKey(ref) {
  const match = /^T(\d+)$/.exec(ref);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function makeCandidate(fields) {
  return {
    schema: CANDIDATE_SCHEMA,
    kind: fields.kind,
    title: fields.title,
    summary: fields.summary,
    sources: fields.sources || [],
    supports: fields.supports || [],
    refutes: fields.refutes || [],
    files: fields.files || [],
    validity: fields.validity || { from: null, to: null },
    supersedes: fields.supersedes || [],
    conflicts: fields.conflicts || [],
    proposedStatus: fields.proposedStatus || 'draft',
    baseMemoryDigest: fields.baseMemoryDigest,
  };
}

function proposedStatusFor(sources, date) {
  return sources.length > 0 && typeof date === 'string' && DATE_RE.test(date) ? 'active' : 'draft';
}

/**
 * 生成沉淀候选（只读，不写任何文件）。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用快照
 * @param {string} [options.projectDir] 项目根
 * @param {string[]} [options.kinds] 只保留这些 kind
 * @param {number} [options.limit] 最多返回多少条（默认 20）
 * @returns {{baseMemoryDigest:string, knowledgeLayerPresent:boolean, candidates:Array}}
 */
function buildDistillCandidates(pocketDir, options = {}) {
  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const anchorFor = createAnchorFactory(pocketDir, snapshot);
  const parsed = parseLogAll(pocketDir);
  const baseMemoryDigest = snapshot.memoryDigest;
  const candidates = [];

  const blocks = (parsed.blocks || []).filter((block) => !block.implausibleId && Number.isInteger(block.id));
  const blockById = new Map(blocks.map((block) => [block.id, block]));

  // ---- 信号 1：同一决策 / 坑点在 ≥2 个独立事件里重复确认 ----
  const groups = new Map();
  for (const block of blocks) {
    const sections = block.sections || {};
    const sourcesOfKind = [
      ['decision', sections['Decisions & Constraints']],
      ['pitfall', sections.Pitfalls],
    ];
    for (const [kind, items] of sourcesOfKind) {
      for (const raw of items || []) {
        const text = cleanText(raw);
        if (text.length < 4) continue;
        if (text.startsWith('<') && text.endsWith('>')) continue;
        const key = kind + '\u0000' + normalizeStatement(text);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({
          kind,
          text,
          block,
          anchor: anchorFor((block.source || 'log.md') + '#T' + block.id),
        });
      }
    }
  }
  for (const occurrences of groups.values()) {
    const distinct = new Set(occurrences.map((item) => (item.block.source || 'log.md') + '#' + item.block.id));
    if (distinct.size < 2) continue;
    const ordered = occurrences.slice().sort((a, b) => a.block.id - b.block.id);
    const first = ordered[0];
    const sources = dedupeAnchors(ordered.map((item) => item.anchor));
    const supports = [...new Set(ordered.map((item) => 'T' + item.block.id))]
      .sort((a, b) => turnSortKey(a) - turnSortKey(b) || compareStrings(a, b));
    const files = sortedUnique(ordered.flatMap((item) => extractFilesFromBlock(item.block) || [])
      .map((file) => String(file).replace(/\\/g, '/')));
    const date = earliestDate(ordered.map((item) => blockDateOf(item.block)));
    candidates.push(makeCandidate({
      kind: first.kind,
      title: truncateTitle(first.text, first.kind),
      summary: first.text,
      sources,
      supports,
      files,
      validity: { from: date, to: null },
      proposedStatus: proposedStatusFor(sources, date),
      baseMemoryDigest,
    }));
  }

  // ---- 信号 2 / 3：ADR 取代谱系 + ADR 与来源 T 的完整来源链 ----
  const adrs = parseDecisions(pocketDir).adrs.filter((adr) => !adr.implausibleId);
  const adrById = new Map(adrs.map((adr) => ['ADR-' + adr.id, adr]));
  const decisionsAnchor = anchorFor('decisions.md');
  for (const adr of adrs) {
    const id = 'ADR-' + adr.id;
    const createdBlock = blockById.get(adr.createdAt) || null;
    const createdAnchor = createdBlock
      ? anchorFor((createdBlock.source || 'log.md') + '#T' + createdBlock.id)
      : null;
    const sources = dedupeAnchors([decisionsAnchor, createdAnchor]);
    const date = createdBlock ? blockDateOf(createdBlock) : null;
    const files = createdBlock
      ? sortedUnique((extractFilesFromBlock(createdBlock) || []).map((file) => String(file).replace(/\\/g, '/')))
      : [];
    const supersedesMatch = /ADR-(\d+)/i.exec(String(adr.supersedes || ''));
    const oldId = supersedesMatch ? 'ADR-' + supersedesMatch[1] : null;

    if (oldId && oldId !== id && adrById.has(oldId)) {
      candidates.push(makeCandidate({
        kind: 'decision',
        title: truncateTitle(adr.title, id),
        summary: truncateSummary(id + ' supersedes ' + oldId +
          (adr.decision ? ': ' + cleanText(adr.decision) : '')),
        sources,
        supports: [id, oldId],
        files,
        validity: { from: date, to: null },
        supersedes: [oldId],
        proposedStatus: proposedStatusFor(sources, date),
        baseMemoryDigest,
      }));
    } else if (createdBlock) {
      candidates.push(makeCandidate({
        kind: 'decision',
        title: truncateTitle(adr.title, id),
        summary: truncateSummary(adr.decision || adr.context || adr.title),
        sources,
        supports: [id, 'T' + createdBlock.id],
        files,
        validity: { from: date, to: null },
        proposedStatus: proposedStatusFor(sources, date),
        baseMemoryDigest,
      }));
    }
  }

  // ---- 过滤 / 排序 / 截断 ----
  const kindFilter = Array.isArray(options.kinds) && options.kinds.length > 0
    ? new Set(options.kinds.map((kind) => String(kind).trim()).filter(Boolean))
    : null;
  let list = kindFilter ? candidates.filter((candidate) => kindFilter.has(candidate.kind)) : candidates;
  list = list.slice().sort((a, b) =>
    (CANDIDATE_KINDS.indexOf(a.kind) - CANDIDATE_KINDS.indexOf(b.kind))
    || compareStrings(a.title, b.title)
    || compareStrings(a.supports.join(','), b.supports.join(',')));
  const rawLimit = options.limit === undefined || options.limit === null || options.limit === ''
    ? DEFAULT_LIMIT : Number(options.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : DEFAULT_LIMIT;
  list = list.slice(0, limit);

  for (const candidate of list) {
    const errors = validateCandidate(candidate);
    if (errors.length > 0) {
      throw candidateError('INVALID_CANDIDATE', 'generated candidate failed validation: '
        + errors.map((e) => e.code + ' (' + e.message + ')').join('; '));
    }
  }

  return {
    baseMemoryDigest,
    knowledgeLayerPresent: fs.existsSync(path.join(pocketDir, KNOWLEDGE_FILE)),
    candidates: list,
  };
}

// ============================================================
// 审批：候选 → ChangeSet（只写 knowledge.md，不自动创建知识层）
// ============================================================

function sourceRefsOf(candidate) {
  const refs = [];
  for (const support of candidate.supports || []) {
    const value = String(support).trim();
    if (/^T\d+$/.test(value) || /^ADR-\d+$/i.test(value) || /^R\d+$/i.test(value) ||
        /^(file|tag):.+/i.test(value)) {
      refs.push(value.replace(/^adr:/i, 'ADR-').replace(/^req:/i, 'R'));
    }
  }
  if (refs.length === 0) {
    for (const anchor of candidate.sources || []) {
      if (!anchor || !anchor.block) continue;
      const match = /^T(\d+)$/.exec(String(anchor.block));
      if (match) refs.push('T' + match[1]);
    }
  }
  return sortedUnique(refs);
}

function evidenceRefsOf(candidate) {
  const refs = [];
  for (const support of candidate.supports || []) {
    const value = String(support).trim();
    if (/^T\d+$/.test(value)) refs.push('log.md#' + value);
    else if (/^ADR-\d+$/i.test(value)) refs.push('decisions.md#' + value.replace(/^ADR-/i, 'ADR-'));
    else if (/^R\d+$/i.test(value)) refs.push('requirements.md#' + value);
  }
  for (const anchor of candidate.sources || []) {
    if (!anchor || !anchor.block) continue;
    if ((anchor.file === 'log.md' || anchor.file === 'log-archive.md') && /^T\d+$/.test(String(anchor.block))) {
      refs.push(anchor.file + '#' + anchor.block);
    }
  }
  return sortedUnique(refs);
}

function applyHeaderMax(text, nextNumber) {
  const headerRe = /^(\s*#\s+Knowledge(?:\s+Index)?\s*·\s*)(K-?\d+)(\s*)$/mi;
  if (headerRe.test(text)) return text.replace(headerRe, '$1K' + nextNumber + '$3');
  return '# Knowledge · K' + nextNumber + '\n\n' + text.replace(/^\s+/, '');
}

/**
 * 把一个候选转成单条 ChangeSet（只针对 `knowledge.md`）。
 *
 * @param {string} pocketDir
 * @param {object} candidate
 * @param {object} [options]
 * @param {string} [options.changeId]
 * @param {string} [options.changeSetId]
 * @returns {{ok:boolean, code?:string, message?:string, changeSet?:object, preview?:object}}
 */
function prepareCandidateChangeSet(pocketDir, candidate, options = {}) {
  const errors = validateCandidate(candidate);
  if (errors.length > 0) {
    throw candidateError('INVALID_CANDIDATE', 'candidate failed validation: '
      + errors.map((e) => e.code + ' (' + e.message + ')').join('; '));
  }
  const knowledgePath = path.join(pocketDir, KNOWLEDGE_FILE);
  if (!fs.existsSync(knowledgePath)) {
    return {
      ok: false,
      code: 'KNOWLEDGE_LAYER_MISSING',
      message: 'knowledge.md does not exist; the knowledge layer is not enabled and is never created automatically.',
      changeSet: null,
      preview: null,
    };
  }
  const current = normalizeText(fs.readFileSync(knowledgePath, 'utf-8'));
  if (!current) {
    return {
      ok: false,
      code: 'KNOWLEDGE_LAYER_EMPTY',
      message: 'knowledge.md is empty; initialize it before approving candidates.',
      changeSet: null,
      preview: null,
    };
  }

  const evidence = evidenceRefsOf(candidate);
  if (evidence.length === 0) {
    return {
      ok: false,
      code: 'CANDIDATE_NO_EVIDENCE',
      message: 'candidate has no citable evidence reference; it can only remain a draft outside knowledge.md.',
      changeSet: null,
      preview: null,
    };
  }

  const refs = sourceRefsOf(candidate);
  const date = candidate.validity && candidate.validity.from ? candidate.validity.from : null;
  const status = candidate.proposedStatus === 'active' && refs.length > 0 && date ? 'active' : 'draft';
  const confidence = status === 'active' ? (refs.length >= 2 ? 'confirmed' : 'inferred') : 'inferred';
  const topic = normalizeTopic(candidate.title) || normalizeTopic((candidate.files || [])[0] || '') || 'candidate';

  const parsed = parseKnowledgeText(current);
  const next = nextKnowledgeNumber(parsed.notes || []);
  const note = createKnowledgeNote('K' + next, candidate.title, {
    topic,
    kind: candidate.kind,
    status,
    confidence,
    sources: refs.join(', '),
    tags: '',
    updated: date || '',
    supersedes: (candidate.supersedes || []).join(', '),
    conflicts: (candidate.conflicts || []).join(', '),
  }, {
    Summary: ['- ' + candidate.summary],
  });

  const withHeader = applyHeaderMax(current, next);
  const separator = withHeader.endsWith('\n\n') ? '' : (withHeader.endsWith('\n') ? '\n' : '\n\n');
  const after = withHeader + separator + renderKnowledgeBlock(note) + '\n';

  const changeId = options.changeId || 'candidate-1';
  const changeSetId = options.changeSetId || ('cs-distill-' + sha256(candidate.title + '\u0000' + current).slice(7, 19));
  const changeSet = prepareChangeSet(pocketDir, [{
    id: changeId,
    file: KNOWLEDGE_FILE,
    before: current,
    after,
    rationale: 'Distill candidate: ' + candidate.title,
    evidence,
  }], { id: changeSetId });
  const preview = previewChangeSet(pocketDir, changeSet);
  return { ok: true, changeSet, preview };
}

/**
 * 为全部候选分别准备独立 ChangeSet（每个候选一个，便于按 ID 选择审批）。
 */
function prepareCandidateChangeSets(pocketDir, candidates, options = {}) {
  const list = Array.isArray(candidates) ? candidates : (candidates && candidates.candidates) || [];
  if (!fs.existsSync(path.join(pocketDir, KNOWLEDGE_FILE))) {
    return {
      ok: false,
      code: 'KNOWLEDGE_LAYER_MISSING',
      message: 'knowledge.md does not exist; the knowledge layer is not enabled and is never created automatically.',
      proposals: [],
    };
  }
  const proposals = list.map((candidate, index) => {
    const prepared = prepareCandidateChangeSet(pocketDir, candidate, Object.assign({}, options, {
      changeId: options.changeId ? options.changeId : 'candidate-' + (index + 1),
    }));
    return Object.assign({
      index: index + 1,
      title: candidate.title,
      kind: candidate.kind,
      proposedStatus: candidate.proposedStatus,
    }, prepared);
  });
  return { ok: proposals.every((proposal) => proposal.ok), proposals };
}

// ============================================================
// 回滚：把已批准的 ChangeSet 变成反向 ChangeSet（同样走 review 审批）
// ============================================================

/**
 * 生成反向 ChangeSet。只检查当前文件内容是否匹配「已应用」的 after 文本；
 * 不匹配就报 ROLLBACK_BLOCKED，不做任何猜测性恢复。
 *
 * @param {string} pocketDir
 * @param {object} changeSet 已应用的 ChangeSet JSON
 * @param {object} [options]
 * @returns {{ok:boolean, action:string, sourceChangeSetId:string|null, changeSet:object, preview:object}}
 */
function buildRollbackChangeSet(pocketDir, changeSet, options = {}) {
  if (!isPlainObject(changeSet) || !Array.isArray(changeSet.changes) || changeSet.changes.length === 0) {
    throw candidateError('INVALID_CHANGESET', 'rollback requires a ChangeSet JSON with a non-empty changes array');
  }
  const currentByFile = new Map();
  for (const change of changeSet.changes) {
    if (!change || typeof change.file !== 'string' || typeof change.before !== 'string' || typeof change.after !== 'string') {
      throw candidateError('INVALID_CHANGESET', 'every ChangeSet change needs file, before and after');
    }
    if (!currentByFile.has(change.file)) {
      const file = path.join(pocketDir, change.file);
      if (!fs.existsSync(file)) {
        throw candidateError('ROLLBACK_BLOCKED', 'cannot roll back: ' + change.file + ' does not exist');
      }
      currentByFile.set(change.file, normalizeText(fs.readFileSync(file, 'utf-8')));
    }
    const current = currentByFile.get(change.file);
    const occurrences = current.split(change.after).length - 1;
    if (occurrences !== 1) {
      throw candidateError('ROLLBACK_BLOCKED', change.id + ': after text occurs ' + occurrences
        + ' time(s) in ' + change.file + ' (expected 1); the file no longer matches the applied ChangeSet');
    }
    currentByFile.set(change.file, current.replace(change.after, change.before));
  }

  const reversed = changeSet.changes.slice().reverse().map((change) => ({
    id: 'rollback-' + change.id,
    file: change.file,
    before: change.after,
    after: change.before,
    rationale: 'Rollback ' + (changeSet.id || 'changeset') + ': ' + change.rationale,
    evidence: change.evidence,
  }));
  const rollbackId = options.id || ('cs-rollback-' + sha256(JSON.stringify(reversed)).slice(7, 19));
  const reverse = prepareChangeSet(pocketDir, reversed, { id: rollbackId });
  const preview = previewChangeSet(pocketDir, reverse);
  if (!preview.ready) {
    throw candidateError('ROLLBACK_BLOCKED', 'rollback preview is not ready: '
      + preview.problems.map((problem) => problem.message).join(' '));
  }
  return {
    ok: true,
    action: 'distill-rollback',
    sourceChangeSetId: changeSet.id || null,
    changeSet: reverse,
    preview,
  };
}

module.exports = {
  CANDIDATE_SCHEMA,
  CANDIDATE_KINDS,
  CANDIDATE_STATUSES,
  CANDIDATE_FIELDS,
  KNOWLEDGE_FILE,
  candidateError,
  validateCandidate,
  buildDistillCandidates,
  prepareCandidateChangeSet,
  prepareCandidateChangeSets,
  buildRollbackChangeSet,
};
