'use strict';

/**
 * Xi Fast Lane（3.9 M1）
 *
 * 目的：让追加不再为了写一个块而把整份 log.md 读三遍、再整份重写一遍。
 * 现在的 `appendLogBlock` 走的是：`parseLog()` 全文读 + `readTextRequired()` 再读一遍
 * + `writeAtomic()` 整份重写 + `updateIndexHeader()` 里又一次 `parseLog()`。
 * 日志越长，写一个块的成本越高——而写入是最热的路径。
 *
 * 本模块只回答两个问题，回答不了就明确说"不知道"，由调用方退回完整校验：
 *   1. 下一个 T 号是多少（只读文件尾部）；
 *   2. log.md 当前属于哪个 SESSION 日期（只读文件尾部）。
 *
 * 为什么敢只读尾部：写入侧永远把新块追加在末尾，所以 `## T<n>` 的最大编号必然在尾部；
 * `--- SESSION:` 同理。这是写入侧的**不变量**，不是对任意文件的假设——手改坏的文件
 * 由 `verify` 负责报，本模块只在拿不准时退回全文。
 *
 * 明确不做的事：
 *   - 不解析块内容（那是 parser 的活，且解析全文与"只要下一个编号"是两件事）；
 *   - 不改写既有字节（追加就是追加，零派生写盘）；
 *   - 不在结构可疑时硬猜（尾部没有标题、没有 SESSION、文件不以换行结尾 → 一律退回）。
 *
 * 崩溃语义：`appendFileSync` 是单次追加，不是 `writeAtomic` 的 tmp+rename。
 * 进程在追加中途死掉，尾部会留下一个不完整的块。下一次 append 的尾部检查会因为
 * "最后一块没有正常收尾"而退回全文路径，`verify` 也会把这个块报出来。
 * 这是用「O(块大小) 写入」换「O(文件大小) 重写」时必须写明的代价。
 */

const fs = require('fs');
const path = require('path');
const { SESSION_LINE_RE } = require('./constants');
const { readText } = require('./io');
// 切片仍然交给同一个 parser：这里只做"切哪一段"，不做"怎么理解一段"。
const parser = require('./parser');
const parseTags = parser.parseTags;

/** 尾部窗口：64 KiB 足够装下几十个块，且远小于任何"值得优化"的日志。 */
const FAST_TAIL_BYTES = 64 * 1024;

const T_HEADING_RE = /^##\s+T(\d+)\s*·/;
const FIX_HEADING_RE = /^##\s+T(\d+)-fix\s*·/;
const SECTION_HEADING_RE = /^###\s/;

function readRange(filePath, start, length) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 读文件尾部。
 * 截断时丢掉第一行残片：起始偏移可能落在多字节字符中间，`toString` 会把那一行
 * 变成替换字符——留着它只会让"最后一行"的判断变脏，而它本来也不是完整的一行。
 *
 * @param {string} filePath
 * @param {number} [maxBytes]
 * @returns {{text: string, totalBytes: number, scannedBytes: number, truncated: boolean, endsWithNewline: boolean}}
 */
function readTail(filePath, maxBytes) {
  const limit = maxBytes || FAST_TAIL_BYTES;
  const totalBytes = fs.statSync(filePath).size;
  const start = Math.max(0, totalBytes - limit);
  const buffer = readRange(filePath, start, totalBytes - start);
  const truncated = start > 0;

  let text = buffer.toString('utf8');
  if (truncated) {
    const firstBreak = text.indexOf('\n');
    text = firstBreak === -1 ? '' : text.slice(firstBreak + 1);
  }

  return {
    text,
    totalBytes,
    scannedBytes: buffer.length,
    truncated,
    endsWithNewline: totalBytes > 0 && buffer.length > 0 && buffer[buffer.length - 1] === 0x0a,
  };
}

/** 尾部最后一个 `## T<n> ·` 标题；返回编号与它在 text 里的行号。 */
function lastHeading(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(T_HEADING_RE);
    if (match) {
      const id = parseInt(match[1], 10);
      if (Number.isFinite(id) && id > 0) return { tId: id, line: i, maxInTail: maxHeadingIn(lines) };
    }
  }
  return null;
}

