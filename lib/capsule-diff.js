'use strict';

/**
 * ContextPocket — 3.10 M2 · Capsule Diff（`capsule-diff/v1`）与 why-included
 *
 * 把「Overlay 改了图」升级成「对任务上下文有什么影响」：
 *   - added / removed / changed：各区块的上下文项目变化；
 *   - constraintChanges：硬约束变化，**禁止静默隐藏**（被候选方案丢掉的硬约束单列）；
 *   - coverageDelta：完整度、各区块数量、omissions、planCounters 的变化；
 *   - costDelta：同一成本模型下才做数字相减，模型不同如实拒绝比较；
 *   - gapDelta：证据缺口变化；
 *   - causedBy：能对上的变化归因到 Overlay 算子与节点；对不上的进 unexplained，不编故事；
 *   - partial：任一 Capsule 因预算被截断/不完整时为 true。
 *
 * 同文件提供：
 *   - compileCapsuleForOverlay：在基线快照 + Overlay 图上编译 Capsule（零写盘）；
 *   - explainIncluded：回答「这个来源为何进入 Capsule」。
 *
 * 零依赖；不反向 require lib/。
 */

const { applyOverlay, validateOverlay, overlayError } = require('./scenario-overlay');

const CAPSULE_DIFF_SCHEMA = 'capsule-diff/v1';
const WHY_INCLUDED_SCHEMA = 'why-included/v1';

const BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps'];
const ANCHORED_BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'conflicts', 'gaps'];

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function itemText(block, item) {
  if (!item) return '';
  if (block === 'testsAndFiles') return String(item.path || '');
  if (block === 'gaps') return String(item.what || item.text || '');
  if (block === 'omissions') return String(item.what || '');
  return String(item.text || '');
}

function itemKey(block, item) {
  return itemText(block, item);
}

function stableItem(item) {
  return JSON.stringify(item);
}

function costOfItem(block, item) {
  if (item && item.cost && Number.isInteger(item.cost.bytes) && Number.isInteger(item.cost.tokens)) {
    return { bytes: item.cost.bytes, tokens: item.cost.tokens };
  }
  if (block === 'testsAndFiles') {
    return { bytes: Buffer.byteLength(String(item.path || ''), 'utf8'), tokens: 0 };
  }
  return { bytes: Buffer.byteLength(itemText(block, item), 'utf8'), tokens: 0 };
}

function totals(capsule) {
  const out = { bytes: 0, tokens: 0, items: 0 };
  for (const block of BLOCKS) {
    for (const item of (capsule && capsule[block]) || []) {
      const cost = costOfItem(block, item);
      out.bytes += cost.bytes;
      out.tokens += cost.tokens;
      out.items += 1;
    }
  }
  return out;
}

function briefItem(block, item) {
  const entry = { block, text: itemText(block, item).slice(0, 160) };
  if (item && item.anchor) entry.anchor = { file: item.anchor.file, block: item.anchor.block || null };
  if (item && item.reason) entry.reason = item.reason;
  if (item && item.path) entry.path = item.path;
  return entry;
}

/** 建立「覆盖基线/候选逐个区块」的索引 */
function indexCapsule(capsule) {
  const index = new Map();
  for (const block of BLOCKS) {
    const map = new Map();
    for (const item of (capsule && capsule[block]) || []) map.set(itemKey(block, item), item);
    index.set(block, map);
  }
  return index;
}

/**
 * 比较两份 Capsule。
 *
 * @param {object} baseCapsule 基线 Capsule（或带相同区块结构的 Overlay 候选）
 * @param {object} nextCapsule 候选 Capsule
 * @param {object} [options]
 * @param {object} [options.overlay] 造成差异的 Overlay（用于 causedBy 归因）
 * @param {object} [options.graph]   基线图（用于把被撤回/改字段的节点 label 对上条目）
 * @returns {object} capsule-diff/v1
 */
