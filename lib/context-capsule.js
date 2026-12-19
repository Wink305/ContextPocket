'use strict';

/**
 * ContextPocket — 3.9 M2 · Context Capsule（`context-capsule/v1`）
 *
 * 实现 `docs/contracts/context-capsule.v1.md` 与 `docs/contracts/source-anchor.v1.md`：
 * 一次任务的有预算、可解释上下文。它不是新的事实来源 —— 删掉可以重建，
 * 重建结果由「同一快照 + 同一任务 + 同一预算」唯一确定。
 *
 * 与 `pack` / `contract` 的分界：
 *   - `pack` 默认行为一字不变；Capsule 只在显式 `--capsule` / `capsule:true` 时生成；
 *   - 没有硬约束就拒绝生成（`MISSING_HARD_CONSTRAINT`）—— 给一份"没有约束的上下文"
 *     比不给更危险；
 *   - 每条内容必须带 `source-anchor/v1` 锚点：没有来源的文本连被引用的资格都没有。
 *
 * 三条不变量（改这里之前先想清楚）：
 *   1. **硬约束永不裁剪**。预算再紧，`hardConstraints` 一条不少；放不下就在
 *      `omissions` 里如实记账，不静默丢。
 *   2. **快档/真值不换答案**。Capsule 只读真值图（`snapshot.nodeGraph`），
 *      不经 retrieval 快档；同一快照同一任务必须得到同一份 capsule。
 *   3. **失效只报错，不修补**。`expandCapsule` 发现快照/图根/源哈希漂移就抛
 *      `STALE_CAPSULE`，绝不把旧上下文拼进新答案。
 *
 * 边界：零运行时依赖（只用 Node 内置）；只读（唯一写入是显式 `options.out`）；
 * 不反向 require `lib/` —— 背景证据由调用方注入 `backgroundProvider`。
 */

const fs = require('fs');
const path = require('path');

const { collectFindings } = require('./context-contract');
const { createSnapshot, snapshotIdentity } = require('./memory-snapshot');
const { reviewMemory } = require('./memory-ir');
const { checkMemoryQuality } = require('./memory-quality');
const { runNamedQuery } = require('./graph-query');
const { parseLogAll } = require('./parser');
const { estimateTokens } = require('./budget');
const merkle = require('./merkle');
const { getProjectRoot } = require('./core');

const CAPSULE_SCHEMA = 'context-capsule/v1';
const ANCHOR_SCHEMA = 'source-anchor/v1';
/** 成本模型写死：CJK 按 1 token、其余 /4；bytes 走 UTF-8 实际字节。 */
const COST_MODEL = 'codepoint-v1';

const DEFAULT_MAX_BYTES = 65536;
const DEFAULT_MAX_TOKENS = 16000;
const DEFAULT_LIMIT = 12;

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const BLOCK_RE = /^T\d+(-fix)?$/;

const CAPSULE_BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps', 'omissions'];
const CAPSULE_FIELDS = ['schema', 'snapshot', 'query', 'budget', 'complete', 'planCounters'].concat(CAPSULE_BLOCKS);
/** 必须带 anchor 的区块。`testsAndFiles` 用 `{path, basis}`，刻意不在名单里。 */
const ANCHORED_BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'gaps', 'conflicts'];
const ANCHOR_FIELDS = ['pocket', 'file', 'block', 'eventId', 'span', 'sourceHash', 'excerptHash'];

/** 稳定的入选原因码。文案可改，机器契约不能含糊。 */
const REASON = {
  HARD_CONSTRAINT: 'hard-constraint',
  DIRECT_HIT: 'direct-hit',
  ADJACENT: 'adjacent-expansion',
  DECISION: 'active-decision',
  CONFLICT: 'unresolved-conflict',
  OPEN_QUESTION: 'open-question',
  BUDGET: 'budget',
  NO_ANCHOR: 'no-anchor',
  NO_PROVIDER: 'no-background-provider',
  NO_EVIDENCE: 'no-evidence-matched',
};

function capsuleError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareCodePoint(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function boundedInt(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw capsuleError('INVALID_OPTION', name + ' must be an integer from ' + min + ' to ' + max);
  }
  return parsed;
}