function maxHeadingIn(lines) {
  let max = 0;
  for (const line of lines) {
    const match = line.match(T_HEADING_RE);
    if (!match) continue;
    const id = parseInt(match[1], 10);
    if (Number.isFinite(id) && id > max) max = id;
  }
  return max;
}

/** 尾部最后一个 SESSION 日期。 */
function lastSessionDate(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = lines[i].match(SESSION_LINE_RE);
    if (match) return match[1];
  }
  return null;
}

/**
 * 判断能否走快路径。返回 `{ ok: true, ... }` 或 `{ ok: false, reason }`。
 *
 * 退回条件（任一命中就走全文）：
 *   - 文件不存在 / 为空；
 *   - 文件小于窗口（全文读本来就便宜，没必要为省这点而多一条路径）；
 *   - 尾部没有任何 `## T<n> ·` 标题；
 *   - 文件不以换行结尾（上一次写入可能被打断）；
 *   - 尾部被截断但没看到 SESSION 行（无法判断"今天是不是新的一天"，多写一条分隔线
 *     或漏写一条都是可见的行为差异）；
 *   - 尾部最后一块的编号不是尾部最大值（编号非单调，说明文件被手改过）。
 *
 * @param {string} pocketDir
 * @returns {object}
 */
function planAppend(pocketDir) {
  // 回滚开关（PLAN-3.9 §12）：`CP_LITE_FAST=0` 让 append 整体退回 3.8 的全量路径，
  // 数据不变、结果不变，只是慢。发版出问题时的第一根拉杆。
  if (String(process.env.CP_LITE_FAST || '') === '0') return { ok: false, reason: 'disabled by CP_LITE_FAST=0' };

  const logPath = path.join(pocketDir, 'log.md');
  let stat;
  try {
    stat = fs.statSync(logPath);
  } catch (e) {
    return { ok: false, reason: 'log.md missing' };
  }
  if (stat.size < FAST_TAIL_BYTES) return { ok: false, reason: 'file smaller than the window' };

  const tail = readTail(logPath);
  if (!tail.endsWithNewline) return { ok: false, reason: 'log.md does not end with a newline' };

  const heading = lastHeading(tail.text);
  if (!heading) return { ok: false, reason: 'no T heading in the tail' };
  if (heading.tId !== heading.maxInTail) {
    return { ok: false, reason: 'T numbering is not monotonic in the tail' };
  }

  const sessionDate = lastSessionDate(tail.text);
  if (tail.truncated && !sessionDate) return { ok: false, reason: 'no SESSION line in the tail' };

  return {
    ok: true,
    tId: heading.tId,
    latestT: heading.maxInTail,
    sessionDate,
    totalBytes: tail.totalBytes,
    scannedBytes: tail.scannedBytes,
  };
}

/**
 * 追加一个块。调用方必须先拿到 `planAppend().ok === true`。
 *
 * 单次 `appendFileSync`：块内容一次性写进去，不做逐行写，也不碰既有字节。
 * 返回实际写入字节数，供调用方核对。
 *
 * @param {string} pocketDir
 * @param {string} blockContent 以 `\n` 结尾的块文本
 * @returns {{bytesWritten: number, totalBytes: number}}
 */
function appendBlock(pocketDir, blockContent) {
  const logPath = path.join(pocketDir, 'log.md');
  const buffer = Buffer.from(blockContent, 'utf8');
  fs.appendFileSync(logPath, buffer);
  return { bytesWritten: buffer.length, totalBytes: fs.statSync(logPath).size };
}

/**
 * 从文件头部读第一个 `## T<n>` 编号，供 index.md 的 `T<first>–T<last>` 使用。
 *
 * 为什么不能沿用 `parseLog().firstT`：那是又一次全文解析，会把快路径省下的钱当场花掉。
 * 头部窗口找不到编号（例如归档把前段搬空、或文件开头就是超长前言）就返回 null，
 * 由调用方决定退回全文。
 *
 * @param {string} pocketDir
 * @param {number} [maxBytes]
 * @returns {number|null}
 */
