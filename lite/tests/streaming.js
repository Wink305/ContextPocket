'use strict';

/**
 * Xi Streaming Read 预筛（3.9.1）测试
 *
 * 预筛的安全标准只有一条：**它只会拒绝确定不命中的文档，永远不会误杀真命中**。
 * 依据是可证明的必要条件——`tokenize(text)` 产出的每个词元都是 `text` 的子串
 * （拉丁词是分隔符切出的片段，CJK 二字组是连续子串），所以「文档含全部查询词元」
 * 必然推出「每个词元都作为子串出现在某个字段」。预筛就是用 indexOf 检查这个
 * 更弱的条件：条件不成立 → 必然不命中 → 安全跳过；条件成立 → 照常走原来的
 * 逐字段 tokenize 判定，结果不因预筛而改变。
 *
 * 这里不测「快不快」，只测两件事：
 *   1. passesSubstringPrefilter 的判定不会比 brute-force tokenize 更严格（零误杀）；
 *   2. scanAll 在有预筛时给出的结果，与主包 search --no-index 路径逐字段一致。
 * 全量参考路径（prefilter:false）的差分由 prefilter.js 覆盖。
 *
 * ---- 3.9 §4.3C：单遍流式读取与扫描审计 ----
 *
 * 这一半锁死的是四件事：
 *   1. 只有一个解析器：增量喂文本与整段喂文本必须给出同一批块（否则"两条读路径
 *      结果一致"就只是巧合）；
 *   2. 流式读取的块集与 `parseLogAll` 逐字段相同（CRLF / BOM / 无尾换行 / 归档去重）；
 *   3. **扫描截断与分页截断是两件事**：limit 只截输出，`complete` 必须仍为 true、
 *      未扫描范围为空；真的提前停手时 `unscanned` 给出精确字节区间；
 *   4. 一次全局读只加载一次 log.md（`--expand` 也不例外）。
 *
 * 这里不测「快不快」：性能数字属于 CHANGELOG 的实测段落，不属于回归锁。
 */

const path = require('path');
const fsMod = require('fs');
const { assert, test, makeLitePocket, writePocketFile, runCli, runCliJson, MAIN_ROOT } = require('./harness');

const search = require(path.join(__dirname, '..', 'lib', 'search'));
const { tokenize, passesSubstringPrefilter } = search;
// 主包的现场扫描路径（useIndex: false）用于跨包对照；prefilter.js 单独锁定无预筛参考路径。
const mainQuery = require(path.join(MAIN_ROOT, 'lib', 'query'));
const liteParser = require(path.join(__dirname, '..', 'lib', 'parser'));
const fastlane = require(path.join(__dirname, '..', 'lib', 'fastlane'));
const liteLinks = require(path.join(__dirname, '..', 'lib', 'links'));
const liteQuery = require(path.join(__dirname, '..', 'lib', 'query'));

function blockText(id, gist, body) {
  return '## T' + id + ' · ' + gist + ' · [test]\n' +
    '--- WHEN: 2026-11-15 09:00 → 2026-11-15 10:00 ---\n' +
    '\n' +
    '### User\n' +
    '- ' + body + '\n' +
    '\n' +
    '### Action\n' +
    '- 记录第 ' + id + ' 轮\n' +
    '\n';
}

/** brute-force：不分预筛，直接把整段文本 tokenize 后看是否含全部查询词元。 */
function bruteForceContains(text, tokens) {
  const have = new Set(tokenize(text));
  return tokens.every((t) => have.has(t));
}