/** 双预算的成本口径：`codepoint-v1`（与 shared/budget.js 同一份估算）。 */
function costOf(text) {
  const value = String(text === undefined || text === null ? '' : text);
  return { bytes: Buffer.byteLength(value, 'utf8'), tokens: estimateTokens(value) };
}

// ============================================================
// 校验（镜像 tests/contracts.js 的判例，但不 require 测试文件）
// ============================================================

function unknownFields(doc, allowed) {
  return Object.keys(doc).filter((key) => allowed.indexOf(key) === -1);
}

/** `source-anchor/v1` 的显式白名单：多一个字段就是有人在自造定位方式。 */
function validateAnchor(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'anchor must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, ANCHOR_FIELDS)) add('UNKNOWN_FIELD', 'unknown anchor field: ' + key);

  if (typeof doc.pocket !== 'string' || !doc.pocket) add('MISSING_FIELD', 'pocket is required');
  if (typeof doc.file !== 'string' || !doc.file) {
    add('MISSING_FIELD', 'file is required');
  } else if (doc.file.indexOf('\\') !== -1 || doc.file.startsWith('/') || doc.file.split('/').indexOf('..') !== -1) {
    add('FILE_PATH', 'file must be a pocket-relative posix path without "..": ' + doc.file);
  }
  if (typeof doc.sourceHash !== 'string') add('MISSING_FIELD', 'sourceHash is required');
  else if (!HASH_RE.test(doc.sourceHash)) add('HASH_FORMAT', 'sourceHash must be sha256:<64 hex>');
  if (doc.excerptHash !== undefined && !HASH_RE.test(String(doc.excerptHash))) {
    add('HASH_FORMAT', 'excerptHash must be sha256:<64 hex>');
  }
  if (doc.block !== undefined && !BLOCK_RE.test(String(doc.block))) {
    add('BLOCK_FORMAT', 'block must look like T42 or T42-fix');
  }
  if (doc.eventId !== undefined && (typeof doc.eventId !== 'string' || !doc.eventId)) {
    add('EVENT_ID_FORMAT', 'eventId must be a non-empty string');
  }
  if (doc.span !== undefined) {
    if (!isPlainObject(doc.span)) {
      add('SPAN_TYPE', 'span must be an object');
    } else {
      const start = doc.span.utf8Start;
      const end = doc.span.utf8End;
      const isIndex = (v) => Number.isInteger(v) && v >= 0;
      if (!isIndex(start) || !isIndex(end)) add('SPAN_TYPE', 'span offsets must be non-negative integers');
      else if (start > end) add('SPAN_RANGE', 'span start must not exceed end');
    }
  }
  return errors;
}

/**
 * `context-capsule/v1` 的显式白名单。
 *
 * 与 `tests/contracts.js` 逐条对齐（那套校验器是判例）：顶层 13 字段、硬约束非空、
 * 五个区块逐条带 anchor、`complete` 与 `omissions` 互斥。这里**不**校验嵌套 anchor
 * 的字段形状 —— 那是 `validateAnchor` 的职责，混进来会让 `validateCapsule` 的
 * 错误码集合与判例分叉。
 */
function validateCapsule(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'capsule must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, CAPSULE_FIELDS)) add('UNKNOWN_BLOCK', 'unknown capsule block: ' + key);

  if (doc.schema !== CAPSULE_SCHEMA) {
    add('SCHEMA_MISMATCH', 'schema must be ' + CAPSULE_SCHEMA);
  }
  if (!Array.isArray(doc.hardConstraints) || doc.hardConstraints.length === 0) {
    add('MISSING_HARD_CONSTRAINT', 'a capsule without hard constraints is not a capsule');
  }
  for (const block of ANCHORED_BLOCKS) {
    const items = doc[block];
    if (items === undefined) continue;
    if (!Array.isArray(items)) {
      add('BLOCK_TYPE', block + ' must be an array');
      continue;
    }
    items.forEach((item, index) => {
      if (!isPlainObject(item) || !isPlainObject(item.anchor)) {
        add('MISSING_ANCHOR', block + '[' + index + '] has no anchor — unsourced text cannot be cited');
      }
    });
  }
  if (doc.complete === true && Array.isArray(doc.omissions) && doc.omissions.length > 0) {
    add('COMPLETE_WITH_OMISSIONS', 'complete=true cannot coexist with omissions');
  }
  return errors;
}

