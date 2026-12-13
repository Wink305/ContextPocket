'use strict';

/**
 * Streaming Read 廉价预筛的回归锁：预筛只许拒绝「确定不命中」的文档。
 *
 * 三条锁：
 * 1. 同一份口袋、同一批关键词，`prefilter: true` 与 `prefilter: false` 的结果逐字段相同；
 * 2. Lite 与主包现场扫描相同，且与主包倒排索引路径相同（索引路径是独立的分词落库，
 *    不是同一段循环的开关，能抓到两边一起犯的系统性错误）；
 * 3. 一组「子串在、词元不在」的定向用例，证明预筛没有把必要条件当充分条件用。
 */

const path = require('path');
const {
  assert,
  test,
  makeLitePocket,
  writePocketFile,
  readPocketFile,
  ROOT,
  MAIN_ROOT,
} = require('./harness');

const liteSearch = require(path.join(ROOT, 'lib', 'search'));
const liteWriter = require(path.join(ROOT, 'lib', 'writer'));
const mainIndexer = require(path.join(MAIN_ROOT, 'lib', 'indexer'));

// 夹具同时覆盖：中文 gist、英文 gist、中英混排、tags、小节正文、ADR、需求、偏好、
// 更正块与反斜杠路径。任何一类字段漏进预筛，下面的对照都会红。
function fixture(tag) {
  const made = makeLitePocket(tag);
  const append = (gist, user, action, decisions = [], uncertain = []) => liteWriter.appendLogBlock(made.pocketDir, {
    gist,
    tags: ['pf'],
    user: [user],
    action: Array.isArray(action) ? action : [action],
    decisions,
    uncertain,
    when: '2026-12-13',
  });
  append('数据库优化与索引设计', '把查询计划拉出来看', 'Modified src/db/parser.json');
  append('Streaming Read prefilter', 'avoid tokenizing rejected docs', 'Modified lite/lib/search.js');
  append('索引v2 的 KeepAlive 语义', '混排词元要能单独命中', 'Modified docs/PLAN-3.9.md');
  // 更正块：正文里带一个只出现在 FIX 文档的英文词
  writePocketFile(made.pocketDir, 'log.md', readPocketFile(made.pocketDir, 'log.md')
    + '\n## T2-fix · boundary correction · [correction]\n\n### Action\n- Corrects T2: retokenize boundary\n');
  writePocketFile(made.pocketDir, 'decisions.md', [
    '# Decisions · T3',
    '',
    '## ADR-1 · Schema boundary · T1',
    '- Context: compatibility fixture',
    '- Decision: one schema',
    '- Supersedes: none',
    '',
  ].join('\n'));
  writePocketFile(made.pocketDir, 'requirements.md', [
    '# Requirements · T3',
    '',
    '## Open',
    '- [ ] R1 Shared prefilter fixture [pf] (opened T1) · impl: src/db/parser.json',
    '',
  ].join('\n'));
  writePocketFile(made.pocketDir, 'preferences.md', [
    '# Preferences · T3',
    '- Keep the shared schema visible to both packages',
    '',
  ].join('\n'));
  return made;
}

const KEYWORDS = [
  '数据库优化',
  '数据库',
  '据库优化',
  '索引v2',
  'v2',
  'keepalive',
  'streaming read',
  'STREAMING',
  'parser.js',
  'src\\db\\parser.json',
  'src/db/parser.json',
  'schema',
  'boundary',
  'retokenize',
  'prefilter fixture',
  'shared schema',
  '不存在的关键词',
  '库',
  '',
  '   ',
  'T1',
  'T2',
  'T99',
];

test('prefilter is result-identical to the full reference path on every keyword shape', () => {
  const { pocketDir } = fixture('pf-equivalence');
  let hitful = 0;
  for (const keyword of KEYWORDS) {
    const fast = liteSearch.scanAll(pocketDir, keyword);
    const reference = liteSearch.scanAll(pocketDir, keyword, { prefilter: false });
    assert.deepStrictEqual(fast, reference, `prefilter changed the result for ${JSON.stringify(keyword)}`);
    if (fast.length > 0) hitful++;
  }
  // 全相等也可能是「两边都空」的空转：夹具至少要有一半关键词真的命中
  assert.ok(hitful >= KEYWORDS.length / 2, `fixture produced too few hits (${hitful}/${KEYWORDS.length})`);
});