test('streaming: substring prefilter never rejects a document that brute-force would accept', () => {
  // 一组覆盖中英混排、路径、大小写、二字组边界的文本与查询。
  const texts = [
    '给搜索加时间分页',
    'parser.js 修复 keep-alive 头解析',
    'Token 刷新与 OAuth 行为',
    '索引v2 迁移',
    '数据库优化 数据/据库',
    'a b c 单字',
    '',
    '   ',
    '路径 src/lib/query.js 与反斜杠 src\\lib\\search.js',
  ];
  const queries = [
    '时间分页', '分页时间', 'parser', 'js', 'keep', 'alive', 'token', 'OAuth',
    '索引', 'v2', '优化', '数据', '据库', 'a', 'b', 'query.js', 'query', 'src/lib',
    'search', '时间 分页', 'oauth TOKEN', '不存在的词', 'x',
  ];

  let checked = 0;
  for (const text of texts) {
    for (const q of queries) {
      const tokens = tokenize(q);
      if (tokens.length === 0) continue;
      const brute = bruteForceContains(text, tokens);
      const passes = passesSubstringPrefilter([[text, 1]], tokens);
      checked++;
      if (brute) {
        assert.strictEqual(passes, true,
          'prefilter must NOT reject a real match: text=' + JSON.stringify(text)
          + ' query=' + JSON.stringify(q) + ' tokens=' + JSON.stringify(tokens));
      }
      // 不命中时预筛可以是 false（跳过）或 true（留给 tokenize 再判），都不影响结果；
      // 我们只要求「真命中不被拒」，这是唯一的安全约束。
    }
  }
  assert.ok(checked > 100, 'the matrix must actually exercise many combinations, ran ' + checked);
});

test('streaming: prefilter matches across multiple fields (one field may hold the token)', () => {
  // 词元分散在不同字段里也算通过——预筛看的是「任一字段含该词元」，与 tokenize 的
  // 「任一字段的 term-set 含该词元」同构，不能在字段之间错误地要求全部命中同一个字段。
  const fields = [
    ['给搜索加时间分页', 3],   // gist
    ['[search] [paging]', 2],   // tags
    ['细节正文 body 内容', 1],   // section
  ];
  const tokens = tokenize('搜索 paging');
  assert.strictEqual(passesSubstringPrefilter(fields, tokens), true,
    'tokens split across gist and tags must pass — matches tokenize semantics');
});

test('streaming: a token absent from every field is safely rejected', () => {
  const fields = [['只有中文正文', 1], ['[tag]', 2]];
  const tokens = tokenize('zzzznotpresent');
  assert.strictEqual(passesSubstringPrefilter(fields, tokens), false,
    'a token with no substring in any field cannot match and must be rejected');
});

test('streaming: scanAll gives the same hits as the main search --no-index path', () => {
  const { pocketDir } = makeLitePocket('streaming-parity');
  const liteQuery = require(path.join(__dirname, '..', 'lib', 'query'));
  writePocketFile(pocketDir, 'log.md',
    '--- SESSION: 2026-11-15 ---\n\n' +
    blockText(1, '修复 token 刷新', '刷新令牌失败') +
    blockText(2, '给搜索加时间分页', '分页 offset 稳定') +
    blockText(3, 'parser.js 解析', 'keep-alive 头') +
    blockText(4, 'OAuth 行为', '令牌轮换'));

  // 用同一批查询比较 Lite 与主包现场扫描的业务载荷，确认预筛没改变结果。
  // expandedCount / expansionTruncated 是实现细节，不属于契约（与 compat.js 一致地剔除）。
  const strip = ({ expandedCount, expansionTruncated, ...rest }) => rest;
  const queries = ['token', '刷新', '分页', 'parser', 'keep-alive', 'oauth', '令牌', '不存在的词'];
  for (const q of queries) {
    const lite = strip(liteQuery.searchAny(pocketDir, q, { limit: 0 }));
    const main = strip(mainQuery.searchAny(pocketDir, q, { useIndex: false, limit: 0 }));
    assert.deepStrictEqual(
      lite, main,
      'scanAll (prefiltered) must match the full reference path for query ' + JSON.stringify(q));
  }
});

// ============================================================
// 3.9 §4.3C：单遍流式读取与扫描审计
// ============================================================