function diffCapsules(baseCapsule, nextCapsule, options = {}) {
  for (const [name, capsule] of [['base', baseCapsule], ['candidate', nextCapsule]]) {
    if (!isPlainObject(capsule) || capsule.schema !== 'context-capsule/v1') {
      throw overlayError('CAPSULE_REQUIRED', name + ' must be a context-capsule/v1 document');
    }
  }
  const baseIndex = indexCapsule(baseCapsule);
  const nextIndex = indexCapsule(nextCapsule);

  const added = [];
  const removed = [];
  const changed = [];

  for (const block of BLOCKS) {
    const left = baseIndex.get(block);
    const right = nextIndex.get(block);
    const keys = new Set(Array.from(left.keys()).concat(Array.from(right.keys())));
    for (const key of Array.from(keys).sort(compareStrings)) {
      const inLeft = left.has(key);
      const inRight = right.has(key);
      if (inLeft && !inRight) removed.push(briefItem(block, left.get(key)));
      else if (!inLeft && inRight) added.push(briefItem(block, right.get(key)));
      else if (stableItem(left.get(key)) !== stableItem(right.get(key))) {
        changed.push(Object.assign(briefItem(block, right.get(key)), { before: briefItem(block, left.get(key)) }));
      }
    }
  }

  // ---- 硬约束变化：禁止静默隐藏 ----
  const baseConstraints = new Set((baseCapsule.hardConstraints || []).map((item) => itemKey('hardConstraints', item)));
  const nextConstraints = new Set((nextCapsule.hardConstraints || []).map((item) => itemKey('hardConstraints', item)));
  const constraintAdded = [];
  const constraintRemoved = [];
  const constraintChanged = [];
  for (const item of nextCapsule.hardConstraints || []) {
    if (!baseConstraints.has(itemKey('hardConstraints', item))) constraintAdded.push(briefItem('hardConstraints', item));
  }
  for (const item of baseCapsule.hardConstraints || []) {
    if (!nextConstraints.has(itemKey('hardConstraints', item))) constraintRemoved.push(briefItem('hardConstraints', item));
  }
  for (const item of changed.filter((entry) => entry.block === 'hardConstraints')) constraintChanged.push(entry);
  const constraintChanges = {
    added: constraintAdded,
    removed: constraintRemoved,
    changed: constraintChanged,
    // 候选丢掉基线里存在的硬约束：数量必须显式可见
    hidden: constraintRemoved.length,
  };

  // ---- 覆盖变化 ----
  const counts = {};
  for (const block of BLOCKS.concat(['omissions'])) {
    const before = ((baseCapsule[block] || []).length);
    const after = ((nextCapsule[block] || []).length);
    counts[block] = { before, after, delta: after - before };
  }
  const planCounters = {};
  for (const field of ['scanned', 'visited', 'materialized']) {
    const before = baseCapsule.planCounters && typeof baseCapsule.planCounters[field] === 'number' ? baseCapsule.planCounters[field] : null;
    const after = nextCapsule.planCounters && typeof nextCapsule.planCounters[field] === 'number' ? nextCapsule.planCounters[field] : null;
    planCounters[field] = { before, after, delta: before === null || after === null ? null : after - before };
  }
  const coverageDelta = {
    complete: { before: !!baseCapsule.complete, after: !!nextCapsule.complete },
    counts,
    planCounters,
    omissions: { before: (baseCapsule.omissions || []).length, after: (nextCapsule.omissions || []).length },
  };

  // ---- 成本变化：同一成本模型才直接相减 ----
  const baseModel = baseCapsule.budget && baseCapsule.budget.model;
  const nextModel = nextCapsule.budget && nextCapsule.budget.model;
  const baseTotals = totals(baseCapsule);
  const nextTotals = totals(nextCapsule);
  let costDelta;
  if (baseModel && nextModel && baseModel === nextModel) {
    costDelta = {
      comparable: true,
      model: baseModel,
      before: baseTotals,
      after: nextTotals,
      delta: { bytes: nextTotals.bytes - baseTotals.bytes, tokens: nextTotals.tokens - baseTotals.tokens, items: nextTotals.items - baseTotals.items },
    };
  } else {
    costDelta = {
      comparable: false,
      reason: 'different cost models; refusing to subtract token numbers',
      beforeModel: baseModel || null,
      afterModel: nextModel || null,
      before: baseTotals,
      after: nextTotals,
    };
  }

  // ---- 缺口变化 ----
  const baseGaps = new Set((baseCapsule.gaps || []).map((item) => itemKey('gaps', item)));
  const nextGaps = new Set((nextCapsule.gaps || []).map((item) => itemKey('gaps', item)));
  const gapDelta = {
    added: Array.from(nextGaps).filter((key) => !baseGaps.has(key)).sort(compareStrings).length,
    removed: Array.from(baseGaps).filter((key) => !nextGaps.has(key)).sort(compareStrings).length,
    before: baseGaps.size,
    after: nextGaps.size,
  };

  // ---- 归因：causedBy / unexplained ----
  const causedBy = [];
  const unexplained = [];
  const mutations = (options.overlay && Array.isArray(options.overlay.mutations)) ? options.overlay.mutations : [];
  const mutationNodes = new Map();
  for (const mutation of mutations) {
    if (mutation.op === 'addNode' && mutation.node) {
      mutationNodes.set(mutation.node.id, mutation.node.label || mutation.node.id);
    }
  }
  // 从基线图补上被改字段/被删节点的 label，用来和 Capsule 条目文字对齐
  for (const node of (options.graph && options.graph.nodes) || []) {
    if (!mutationNodes.has(node.id)) mutationNodes.set(node.id, node.label || node.id);
  }

  for (const mutation of mutations) {
    const targetId = mutation.op === 'setField' || mutation.op === 'retractClaim' || mutation.op === 'removeNode'
      ? mutation.id : null;
    if (!targetId) continue;
    const label = mutationNodes.get(targetId);
    if (!label) continue;
    const matched = [];
    for (const entry of removed) {
      if (entry.block === 'decisions' && entry.text === String(label).slice(0, 160)) matched.push(entry);
    }
    for (const entry of changed) {
      if (entry.block === 'decisions' && entry.text === String(label).slice(0, 160)) matched.push(entry);
    }
    if (matched.length > 0) {
      causedBy.push({
        op: mutation.op,
        target: targetId,
        field: mutation.field || null,
        effect: removed.indexOf(matched[0]) !== -1 ? 'removed' : 'changed',
        items: matched.map((entry) => ({ block: entry.block, text: entry.text })),
      });
    }
  }
  const attributed = new Set();
  for (const cause of causedBy) for (const item of cause.items) attributed.add(item.block + '\u0000' + item.text);
  for (const entry of removed.concat(added).concat(changed)) {
    const key = entry.block + '\u0000' + entry.text;
    if (!attributed.has(key)) unexplained.push({ block: entry.block, text: entry.text, change: removed.indexOf(entry) !== -1 ? 'removed' : added.indexOf(entry) !== -1 ? 'added' : 'changed' });
  }

  // ---- 是否只完成部分比较：任一 Capsule 存在 omissions（被裁剪/预算不够）即为部分 ----
  const budgetOmission = (capsule) => (capsule.omissions || []).length > 0;
  const partial = budgetOmission(baseCapsule) || budgetOmission(nextCapsule);

  return {
    schema: CAPSULE_DIFF_SCHEMA,
    task: (nextCapsule.query && nextCapsule.query.text) || (baseCapsule.query && baseCapsule.query.text) || '',
    base: { sourceSnapshotHash: baseCapsule.snapshot && baseCapsule.snapshot.sourceSnapshotHash || null, complete: !!baseCapsule.complete },
    candidate: { sourceSnapshotHash: nextCapsule.snapshot && nextCapsule.snapshot.sourceSnapshotHash || null, complete: !!nextCapsule.complete },
    added,
    removed,
    changed,
    constraintChanges,
    coverageDelta,
    costDelta,
    gapDelta,
    causedBy,
    unexplained,
    partial,
  };
}

