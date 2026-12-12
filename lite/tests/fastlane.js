'use strict';

/**
 * Xi Fast Lane（3.9 M1）测试
 *
 * 快路径的唯一正当性标准是：**结果与全量参考路径逐字节相同**。所以这里不测"快不快"，
 * 只测"是不是同一份结果"——性能由 M0 的夹具与 M2 的基准负责，正确性由这里负责。
 *
 * 每个用例都准备两个逐字节相同的口袋：一个走快路径，一个用 `CP_LITE_FAST=0` 强制走
 * 3.8 的全量路径，然后比对 log.md 与 index.md 的字节。
 *
 * 夹具为什么直接写文件而不是反复 append：用 append 把日志养到 400 KiB 是 O(n²) 的
 * 写入量（每次全量重写），光造夹具就要几十 MB I/O，而这里要测的是"读多少"，不是
 * "写多快"。直接铺一份结构合法的长日志，两个口袋各拷一份，起点天然一致。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makeLitePocket, readPocketFile, writePocketFile } = require('./harness');

const writer = require(path.join(__dirname, '..', 'lib', 'writer'));
const fastlane = require(path.join(__dirname, '..', 'lib', 'fastlane'));

/** 目标体积取 6 倍窗口：既让快路径够格，也让 `scanned < total / 4` 这句断言有真实余量。 */
const TARGET_BYTES = 6 * fastlane.FAST_TAIL_BYTES;

/** 一段 SESSION 里放多少个块。真实口袋是一天一段，这里压到 40 个，保证尾部窗口里一定有分隔线。 */
const BLOCKS_PER_SESSION = 40;

/** 夹具里的"上一次开工日期"。取一个远古日期，让每次 append 都走"要补分隔线"这条分支。 */
const PAST_DATE = '2000-01-01';

function blockText(id) {
  return '## T' + id + ' · fast lane fixture #' + id + ' · [test]\n' +
    '--- WHEN: 2026-11-15 09:00 → 2026-11-15 10:00 ---\n' +
    '\n' +
    '### User\n' +
    '- 请记录第 ' + id + ' 轮\n' +
    '\n' +
    '### Action\n' +
    '- 写 log.md 的第 ' + id + ' 块\n' +
    '- 校验块内小节的顺序\n' +
    '\n';
}

/**
 * 铺一份结构合法的长日志：bootstrap 写的头部原样保留，后面接 SESSION 分隔线与 T 块。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {number} [options.bytes] 目标体积
 * @param {string} [options.sessionDate] 每个 SESSION 分隔线的日期
 * @returns {{blocks: number, bytes: number}}
 */
function buildLog(pocketDir, options = {}) {
  const targetBytes = options.bytes || TARGET_BYTES;
  const sessionDate = options.sessionDate || PAST_DATE;

  const head = readPocketFile(pocketDir, 'log.md').replace(/\n+$/, '') + '\n';
  let out = head;
  let id = 1;
  let sinceSession = BLOCKS_PER_SESSION;

  while (out.length < targetBytes) {
    if (sinceSession >= BLOCKS_PER_SESSION) {
      out += '\n--- SESSION: ' + sessionDate + ' ---\n\n';
      sinceSession = 0;
    }
    out += blockText(id);
    id++;
    sinceSession++;
  }

  writePocketFile(pocketDir, 'log.md', out);
  return { blocks: id - 1, bytes: out.length };
}

/** 建两个内容逐字节相同的口袋。 */
function twinPockets(tag, options) {
  const fast = makeLitePocket(tag + '-fast').pocketDir;
  const slow = makeLitePocket(tag + '-slow').pocketDir;
  const meta = buildLog(fast, options);
  buildLog(slow, options);
  assert.strictEqual(readPocketFile(fast, 'log.md'), readPocketFile(slow, 'log.md'),
    'the two fixtures must start byte-identical');
  return { fast, slow, meta };
}

function withFast(value, fn) {
  const previous = process.env.CP_LITE_FAST;
  process.env.CP_LITE_FAST = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.CP_LITE_FAST;
    else process.env.CP_LITE_FAST = previous;
  }
}

