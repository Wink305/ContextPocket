'use strict';

/**
 * ContextPocket — 3.10 · 重复与冲突提案（`graph-dedupe/v1`）
 *
 * 确定性方案（docs/ROADMAP.md §8.2 P1 / docs/PLAN-3.10.md §7）：
 *   - 分词：Unicode 字母数字（连续段转小写）+ CJK 单字 + 下划线；固定停用词表；
 *   - MinHash：k = 128 个置换，FNV-1a 变体、固定种子，不依赖 crypto 随机；
 *   - LSH：b = 16 带 × r = 8 行，只负责产生候选对；
 *   - 复核：精确 Jaccard + 归一化文本完全相等；
 *   - 输出提案：merge / downgrade / mark-conflict；批准前不写盘。
 *
 * 相同输入产生相同提案集合，顺序也相同。自动合并、自动删除永远不做。
 *
 * 零依赖；不反向 require lib/。
 */

const crypto = require('crypto');

const DEDUPE_SCHEMA = 'graph-dedupe/v1';
const PROPOSAL_SCHEMA = 'dedupe-proposal/v1';
const K_PERMS = 128;
const BANDS = 16;
const ROWS = 8; // BANDS * ROWS === K_PERMS
const CANDIDATE_JACCARD = 0.5;
const MERGE_JACCARD = 0.8;

/** 固定停用词表（不纳入否定词：not / no / 不 / 禁止 等对冲突判定有意义） */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'was', 'were', 'be', 'been',
  'with', 'that', 'this', 'it', 'as', 'by', 'at', 'from', 'but', 'if', 'then', 'so', 'we', 'you', 'they',
  '的', '了', '和', '与', '或', '在', '是', '有', '为', '也', '就', '都', '而', '及', '等', '把', '被',
  '让', '给', '对', '从', '到', '中', '上', '下', '这', '那', '个', '并', '且', '之', '其', '以', '于',
]);

const NEGATION_TOKENS = new Set(['not', 'no', 'never', 'without', 'cannot', 'dont', 'doesnt', 'isnt', '禁止', '勿', '别', '不', '没', '无', '未']);

function compareStrings(a, b) {
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** FNV-1a 32-bit（UTF-8 字节） */
function fnv1a(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 第 i 个置换：固定乘数/加数，只由 i 决定（不随机）。 */
function permute(hash, index) {
  const mixed = Math.imul(hash ^ Math.imul(index + 1, 0x9e3779b1), 0x85ebca6b) >>> 0;
  return (mixed + Math.imul(index + 1, 0xc2b2ae35)) >>> 0;
}

function isCjk(codePoint) {
  return (codePoint >= 0x4e00 && codePoint <= 0x9fff) || (codePoint >= 0x3400 && codePoint <= 0x4dbf);
}

function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch);
}

/** 确定性分词：字母数字/下划线段 + CJK 单字；lowercase；去停用词。 */
function tokenize(text) {
  const input = String(text === undefined || text === null ? '' : text);
  const tokens = [];
  let buffer = '';
  const flush = () => {
    if (!buffer) return;
    const token = buffer.toLowerCase();
    buffer = '';
    if (!STOPWORDS.has(token)) tokens.push(token);
  };
  for (const ch of input) {
    const cp = ch.codePointAt(0);
    if (isCjk(cp)) {
      flush();
      if (!STOPWORDS.has(ch)) tokens.push(ch);
    } else if (isWordChar(ch)) {
      buffer += ch;
    } else {
      flush();
    }
  }
  flush();
  return tokens;
}

function tokenSet(text) {
  return Array.from(new Set(tokenize(text))).sort(compareStrings);
}

function jaccard(aTokens, bTokens) {
  const a = new Set(aTokens);
  const b = new Set(bTokens);
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** 128 维 MinHash 签名（固定置换）。 */
function minhashSignature(tokens) {
  const signature = new Array(K_PERMS).fill(0xffffffff);
  if (tokens.length === 0) return signature;
  const hashes = tokens.map((token) => fnv1a(token));
  for (let i = 0; i < K_PERMS; i++) {
    let min = 0xffffffff;
    for (const hash of hashes) {
      const value = permute(hash, i);
      if (value < min) min = value;
    }
    signature[i] = min;
  }
  return signature;
}

function bandKeys(signature) {
  const keys = [];
  for (let band = 0; band < BANDS; band++) {
    const rows = [];
    for (let row = 0; row < ROWS; row++) rows.push(signature[band * ROWS + row]);
    keys.push('b' + band + ':' + rows.join(','));
  }
  return keys;
}

function normalizeForCompare(text) {
  return String(text === undefined || text === null ? '' : text)
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[。.;；,，!！?？]+$/g, '')
    .trim();
}

function numbersOf(text) {
  return (String(text).match(/\d+(?:\.\d+)?/g) || []).slice().sort(compareStrings);
}

