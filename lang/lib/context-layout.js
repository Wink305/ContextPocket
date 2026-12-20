'use strict';

/**
 * ContextPocket 4.0 M1 — `layout-plan/v1` 确定性布局计划。
 *
 * 只改顺序与缓存属性：不新增/删除义务，不改覆盖集合，不解除窗口约束；
 * 硬约束超限返回 REFUSE 而不是截断。`--layout` 为 opt-in。
 */

const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');

const LAYOUT_SCHEMA = 'layout-plan/v1';
const LAYOUT_VERSION = '1';
const LAYOUT_SLOTS = ['stable_prefix', 'pinned_head', 'evidence_body', 'gaps_omissions', 'pinned_tail', 'dynamic_tail', 'footer'];
const SLOT_META = {
  stable_prefix: { cache: 'cacheable', stability: 'stable', why: 'global redlines and stable rules' },
  pinned_head: { cache: 'cacheable', stability: 'stable', why: 'P0 obligations must be pinned' },
  evidence_body: { cache: 'cacheable', stability: 'semi-stable', why: 'ranked evidence body' },
  gaps_omissions: { cache: 'dynamic', stability: 'dynamic', why: 'report missing obligations' },
  pinned_tail: { cache: 'cacheable', stability: 'stable', why: 'repeated hard constraints' },
  dynamic_tail: { cache: 'dynamic', stability: 'dynamic', why: 'current task and volatile state' },
  footer: { cache: 'dynamic', stability: 'dynamic', why: 'receipt pointer and planId' },
};
const DROP_REASONS = ['budget', 'policy', 'superseded', 'stale'];

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256Of(obj) {
  return sha256(canonicalJson(obj));
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && (max === undefined || value <= max);
}

function compareStr(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  return sa === sb ? 0 : (sa < sb ? -1 : 1);
}

function layoutError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function normalizePages(pages) {
  return (pages || []).map((page, index) => {
    if (!isObj(page)) throw layoutError('LAYOUT_INVALID', 'page must be an object');
    const slot = page.slot || (page.kind === 'pinned' ? 'pinned_head' : page.kind === 'gap' ? 'gaps_omissions' : 'evidence_body');
    if (LAYOUT_SLOTS.indexOf(slot) === -1) throw layoutError('UNKNOWN_SLOT', 'unknown page slot: ' + slot);
    const tokens = isInt(page.tokens, 0) ? page.tokens : 0;
    const contentRef = typeof page.contentRef === 'string' && /^sha256:[0-9a-f]{64}$/.test(page.contentRef)
      ? page.contentRef
      : sha256Of({ slot, content: page.content === undefined ? page.contentHash || page.pageId || '' : page.content });
    return {
      slot,
      tokens,
      sources: Array.isArray(page.sources) ? page.sources.slice() : (page.source ? [page.source] : []),
      contentRef,
      obligationIds: Array.isArray(page.obligationIds) ? page.obligationIds.slice() : [],
      why: Array.isArray(page.why) ? page.why.slice() : [],
      order: index,
    };
  });
}

/**
 * @param {object} input {pages, obligations, profile, budget?, dropped?}
 * @returns {{refused:boolean, code?:string, plan?:object, detail?:object}}
 */