function firstTFromHead(pocketDir, maxBytes) {
  const logPath = path.join(pocketDir, 'log.md');
  let stat;
  try {
    stat = fs.statSync(logPath);
  } catch (e) {
    return null;
  }
  if (stat.size === 0) return 0;
  const limit = Math.min(maxBytes || FAST_TAIL_BYTES, stat.size);
  const text = readRange(logPath, 0, limit).toString('utf8');
  for (const line of text.split('\n')) {
    const match = line.match(T_HEADING_RE);
    if (!match) continue;
    const id = parseInt(match[1], 10);
    if (Number.isFinite(id) && id > 0) return id;
  }
  return null;
}

// ============================================================
// 读取侧（3.9 M1）
// ============================================================
//
// 读路径的成本不在"读字节"，在"把文本变成块对象"：5 MB / 3.4 万块的日志，
// `parseLogAll` 要 646 ms，而把同样的 5 MB 读进内存只要十几毫秒。所以快路径
// 省的是**解析**，不是 I/O —— 这也是为什么它叫块局部性，而不是缓存。
//
// 三条读路径共用同一份结构索引：一次扫描只认三类行（SESSION 分隔线、`## T<n>`
// 标题、`## T<n>-fix` 标题），不建块对象、不解析小节。之后按需切片，把切片交给
// **同一个** `parseLogText` —— 不另写一个解析器。这一条是硬约束：两套解析器对
// 同一个文件的理解决不可能长期一致，而 compat 套件比的是最终块对象。
//
// 切片解析需要补两样东西，都在这里补，parser 不知道快路径存在：
//   - `startLine`：切片内的行号 + 切片起始行号
//   - `session`：结构索引里"该行之前最后一个 SESSION 日期"

/**
 * 一次结构扫描。
 *
 * 逐行走 `indexOf('\n')` 而不是 `text.split('\n')`：3.4 万块的日志有 38 万行，
 * 切成字符串数组会先分配 38 万个对象，而其中只有 1% 是结构行。这里只在首字符
 * 是 `#` 或 `-` 时才切一段出来跑正则。
 *
 * @param {string} text
 * @returns {{marks: object[], headings: object[], fixes: object[], sessions: object[]}}
 *   `marks` 按出现顺序包含三类标记；`headings` / `fixes` / `sessions` 是同一批
 *   对象的分类视图，供"只要块标题"的调用方直接取。
 */
function scanStructure(text) {
  const marks = [];
  const headings = [];
  const fixes = [];
  const sessions = [];

  let lineStart = 0;
  let line = 0;
  const len = text.length;

  while (lineStart <= len) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? len : nl;
    const first = text.charCodeAt(lineStart);

    if (first === 35 /* '#' */) {
      const raw = text.slice(lineStart, lineEnd);
      const fixMatch = raw.match(FIX_HEADING_RE);
      if (fixMatch) {
        const mark = { kind: 'fix', id: parseInt(fixMatch[1], 10), offset: lineStart, line, text: raw, tags: parseTags(raw) };
        mark.index = marks.length;
        marks.push(mark);
        fixes.push(mark);
      } else {
        const match = raw.match(T_HEADING_RE);
        if (match) {
          const mark = { kind: 't', id: parseInt(match[1], 10), offset: lineStart, line, text: raw, tags: parseTags(raw) };
          mark.index = marks.length;
          marks.push(mark);
          headings.push(mark);
        }
      }
    } else if (first === 45 /* '-' */ && text.startsWith('--- SESSION:', lineStart)) {
      const raw = text.slice(lineStart, lineEnd);
      const match = raw.match(SESSION_LINE_RE);
      if (match) {
        const mark = { kind: 'session', date: match[1], offset: lineStart, line };
        mark.index = marks.length;
        marks.push(mark);
        sessions.push(mark);
      }
    }

    if (nl === -1) break;
    lineStart = nl + 1;
    line++;
  }

  return { marks, headings, fixes, sessions };
}

/** 从 `marks[fromIndex]` 之后找第一个指定类型的标记。 */
function nextMarkOfKind(marks, fromIndex, kinds) {
  for (let i = fromIndex + 1; i < marks.length; i++) {
    if (kinds.indexOf(marks[i].kind) !== -1) return marks[i];
  }
  return null;
}

