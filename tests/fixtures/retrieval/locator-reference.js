'use strict';

/**
 * `graph-retrieval/v1` 方案 A 的**参考实现**（只服务测试，不进 `lib/`）。
 *
 * 它把 `docs/contracts/graph-retrieval.v1.md` §2.1 的段布局落成可执行的对照物：
 * 黄金向量由它算出来并冻结，M2 的真实实现必须逐条对上。
 *
 * 为什么放在测试侧：如果生产实现 require 这个文件，它就成了「自己证明自己对」，
 * 黄金向量的意义当场归零。M2 只能拿 fixture 里的期望值比对，不能拿这份代码。
 *
 * 字节口径（与契约一致，读多少算多少）：
 *   - 二分每跳读 1 条 page record：24 B；
 *   - 命中页读一次 id 块：12 B × capacity；
 *   - 邻接复用 `graph-store/v1` 的 CSR：8 B 偏移对 + 8 B × degree。
 */

const crypto = require('crypto');

const PAGE_CAPACITY = 64;
const PAGE_RECORD_BYTES = 24;
const ENTRY_BYTES = 12;

function sha256Prefix(id, bytes) {
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, (bytes || 8) * 2);
}

/**
 * 分页定位表。`hashFn` 可注入，只为造碰撞用例：
 * 真实实现里 8 字节前缀相同的两个 id 极难自然出现，测试必须能强制造出来。
 */
function buildLocator(ids, options) {
  const opts = options || {};
  const hashFn = opts.hashFn || ((id) => sha256Prefix(id, 8));
  const capacity = opts.capacity || PAGE_CAPACITY;

  const entries = ids.map((id, ordinal) => ({ id, ordinal, hash: hashFn(id) }));
  // 排序键必须先是 hash 再是完整 id：前缀相同的两条会相邻，页内靠完整 id 分辨。
  entries.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const pages = [];
  for (let start = 0; start < entries.length; start += capacity) {
    const slice = entries.slice(start, start + capacity);
    pages.push({
      firstHash: slice[0].hash,
      lastHash: slice[slice.length - 1].hash,
      entries: slice,
    });
  }
  return { capacity, pages, count: entries.length, hashFn };
}

function bytesForPages(pageCount, capacity) {
  return pageCount * PAGE_RECORD_BYTES + pageCount * capacity * ENTRY_BYTES;
}

/**
 * 精确查找。返回 { status, pageIndex, ordinal, bytesRead }。
 * status: 'hit' | 'missing' | 'ambiguous'
 */
function lookup(locator, id) {
  const capacity = locator.capacity;
  const pages = locator.pages;
  if (pages.length === 0) return { status: 'missing', pageIndex: -1, ordinal: -1, bytesRead: 8 };

  const target = (locator.hashFn || ((id) => sha256Prefix(id, 8)))(id);
  let low = 0;
  let high = pages.length - 1;
  let steps = 0;
  let pageIndex = -1;

  // 二分：找第一个 lastHash >= target 的页（前缀相同也要落进去，不能提前跳过）
  while (low <= high) {
    const mid = (low + high) >> 1;
    steps++;
    if (pages[mid].lastHash < target) low = mid + 1;
    else if (pages[mid].firstHash > target) high = mid - 1;
    else {
      pageIndex = mid;
      break;
    }
  }

  if (pageIndex === -1) {
    return { status: 'missing', pageIndex: -1, ordinal: -1, bytesRead: steps * PAGE_RECORD_BYTES };
  }

  const page = pages[pageIndex];
  const bytesRead = steps * PAGE_RECORD_BYTES + capacity * ENTRY_BYTES;
  const matches = page.entries.filter((entry) => entry.id === id);

  if (matches.length === 0) return { status: 'missing', pageIndex, ordinal: -1, bytesRead };
  if (matches.length > 1) {
    // 同一个 id 出现在多个口袋：只能报歧义，不能挑第一个。
    return { status: 'ambiguous', pageIndex, ordinal: -1, bytesRead, candidates: matches.map((m) => m.ordinal) };
  }
  return { status: 'hit', pageIndex, ordinal: matches[0].ordinal, bytesRead };
}

/** 邻接读取字节数：CSR 偏移对 + 每条出边的目标与类型各 4 B。 */
function adjacencyBytes(degree) {
  return 8 + 8 * degree;
}

/** 定位段总字节数（用于跨规模比较斜率）。 */
function locatorBytes(locator) {
  return bytesForPages(locator.pages.length, locator.capacity);
}

module.exports = {
  PAGE_CAPACITY,
  PAGE_RECORD_BYTES,
  ENTRY_BYTES,
  sha256Prefix,
  buildLocator,
  lookup,
  adjacencyBytes,
  locatorBytes,
};