/**
 * 在「基线快照 + Overlay 图」上编译 Capsule（只读、零写盘）。
 *
 * 做法：applyOverlay 得到 overlayed 图；把 IR 断言里被 Overlay 撤回/取代的 claim 同步成
 * 不可入选；再用 options.graph 覆盖传给 buildCapsule，命名查询与 graphRoot 都走 overlay 图。
 */
function compileCapsuleForOverlay(pocketDir, task, overlay, options = {}) {
  const errors = validateOverlay(overlay);
  if (errors.length > 0) throw overlayError(errors[0].code, errors[0].message, { errors });
  const capsuleMod = require('./context-capsule');
  const snapshot = options.snapshot || require('./memory-snapshot').createSnapshot(pocketDir);
  const overlayGraph = applyOverlay(snapshot.nodeGraph, overlay);

  const claimNodes = new Map();
  for (const node of overlayGraph.nodes) if (node.type === 'Claim') claimNodes.set(node.id, node);
  const adjustedAssertions = snapshot.ir.assertions.map((assertion) => {
    const node = claimNodes.get(assertion.id);
    if (!node) return Object.assign({}, assertion, { status: 'retracted' });
    if (node.status === 'retracted' || node.status === 'superseded') {
      return Object.assign({}, assertion, { status: node.status });
    }
    return assertion;
  });
  const adjustedSnapshot = Object.assign({}, snapshot, {
    ir: Object.assign({}, snapshot.ir, { assertions: adjustedAssertions }),
    nodeGraph: overlayGraph,
  });

  const capsule = capsuleMod.buildCapsule(pocketDir, task, Object.assign({}, options, {
    snapshot: adjustedSnapshot,
    graph: overlayGraph,
  }));
  return { capsule, graph: overlayGraph, snapshot: adjustedSnapshot };
}