function newBlock(tag, index) {
  return {
    gist: 'fast lane ' + tag + ' #' + index,
    tags: ['test'],
    user: ['请记录第 ' + index + ' 轮'],
    action: ['写 log.md 的第 ' + index + ' 块'],
    when: '2026-11-15 09:00 → 10:00',
  };
}

// ============================================================
// 等价性：快路径 = 全量路径
// ============================================================

test('fast lane: a fast append writes exactly the same bytes as the full path', () => {
  const { fast, slow, meta } = twinPockets('bytes');
  assert.ok(meta.bytes >= TARGET_BYTES, 'the fixture must reach the target size, got ' + meta.bytes + ' bytes');

  const fastResult = writer.appendLogBlock(fast, newBlock('a', 1));
  const slowResult = withFast('0', () => writer.appendLogBlock(slow, newBlock('a', 1)));

  assert.strictEqual(fastResult.appendPath, 'fast', 'a grown log must take the fast path');
  assert.strictEqual(slowResult.appendPath, 'full', 'CP_LITE_FAST=0 must take the full path');
  assert.strictEqual(fastResult.tId, slowResult.tId, 'both paths must agree on the next T id');
  assert.strictEqual(fastResult.tId, meta.blocks + 1, 'the next T id must follow the last fixture block');
  assert.strictEqual(readPocketFile(fast, 'log.md'), readPocketFile(slow, 'log.md'),
    'fast append must be byte-identical to the full rewrite');
  assert.strictEqual(readPocketFile(fast, 'index.md'), readPocketFile(slow, 'index.md'),
    'the index header must also be identical — firstT may not drift on the fast path');
});

test('fast lane: a fast append reads the tail, not the file', () => {
  const { fast, meta } = twinPockets('cost');
  const before = meta.bytes;

  const result = writer.appendLogBlock(fast, newBlock('b', 1));

  assert.strictEqual(result.appendPath, 'fast');
  assert.ok(result.scannedBytes <= fastlane.FAST_TAIL_BYTES,
    'a fast append may only read the tail, scanned ' + result.scannedBytes + ' bytes');
  assert.ok(result.totalBytes > before, 'totalBytes must grow by the appended block');
  assert.ok(result.scannedBytes < result.totalBytes / 4,
    'the whole point is not reading the file: scanned ' + result.scannedBytes + ' of ' + result.totalBytes);
});

test('fast lane: repeated fast appends keep numbering and stay identical to the full path', () => {
  const { fast, slow, meta } = twinPockets('repeat');

  // 第一轮落在"补分隔线"分支（夹具的最后一段是远古日期），之后落在"今天已经开过工"分支。
  // 两条分支都在这里被比对，不靠别的用例兜。
  for (let i = 1; i <= 4; i++) {
    const a = writer.appendLogBlock(fast, newBlock('c', i));
    const b = withFast('0', () => writer.appendLogBlock(slow, newBlock('c', i)));
    assert.strictEqual(a.appendPath, 'fast', 'round ' + i + ': expected the fast path');
    assert.strictEqual(a.tId, b.tId, 'round ' + i + ': T id drifted between paths');
    assert.strictEqual(a.tId, meta.blocks + i, 'round ' + i + ': T id must advance one at a time');
  }

  const fastLog = readPocketFile(fast, 'log.md');
  const slowLog = readPocketFile(slow, 'log.md');
  assert.strictEqual(fastLog, slowLog, 'four fast appends must still equal four full appends');
  assert.strictEqual((fastLog.match(/--- SESSION:/g) || []).length,
    (slowLog.match(/--- SESSION:/g) || []).length,
    'both paths must add the same number of SESSION separators');
});

// ============================================================
// 退回：拿不准就走全文，绝不硬猜
// ============================================================