// ============================================================
// 锚点：从 source 字符串 + 快照哈希构造，绝不编造
// ============================================================

/**
 * 事件身份表：`<source>#T<n>` / `<source>#T<n>-fix` → `evt_<32hex>`。
 *
 * 键里带文件名是刻意的：`absolute.md#T3` 的 T 号指向"被冻结的那一轮"，
 * 它**不是** `log.md` 里 T3 那条记录的身份。用带文件名的键，就不会把
 * 一个文件的 block 身份贴到另一个文件的锚点上（source-anchor §2.1）。
 */
function eventIdentityOf(pocketDir) {
  const byKey = new Map();
  let parsed;
  try {
    parsed = parseLogAll(pocketDir);
  } catch (e) {
    return byKey;
  }
  for (const block of parsed.blocks || []) {
    if (!block || block.implausibleId) continue;
    if (!Number.isInteger(block.id) || !block.eventId) continue;
    byKey.set((block.source || 'log.md') + '#T' + block.id, block.eventId);
  }
  for (const fix of parsed.fixBlocks || []) {
    if (!fix || fix.implausibleId) continue;
    if (!Number.isInteger(fix.id) || !fix.eventId) continue;
    byKey.set((fix.source || 'log.md') + '#T' + fix.id + '-fix', fix.eventId);
  }
  return byKey;
}

/**
 * 锚点工厂。`source` 形如 `log.md#T42` / `decisions.md#ADR-1` / `ContextPocket/conflicts`。
 *
 * 返回 null 表示**不可锚定**：文件不在快照里（不存在或没被哈希）、或没有文件部分。
 * 调用方必须把这种条目丢进 `omissions`，不许退到"同名的另一个文件"，也不许编 sourceHash。
 *
 * `span` / `excerptHash` 第一刀不填：它们要原始字节偏移（source-anchor §2.3），
 * 与规范化哈希是两套口径，混着算出来的位置比没有位置更坏。
 */
function createAnchorFactory(pocketDir, snapshot) {
  const pocket = path.basename(path.resolve(pocketDir));
  const byPath = new Map();
  for (const source of snapshot.sources || []) byPath.set(source.path, source);
  const eventIds = eventIdentityOf(pocketDir);

  return function anchorFor(source) {
    if (typeof source !== 'string' || !source) return null;
    const hashAt = source.indexOf('#');
    const rawFile = hashAt === -1 ? source : source.slice(0, hashAt);
    const locator = hashAt === -1 ? '' : source.slice(hashAt + 1);
    let file = rawFile.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!file) return null;
    let entry = byPath.get(file);
    let block = BLOCK_RE.test(locator) ? locator : null;

    // 归档的 T 块：调用方的 source 仍写 log.md，但块的真正归属是 log-archive.md。
    // 只在这个方向上纠正一次，绝不拿"同名的另一个文件"顶替。
    if (entry && block && file === 'log.md' && !eventIds.has('log.md#' + block)) {
      const archived = byPath.get('log-archive.md');
      if (archived && eventIds.has('log-archive.md#' + block)) {
        file = 'log-archive.md';
        entry = archived;
      }
    }
    if (!entry) return null;

    const anchor = { pocket, file, sourceHash: entry.sha256 };
    if (block) anchor.block = block;
    const eventId = block ? eventIds.get(file + '#' + block) : null;
    if (eventId) anchor.eventId = eventId;

    // 自检：生成侧绝不产出不合法锚点。不合法就当作不可锚定，进 omissions。
    return validateAnchor(anchor).length === 0 ? anchor : null;
  };
}

/** 去重键：同一来源、同一块/事件、同一文本只出现一次。 */
function dedupeKeyOf(anchor, text) {
  const where = anchor ? [anchor.sourceHash, anchor.block || '', anchor.eventId || '', anchor.file || ''] : ['', '', '', ''];
  return where.join('\u0000') + '\u0000' + String(text === undefined || text === null ? '' : text);
}

// ============================================================
// 生成
// ============================================================