function buildLayoutPlan(input) {
  const profile = input.profile;
  if (!isObj(profile) || !isObj(profile.layout) || !isObj(profile.cache)) {
    throw layoutError('PROFILE_INVALID', 'profile is required for layout');
  }
  const pages = normalizePages(input.pages || []);
  const bySlot = new Map();
  for (const page of pages) {
    if (!bySlot.has(page.slot)) bySlot.set(page.slot, []);
    bySlot.get(page.slot).push(page);
  }
  // 确定性：同槽内按 contentRef 排序，与输入页顺序无关。
  for (const list of bySlot.values()) {
    list.sort((a, b) => compareStr(a.contentRef, b.contentRef) || a.order - b.order);
  }
  const total = isInt(input.budget && input.budget.total, 1) ? input.budget.total : profile.effectiveTokens;
  const reservedOutput = isObj(input.budget) && isInt(input.budget.reservedOutput, 0)
    ? input.budget.reservedOutput : Math.floor(total * 20 / 100);

  const segments = [];
  let pinnedTokens = 0;
  for (const slot of LAYOUT_SLOTS) {
    const list = bySlot.get(slot);
    if (!list || list.length === 0) {
      if (slot !== 'pinned_head') continue;
      // 契约要求 pinned_head 必须存在；无 pinned 内容时保留零 token 段。
      segments.push({
        slot,
        cache: SLOT_META[slot].cache,
        stability: SLOT_META[slot].stability,
        tokens: 0,
        sources: [],
        contentRef: sha256Of([]),
        obligationIds: [],
        why: ['no pinned obligations'],
        positionRisk: 0,
      });
      continue;
    }
    const tokens = list.reduce((sum, page) => sum + page.tokens, 0);
    const sources = Array.from(new Set(list.reduce((acc, page) => acc.concat(page.sources), []))).sort(compareStr);
    const obligationIds = Array.from(new Set(list.reduce((acc, page) => acc.concat(page.obligationIds), []))).sort(compareStr);
    const why = Array.from(new Set(list.reduce((acc, page) => acc.concat(page.why.length ? page.why : [SLOT_META[slot].why]), []))).sort(compareStr);
    if (slot === 'pinned_head') pinnedTokens = tokens;
    segments.push({
      slot,
      cache: SLOT_META[slot].cache,
      stability: SLOT_META[slot].stability,
      tokens,
      sources,
      contentRef: sha256Of(list.map((page) => page.contentRef)),
      obligationIds,
      why,
      positionRisk: Math.min(1000, segments.length * 100),
    });
  }

  const used = segments.reduce((sum, seg) => sum + seg.tokens, 0);
  if (pinnedTokens > total) {
    return {
      refused: true,
      code: 'PINNED_OVER_BUDGET',
      detail: { pinnedTokens, total, reason: 'hard constraints exceed capacity; refuse instead of truncating' },
    };
  }
  if (used > total) {
    return {
      refused: true,
      code: 'BUDGET_EXCEEDED',
      detail: { used, total, reason: 'layout pages exceed capacity; budget pass must omit before layout' },
    };
  }

  const segmentObligations = Array.from(new Set(segments.reduce((acc, seg) => acc.concat(seg.obligationIds), []))).sort(compareStr);
  if (Array.isArray(input.obligations)) {
    const want = Array.from(new Set(input.obligations.map((ob) => typeof ob === 'string' ? ob : ob.id))).sort(compareStr);
    if (JSON.stringify(want) !== JSON.stringify(segmentObligations)) {
      return {
        refused: true,
        code: 'OBLIGATION_MISMATCH',
        detail: { expected: want, actual: segmentObligations },
      };
    }
  }

  const hasPinnedTail = segments.some((seg) => seg.slot === 'pinned_tail');
  const cutoffSlot = hasPinnedTail ? 'pinned_tail' : (segments.some((seg) => seg.slot === 'gaps_omissions') ? 'gaps_omissions' : 'pinned_head');
  const cutoffOrder = LAYOUT_SLOTS.indexOf(cutoffSlot);
  const cacheableTokens = segments
    .filter((seg) => seg.cache === 'cacheable' && LAYOUT_SLOTS.indexOf(seg.slot) <= cutoffOrder)
    .reduce((sum, seg) => sum + seg.tokens, 0);
  const breakpoints = ['bp:after-pinned_head'];
  if (hasPinnedTail) breakpoints.push('bp:after-pinned_tail');

  const dropped = (input.dropped || []).map((item) => {
    if (!isObj(item) || typeof item.ref !== 'string' || DROP_REASONS.indexOf(item.reason) === -1) {
      throw layoutError('DROP_REASON', 'invalid dropped entry');
    }
    return { ref: item.ref, reason: item.reason, recoverable: item.recoverable !== false };
  }).sort((a, b) => compareStr(a.ref, b.ref) || compareStr(a.reason, b.reason));

  const cacheMode = profile.cache.mode;
  const estCacheHitTokens = cacheMode === 'none' ? 0 : cacheableTokens;
  const estCostMult = cacheMode === 'none' ? 1000
    : Math.floor((1000 + (profile.cache.writeMultPermille - 1000) + profile.cache.hitMultPermille));
  const metrics = {
    pinnedPresence: 1000,
    stablePrefixRatio: used > 0 ? Math.floor(cacheableTokens * 1000 / used) : 0,
    positionRisk: 0,
    estCacheHitTokens,
    estCostMult,
    layoutDeterminism: true,
  };
  const plan = {
    schema: LAYOUT_SCHEMA,
    layoutVersion: LAYOUT_VERSION,
    capsuleRef: input.capsuleRef || sha256Of(pages.map((page) => page.contentRef).sort(compareStr)),
    obligations: segmentObligations,
    modelProfile: profile.id,
    budget: { total, reservedOutput, used },
    prefix: {
      cacheableTokens,
      breakpoints,
      hash: sha256Of(segments.map((seg) => ({ slot: seg.slot, tokens: seg.tokens, contentRef: seg.contentRef }))),
    },
    segments,
    dropped,
    metrics,
  };
  const planId = sha256Of(plan);
  return { refused: false, plan: Object.assign({ schema: LAYOUT_SCHEMA, layoutVersion: LAYOUT_VERSION, planId }, plan, { schema: LAYOUT_SCHEMA, layoutVersion: LAYOUT_VERSION }) };
}

module.exports = {
  LAYOUT_SCHEMA,
  LAYOUT_VERSION,
  LAYOUT_SLOTS,
  SLOT_META,
  buildLayoutPlan,
  layoutError,
};