test('fast lane: unsafe files fall back to the full path instead of guessing', () => {
  const cases = [];

  // 1. 小于窗口：全文读本来就便宜，没必要多一条路径
  {
    const { pocketDir } = makeLitePocket('fall-small');
    writer.appendLogBlock(pocketDir, newBlock('d', 1));
    cases.push({ name: 'small file', pocketDir, reason: 'file smaller than the window' });
  }

  // 2. 不以换行结尾：上一次写入可能被打断
  {
    const { pocketDir } = makeLitePocket('fall-nonewline');
    buildLog(pocketDir);
    const logPath = path.join(pocketDir, 'log.md');
    fs.writeFileSync(logPath, fs.readFileSync(logPath, 'utf8').replace(/\n+$/, ''), 'utf8');
    cases.push({ name: 'no trailing newline', pocketDir, reason: 'log.md does not end with a newline' });
  }

  // 3. 尾部没有 T 标题（整份文件被换成一段前言）
  {
    const { pocketDir } = makeLitePocket('fall-noheading');
    writePocketFile(pocketDir, 'log.md', '# Log\n\n' + 'x'.repeat(TARGET_BYTES) + '\n');
    cases.push({ name: 'no heading in the tail', pocketDir, reason: 'no T heading in the tail' });
  }

  // 4. 尾部编号非单调：最后一块的编号小于尾部最大值（手改过的痕迹）
  {
    const { pocketDir } = makeLitePocket('fall-nonmono');
    buildLog(pocketDir);
    const logPath = path.join(pocketDir, 'log.md');
    fs.writeFileSync(logPath, fs.readFileSync(logPath, 'utf8') + blockText(1), 'utf8');
    cases.push({ name: 'non-monotonic tail', pocketDir, reason: 'T numbering is not monotonic in the tail' });
  }

  // 5. 单个块比窗口还大：尾部窗口整段落在一条超长行里，切出来的第一行残片被丢掉后什么都不剩。
  //    这是"大字段"边界用例在写入侧的落点——不能靠猜编号蒙混过去。
  {
    const { pocketDir } = makeLitePocket('fall-bigfield');
    buildLog(pocketDir);
    const logPath = path.join(pocketDir, 'log.md');
    fs.writeFileSync(logPath, fs.readFileSync(logPath, 'utf8') +
      '## T99999 · 超长字段 · [test]\n\n### User\n- ' + 'y'.repeat(TARGET_BYTES) + '\n\n### Action\n- z\n\n', 'utf8');
    cases.push({ name: 'a block larger than the window', pocketDir, reason: 'no T heading in the tail' });
  }

  // 6. 尾部有块但整段没有 SESSION 行（被截断时无法判断"今天是不是新的一天"）
  {
    const { pocketDir } = makeLitePocket('fall-nosession');
    buildLog(pocketDir);
    const logPath = path.join(pocketDir, 'log.md');
    const text = fs.readFileSync(logPath, 'utf8');
    // 把尾部 64 KiB 里的 SESSION 行全部抹掉，留下结构仍然合法的块
    const cut = Math.max(0, text.length - fastlane.FAST_TAIL_BYTES);
    const head = text.slice(0, cut);
    const tail = text.slice(cut).replace(/^--- SESSION: .*---$/gm, '<!-- session line removed -->');
    fs.writeFileSync(logPath, head + tail, 'utf8');
    cases.push({ name: 'no SESSION line in the tail', pocketDir, reason: 'no SESSION line in the tail' });
  }

  for (const item of cases) {
    const result = writer.appendLogBlock(item.pocketDir, newBlock('e', 1));
    assert.strictEqual(result.appendPath, 'full', item.name + ' must fall back to the full path');
    // 断言原因，而不是只看结果：一个用例因为别的原因退回，等于这个分支没被测到。
    assert.strictEqual(result.fallbackReason, item.reason,
      item.name + ' must fall back for its own reason, got: ' + result.fallbackReason);
  }
});

test('fast lane: CP_LITE_FAST=0 is a working rollback lever', () => {
  const { pocketDir } = makeLitePocket('rollback');
  buildLog(pocketDir);

  const off = withFast('0', () => writer.appendLogBlock(pocketDir, newBlock('f', 1)));
  assert.strictEqual(off.appendPath, 'full', 'CP_LITE_FAST=0 must disable the fast lane entirely');

  const on = writer.appendLogBlock(pocketDir, newBlock('g', 1));
  assert.strictEqual(on.appendPath, 'fast', 'removing the switch must re-enable the fast lane');
  assert.strictEqual(on.tId, off.tId + 1, 'numbering must keep advancing across the switch');
});