/** 一份带 SESSION / WHEN / 更正块 / 多会话边界的日志，用于解析器与读取路径的差分。 */
function logText(count) {
  let out = '--- SESSION: 2026-11-15 ---\n\n';
  for (let i = 1; i <= count; i++) {
    out += '## T' + i + ' · streamneedle ' + i + ' · [stream]\n';
    out += '--- WHEN: 2026-11-15 09:00 → 10:00 ---\n\n';
    out += '### User\n- request ' + i + '\n\n';
    out += '### Action\n- Modified src/f' + (i % 5) + '.js — change ' + i + '\n\n';
    if (i % 25 === 0) {
      out += '## T' + i + '-fix · fix ' + i + '\nCorrects T' + i + ': correction\n\n';
      out += '### Action\n- Corrects T' + i + ': fixed\n\n';
    }
    if (i % 20 === 0) {
      out += '--- SESSION: 2026-11-' + String(10 + Math.floor(i / 20) % 10).padStart(2, '0') + ' ---\n\n';
    }
  }
  return out;
}

test('streaming: the incremental parser is the same state machine as parseLogText', () => {
  const text = logText(120);
  const whole = liteParser.parseLogText(text);
  assert.strictEqual(whole.blocks.length, 120, 'fixture must produce 120 blocks');
  assert.ok(whole.fixBlocks.length > 0, 'fixture must produce correction blocks');

  // 任意行边界切片都必须给出**同一份**结果。这不是"流式近似"，是同一台状态机：
  // 一旦有人另写一个增量解析器，这里就会按切法给出不同答案。
  for (const size of [1, 2, 3, 7, 40]) {
    const p = liteParser.createLogParser();
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += size) {
      const chunk = lines.slice(i, i + size).join('\n');
      p.push(i + size < lines.length ? chunk + '\n' : chunk);
    }
    assert.deepStrictEqual(p.end(), whole, 'chunk size ' + size + ' must parse identically');
  }

  // collect:false 只交块不留块：全局读靠这个不把整份日志摊成对象
  const emitted = [];
  const stream = liteParser.createLogParser({ collect: false, onBlock: (b) => emitted.push(b) });
  stream.push(text);
  const summary = stream.end();
  assert.strictEqual(summary.blocks.length, 0, 'collect:false must not retain blocks');
  assert.deepStrictEqual(emitted, whole.blocks, 'streamed blocks must be the same objects, in order');
});

test('streaming: streamLog yields exactly the blocks and corrections parseLogAll yields', () => {
  const { pocketDir } = makeLitePocket('stream-parity');
  writePocketFile(pocketDir, 'log.md', logText(60));
  writePocketFile(pocketDir, 'log-archive.md',
    '--- SESSION: 2026-10-01 ---\n\n' +
    '## T1 · archived one · [old]\n\n### Action\n- Modified src/old.js\n\n' +
    '## T2 · archived two · [old]\n\n### Action\n- Modified src/old2.js\n\n' +
    '## T999 · archived only\n\n### Action\n- Modified src/z.js\n\n');

  const blocks = [];
  const fixes = [];
  const { read } = fastlane.streamLog(pocketDir, {
    onBlock: (b) => blocks.push(b),
    onFix: (f) => fixes.push(f),
  });
  const reference = liteParser.parseLogAll(pocketDir);

  // 流式按文件顺序交块，parseLogAll 按编号升序；块集必须逐字段相同。
  // T1/T2 同时存在于两份文件：log.md 覆盖归档（与 mergeLogs 同一条规则）。
  assert.deepStrictEqual(blocks.slice().sort((a, b) => a.id - b.id), reference.blocks);
  assert.deepStrictEqual(fixes, reference.fixBlocks);
  assert.ok(blocks.some((b) => b.id === 999 && b.archived === true), 'archive-only turns must survive');
  assert.ok(blocks.some((b) => b.id === 1 && b.source === 'log.md'), 'live must win over the archive copy');

  assert.strictEqual(read.path, 'stream');
  assert.strictEqual(read.complete, true);
  assert.strictEqual(read.truncated, false);
  assert.deepStrictEqual(read.unscanned, []);
  assert.strictEqual(read.stopReason, 'eof');
  assert.strictEqual(read.scannedBytes, read.totalBytes);
  // blocksScanned 数的是"看过的块"，不是"交出去的块"：归档里的 T1/T2 被 log.md 覆盖，
  // 仍然算看过（60 个 live + 3 个归档 = 63），但只交出 61 个。
  assert.strictEqual(read.blocksScanned, 63);
  assert.strictEqual(blocks.length, 61);
});