/** 回答「这个来源为何进入 Capsule」：按文本子串或锚点文件匹配，返回所在区块与 reason。 */
function explainIncluded(capsule, query) {
  const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
  const matches = [];
  if (needle) {
    for (const block of BLOCKS) {
      for (const item of capsule[block] || []) {
        const text = itemText(block, item);
        const anchorFile = item.anchor && item.anchor.file ? String(item.anchor.file) : '';
        if (text.toLowerCase().indexOf(needle) !== -1 || (anchorFile && anchorFile.toLowerCase() === needle)) {
          matches.push({
            block,
            text: text.slice(0, 200),
            reason: item.reason || (block === 'testsAndFiles' ? 'basis:' + (item.basis || 'unknown') : null),
            anchor: item.anchor || null,
            cost: block === 'testsAndFiles' ? null : (item.cost || null),
          });
        }
      }
    }
  }
  return {
    schema: WHY_INCLUDED_SCHEMA,
    query: needle,
    total: matches.length,
    matches,
    rule: 'block/reason 即纳入原因：hard-constraint 先占预算永不裁剪；decision 来自当前有效决策；gap 为未决问题；其余见 reason 与 anchor。',
  };
}

const WHAT_CHANGED_SCHEMA = 'what-changed/v1';

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** §6.2 归因分类：只按字段语义归类，归不上的一律进 unexplained。 */
function classifyWhatChangedPath(pathText) {
  const lower = String(pathText).toLowerCase();
  if (/(cost|budget|token|bytes|items)/.test(lower)) return 'budget';
  if (/(omission|truncat|partial|complete)/.test(lower)) return 'truncation';
  if (/(schema|version|policy|query|projection|model|snapshot|asof|baseline|graphroot)/.test(lower)) return 'version-or-policy';
  if (/(file|path)/.test(lower)) return 'file-change';
  if (/constraint/.test(lower)) return 'constraint-changed';
  if (/(status|confidence|disputed|lifecycle)/.test(lower)) return 'lifecycle-status';
  if (/(evidence|claim|source|verdict|reasoncode|anchor)/.test(lower)) return 'evidence-changed';
  return null;
}