// ============================================================
// 窗口本身
// ============================================================

test('fast lane: readTail drops the partial first line when the window is not at the start', () => {
  const { pocketDir } = makeLitePocket('tail-window');
  buildLog(pocketDir);
  const logPath = path.join(pocketDir, 'log.md');
  const total = fs.statSync(logPath).size;

  const tail = fastlane.readTail(logPath);
  assert.strictEqual(tail.truncated, true, 'a grown log must be read through a truncated window');
  assert.strictEqual(tail.totalBytes, total);
  assert.strictEqual(tail.scannedBytes, fastlane.FAST_TAIL_BYTES);
  assert.strictEqual(tail.endsWithNewline, true);
  assert.ok(!tail.text.startsWith('\uFFFD'),
    'the first line must be dropped whole — a partial multi-byte char would show up as U+FFFD');

  // 窗口内的第一行必须是完整的行：它的内容也要能在原文里按行找到
  const firstLine = tail.text.split('\n')[0];
  assert.ok(firstLine === '' || fs.readFileSync(logPath, 'utf8').split('\n').indexOf(firstLine) !== -1,
    'the first retained line must be a complete line from the file, got: ' + JSON.stringify(firstLine.slice(0, 60)));
});

test('fast lane: firstTFromHead finds T1 without parsing the whole file', () => {
  const { pocketDir } = makeLitePocket('head-window');
  const meta = buildLog(pocketDir);
  assert.ok(meta.blocks > 100, 'the fixture must have plenty of blocks');

  assert.strictEqual(fastlane.firstTFromHead(pocketDir), 1,
    'the head window must find the first block without a full parse');
});

test('fast lane: an empty log has no first T', () => {
  const { pocketDir } = makeLitePocket('head-empty');
  writePocketFile(pocketDir, 'log.md', '');
  assert.strictEqual(fastlane.firstTFromHead(pocketDir), 0, 'an empty log reports T0, not null');
});

// ============================================================
// 读取侧：Tail Read / Exact Read
// ============================================================
//
// 验收标准与追加侧同一条：**结果与全量参考路径逐字段相同**。所以这里不比"快不快"，
// 只比"是不是同一个答案"。`CP_LITE_FAST=0` 把整条快车道关掉，同一份口袋跑两遍，
// 去掉审计字段后深比对。

/** 去掉 `read` 审计字段后的结果 —— 快慢两路的 read 本来就不该相同。 */
function withoutRead(value) {
  if (value === null || typeof value !== 'object') return value;
  const { read, ...rest } = value;
  return rest;
}

/** 同一份口袋，先走快路径、再走全量路径，返回两次结果。 */
function bothWays(fn) {
  const fast = fn();
  const full = withFast('0', fn);
  return { fast, full };
}

test('fast lane: exact read matches the full path field by field', () => {
  const { fast: pocketDir } = twinPockets('read-exact');

  for (const id of [1, 2, 500, 1200]) {
    const { fast, full } = bothWays(() => {
      const result = require(path.join(__dirname, '..', 'lib', 'query')).recall(pocketDir, id);
      return withoutRead(result);
    });
    assert.deepStrictEqual(fast, full, 'T' + id + ': exact read must equal the full parse');
    assert.ok(fast, 'T' + id + ' must exist in the fixture');
  }

  // 审计字段要说实话：只解析了 1 块，而不是整份
  const audit = require(path.join(__dirname, '..', 'lib', 'query')).recall(pocketDir, 2);
  assert.strictEqual(audit.read.path, 'exact');
  assert.strictEqual(audit.read.parsedBlocks, 1, 'exact read must parse exactly one block');
  assert.strictEqual(audit.read.complete, true);
  assert.strictEqual(audit.read.truncated, false);
  assert.ok(audit.read.totalBytes > 0);
});