/** `T3` / `adr:ADR-2` / `claim:abc` / `file:src/a.ts` → 图里的节点 id（解析不到返回 null）。 */
function graphNodeIdOf(raw) {
  const id = String(raw === undefined || raw === null ? '' : raw);
  if (!id) return null;
  if (/^(event|claim|file|evidence|test):/.test(id)) return id;
  if (/^T\d+$/.test(id)) return 'event:' + id;
  if (/^adr:ADR-\d+$/i.test(id)) return 'event:' + id;
  return null;
}

function itemText(item) {
  const excerpts = Array.isArray(item.excerpts) ? item.excerpts : [];
  for (const excerpt of excerpts) {
    const text = String((excerpt && excerpt.text) || '').trim();
    if (text) return text;
  }
  return String((item && (item.title || item.ref)) || '').trim();
}

/**
 * 生成一份 Capsule。
 *
 * @param {string} pocketDir
 * @param {string} task 任务描述（非空；空串直接报错，不猜）
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用调用方已建好的快照（一次采集）
 * @param {number} [options.maxBytes] 字节上限（默认 65536）
 * @param {number} [options.maxTokens] 估算 token 上限（默认 16000）
 * @param {number} [options.limit] 背景证据条数上限（默认 12）
 * @param {function} [options.backgroundProvider] `(dir, query, opts) => buildContextPack(...)`；
 *   `undefined` 表示不取 pack items（shared 不反向依赖 lib），显式 `null` 同样表示不要背景
 * @param {boolean} [options.quality] 是否跑质量门禁（默认 true）
 */