function collectFieldDiffs(before, after, prefix, out) {
  if (stableJson(before) === stableJson(after)) return;
  const beforeIsObject = isPlainObject(before);
  const afterIsObject = isPlainObject(after);
  if (beforeIsObject && afterIsObject) {
    const keys = new Set(Object.keys(before).concat(Object.keys(after)));
    for (const key of Array.from(keys).sort(compareStrings)) {
      collectFieldDiffs(before[key], after[key], prefix ? prefix + '.' + key : key, out);
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const max = Math.max(before.length, after.length);
    for (let i = 0; i < max; i++) {
      collectFieldDiffs(before[i], after[i], prefix + '[' + i + ']', out);
    }
    return;
  }
  out.push({ path: prefix || '$', before: before === undefined ? null : before, after: after === undefined ? null : after });
}

function whatChanged(before, after, options = {}) {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    throw overlayError('DOCUMENT_REQUIRED', 'what-changed needs two JSON object documents');
  }
  const kind = (before.schema === 'context-capsule/v1' && after.schema === 'context-capsule/v1') ? 'capsule'
    : (before.schema === 'memory-lifecycle/v1' && after.schema === 'memory-lifecycle/v1') ? 'lifecycle'
      : (before.schema === 'context-frame/v1' && after.schema === 'context-frame/v1') ? 'frame'
      : 'document';
  const changes = [];
  const unexplained = [];
  const categories = {};
  const bump = (category) => { categories[category] = (categories[category] || 0) + 1; };
  const add = (change) => {
    const category = change.category || classifyWhatChangedPath(change.path);
    if (category) {
      bump(category);
      changes.push(Object.assign({}, change, { category }));
    } else if (kind === 'frame') {
      const addFrameEntry = (category, change, path, left, right) => {
        add({ category, change, path, before: left === undefined ? null : left, after: right === undefined ? null : right });
        summaryBase[change === 'changed' ? 'changed' : change] += 1;
      };
      for (const field of ['taskId', 'snapshot', 'queryDigest', 'profile', 'backend', 'cgl',
        'coverage', 'exposed', 'omissions', 'faults', 'acceptGaps']) {
        if (stableJson(before[field]) === stableJson(after[field])) continue;
        const diffs = [];
        collectFieldDiffs(before[field], after[field], field, diffs);
        for (const diff of diffs) {
          addFrameEntry(classifyWhatChangedPath(diff.path) || 'evidence-changed',
            'changed', diff.path, diff.before, diff.after);
        }
      }
      const compareEntries = (field, keyField, categoryFor) => {
        const left = new Map((before[field] || []).map((item) => [item[keyField], item]));
        const right = new Map((after[field] || []).map((item) => [item[keyField], item]));
        const keys = Array.from(new Set(Array.from(left.keys()).concat(Array.from(right.keys())))).sort(compareStrings);
        for (const key of keys) {
          const oldItem = left.get(key);
          const newItem = right.get(key);
          if (!oldItem || !newItem) {
            addFrameEntry(categoryFor(oldItem || newItem, oldItem, newItem), oldItem ? 'removed' : 'added',
              field + '.' + key, oldItem, newItem);
          } else if (stableJson(oldItem) !== stableJson(newItem)) {
            addFrameEntry(categoryFor(newItem, oldItem, newItem), 'changed', field + '.' + key, oldItem, newItem);
          }
        }
      };
      compareEntries('pages', 'pageId', (page, oldPage, newPage) => {
        if (oldPage && newPage && oldPage.tokens !== newPage.tokens) return 'budget';
        if (oldPage && newPage && oldPage.truncated !== newPage.truncated) return 'truncation';
        return 'evidence-changed';
      });
      compareEntries('obligations', 'id', (obligation) =>
        obligation && (obligation.priority === 'P0' || obligation.kind === 'hard')
          ? 'constraint-changed' : 'evidence-changed');
    } else {
      bump('unexplained');
      unexplained.push(Object.assign({}, change, { reason: 'no matching attribution rule' }));
    }
  };
  let causedBy = [];
  let partial = false;
  const summaryBase = { added: 0, removed: 0, changed: 0, unexplained: 0 };

  if (kind === 'capsule') {
    const diff = diffCapsules(before, after, { overlay: options.overlay, graph: options.graph });
    causedBy = diff.causedBy || [];
    partial = !!diff.partial;
    const causeOf = new Map();
    for (const cause of causedBy) {
      for (const item of cause.items || []) causeOf.set(item.block + '\u0000' + item.text, cause);
    }
    const categoryForBlock = (block) => {
      if (block === 'hardConstraints') return 'constraint-changed';
      if (block === 'gaps' || block === 'omissions') return 'gap-or-budget';
      return 'evidence-changed';
    };
    const pushItem = (block, item, change) => {
      const cause = causeOf.get(block + '\u0000' + item.text);
      add({
        category: categoryForBlock(block),
        change,
        path: block,
        before: change === 'added' ? null : (item.before ? String(item.before.text || '') : String(item.text || '')),
        after: change === 'removed' ? null : String(item.text || ''),
        ...(cause ? { causedBy: { op: cause.op, target: cause.target, field: cause.field || null } } : {}),
      });
      summaryBase[change === 'changed' ? 'changed' : change] += 1;
    };
    for (const item of diff.added) pushItem(item.block, item, 'added');
    for (const item of diff.removed) pushItem(item.block, item, 'removed');
    for (const item of diff.changed) pushItem(item.block, item, 'changed');
    if (diff.constraintChanges.hidden > 0) {
      add({ category: 'constraint-hidden', change: 'changed', path: 'constraintChanges.hidden', before: null, after: diff.constraintChanges.hidden });
    }
    for (const field of ['coverageDelta', 'costDelta', 'gapDelta']) {
      if (stableJson(before[field]) !== stableJson(after[field])) {
        const category = field === 'coverageDelta' ? 'truncation' : field === 'costDelta' ? 'budget' : 'gap-or-budget';
        add({ category, change: 'changed', path: field, before: before[field] || null, after: after[field] || null });
      }
    }
    if (stableJson(diff.unexplained) !== '[]') {
      // diffCapsules 的 unexplained 条目已经代表“没能归因到任何来源”，原样保留，不编故事。
      for (const entry of diff.unexplained) {
        unexplained.push({ path: entry.block, before: entry.change === 'added' ? null : entry.text, after: entry.change === 'removed' ? null : entry.text, change: entry.change, reason: 'capsule-diff could not attribute this change' });
      }
    }
  } else if (kind === 'lifecycle') {
    const scalarFields = ['asOf', 'snapshotId', 'graphRoot', 'baseline'];
    for (const field of scalarFields) {
      if (stableJson(before[field]) !== stableJson(after[field])) {
        add({ category: 'version-or-policy', change: 'changed', path: field, before: before[field] === undefined ? null : before[field], after: after[field] === undefined ? null : after[field] });
      }
    }
    if (stableJson(before.summary) !== stableJson(after.summary)) {
      add({ category: 'lifecycle-status', change: 'changed', path: 'summary', before: before.summary || null, after: after.summary || null });
    }
    const leftItems = new Map((before.items || []).map((item) => [item.id, item]));
    const rightItems = new Map((after.items || []).map((item) => [item.id, item]));
    const ids = Array.from(new Set(Array.from(leftItems.keys()).concat(Array.from(rightItems.keys())))).sort(compareStrings);
    for (const id of ids) {
      const left = leftItems.get(id);
      const right = rightItems.get(id);
      if (!left || !right) {
        add({ category: 'lifecycle-status', change: left ? 'removed' : 'added', path: 'items.' + id, before: left || null, after: right || null });
        if (left) summaryBase.removed += 1; else summaryBase.added += 1;
        continue;
      }
      for (const field of ['status', 'confidence', 'disputed', 'proposedStatus']) {
        if (stableJson(left[field]) !== stableJson(right[field])) {
          add({ category: 'lifecycle-status', change: 'changed', path: 'items.' + id + '.' + field, before: left[field] === undefined ? null : left[field], after: right[field] === undefined ? null : right[field] });
          summaryBase.changed += 1;
        }
      }
      const leftDrifts = new Set((left.drift || []).map((entry) => entry.code + ':' + entry.detail));
      const rightDrifts = new Map((right.drift || []).map((entry) => [entry.code + ':' + entry.detail, entry]));
      for (const key of Array.from(leftDrifts).sort(compareStrings)) {
        if (!rightDrifts.has(key)) {
          const code = key.slice(0, key.indexOf(':'));
          add({ category: 'drift:' + code, change: 'removed', path: 'items.' + id + '.drift', before: key.slice(key.indexOf(':') + 1), after: null });
          summaryBase.removed += 1;
        }
      }
      for (const key of Array.from(rightDrifts.keys()).sort(compareStrings)) {
        if (!leftDrifts.has(key)) {
          const code = key.slice(0, key.indexOf(':'));
          add({ category: 'drift:' + code, change: 'added', path: 'items.' + id + '.drift', before: null, after: key.slice(key.indexOf(':') + 1) });
          summaryBase.added += 1;
        }
      }
    }
    const leftMissing = new Set(before.missingSources || []);
    const rightMissing = new Set(after.missingSources || []);
    for (const file of Array.from(leftMissing).sort(compareStrings)) {
      if (!rightMissing.has(file)) {
        add({ category: 'source-missing', change: 'removed', path: 'missingSources', before: file, after: null });
        summaryBase.removed += 1;
      }
    }
    for (const file of Array.from(rightMissing).sort(compareStrings)) {
      if (!leftMissing.has(file)) {
        add({ category: 'source-missing', change: 'added', path: 'missingSources', before: null, after: file });
        summaryBase.added += 1;
      }
    }
  } else {
    const diffs = [];
    collectFieldDiffs(before, after, '', diffs);
    for (const diff of diffs) {
      const category = classifyWhatChangedPath(diff.path);
      add({ category, change: 'changed', path: diff.path, before: diff.before, after: diff.after });
      summaryBase.changed += 1;
    }
  }

  return {
    schema: WHAT_CHANGED_SCHEMA,
    kind,
    changed: changes.length > 0 || unexplained.length > 0,
    summary: Object.assign({}, summaryBase, { unexplained: unexplained.length, categories }),
    changes,
    causedBy,
    unexplained,
    partial,
    readOnly: true,
  };
}

function validateCapsuleDiff(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'capsule diff must be an object'); return errors; }
  if (doc.schema !== CAPSULE_DIFF_SCHEMA) add('SCHEMA', 'schema must be ' + CAPSULE_DIFF_SCHEMA);
  for (const field of ['added', 'removed', 'changed', 'unexplained']) {
    if (!Array.isArray(doc[field])) add('ARRAY', field + ' must be an array');
  }
  for (const field of ['constraintChanges', 'coverageDelta', 'costDelta', 'gapDelta']) {
    if (!isPlainObject(doc[field])) add('OBJECT', field + ' must be an object');
  }
  if (!isPlainObject(doc.constraintChanges) || typeof doc.constraintChanges.hidden !== 'number') {
    add('CONSTRAINT_HIDDEN', 'constraintChanges.hidden must be a number');
  }
  if (typeof doc.partial !== 'boolean') add('PARTIAL', 'partial must be a boolean');
  return errors;
}

module.exports = {
  CAPSULE_DIFF_SCHEMA,
  WHY_INCLUDED_SCHEMA,
  WHAT_CHANGED_SCHEMA,
  diffCapsules,
  whatChanged,
  compileCapsuleForOverlay,
  explainIncluded,
  validateCapsuleDiff,
};