test('fast lane: window read matches the full path field by field', () => {
  const { fast: pocketDir, meta } = twinPockets('read-window');
  const query = require(path.join(__dirname, '..', 'lib', 'query'));

  const pages = [[5, 0], [5, 7], [3, meta.blocks - 3], [null, meta.blocks - 4]];
  for (const [limit, offset] of pages) {
    const { fast, full } = bothWays(() => withoutRead(query.recallWindow(pocketDir, { limit, offset })));
    assert.deepStrictEqual(fast, full, 'window limit=' + limit + ' offset=' + offset + ' must equal the full path');
  }

  const audit = query.recallWindow(pocketDir, { limit: 5, offset: 0 });
  assert.strictEqual(audit.read.path, 'window');
  assert.strictEqual(audit.read.parsedBlocks, 5, 'a five-row page must parse five blocks, not the whole log');
  assert.strictEqual(audit.total, meta.blocks, 'the total must still be the real block count');
});

test('fast lane: only a date window falls back — a T-number window does not', () => {
  const { fast: pocketDir } = twinPockets('read-filter');
  const query = require(path.join(__dirname, '..', 'lib', 'query'));

  // 日期窗口要拿每一轮的 WHEN 判断进出，那是全文路径的活
  const byDate = query.recallWindow(pocketDir, { fromDate: '2026-11-15' });
  assert.strictEqual(byDate.read.path, 'full', 'a date window needs every block\'s WHEN, so it must not take the fast path');
  assert.strictEqual(byDate.read.fallbackReason, 'a date window needs every block\'s WHEN');

  // T 号窗口只比编号，编号在结构索引里就有 —— 快路径照样服务
  const byT = query.recallWindow(pocketDir, { sinceT: 10, untilT: 20, limit: 5 });
  assert.strictEqual(byT.read.path, 'window', 'a T-number window must stay on the fast path');
  const byTOff = withFast('0', () => withoutRead(query.recallWindow(pocketDir, { sinceT: 10, untilT: 20, limit: 5 })));
  assert.deepStrictEqual(withoutRead(byT), byTOff, 'the T-number window must equal the full path');
  assert.strictEqual(byT.total, 11, 'T10..T20 is eleven turns, closed interval');

  // 两种窗口的答案都不得因为开关而变
  const off = withFast('0', () => withoutRead(query.recallWindow(pocketDir, { fromDate: '2026-11-15' })));
  assert.deepStrictEqual(withoutRead(byDate), off);
});