function buildCapsule(pocketDir, task, options = {}) {
  const query = typeof task === 'string' ? task.trim() : '';
  if (!query) throw capsuleError('MISSING_TASK', 'task is required');

  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const graph = options.graph || snapshot.nodeGraph;
  const maxBytes = boundedInt(options.maxBytes, DEFAULT_MAX_BYTES, 256, 10000000, 'maxBytes');
  const maxTokens = boundedInt(options.maxTokens, DEFAULT_MAX_TOKENS, 64, 10000000, 'maxTokens');
  const limit = boundedInt(options.limit, DEFAULT_LIMIT, 1, 100, 'limit');

  const quality = options.quality === false
    ? null
    : (options.qualityReport || checkMemoryQuality(pocketDir, { snapshot }));
  const review = options.reviewReport || reviewMemory(pocketDir, { snapshot });
  const found = collectFindings(pocketDir, snapshot, review, { quality });

  // 硬约束用 collectFindings 的**原始集**：compileContract 会按硬车道预算裁剪，
  // 还会把弱证据升级成 open question —— 那两份都不是"这份记忆里的红线"。
  if (found.hardConstraints.length === 0) {
    throw capsuleError('MISSING_HARD_CONSTRAINT',
      'no hard constraints in this pocket; a capsule without red lines is not a capsule');
  }

  const anchorFor = createAnchorFactory(pocketDir, snapshot);
  const omissions = [];
  const seen = new Set();
  const spend = { bytes: 0, tokens: 0 };
  const counters = { scanned: snapshot.ir.assertions.length, visited: 0 };
  let materialized = 0;

  const omit = (what, reason, anchor) => {
    const entry = { what, reason };
    if (anchor) entry.anchor = anchor;
    omissions.push(entry);
  };

  // 硬约束：先占预算、永不裁剪；锚不上的进 omissions（可见，不静默）。
  const hardConstraints = [];
  for (const item of found.hardConstraints) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const anchor = anchorFor(item.source);
    if (!anchor) {
      omit('hard constraint: ' + text, REASON.NO_ANCHOR);
      continue;
    }
    const key = dedupeKeyOf(anchor, text);
    if (seen.has(key)) continue;
    seen.add(key);
    const cost = costOf(text);
    spend.bytes += cost.bytes;
    spend.tokens += cost.tokens;
    hardConstraints.push({ text, reason: REASON.HARD_CONSTRAINT, cost, anchor });
  }
  if (hardConstraints.length === 0) {
    throw capsuleError('MISSING_HARD_CONSTRAINT',
      'every hard constraint in this pocket lacks a resolvable source anchor');
  }
  if (spend.bytes > maxBytes || spend.tokens > maxTokens) {
    // 硬约束已经超出预算：照样全部保留，但把"超了"写成可见事实。
    omit('hard constraints exceed the capsule budget and were kept in full', 'hard-constraint-over-budget');
  }

  const fits = (cost) => spend.bytes + cost.bytes <= maxBytes && spend.tokens + cost.tokens <= maxTokens;
  const charge = (cost) => { spend.bytes += cost.bytes; spend.tokens += cost.tokens; };

  // ---- 直接证据：只认调用方注入的 provider ----
  const directEvidence = [];
  let evidenceExplained = false;
  const provider = options.backgroundProvider;
  if (typeof provider === 'function') {
    let pack = null;
    try {
      pack = provider(pocketDir, query, {
        maxItems: limit,
        maxChars: Math.min(maxBytes, 100000),
        changedFiles: snapshot.git.changedFiles,
        workingTree: snapshot.git,
        graph: snapshot.legacyGraph,
        useIndex: false,
      });
    } catch (e) {
      pack = null;
    }
    for (const item of (pack && pack.items) || []) {
      const text = itemText(item);
      if (!text) continue;
      const anchor = anchorFor(item.source);
      if (!anchor) {
        omit('direct evidence: ' + text, REASON.NO_ANCHOR, null);
        evidenceExplained = true;
        continue;
      }
      const key = dedupeKeyOf(anchor, text);
      if (seen.has(key)) continue;
      const cost = costOf(text);
      if (!fits(cost)) {
        omit(text, REASON.BUDGET, anchor);
        evidenceExplained = true;
        continue;
      }
      seen.add(key);
      charge(cost);
      directEvidence.push({ text, reason: REASON.DIRECT_HIT, cost, anchor });
    }
  }
  if (directEvidence.length === 0 && !evidenceExplained) {
    // 契约 §2：证据可以为空，但必须说明为什么空。被预算裁掉的那些条目
    // 已经在 omissions 里逐条记了账，这里就不再补一条笼统说明。
    omit('direct evidence', typeof provider === 'function' ? REASON.NO_EVIDENCE : REASON.NO_PROVIDER);
  }

  // ---- 当前有效决策：IR 断言里没被更正/取代/结束的那些 ----
  // 3.10：3.9 的 Capsule 行为不变；仅当覆盖图（Overlay 场景）把 Claim 节点标成
  // retracted / refuted 时，这条决策不再进入 Capsule —— 反事实投影必须看得见撤回。
  const claimStatusById = new Map();
  for (const node of graph.nodes || []) if (node.type === 'Claim') claimStatusById.set(node.id, node.status);
  const decisions = [];
  for (const assertion of snapshot.ir.assertions) {
    if (assertion.kind !== 'decision') continue;
    const temporal = assertion.temporalState;
    if (temporal === 'corrected' || temporal === 'superseded' || temporal === 'ended') continue;
    if (assertion.status === 'superseded') continue;
    if (claimStatusById.get(assertion.id) === 'retracted' || claimStatusById.get(assertion.id) === 'refuted') continue;
    const text = String(assertion.text || '').trim();
    if (!text) continue;
    const anchor = anchorFor(assertion.source);
    if (!anchor) {
      omit('decision: ' + text, REASON.NO_ANCHOR);
      continue;
    }
    const key = dedupeKeyOf(anchor, text);
    if (seen.has(key)) continue;
    const cost = costOf(text);
    if (!fits(cost)) {
      omit(text, REASON.BUDGET, anchor);
      continue;
    }
    seen.add(key);
    charge(cost);
    decisions.push({ text, reason: REASON.DECISION, cost, anchor, claimId: assertion.id, nodeId: assertion.node });
  }

  // ---- 测试与文件：真值图上跑命名查询，取不到就留空，不编 ----
  const files = new Map();
  const tests = new Map();
  const runQuery = (name, args) => {
    try {
      const result = runNamedQuery(graph, name, args);
      counters.scanned += (result.stats && result.stats.candidates) || 0;
      counters.visited += (result.stats && result.stats.visitedNodes) || 0;
      return result;
    } catch (e) {
      return null;
    }
  };
  for (const decision of decisions) {
    // 文件从事件节点走 deps-of（claim 只有 supports 边，走不出文件）；
    // 测试从 claim 节点走 tests-for-claim（verifies 边指向 Test）。
    const eventNode = graphNodeIdOf(decision.nodeId);
    if (eventNode) {
      const deps = runQuery('deps-of', { node: eventNode });
      for (const row of (deps && deps.nodes) || []) {
        if (row.type !== 'File' || !row.label) continue;
        if (!files.has(row.label)) files.set(row.label, 'structural');
      }
    }
    const claimNode = graphNodeIdOf(decision.claimId);
    if (claimNode && String(claimNode).startsWith('claim:')) {
      const verified = runQuery('tests-for-claim', { node: claimNode });
      for (const row of (verified && verified.nodes) || []) {
        if (row.type !== 'Test' || !row.label) continue;
        if (!tests.has(row.label)) tests.set(row.label, 'explicit');
      }
    }
  }
  const testsAndFiles = [];
  for (const [filePath, basis] of files) testsAndFiles.push({ path: filePath, basis });
  for (const [testPath, basis] of tests) testsAndFiles.push({ path: testPath, basis });
  testsAndFiles.sort((a, b) => compareCodePoint(a.path, b.path) || compareCodePoint(a.basis, b.basis));
  // 测试/文件条目没有 anchor（契约只要求 `{path, basis}`），但仍占预算。
  const keptTestsAndFiles = [];
  for (const entry of testsAndFiles) {
    const cost = costOf(entry.path);
    if (!fits(cost)) {
      omit('file/test: ' + entry.path, REASON.BUDGET);
      continue;
    }
    charge(cost);
    keptTestsAndFiles.push(entry);
  }

  // ---- 冲突：真值图上的 refutes 两端 ----
  const conflicts = [];
  const conflictQuery = runQuery('conflicts', {});
  for (const row of (conflictQuery && conflictQuery.nodes) || []) {
    const text = String(row.label || row.id || '').trim();
    if (!text) continue;
    const anchor = anchorFor(row.source);
    if (!anchor) {
      omit('conflict: ' + text, REASON.NO_ANCHOR);
      continue;
    }
    const key = dedupeKeyOf(anchor, text);
    if (seen.has(key)) continue;
    const cost = costOf(text);
    if (!fits(cost)) {
      omit(text, REASON.BUDGET, anchor);
      continue;
    }
    seen.add(key);
    charge(cost);
    conflicts.push({ text, reason: REASON.CONFLICT, cost, anchor });
  }

  // ---- 缺口：显式未决项（[veto]/[failure] 之外的那些问号） ----
  const gaps = [];
  for (const item of found.openQuestions) {
    const what = String(item.text || '').trim();
    if (!what) continue;
    const anchor = anchorFor(item.source);
    if (!anchor) {
      omit('open question: ' + what, REASON.NO_ANCHOR);
      continue;
    }
    const key = dedupeKeyOf(anchor, what);
    if (seen.has(key)) continue;
    const cost = costOf(what);
    if (!fits(cost)) {
      omit(what, REASON.BUDGET, anchor);
      continue;
    }
    seen.add(key);
    charge(cost);
    gaps.push({ what, reason: item.reasonCode || REASON.OPEN_QUESTION, cost, anchor });
  }

  materialized = hardConstraints.length + directEvidence.length + decisions.length
    + keptTestsAndFiles.length + conflicts.length + gaps.length;

  const capsule = {
    schema: CAPSULE_SCHEMA,
    snapshot: {
      sourceSnapshotHash: snapshot.memoryDigest,
      graphRoot: merkle.graphRootOf(graph).root,
    },
    query: { kind: 'task', text: query, args: {} },
    budget: { model: COST_MODEL, bytes: maxBytes, tokens: maxTokens },
    hardConstraints,
    directEvidence,
    decisions: decisions.map((item) => ({ text: item.text, reason: item.reason, cost: item.cost, anchor: item.anchor })),
    testsAndFiles: keptTestsAndFiles,
    conflicts,
    gaps,
    omissions,
    // 契约 §4：omissions 为空**且**所有区块都覆盖才算 complete；
    // gaps 非空意味着"还要展开才能继续"，同样不算覆盖完整。
    complete: omissions.length === 0 && gaps.length === 0,
    planCounters: { scanned: counters.scanned, visited: counters.visited, materialized },
  };

  // 生成后自校验：不把不合法的 Capsule 交出去。
  const errors = validateCapsule(capsule);
  if (errors.length > 0) {
    throw capsuleError(errors[0].code, errors[0].message, { errors });
  }
  return capsule;
}