test('streaming: CRLF, a BOM and a missing trailing newline survive the byte pump', () => {
  const text = logText(40);

  // CRLF + BOM：读取侧要按 normalizeText 同一条规则处理，否则块内容与全量路径不同
  const crlfDir = makeLitePocket('stream-crlf').pocketDir;
  fsMod.writeFileSync(path.join(crlfDir, 'log.md'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text.replace(/\n/g, '\r\n'), 'utf8')]));
  const crlfBlocks = [];
  const crlfRead = fastlane.streamLog(crlfDir, { onBlock: (b) => crlfBlocks.push(b) }).read;
  assert.deepStrictEqual(
    crlfBlocks.slice().sort((a, b) => a.id - b.id),
    liteParser.parseLogAll(crlfDir).blocks,
    'CRLF + BOM must parse to the same blocks');
  assert.strictEqual(crlfRead.scannedBytes, crlfRead.totalBytes, 'BOM bytes still count as scanned');
  assert.strictEqual(crlfRead.complete, true);

  // 无尾换行：最后一段残行必须由 end() 收尾，不能整块丢掉
  const noEolDir = makeLitePocket('stream-noeol').pocketDir;
  writePocketFile(noEolDir, 'log.md', text.replace(/\n$/, ''));
  const noEolBlocks = [];
  const noEolRead = fastlane.streamLog(noEolDir, { onBlock: (b) => noEolBlocks.push(b) }).read;
  assert.deepStrictEqual(
    noEolBlocks.slice().sort((a, b) => a.id - b.id),
    liteParser.parseLogAll(noEolDir).blocks,
    'a missing trailing newline must not drop the last block');
  assert.strictEqual(noEolRead.scannedBytes, noEolRead.totalBytes);
  assert.strictEqual(noEolRead.complete, true);
});

test('streaming: a limit truncates the page, never the scan', () => {
  const { pocketDir } = makeLitePocket('stream-limit');
  let text = '';
  for (let i = 1; i <= 30; i++) {
    text += '## T' + i + ' · streamneedle ' + i + ' · [stream]\n\n### Action\n- Modified src/a.js\n\n';
  }
  writePocketFile(pocketDir, 'log.md', text);

  const read = {};
  const result = liteQuery.searchAny(pocketDir, 'streamneedle', { limit: 1, read });
  assert.strictEqual(result.total, 30, 'total must count every match, not just this page');
  assert.strictEqual(result.results.length, 1);
  assert.strictEqual(result.hasMore, true);

  // 全局排序（分数 → 轮号 → key）意味着"凑够 1 条就停"给出的 top-1 是假的。
  // 所以扫描必须走完：complete 为 true，未扫描范围为空。
  assert.strictEqual(read.complete, true, 'a global ranking needs every candidate — the scan must finish');
  assert.strictEqual(read.truncated, false);
  assert.deepStrictEqual(read.unscanned, []);
  assert.strictEqual(read.scannedBytes, read.totalBytes);
  // 分页截断是另一件事，必须能同时为真：扫描完整 + 这一页没给全
  assert.strictEqual(read.outputTruncated, true, 'the page is truncated even though the scan is not');
});