test('fast lane: read paths agree with the full path on every boundary shape', () => {
  const query = require(path.join(__dirname, '..', 'lib', 'query'));

  // 每条用例只造一种边界，然后要求两条路径对同一份文件给出同一个答案。
  const cases = [
    ['empty log', (dir) => writePocketFile(dir, 'log.md', '')],
    ['single block', (dir) => writePocketFile(dir, 'log.md', '--- SESSION: 2026-11-15 ---\n\n' + blockText(1))],
    ['cross-day', (dir) => writePocketFile(dir, 'log.md',
      '--- SESSION: 2026-11-14 ---\n\n' + blockText(1) +
      '\n--- SESSION: 2026-11-15 ---\n\n' + blockText(2))],
    ['duplicate numbering', (dir) => writePocketFile(dir, 'log.md',
      '--- SESSION: 2026-11-15 ---\n\n' + blockText(1) + blockText(1) + blockText(2))],
    ['fix block', (dir) => writePocketFile(dir, 'log.md',
      '--- SESSION: 2026-11-15 ---\n\n' + blockText(1) +
      '## T1-fix · 更正上一轮的结论 · [correction]\nCorrects T1: 上一条写错了\n\n### Action\n- 改口径\n\n' +
      blockText(2))],
    ['CRLF line endings', (dir) => writePocketFile(dir, 'log.md',
      ('--- SESSION: 2026-11-15 ---\n\n' + blockText(1) + blockText(2)).replace(/\n/g, '\r\n'))],
    ['BOM at the head', (dir) => writePocketFile(dir, 'log.md',
      '\uFEFF' + '--- SESSION: 2026-11-15 ---\n\n' + blockText(1) + blockText(2))],
    ['large field', (dir) => writePocketFile(dir, 'log.md',
      '--- SESSION: 2026-11-15 ---\n\n## T1 · 超长字段 · [test]\n\n### User\n- ' + 'y'.repeat(200000) +
      '\n\n### Action\n- 记完了\n\n' + blockText(2))],
    ['truncated utf8', (dir) => {
      // 一个合法块 + 一个被切断的块（末尾停在多字节字符中间）
      const text = '--- SESSION: 2026-11-15 ---\n\n' + blockText(1) + '## T2 · 写到一半就断电 · [test]\n\n### User\n- 中文';
      const cut = Buffer.from(text, 'utf8');
      writePocketFile(dir, 'log.md', 'placeholder');
      fs.writeFileSync(path.join(dir, 'log.md'), cut.subarray(0, cut.length - 1));
    }],
    ['archived only', (dir) => {
      writePocketFile(dir, 'log.md', '--- SESSION: 2026-11-15 ---\n\n' + blockText(3));
      writePocketFile(dir, 'log-archive.md', '--- SESSION: 2026-11-14 ---\n\n' + blockText(1) + blockText(2));
    }],
  ];

  for (const [name, build] of cases) {
    const { pocketDir } = makeLitePocket('boundary-' + name.replace(/\W+/g, '-'));
    build(pocketDir);

    for (const id of [1, 2, 3, 4]) {
      const { fast, full } = bothWays(() => withoutRead(query.recall(pocketDir, id)));
      assert.deepStrictEqual(fast, full, name + ' / recall T' + id + ' must match the full path');
    }
    for (const opts of [{ limit: 5 }, { limit: 2, offset: 1 }, { limit: null, offset: 0 }]) {
      const { fast, full } = bothWays(() => withoutRead(query.recallWindow(pocketDir, opts)));
      assert.deepStrictEqual(fast, full,
        name + ' / window ' + JSON.stringify(opts) + ' must match the full path');
    }
  }
});

test('fast lane: a correction block is still reachable from the block it corrects', () => {
  const { pocketDir } = makeLitePocket('read-corrections');
  const query = require(path.join(__dirname, '..', 'lib', 'query'));

  writePocketFile(pocketDir, 'log.md',
    '--- SESSION: 2026-11-15 ---\n\n' + blockText(1) + blockText(2) +
    // 更正块：`Corrects T1` 在正文里（finalizeFix 会读 body），targetId 也指向 T1
    '## T1-fix · 更正上一轮的结论 · [correction]\nCorrects T1: 上一条写错了\n\n### Action\n- 改口径\n\n' +
    // 带 [correction] 标签的普通轮：corrects 只从 gist + sections 提取，
    // 所以引用行要写在**小节内**才认得到（preamble 里的那行两条路径都读不到）
    '## T2 · 带更正标签的一轮 · [correction]\n\n### Action\n- Corrects T1: 同样指向 T1\n\n');

  const fast = withoutRead(query.recall(pocketDir, 1));
  const full = withFast('0', () => withoutRead(query.recall(pocketDir, 1)));

  assert.deepStrictEqual(fast, full, 'corrections must be identical on both paths');
  const kinds = fast.corrections.map((c) => c.kind).sort();
  assert.deepStrictEqual(kinds, ['correction', 'fix'],
    'both the fix block and the tagged turn must be found, got ' + JSON.stringify(kinds));
});

test('fast lane: CP_LITE_FAST=0 turns off the read fast paths too', () => {
  const { fast: pocketDir } = twinPockets('read-switch');
  const query = require(path.join(__dirname, '..', 'lib', 'query'));

  assert.strictEqual(query.recall(pocketDir, 1).read.path, 'exact', 'the fast path must be on by default');
  const off = withFast('0', () => query.recall(pocketDir, 1));
  assert.strictEqual(off.read.path, 'full', 'CP_LITE_FAST=0 must turn the read fast path off');
  assert.strictEqual(off.read.fallbackReason, 'disabled by CP_LITE_FAST=0');
  assert.strictEqual(off.gist, query.recall(pocketDir, 1).gist, 'the switch must not change the answer');
});