// ============================================================
// 按需展开
// ============================================================

function contentBlocks(capsule) {
  const out = [];
  for (const block of ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps']) {
    for (const item of capsule[block] || []) out.push({ block, item });
  }
  return out;
}

function costOfEntry(block, item) {
  if (block === 'testsAndFiles') return costOf(item.path);
  if (item.cost && Number.isInteger(item.cost.bytes) && Number.isInteger(item.cost.tokens)) return item.cost;
  return costOf(block === 'gaps' ? item.what : item.text);
}

/** 锚点/节点 → 可展开的图节点 id（去重、码点序）。 */
function expandableNodesOf(graph, anchor, target) {
  const ids = [];
  const push = (id) => { if (id && ids.indexOf(id) === -1) ids.push(id); };
  if (typeof target === 'string') {
    const node = graphNodeIdOf(target) || target;
    if (graph.nodes.some((n) => n.id === node)) push(node);
    return ids.sort(compareCodePoint);
  }
  if (!anchor) return ids;
  if (anchor.block) {
    const eventId = 'event:' + anchor.block;
    if (graph.nodes.some((n) => n.id === eventId)) push(eventId);
  }
  const source = anchor.block ? anchor.file + '#' + anchor.block : null;
  for (const node of graph.nodes) {
    if (node.type !== 'Claim') continue;
    if (!source) continue;
    if (node.source === source) push(node.id);
  }
  return ids.sort(compareCodePoint);
}