test('prefilter matches the full package scan and its indexed path', () => {
  const { pocketDir } = fixture('pf-cross-package');
  // 索引路径要先落索引；这一步只在测试口袋里写 assets/，不影响 Lite 的零写盘约束。
  mainIndexer.buildIndex(pocketDir, { rebuild: true });
  let compared = 0;
  for (const keyword of KEYWORDS) {
    if (/^T\d+$/i.test(keyword)) continue; // 精确 T 号走 id 快路径，两包各自处理
    const lite = liteSearch.scanAll(pocketDir, keyword);
    const mainScan = mainIndexer.scanAll(pocketDir, keyword);
    const mainReference = mainIndexer.scanAll(pocketDir, keyword, { prefilter: false });
    assert.deepStrictEqual(mainScan, mainReference, `full package prefilter drifted for ${JSON.stringify(keyword)}`);
    assert.deepStrictEqual(lite, mainScan, `Lite and full package disagree for ${JSON.stringify(keyword)}`);
    const indexed = keyword.trim() ? mainIndexer.searchWithIndex(pocketDir, keyword) : null;
    if (indexed !== null) {
      assert.deepStrictEqual(indexed, mainScan, `indexed path disagrees with the scan for ${JSON.stringify(keyword)}`);
    }
    compared++;
  }
  assert.ok(compared >= KEYWORDS.length - 3, 'too few keywords actually compared');
});

test('a substring is not a token: the prefilter may narrow, never widen', () => {
  const { pocketDir } = fixture('pf-substring');
  // parser.json 的词元是 parser / json；"er"、"son"、"jsonx" 都只是子串。
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, 'er'), []);
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, 'son'), []);
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, 'jsonx'), []);
  // 真词元必须命中，而且只命中带它的那一轮
  const hits = liteSearch.scanAll(pocketDir, 'parser');
  assert.deepStrictEqual(hits.map((h) => h.id), [1]);
  // 中文同理：单字在、二字组不在时按词元判不命中
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, '数据索引'), []);
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, '数据库').map((h) => h.id), [1]);
  // 混排：索引v2 的词元是 索引 + v2，两个片段都能单独命中
  // （T1 的 gist 里也有「索引」，所以命中 3 与 1，按轮次新近在前）
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, '索引').map((h) => h.id), [3, 1]);
  assert.deepStrictEqual(liteSearch.scanAll(pocketDir, 'v2').map((h) => h.id), [3]);
});

test('prefilter stays identical on a log large enough to reject most documents', () => {
  const made = makeLitePocket('pf-large');
  const lines = ['# ContextPocket · LOG'];
  for (let i = 1; i <= 300; i++) {
    const gist = i % 7 === 0 ? `数据库优化 turn ${i}` : `unrelated filler turn ${i}`;
    lines.push(
      '', '--- SESSION: 2026-12-13 ---', '',
      `## T${i} · ${gist} · [bulk]`,
      '--- WHEN: 2026-12-13 (day) ---', '',
      '### Action', `- Modified src/bulk/mod${i}.js`
    );
  }
  writePocketFile(made.pocketDir, 'log.md', lines.join('\n') + '\n');
  for (const keyword of ['数据库优化', 'unrelated filler', 'bulk turn 137', 'mod137', '数据库', 'nothing here']) {
    assert.deepStrictEqual(
      liteSearch.scanAll(made.pocketDir, keyword),
      liteSearch.scanAll(made.pocketDir, keyword, { prefilter: false }),
      `large-log prefilter drifted for ${JSON.stringify(keyword)}`
    );
  }
  // 稀疏关键词只该命中 7 的倍数那批轮次
  const sparse = liteSearch.scanAll(made.pocketDir, '数据库优化');
  assert.strictEqual(sparse.length, Math.floor(300 / 7));
  assert.ok(sparse.every((h) => h.id % 7 === 0));
});