function hasNegation(tokens) {
  return tokens.some((token) => NEGATION_TOKENS.has(token));
}

function proposalId(action, leftId, rightId) {
  return 'dd:' + crypto.createHash('sha256').update(action + '\u0000' + leftId + '\u0000' + rightId, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 对图里的 Claim / K 事件文本产生确定性重复 / 冲突提案。
 *
 * @param {{nodes: object[], edges: object[]}} graph
 * @param {object} [options] { limit?: number }
 * @returns {object} graph-dedupe/v1
 */
function dedupeProposals(graph, options = {}) {
  const nodes = ((graph && graph.nodes) || []).slice().sort((a, b) => compareStrings(a.id, b.id));
  const items = [];
  for (const node of nodes) {
    const isClaim = node.type === 'Claim';
    const isKnowledge = node.type === 'Event' && node.provenance && node.provenance.legacyType === 'K';
    if (!isClaim && !isKnowledge) continue;
    const text = String(node.label || '').trim();
    if (!text) continue;
    const tokens = tokenSet(text);
    if (tokens.length === 0) continue;
    items.push({ id: node.id, type: isClaim ? 'Claim' : 'Knowledge', text, tokens });
  }

  // LSH 候选
  const buckets = new Map();
  for (const item of items) {
    item.signature = minhashSignature(item.tokens);
    for (const key of bandKeys(item.signature)) {
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(item.id);
    }
  }
  const candidatePairs = new Map();
  for (const ids of buckets.values()) {
    if (ids.length < 2) continue;
    const sorted = ids.slice().sort(compareStrings);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        candidatePairs.set(sorted[i] + '\u0000' + sorted[j], [sorted[i], sorted[j]]);
      }
    }
  }

  const byId = new Map(items.map((item) => [item.id, item]));
  const proposals = [];
  const pairs = Array.from(candidatePairs.values()).sort((a, b) => compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]));
  for (const [leftId, rightId] of pairs) {
    const left = byId.get(leftId);
    const right = byId.get(rightId);
    const score = jaccard(left.tokens, right.tokens);
    if (score < CANDIDATE_JACCARD) continue;
    const exact = normalizeForCompare(left.text) === normalizeForCompare(right.text);
    const leftNums = numbersOf(left.text).join(',');
    const rightNums = numbersOf(right.text).join(',');
    const numbersDiffer = leftNums !== rightNums;
    const negationDiffers = hasNegation(left.tokens) !== hasNegation(right.tokens);

    let action;
    let reason;
    // 数字或否定不一致时绝不提议 merge：措辞高度重叠但语义相反，必须人工裁决
    if (numbersDiffer || negationDiffers) {
      action = 'mark-conflict';
      reason = numbersDiffer ? 'overlapping wording but numbers differ' : 'overlapping wording but negation differs';
    } else if (exact || score >= MERGE_JACCARD) {
      action = 'merge';
      reason = exact ? 'normalized text is identical' : 'token Jaccard >= ' + MERGE_JACCARD;
    } else {
      action = 'downgrade';
      reason = 'partial overlap below merge threshold; review priority before merging';
    }

    proposals.push({
      schema: PROPOSAL_SCHEMA,
      id: proposalId(action, left.id, right.id),
      action,
      left: { id: left.id, type: left.type, text: left.text.slice(0, 200) },
      right: { id: right.id, type: right.type, text: right.text.slice(0, 200) },
      jaccard: Math.round(score * 10000) / 10000,
      exact,
      reason,
      requiresApproval: true,
    });
  }
  proposals.sort((a, b) => compareStrings(a.action, b.action) || compareStrings(a.left.id, b.left.id) || compareStrings(a.right.id, b.right.id));

  const counts = { items: items.length, candidates: pairs.length, merge: 0, downgrade: 0, 'mark-conflict': 0, total: proposals.length };
  for (const proposal of proposals) counts[proposal.action] += 1;

  return {
    schema: DEDUPE_SCHEMA,
    derived: true,
    readOnly: true,
    params: { k: K_PERMS, bands: BANDS, rows: ROWS, candidateJaccard: CANDIDATE_JACCARD, mergeJaccard: MERGE_JACCARD },
    counts,
    proposals,
  };
}

function dedupeForPocket(pocketDir, options = {}) {
  const graph = options.graph || require('./graph-store-bridge').loadGraph(pocketDir).graph;
  return dedupeProposals(graph, options);
}

module.exports = {
  DEDUPE_SCHEMA,
  PROPOSAL_SCHEMA,
  K_PERMS,
  BANDS,
  ROWS,
  CANDIDATE_JACCARD,
  MERGE_JACCARD,
  STOPWORDS,
  tokenize,
  tokenSet,
  jaccard,
  minhashSignature,
  bandKeys,
  fnv1a,
  normalizeForCompare,
  dedupeProposals,
  dedupeForPocket,
};