/**
 * 按需展开一条缺口/遗漏（或一个节点）。
 *
 * 失效判定先于展开：快照摘要、图根、以及每个已锚条目的源哈希任一不符就抛
 * `STALE_CAPSULE` —— 派生数据失效后**重建**，不做增量修补（契约 §5）。
 *
 * @param {object} capsule `buildCapsule` 的产物
 * @param {object|string} target `{kind:'gap'|'omission', index}` 或节点 id
 * @param {object} options `{pocketDir, snapshot, projectDir, out, maxItems}`
 * @returns {{ok:boolean, schema:string, target:object, capsule:object, added:Array, omitted:Array}}
 */
function expandCapsule(capsule, target, options = {}) {
  const errors = validateCapsule(capsule);
  if (errors.length > 0) {
    throw capsuleError('INVALID_CAPSULE', errors[0].message, { errors });
  }
  const pocketDir = options.pocketDir;
  if (!pocketDir) throw capsuleError('MISSING_POCKET', 'options.pocketDir is required');

  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const identity = snapshotIdentity(pocketDir, { projectDir });
  if (identity.memoryDigest !== capsule.snapshot.sourceSnapshotHash) {
    throw capsuleError('STALE_CAPSULE',
      'memory digest changed since the capsule was built',
      { recorded: capsule.snapshot.sourceSnapshotHash, current: identity.memoryDigest });
  }

  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const graph = snapshot.nodeGraph;
  const graphRoot = merkle.graphRootOf(graph).root;
  if (capsule.snapshot.graphRoot && graphRoot !== capsule.snapshot.graphRoot) {
    throw capsuleError('STALE_CAPSULE', 'graph root changed since the capsule was built',
      { recorded: capsule.snapshot.graphRoot, current: graphRoot });
  }

  const byPath = new Map();
  for (const source of snapshot.sources) byPath.set(source.path, source);
  for (const block of ANCHORED_BLOCKS) {
    for (const item of capsule[block] || []) {
      const anchor = item.anchor;
      const current = byPath.get(anchor.file);
      if (!current || current.sha256 !== anchor.sourceHash) {
        throw capsuleError('STALE_CAPSULE', 'source hash changed for ' + anchor.file,
          { file: anchor.file, recorded: anchor.sourceHash, current: current ? current.sha256 : null });
      }
    }
  }

  // ---- 解析 target ----
  let resolved = null;
  if (typeof target === 'string') {
    resolved = { kind: 'node', id: target };
  } else if (isPlainObject(target) && (target.kind === 'gap' || target.kind === 'omission')) {
    const list = target.kind === 'gap' ? capsule.gaps : capsule.omissions;
    const index = target.index;
    if (!Number.isInteger(index) || index < 0 || index >= (list || []).length) {
      throw capsuleError('INVALID_TARGET', target.kind + ' index out of range: ' + String(index));
    }
    resolved = { kind: target.kind, index, entry: list[index] };
  } else {
    throw capsuleError('INVALID_TARGET', 'target must be a node id or {kind:"gap"|"omission", index}');
  }

  const anchor = resolved.entry ? resolved.entry.anchor || null : null;
  const nodeIds = expandableNodesOf(graph, anchor, typeof target === 'string' ? target : null);
  if (nodeIds.length === 0) {
    throw capsuleError('NOTHING_TO_EXPAND',
      'this target has no expandable node in the current graph',
      { target: resolved });
  }

  const anchorFor = createAnchorFactory(pocketDir, snapshot);
  const spend = { bytes: 0, tokens: 0 };
  const seen = new Set();
  for (const entry of contentBlocks(capsule)) {
    const cost = costOfEntry(entry.block, entry.item);
    spend.bytes += cost.bytes;
    spend.tokens += cost.tokens;
    if (entry.item.anchor) {
      seen.add(dedupeKeyOf(entry.item.anchor, entry.block === 'gaps' ? entry.item.what : entry.item.text || entry.item.path));
    }
  }

  const maxItems = boundedInt(options.maxItems, 8, 1, 100, 'maxItems');
  const budget = capsule.budget || { bytes: DEFAULT_MAX_BYTES, tokens: DEFAULT_MAX_TOKENS };
  const added = [];
  const omitted = [];
  let visited = 0;
  for (const nodeId of nodeIds) {
    const results = [];
    for (const name of ['deps-of', 'evidence-for']) {
      try {
        results.push(runNamedQuery(graph, name, { node: nodeId }));
      } catch (e) {
        /* 节点没有该方向的边：跳过，不编造 */
      }
    }
    for (const result of results) {
      visited += (result.stats && result.stats.visitedNodes) || 0;
      for (const row of result.nodes || []) {
        if (added.length >= maxItems) break;
        const text = String(row.label || row.id || '').trim();
        if (!text) continue;
        const rowAnchor = anchorFor(row.source);
        if (!rowAnchor) continue;
        const key = dedupeKeyOf(rowAnchor, text);
        if (seen.has(key)) continue;
        seen.add(key);
        const cost = costOf(text);
        if (spend.bytes + cost.bytes > budget.bytes || spend.tokens + cost.tokens > budget.tokens) {
          omitted.push({ what: text, reason: REASON.BUDGET, anchor: rowAnchor });
          continue;
        }
        spend.bytes += cost.bytes;
        spend.tokens += cost.tokens;
        added.push({ text, reason: REASON.ADJACENT, cost, anchor: rowAnchor });
      }
    }
  }

  const next = Object.assign({}, capsule, {
    directEvidence: (capsule.directEvidence || []).concat(added),
    omissions: (capsule.omissions || []).concat(omitted),
    complete: false,
    planCounters: {
      scanned: (capsule.planCounters && capsule.planCounters.scanned) || 0,
      visited: ((capsule.planCounters && capsule.planCounters.visited) || 0) + visited,
      materialized: ((capsule.planCounters && capsule.planCounters.materialized) || 0) + added.length,
    },
  });

  const nextErrors = validateCapsule(next);
  if (nextErrors.length > 0) {
    throw capsuleError(nextErrors[0].code, nextErrors[0].message, { errors: nextErrors });
  }

  if (options.out && options.out !== true) {
    fs.writeFileSync(path.resolve(String(options.out)), JSON.stringify(next, null, 2) + '\n', 'utf-8');
  }

  return {
    ok: true,
    schema: CAPSULE_SCHEMA,
    target: resolved,
    nodes: nodeIds,
    capsule: next,
    added,
    omitted,
  };
}

module.exports = {
  CAPSULE_SCHEMA,
  ANCHOR_SCHEMA,
  COST_MODEL,
  REASON,
  CAPSULE_FIELDS,
  ANCHORED_BLOCKS,
  capsuleError,
  costOf,
  buildCapsule,
  expandCapsule,
  validateCapsule,
  validateAnchor,
  createAnchorFactory,
};
