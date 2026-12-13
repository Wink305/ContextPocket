'use strict';

/**
 * ContextPocket Lite — 检索（现场扫描路径）
 *
 * 这是从主包 lib/indexer.js 里原样搬出来的「全量扫描」一侧：分词器、文档收集、
 * 命中整形与排序全部逐字一致 —— Lite 没有倒排索引缓存（assets/search-index.json
 * 属于 full 模式），search 永远现场扫描 Markdown 真相源，但匹配语义与主包的
 * `search --no-index` 逐字相同（lite/tests/compat.js 有回归锁盯着这一点）。
 *
 * 被裁掉的另一半（buildIndex / ensureFreshIndex / 索引读写与签名判定）是
 * 「快」的那一侧；Lite 的取舍见 docs/ROADMAP-2.0.md §5。
 *
 * Zero-dependency. Works in Node.js 14+.
 */

const path = require('path');
const fs = require('fs');
const { parseLogText, parseDecisions, parseRequirements, parsePreferences, toPlausibleId, MAX_PLAUSIBLE_ID } = require('./parser');
const { readFileSafe } = require('./core');
const { SESSION_LINE_RE } = require('./constants');

/**
 * Streaming Read（PLAN-3.9 §4.3C）：全局检索要走单遍流式读取。
 * 惰性 require，理由同 query.js —— `status` 这类冷启动命令不该为一个读路径模块付加载成本。
 */
function fastlane() {
  return require('./fastlane');
}

const MAX_DOC_TEXT = 4000; // 非 T 文档存进索引的最大字符数（用于命中后校验/高亮）
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

// ============================================================
// 分词
// ============================================================

/**
 * 分词：拉丁词 + CJK 二字组
 *
 * 中日韩的"整串"不产生词元：一个 run 会被分词器切成 `给搜索加时间分页` 这样一个
 * 不可再分的词元，只有查询与文档里那一串逐字相同时才命中，于是 `search 时间分页`
 * 判为不命中（它的每个二字组都在文档里）。run 的相邻二字组 + 单字 run 足够表达
 * 中文匹配，且仍然保持 AND 语义的连续性判别（查 `分页时间` 需要 `页时`，命不中）。
 * @param {string} text
 * @returns {string[]} 去重后的词元
 */