test('streaming: an early stop reports the exact unscanned byte range', () => {
  const { pocketDir } = makeLitePocket('stream-stop');
  writePocketFile(pocketDir, 'log.md', logText(800));
  const totalBytes = fsMod.statSync(path.join(pocketDir, 'log.md')).size;
  // 必须大于一个读取块：否则第一块就把整份喂完，"提前停"测不到任何东西
  assert.ok(totalBytes > fastlane.STREAM_CHUNK_BYTES,
    'fixture must exceed one read chunk, got ' + totalBytes);

  let seen = 0;
  const { read } = fastlane.streamLog(pocketDir, {
    onBlock() {
      seen++;
      return seen < 5 ? undefined : false;
    },
  });

  assert.ok(seen >= 5, 'the visitor must actually have been consulted');
  assert.strictEqual(read.complete, false);
  assert.strictEqual(read.truncated, true);
  assert.strictEqual(read.stopReason, 'visitor');
  assert.strictEqual(read.unscanned.length, 1);
  assert.strictEqual(read.unscanned[0].file, 'log.md');
  assert.strictEqual(read.unscanned[0].fromByte, read.scannedBytes,
    'the unscanned range must start exactly where the scan stopped');
  assert.strictEqual(read.unscanned[0].toByte, totalBytes);
  assert.ok(read.scannedBytes < totalBytes, 'an early stop must leave bytes unread');
});

test('streaming: an exact T-id hit reports the archive it did not need to read', () => {
  const { pocketDir } = makeLitePocket('stream-exact');
  writePocketFile(pocketDir, 'log.md', logText(5));
  writePocketFile(pocketDir, 'log-archive.md', '## T90 · archived\n\n### Action\n- Modified src/old.js\n\n');
  const archiveBytes = fsMod.statSync(path.join(pocketDir, 'log-archive.md')).size;

  const read = {};
  const result = liteQuery.searchAny(pocketDir, 'T3', { read });
  assert.strictEqual(result.results.length, 1);
  assert.strictEqual(read.path, 'exact-id');
  assert.strictEqual(read.stopReason, 'id-hit');
  // 精确命中后跳过归档：确实还有字节没扫（complete=false），
  // 但同号块本来就会被 log.md 覆盖，答案不残缺（truncated=false）。
  // 这两个字段分开，正是为了不把"读完该读的"误报成"截断"。
  assert.strictEqual(read.complete, false);
  assert.strictEqual(read.truncated, false);
  assert.deepStrictEqual(read.unscanned, [{ file: 'log-archive.md', fromByte: 0, toByte: archiveBytes }]);
});

test('streaming: every global read opens log.md exactly once', () => {
  const { pocketDir } = makeLitePocket('stream-single-pass');
  writePocketFile(pocketDir, 'log.md', logText(120));
  writePocketFile(pocketDir, 'log-archive.md', '## T900 · archived\n\n### Action\n- Modified src/old.js\n\n');

  // 直接数 log.md 的打开 / 整读次数：一次全局读只该有一个。两次就说明
  // "先扫一遍打分、再扫一遍建图"的旧形态又回来了（§4.3C 明确不要）。
  const countLogReads = (fn) => {
    const hits = [];
    const originalOpen = fsMod.openSync;
    const originalRead = fsMod.readFileSync;
    fsMod.openSync = function (target) {
      if (String(target).endsWith('log.md')) hits.push('open');
      return originalOpen.apply(fsMod, arguments);
    };
    fsMod.readFileSync = function (target) {
      if (String(target).endsWith('log.md')) hits.push('read');
      return originalRead.apply(fsMod, arguments);
    };
    try {
      fn();
    } finally {
      fsMod.openSync = originalOpen;
      fsMod.readFileSync = originalRead;
    }
    return hits;
  };

  assert.deepStrictEqual(countLogReads(() => liteQuery.searchAny(pocketDir, 'streamneedle', {})), ['open'],
    'search must stream log.md once');
  assert.deepStrictEqual(countLogReads(() => liteQuery.why(pocketDir, 'src/f1.js')), ['open'],
    'why must stream log.md once');
  assert.deepStrictEqual(countLogReads(() => liteLinks.deriveLinks(pocketDir)), ['open'],
    'graph derivation must stream log.md once');
  // --expand 曾经是"检索一遍 + 建图再来一遍"；现在同一次扫描同时喂两边
  assert.deepStrictEqual(countLogReads(() => liteQuery.searchAny(pocketDir, 'streamneedle', { expand: 1 })), ['open'],
    'search --expand must not read log.md a second time');
  assert.deepStrictEqual(countLogReads(() => liteQuery.why(pocketDir, 'src/f1.js', { expand: 1 })), ['open'],
    'why --expand must not read log.md a second time');
});

