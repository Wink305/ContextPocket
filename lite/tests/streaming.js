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
 */

const path = require('path');
const { assert, test, makeLitePocket, writePocketFile, MAIN_ROOT } = require('./harness');

const search = require(path.join(__dirname, '..', 'lib', 'search'));
const { tokenize, passesSubstringPrefilter } = search;
// 主包的现场扫描路径（useIndex: false）用于跨包对照；prefilter.js 单独锁定无预筛参考路径。
const mainQuery = require(path.join(MAIN_ROOT, 'lib', 'query'));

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