function tokenize(text) {
  const terms = [];
  if (!text) return terms;

  const lower = String(text).toLowerCase().replace(/\\/g, '/');

  // 拉丁/数字词。分隔符本身（空格、. _ - /）就已经把 "parser.js" 拆成
  // parser + js、"keep-alive" 拆成 keep + alive，所以这里不再二次拆词。
  const words = lower.split(/[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/);
  for (const w of words) {
    if (!w) continue;
    if (CJK_CHAR.test(w)) {
      // 中英混排（"索引v2"：汉字和字母之间没有分隔符，会被切成一整串）——
      // 中文部分交给下面的二字组，拉丁/数字片段仍然要单独成词，否则查 v2 命不中
      for (const frag of w.match(/[a-z0-9]+/g) || []) terms.push(frag);
      continue;
    }
    terms.push(w);
  }

  // CJK 二字组："数据库优化" → 数据 / 据库 / 优化 / 库优
  const runs = lower.match(CJK_RUN) || [];
  for (const run of runs) {
    if (run.length === 1) {
      terms.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      terms.push(run.slice(i, i + 2));
    }
  }

  // 去重
  return [...new Set(terms)];
}

// ============================================================
// 文档收集（真相源 → 索引文档）
// ============================================================

function blockToDoc(block) {
  return {
    type: 'T',
    tId: block.id,
    gist: block.gist || '',
    tags: block.tags || [],
    sections: block.sections || {},
    session: block.session || null,
    archived: !!block.archived,
    when: block.when || null,
  };
}

/**
 * 更正块（`## T<n>-fix · …`）→ FIX 文档。
 * text 带上 fixId 与正文全文：更正块就是要被搜出来的"当前事实"，
 * 搜关键词却命不中更正，等于让人继续读作废的原话。
 * when 取它更正的那轮（targetId）的时间：FIX 自己没有 WHEN 结构行，
 * 它的时间语义就是"这轮的更正发生在被更正轮之后的某个会话里"，
 * 过滤时间窗口时应该把 FIX 和它更正的轮一起放进区间。
 */
function fixToDoc(fix, archived, targetWhen) {
  return {
    type: 'FIX',
    fixId: fix.fixId,
    targetId: fix.targetId,
    gist: fix.gist || '',
    tags: fix.tags || [],
    text: [fix.fixId, ...(fix.body || []), ...Object.values(fix.sections || {}).flat()].join('\n').slice(0, MAX_DOC_TEXT),
    archived: !!archived,
    when: targetWhen || null,
  };
}

/**
 * 从各真相源收集索引文档
 *
 * 3.9 §4.3C 之后这里不再是"先把全部文档装进 Map 再打分"：日志侧走单遍流式读取，
 * 边读边打分，只留下真正命中的文档。ADR / 需求 / 偏好各自是一份小文件，
 * 读一遍就够，没有流式的必要。
 *
 * @param {string} pocketDir
 * @param {object} ctx `{ tokens, prefilter, consider }`
 * @param {object|null} read 读取审计的接收对象
 */
function collectDocs(pocketDir, ctx, read) {
  const consider = ctx.consider;

  // ---- 日志侧：单遍流式（PLAN-3.9 §4.3C）----
  //
  // 之前这里是"两份日志各读一遍 + parseLogText 摊成全部块 + 再遍历打分"。全局检索
  // 确实要看每一块，但不需要**同时**持有每一块：打完分就只剩命中与否，块本身可以扔。
  // 顺序不参与结果 —— 命中的先后由 sortCandidates 的 (score, turn, key) 全序决定。
  //
  // FIX 文档要它更正的那一轮的 WHEN，而那一轮可能在这份文件里的任何位置，
  // 所以按文件记住 `编号 → WHEN`（只有 when，不是整块）；更正块本身很少，
  // 先攒起来，等这一份读完再落成文档。
  const whenByFile = new Map();
  const pendingFixes = [];
  // 同一次扫描里顺带建图：`--expand` 需要的图与检索看的是同一批块，
  // 再读一遍 log.md 只为建图就是"重复加载同一文件"（§4.3C 明确不要）。
  const graphBuilder = ctx.graphBuilder || null;
  const { read: scanRead } = fastlane().streamLog(pocketDir, {
    onBlock(block, file) {
      if (block.when) {
        let byId = whenByFile.get(file);
        if (!byId) { byId = new Map(); whenByFile.set(file, byId); }
        byId.set(block.id, block.when);
      }
      if (graphBuilder) graphBuilder.addBlock(block);
      consider('T' + block.id, blockToDoc(block));
    },
    onFix(fix, file) {
      if (graphBuilder) graphBuilder.addFix(fix);
      pendingFixes.push({ fix, file });
    },
  });
  if (read) Object.assign(read, scanRead);

  // 更正块（T<n>-fix）：key 用 fixId，手写撞名加 @n 后缀，绝不静默丢文档
  // when 取它更正的那轮的时间（targetWhen）：FIX 没有自己的 WHEN 结构行
  const usedFixKeys = new Set();
  for (const entry of pendingFixes) {
    const byId = whenByFile.get(entry.file);
    const targetWhen = byId ? byId.get(entry.fix.targetId) : null;
    let key = entry.fix.fixId;
    let n = 2;
    while (usedFixKeys.has(key)) key = entry.fix.fixId + '@' + n++;
    usedFixKeys.add(key);
    consider(key, fixToDoc(entry.fix, entry.file === 'log-archive.md', targetWhen));
  }

  // ADR
  const decisions = parseDecisions(pocketDir);
  for (const adr of decisions.adrs) {
    const text = [
      adr.title,
      adr.context,
      adr.options,
      adr.decision,
      adr.consequences,
    ].filter(Boolean).join('\n');
    consider('ADR-' + adr.id, {
      type: 'ADR',
      adrId: adr.id,
      title: adr.title,
      createdAt: adr.createdAt,
      supersedes: adr.supersedes || 'none',
      text: text.slice(0, MAX_DOC_TEXT),
    });
  }

  // 需求
  const reqs = parseRequirements(pocketDir);
  for (const r of reqs.items) {
    consider('R' + r.id, {
      type: 'R',
      rId: r.id,
      status: r.status,
      uncertain: r.uncertain,
      text: r.text,
      openedAt: r.openedAt || null,
      completedAt: r.completedAt || null,
      cancelledAt: r.cancelledAt || null,
    });
  }

  // 偏好行
  const prefs = parsePreferences(pocketDir);
  prefs.items.forEach((line, i) => {
    consider('pref:' + i, { type: 'pref', idx: i, text: line });
  });
}

// ============================================================
// 字段权重与命中整形
// ============================================================

function docFields(doc) {
  switch (doc.type) {
    case 'T':
      return [
        [doc.gist, 3],
        [(doc.tags || []).join(' '), 2],
        [Object.values(doc.sections || {}).flat().join('\n'), 1],
      ];
    case 'ADR':
      return [[doc.title, 3], [doc.text, 1]];
    case 'FIX':
      return [
        [doc.gist, 3],
        [(doc.tags || []).join(' '), 2],
        [doc.text, 1],
      ];
    case 'R':
      return [[doc.text, 2]];
    default:
      return [[doc.text, 1]];
  }
}

function normText(s) {
  return String(s || '').toLowerCase().replace(/\\/g, '/');
}

/**
 * `T7` 这样的查询直接命中那一轮，与走不走索引无关
 *
 * 读取审计：这是**精确命中**（§4.3B），在 log.md 找到就不读 log-archive.md ——
 * 同号块本来就会被 log.md 覆盖（mergeLogs 的规则），再读它不可能改变答案。
 * 所以 `complete: false`（确实还有字节没扫）但 `truncated: false`（答案不残缺），
 * 两个字段分开正是为了让这种情形不被误报成截断。
 *
 * @returns {object[]|null} null 表示这不是 id 形式的查询；命中不到该轮时返回空数组
 */
function idShortcutHit(pocketDir, kw, read) {
  const m = kw.match(/^T(\d+)$/i);
  if (!m) return null;
  const tId = parseInt(m[1], 10); // T007 归一到 T7，与文档 key 的写法一致

  const files = ['log.md', 'log-archive.md'];
  const sizes = files.map((file) => {
    try {
      return fs.statSync(path.join(pocketDir, file)).size;
    } catch (e) {
      return null;
    }
  });
  const audit = read || null;
  if (audit) {
    audit.path = 'exact-id';
    audit.totalBytes = sizes.reduce((sum, s) => sum + (s || 0), 0);
    audit.scannedBytes = 0;
    audit.complete = true;
    audit.truncated = false;
    audit.stopReason = 'eof';
    audit.unscanned = [];
    audit.blocksScanned = 0;
    audit.files = [];
  }

  // 只解析命中那一块：按行首定位可信编号===tId 的块头，切到下一个块头，单独解析。
  // session 取决于块前最近的 SESSION 行，回填即可；畸形占位号（超可信上限）按号定位
  // 不可靠，回落逐文件全量解析。与主包 idShortcutHitFromLogs 逐字同源（log.md 优先）。
  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    const content = readFileSafe(path.join(pocketDir, file));
    if (!content) {
      if (audit) audit.files.push({ file, totalBytes: 0, scannedBytes: 0, complete: true, present: false });
      continue;
    }
    if (audit) {
      // 这份文件是整份解码 + 切行的，字节确实都读过了
      audit.scannedBytes += sizes[fi] || 0;
      audit.files.push({ file, totalBytes: sizes[fi] || 0, scannedBytes: sizes[fi] || 0, complete: true, present: true });
    }
    const lines = content.split('\n');
    let startLine = -1;
    for (let i = 0; i < lines.length; i++) {
      const hm = lines[i].match(/^##\s+T(\d+)\s*·/);
      if (hm && toPlausibleId(hm[1]) === tId) { startLine = i; break; }
    }
    let block;
    if (startLine !== -1) {
      let endLine = lines.length;
      for (let i = startLine + 1; i < lines.length; i++) {
        if (/^##\s+T\d/.test(lines[i])) { endLine = i; break; }
      }
      let session = null;
      for (let i = startLine - 1; i >= 0; i--) {
        const sm = lines[i].match(SESSION_LINE_RE);
        if (sm) { session = sm[1]; break; }
      }
      block = parseLogText(lines.slice(startLine, endLine).join('\n')).blocks[0];
      if (block) block.session = session;
    } else if (tId >= 1 && tId <= MAX_PLAUSIBLE_ID) {
      continue; // 可信编号必有同号块头；这份没扫到就看下一份，两份都没有即缺失
    } else {
      block = parseLogText(content).blocks.find((b) => b.id === tId); // 畸形占位号回落
    }
    if (!block) continue;

    if (audit) {
      audit.blocksScanned += 1;
      audit.stopReason = 'id-hit';
      // 后面那几份没读：如实记成未扫描范围，但不算截断（答案已经完整）
      for (let rest = fi + 1; rest < files.length; rest++) {
        const size = sizes[rest] || 0;
        audit.files.push({
          file: files[rest], totalBytes: size, scannedBytes: 0,
          complete: size === 0, present: sizes[rest] !== null, skipped: true,
        });
        if (size > 0) audit.unscanned.push({ file: files[rest], fromByte: 0, toByte: size });
      }
      audit.complete = audit.unscanned.length === 0;
      audit.truncated = false;
    }

    const doc = blockToDoc(block);
    doc.archived = file === 'log-archive.md';
    return [formatDocHit(doc, [{ field: 'gist', text: doc.gist || '' }], 1)];
  }
  return [];
}

/**
 * 排序：分数高在前，同分时 T-block 新近在前，再按 key 字典序。
 * 最后一级是必要的——分页的 offset 必须落在稳定的顺序上，否则同分的两批结果
 * 会在两次请求之间漂移，第 2 页里重复出现第 1 页的条目。
 */
function sortCandidates(candidates, docs) {
  return candidates.slice().sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const da = docs[a.key];
    const db = docs[b.key];
    // FIX 文档按它更正的轮号（targetId）参与新近排序：更正要跟着被更正的那轮走
    const turnOf = (d) => (d && d.type === 'T' ? d.tId : d && d.type === 'FIX' ? d.targetId : -1);
    const ta = turnOf(da);
    const tb = turnOf(db);
    if (tb !== ta) return tb - ta;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

/**
 * 候选 → 结果行：子串校验去噪、高亮、schema 都在这里，只此一份。
 * 两条检索路径（倒排 / 现场扫描）共用，否则同一个关键词会给出不同数量、
 * 不同顺序、甚至不同形状的结果，分页与 --json 消费方都无法自洽。
 */
function shapeHits(docs, candidates, tokens) {
  const rows = [];
  for (const c of sortCandidates(candidates, docs)) {
    const doc = docs[c.key];
    if (!doc) continue;

    const highlights = [];
    let matchCount = 0;
    for (const [text] of docFields(doc)) {
      if (!text) continue;
      const hay = normText(text);
      if (!tokens.some(t => hay.includes(t))) continue;
      matchCount++;
      for (const line of text.split('\n')) {
        const lineNorm = normText(line);
        if (line && tokens.some(t => lineNorm.includes(t))) {
          highlights.push({ field: fieldOf(doc, text), text: line.trim() });
          break;
        }
      }
    }
    if (highlights.length === 0) continue;

    rows.push(formatDocHit(doc, highlights, matchCount));
  }
  return rows;
}

function fieldOf(doc, text) {
  switch (doc.type) {
    case 'T': {
      if (text === doc.gist) return 'gist';
      if ((doc.tags || []).join(' ') === text) return 'tags';
      for (const [section, items] of Object.entries(doc.sections || {})) {
        if (items.join('\n') === text) return section;
      }
      return 'gist';
    }
    case 'ADR':
      return text === doc.title ? 'title' : 'ADR';
    case 'FIX':
      if (text === doc.gist) return 'gist';
      if ((doc.tags || []).join(' ') === text) return 'tags';
      return 'fix';
    default:
      return 'content';
  }
}

function formatDocHit(doc, highlights, matchCount) {
  const base = {
    type: doc.type,
    matchCount,
    highlights: highlights.slice(0, 5),
  };
  switch (doc.type) {
    case 'T':
      return { ...base, id: doc.tId, gist: doc.gist, tags: doc.tags || [], archived: !!doc.archived, when: doc.when || null };
    case 'FIX':
      return { ...base, fixId: doc.fixId, targetId: doc.targetId, gist: doc.gist, tags: doc.tags || [], archived: !!doc.archived, when: doc.when || null };
    case 'ADR':
      return { ...base, adrId: doc.adrId, title: doc.title, createdAt: doc.createdAt };
    case 'R':
      return { ...base, rId: doc.rId, text: doc.text, status: doc.status, uncertain: doc.uncertain, openedAt: doc.openedAt || null };
    default:
      return { ...base, line: doc.text };
  }
}

// ============================================================
// 全量扫描（Lite 唯一的检索路径）
// ============================================================

/**
 * Streaming Read 的廉价预筛：字段只先规范化，不建词元集合。
 *
 * 依据是一个可证明的必要条件：`tokenize` 产出的每个词元都是同一段规范化文本的
 * 子串（CJK 二字组直接是子串；拉丁词是 split 出来的片段；中英混排里的字母数字
 * 片段也是子串）。所以「文档含全部查询词元」必然推出「文档含全部词元的子串」。
 * 反过来，只要有一个词元在文档的任何字段里连子串都不是，这份文档就不可能命中；
 * 这类文档不必分词，直接跳过。
 *
 * 预筛只拒绝本来就命不中的文档，不参与打分：命中判定仍然逐字段比对词元集合，
 * 权重与 score 与全量参考路径逐字一致。`opts.prefilter === false` 关掉预筛即
 * 退回全量参考路径（回归差分见 lite/tests/prefilter.js）。
 */
function prefilterFields(doc) {
  return docFields(doc).map(([text, weight]) => ({
    weight,
    norm: text ? normText(text) : '',
    terms: null,
  }));
}

function fieldsMaybeContain(fields, tokens) {
  for (const term of tokens) {
    let seen = false;
    for (const f of fields) {
      if (f.norm.indexOf(term) !== -1) {
        seen = true;
        break;
      }
    }
    if (!seen) return false;
  }
  return true;
}

function passesSubstringPrefilter(rawFields, tokens) {
  return fieldsMaybeContain(rawFields.map(([text, weight]) => ({
    weight,
    norm: text ? normText(text) : '',
  })), tokens);
}

/**
 * 全量扫描：不读索引文件，直接从 markdown 真相源现场分词。
 *
 * 与主包 lib/indexer.js 的 scanAll 严格同一套语义（同一个 tokenize、同样的分词
 * AND、同一份 shapeHits 与排序），所以 Lite 的 search 与主包的 `search --no-index`
 * 必然给出数量、顺序、形状都相同的结果 —— compat.js 的回归锁盯的就是这个。
 *
 * 3.9 §4.3C：日志侧改成**单遍流式**。这不改变任何一条命中判据，只改变"什么时候
 * 可以扔掉一块"——打完分就只剩命中与否，块本身不必留到最后。排序是全局的
 * （分数 + 轮号 + key 全序），所以**不能**在凑够 limit 条时就停：那样 top-N 是假的。
 * 扫描一定走完，limit 只截输出。
 *
 * @param {string} pocketDir
 * @param {string} keyword
 * @param {object} [opts]
 * @param {false} [opts.prefilter] 传 false 关闭廉价预筛，走全量参考路径
 * @param {object} [opts.read] 传入一个对象即接收读取审计（扫描完成 / 截断 / 未扫描范围）
 * @param {object} [opts.graphBuilder] 传入图累加器即在同一遍扫描里顺带建图（--expand 用）
 * @returns {object[]}
 */
function scanAll(pocketDir, keyword, opts = {}) {
  const kw = String(keyword || '').trim();
  const audit = opts.read || null;

  if (!kw) {
    if (audit) assignRead(audit, { path: 'none', stopReason: 'empty-query' });
    return [];
  }

  // Exact T-id lookups only need the turn logs. Avoid parsing unrelated decision,
  // requirement and preference documents for this common shortcut.
  const shortcut = idShortcutHit(pocketDir, kw, audit);
  if (shortcut !== null) return shortcut;

  const tokens = tokenize(kw);
  if (tokens.length === 0) {
    if (audit) assignRead(audit, { path: 'none', stopReason: 'empty-query' });
    return [];
  }

  const prefilter = opts.prefilter !== false;
  const candidates = [];
  const byKey = {};

  /**
   * 一份文档 → 候选（命中才留）。判据与旧版逐字一致：词元 AND、字段权重取最高、
   * 预筛只是先拒掉必然不命中的文档，不参与打分。
   */
  const consider = (key, doc) => {
    const fields = prefilterFields(doc);
    if (prefilter && !fieldsMaybeContain(fields, tokens)) return;

    let score = 0;
    for (const term of tokens) {
      let best = 0;
      for (const f of fields) {
        if (f.weight <= best) continue;
        // 子串检查是词元集合的廉价必要条件：不包含该子串的字段不可能含该词元，
        // 也就不必为它分词。命中仍以词元集合为准，权重与全量路径一致。
        if (f.norm.indexOf(term) === -1) continue;
        if (f.terms === null) f.terms = f.norm ? new Set(tokenize(f.norm)) : new Set();
        if (f.terms.has(term)) best = f.weight;
      }
      if (best === 0) return;
      score += best;
    }
    candidates.push({ key, score });
    byKey[key] = doc;
  };

  collectDocs(pocketDir, { consider, graphBuilder: opts.graphBuilder || null }, audit);

  return shapeHits(byKey, candidates, tokens);
}

/** 把读取审计补成统一形状（空查询等没有真正扫描的情形用）。 */
function assignRead(target, overrides) {
  const base = {
    path: 'none',
    totalBytes: 0,
    scannedBytes: 0,
    complete: true,
    truncated: false,
    stopReason: 'empty-query',
    unscanned: [],
    blocksScanned: 0,
    files: [],
  };
  for (const key of Object.keys(base)) target[key] = base[key];
  Object.assign(target, overrides);
  return target;
}

module.exports = {
  scanAll,
  tokenize,
  passesSubstringPrefilter,
};