/**
 * 某个块在文本里的结束偏移。
 *
 * 两个边界不一样，各有各的用处：
 *   - **解析边界**认下一个 T / fix 标题。`parseLogText` 遇到 `## T<n>-fix` 会先
 *     收掉当前块，切片按同一规则才不会解析出不同的块。
 *   - **原文边界**只认下一个 `## T<n> ·` 标题与 SESSION 分隔线 —— 这是
 *     `rawBlockText` 的规则，它的正则 `/^##\s+T\d+\s*·/` 匹配不上 `## T1-fix ·`
 *     （`T1` 后面跟着 `-fix`，不是 `·`）。于是**更正块会留在被更正轮的 rawText 里**。
 *     这是 3.8 既有的输出，快路径不能自作主张把它切掉：recall 打印的原文
 *     必须逐字相同，哪怕那段文字读起来像是多带的。
 */
function parseBoundary(marks, mark) {
  const next = nextMarkOfKind(marks, mark.index, ['t', 'fix']);
  return next ? next.offset : Infinity;
}

function rawBoundary(marks, mark) {
  const next = nextMarkOfKind(marks, mark.index, ['t', 'session']);
  return next ? next.offset : Infinity;
}

/** 该行之前（含该行）最后一个 SESSION 日期；没有就是 null。 */
function sessionAt(sessions, line) {
  let lo = 0;
  let hi = sessions.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sessions[mid].line <= line) {
      found = sessions[mid].date;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * 解析一段切片。
 *
 * 切片从块标题开始，因此看不到"这一块属于哪个会话"。**不能**在解析完再补
 * `block.session`：`finalizeBlock` 已经用 session 派生过 `eventId`（legacy 身份 =
 * gist + when + session + sections 的哈希），事后改字段只会让身份和内容对不上 ——
 * 快慢两路给出不同的 `evt_…`，而它们本该是同一个事件。
 *
 * 所以补在解析**之前**：给切片前面垫一行合成的 SESSION 分隔线，parser 自己就能
 * 算出会话与身份，然后把这垫出来的一行从行号里减掉。
 */
function parseSlice(slice, startLine, sessionDate) {
  const prefix = sessionDate ? '--- SESSION: ' + sessionDate + ' ---\n' : '';
  const parsed = parser.parseLogText(prefix + slice);
  const shift = startLine - (prefix ? 1 : 0);
  for (const block of parsed.blocks) {
    block.startLine += shift;
  }
  for (const fix of parsed.fixBlocks) {
    fix.startLine += shift;
  }
  return parsed;
}

/** 读一份日志的文本与字节数（与 parseLogAll 用同一个规范化读取器）。 */
function readLogText(pocketDir, file) {
  const filePath = path.join(pocketDir, file);
  const text = readText(filePath);
  if (text === null || text === undefined) return { text: '', totalBytes: 0, present: false };
  let totalBytes = 0;
  try {
    totalBytes = fs.statSync(filePath).size;
  } catch (e) {
    totalBytes = Buffer.byteLength(text, 'utf8');
  }
  return { text, totalBytes, present: true };
}

/** 结构索引 + 一份文件。 */
function indexLog(pocketDir, file) {
  const read = readLogText(pocketDir, file);
  const structure = read.present ? scanStructure(read.text) : { marks: [], headings: [], fixes: [], sessions: [] };
  return { file, text: read.text, totalBytes: read.totalBytes, present: read.present, structure };
}

/**
 * 在一个已经索引过的文件里，把某个标记对应的块解析出来。
 * @returns {object|null}
 */
function parseMark(index, mark) {
  const end = Math.min(parseBoundary(index.structure.marks, mark), index.text.length);
  const slice = index.text.slice(mark.offset, end);
  const sessionDate = sessionAt(index.structure.sessions, mark.line);
  const parsed = parseSlice(slice, mark.line, sessionDate);
  const block = parsed.blocks[0] || null;
  return { block, parsed, end, slice };
}

/**
 * 窗口读取（Tail Read）：只解析这一页的块。
 *
 * 名字里的 tail 说的是"从日志的某个位置往后切一段"，不是"只读文件尾部"：
 * `recall` 的窗口模式按编号升序列出，`--offset 0` 给的是最早那几轮，不是最近那几轮。
 * 快路径省下来的不是 I/O（结构索引仍然要扫全文件才数得准 `total`），而是
 * **不把整份日志变成 3 万个块对象**去显示 5 行。
 *
 * `total` 必须全量数一遍 —— CLI 会把它印出来（"Recall: 34383 turns"），
 * 拿近似值糊过去就是撒谎；而数标题比建块便宜一个量级。
 *
 * 归档文件也扫，因为 `parseLogAll` 把两份合并后按编号排序：万一归档里躺着一条
 * 编号更大的块，窗口就该包含它。live 覆盖 archived（mergeLogs 的规则）。
 *
 * @param {string} pocketDir
 * @param {{limit: number|null, offset: number}} opts
 * @returns {object} `{ ok, rows, total, read }` 或 `{ ok: false, reason }`
 */
function readTurns(pocketDir, opts = {}) {
  // 与 planAppend 同一根拉杆：`CP_LITE_FAST=0` 让整条快车道退回 3.8 的全量路径。
  // 放在这里而不是每个调用方各判一次，是为了"整体退回"真的只有一个开关。
  if (String(process.env.CP_LITE_FAST || '') === '0') return { ok: false, reason: 'disabled by CP_LITE_FAST=0' };

  // T 号窗口只用到编号，编号在结构索引里就有；日期窗口要每一轮的 WHEN，
  // 那就必须把每一块都解析出来，交给全文路径。
  if (opts.fromDate != null || opts.toDate != null) {
    return { ok: false, reason: 'a date window needs every block\'s WHEN' };
  }

  const live = indexLog(pocketDir, 'log.md');
  if (!live.present) return { ok: false, reason: 'log.md missing' };

  const archived = indexLog(pocketDir, 'log-archive.md');

  // 编号 → 归属。live 后写，覆盖 archived，与 mergeLogs 的 Map 一致。
  const owner = new Map();
  for (const mark of archived.structure.headings) owner.set(mark.id, { index: archived, mark });
  for (const mark of live.structure.headings) owner.set(mark.id, { index: live, mark });

  const ids = [...owner.keys()].sort((a, b) => a - b);

  // T 号窗口：闭区间，判据与 filterByTime 逐字相同（只比编号，不看 WHEN）
  const sinceT = typeof opts.sinceT === 'number' ? opts.sinceT : null;
  const untilT = typeof opts.untilT === 'number' ? opts.untilT : null;
  const inWindow = (sinceT === null && untilT === null)
    ? ids
    : ids.filter((id) => (sinceT === null || id >= sinceT) && (untilT === null || id <= untilT));
  const total = inWindow.length;

  const offset = Math.max(0, Number(opts.offset) || 0);
  const limit = opts.limit === null || opts.limit === undefined ? null : Math.max(0, Number(opts.limit) || 0);
  const wantedIds = limit === null ? inWindow.slice(offset) : inWindow.slice(offset, offset + limit);

  const rows = [];
  for (const id of wantedIds) {
    const spot = owner.get(id);
    const parsed = parseMark(spot.index, spot.mark);
    if (!parsed.block) return { ok: false, reason: 'T' + id + ' did not parse as a block' };
    rows.push({
      type: 'T',
      id: parsed.block.id,
      gist: parsed.block.gist || '',
      tags: parsed.block.tags || [],
      session: parsed.block.session || null,
      when: parsed.block.when || null,
      archived: spot.index.file === 'log-archive.md',
    });
  }

  const totalBytes = live.totalBytes + archived.totalBytes;
  return {
    ok: true,
    rows,
    total,
    read: {
      path: 'window',
      totalBytes,
      // 两份文件都完整扫过结构：答案覆盖整个口袋，不是一段有界窗口的推断。
      scannedBytes: totalBytes,
      complete: true,
      truncated: false,
      parsedBlocks: rows.length,
    },
  };
}

/**
 * Exact Read：单轮。
 *
 * 返回 `logData` 是为了让调用方原样喂给 `correctionsFor()` —— 更正判定要看
 * 全部更正块，所以这里把所有 fix 块与所有带 `[correction]` 标签的块都解析出来，
 * 只解析这些，不解析其余三万块。
 *
 * @param {string} pocketDir
 * @param {number} tId
 * @returns {object} `{ ok, block, rawText, source, logData, read }` 或 `{ ok: false, reason }`
 */
function readExact(pocketDir, tId) {
  if (String(process.env.CP_LITE_FAST || '') === '0') return { ok: false, reason: 'disabled by CP_LITE_FAST=0' };

  const live = indexLog(pocketDir, 'log.md');
  const archived = indexLog(pocketDir, 'log-archive.md');
  const files = [live, archived];

  // 编号不可信的块一律退回全文：`parseLogText` 会把畸形编号重编到
  // MALFORMED_ID_BASE 之后的连续号段，切片解析出来的号段和全文解析对不上。
  if (parser.toPlausibleId(String(tId)) === null) {
    return { ok: false, reason: 'T' + tId + ' is not a plausible id' };
  }

  // 同一个编号在同一份文件里出现两次：`find` 取第一条、`mergeLogs` 的 Map 取最后一条，
  // 两条路径对"哪一块才是 T<n>"的理解会分叉。这种文件交给全文路径。
  const seen = new Map();
  for (const index of files) {
    for (const mark of index.structure.headings) {
      const key = index.file + '#' + mark.id;
      if (seen.has(key)) return { ok: false, reason: 'duplicate T' + mark.id + ' in ' + index.file };
      seen.set(key, mark);
    }
  }

  // live 优先（mergeLogs 里 live 覆盖 archived）
  let target = null;
  for (const index of files) {
    const mark = index.structure.headings.find((m) => m.id === tId);
    if (mark) {
      target = { index, mark };
      break;
    }
  }
  if (!target) return { ok: false, reason: 'T' + tId + ' not found' };

  const parsed = parseMark(target.index, target.mark);
  if (!parsed.block) return { ok: false, reason: 'T' + tId + ' did not parse as a block' };

  const block = parsed.block;
  block.source = target.index.file;
  block.archived = target.index.file === 'log-archive.md';

  // rawText 的边界比解析边界更窄（还认 SESSION 分隔线），且首尾要 trim ——
  // 与 rawBlockText 逐字同规则，否则 recall 打印出来的原文会多一行或少一行。
  const rawEnd = Math.min(rawBoundary(target.index.structure.marks, target.mark), target.index.text.length);
  const rawText = target.index.text.slice(target.mark.offset, rawEnd).trim();

  // 更正：全部 fix 块 + 全部 [correction] 块，两份文件都算
  const blocks = [block];
  const fixBlocks = [];
  let parsedBlocks = 1;
  for (const index of files) {
    for (const mark of index.structure.fixes) {
      const one = parseMark(index, mark);
      if (one.parsed.fixBlocks.length > 0) {
        for (const fix of one.parsed.fixBlocks) {
          fix.source = index.file;
          fixBlocks.push(fix);
        }
        parsedBlocks++;
      }
    }
    for (const mark of index.structure.headings) {
      if (mark.id === tId) continue;
      const isCorrection = (mark.tags || []).some((t) => String(t).toLowerCase() === 'correction');
      if (!isCorrection) continue;
      const one = parseMark(index, mark);
      if (!one.block) continue;
      one.block.source = index.file;
      one.block.archived = index.file === 'log-archive.md';
      blocks.push(one.block);
      parsedBlocks++;
    }
  }

  const totalBytes = live.totalBytes + archived.totalBytes;
  return {
    ok: true,
    block,
    rawText,
    source: target.index.file,
    logData: { blocks, fixBlocks },
    read: {
      path: 'exact',
      totalBytes,
      scannedBytes: totalBytes,
      complete: true,
      truncated: false,
      parsedBlocks,
    },
  };
}

module.exports = {
  FAST_TAIL_BYTES,
  readTail,
  lastHeading,
  lastSessionDate,
  planAppend,
  appendBlock,
  firstTFromHead,
  // 读取侧（3.9 M1）：结构索引 + Tail / Exact 两条读路径
  scanStructure,
  readTurns,
  readExact,
  readLogText,
};