test('streaming: the graph accumulated during a scan is identical to deriveLinks', () => {
  const { pocketDir } = makeLitePocket('stream-graph');
  writePocketFile(pocketDir, 'log.md', logText(30));

  const builder = liteLinks.createGraphBuilder(pocketDir);
  search.scanAll(pocketDir, 'streamneedle', { graphBuilder: builder });
  const fromScan = builder.finish();
  const standalone = liteLinks.deriveLinks(pocketDir);

  // 同一次扫描里累加的图必须与单独派生逐字节相同，否则 --expand 会给出
  // 与 graph 命令不同的邻居 —— 两条路径对"图长什么样"不可能各说一套。
  assert.deepStrictEqual(fromScan, standalone);
  assert.ok(fromScan.stats.edges > 0, 'fixture must produce edges');
});

test('streaming: why orders by turn id, not by the order the files were scanned', () => {
  const { pocketDir } = makeLitePocket('stream-why-order');
  // live 里的编号比归档大：按"扫描顺序反过来"会得到 T2 → T1 → T9，
  // 而"最近的在前面"说的是编号降序，正确结果是 T9 → T2 → T1。
  writePocketFile(pocketDir, 'log.md',
    '## T9 · live nine · [x]\n\n### Action\n- Modified src/order.js\n\n');
  writePocketFile(pocketDir, 'log-archive.md',
    '## T1 · archived one · [x]\n\n### Action\n- Modified src/order.js\n\n' +
    '## T2 · archived two · [x]\n\n### Action\n- Modified src/order.js\n\n');

  const rows = liteQuery.why(pocketDir, 'src/order.js', { limit: 10 });
  assert.deepStrictEqual(rows.map((r) => r.id), [9, 2, 1]);

  // 与全量参考路径同序：parseLogAll 按编号升序，倒序即编号降序
  const reference = liteParser.parseLogAll(pocketDir).blocks
    .filter((b) => (b.sections.Action || []).some((item) => item.includes('src/order.js')))
    .map((b) => b.id)
    .sort((a, b) => b - a);
  assert.deepStrictEqual(rows.map((r) => r.id), reference);
});

test('streaming: search / why / graph carry the scan audit into --json', () => {
  const { projectDir, pocketDir } = makeLitePocket('stream-cli');
  writePocketFile(pocketDir, 'log.md', logText(12));

  const searchJson = runCliJson(['search', 'streamneedle', '--json'], projectDir).json;
  assert.ok(searchJson.read, 'search --json must carry the read audit');
  assert.strictEqual(searchJson.read.complete, true);
  assert.strictEqual(searchJson.read.truncated, false);
  assert.strictEqual(searchJson.read.scannedBytes, searchJson.read.totalBytes);
  assert.deepStrictEqual(searchJson.read.unscanned, []);

  const whyJson = runCliJson(['why', 'src/f1.js', '--json'], projectDir).json;
  assert.ok(whyJson.read, 'why --json must carry the read audit');
  assert.strictEqual(whyJson.read.complete, true);

  const graphJson = runCliJson(['graph', '--json'], projectDir).json;
  assert.ok(graphJson.read, 'graph --json must carry the read audit');
  assert.strictEqual(graphJson.read.complete, true);
  // 边列表的 truncated 与扫描的 truncated 是两个字段，别混用
  assert.strictEqual(graphJson.truncated, false);

  // 扫描完整时人读输出不该出现截断警告：那句话是留给"真没扫完"的
  const human = runCli(['search', 'streamneedle'], projectDir);
  assert.ok(!/scan truncated/.test(human.stdout),
    'a complete scan must not print a truncation warning:/n' + human.stdout);
});
