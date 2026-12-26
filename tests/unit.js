'use strict';

/**
 * 单元测试：参数解析、I/O 归一化、Markdown 解析
 * 这些都不碰磁盘上的 pocket，跑得快，出问题最好定位。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, tmpProject, ROOT } = require('./harness');

const { parseArgs } = require(path.join(ROOT, 'bin', 'context-pocket'));
// toTId / intOption 已上收到 lib/core：CLI 与 MCP 共用同一份归一规则
const { toTId, intOption } = require(path.join(ROOT, 'lib', 'core'));
const { toList, toOne, textOption, sectionFields, turnFields, hasAnySection, stateUpdateFields } = require(path.join(ROOT, 'lib', 'fields'));
const io = require(path.join(ROOT, 'lib', 'io'));
const { isPlaceholderLine, stripPlaceholders, maxNumber, readConfig } = require(path.join(ROOT, 'lib', 'core'));
// 默认配置的定义处，用来断言"这一项没配成功"时还是出厂值
const { DEFAULT_CONFIG } = require(path.join(ROOT, 'lib', 'constants'));
const { parseLogText, parseAbsolute, nextT } = require(path.join(ROOT, 'lib', 'parser'));
// 分词是搜索的唯一语义来源（倒排与现场扫描都调它），所以单独钉住
const { tokenize } = require(path.join(ROOT, 'lib', 'indexer'));

function argv(...args) {
  return parseArgs(['node', 'context-pocket', ...args]);
}

// ------------------------------------------------------------
// parseArgs
// ------------------------------------------------------------

test('parseArgs: two-part command becomes command + subcommand', () => {
  const r = argv('log', 'append', '--gist', 'hello');
  assert.strictEqual(r.command, 'log');
  assert.strictEqual(r.subcommand, 'append');
  assert.strictEqual(r.options.gist, 'hello');
});

test('parseArgs: bare word after a command without subcommands stays positional', () => {
  const r = argv('search', 'update');
  assert.strictEqual(r.command, 'search');
  assert.strictEqual(r.subcommand, null);
  assert.deepStrictEqual(r.positional, ['update']);
});

test('parseArgs: only the real subcommand list is honoured', () => {
  assert.strictEqual(argv('log', 'frobnicate').subcommand, null);
  assert.deepStrictEqual(argv('log', 'frobnicate').positional, ['frobnicate']);
  assert.strictEqual(argv('absolute', 'add').subcommand, 'add');
  assert.strictEqual(argv('code-map', 'update').subcommand, 'update');
});

test('parseArgs: an option value may itself start with a dash', () => {
  const r = argv('log', 'append', '--gist', '-weird');
  assert.strictEqual(r.options.gist, '-weird');
});

test('parseArgs: boolean flags never swallow the next word', () => {
  const r = argv('sync', '--quiet', 'extra');
  assert.strictEqual(r.options.quiet, true);
  assert.deepStrictEqual(r.positional, ['extra']);
});

test('parseArgs: -- ends option parsing', () => {
  const r = argv('search', '--', '--foo');
  assert.deepStrictEqual(r.positional, ['--foo']);
  assert.strictEqual(r.options.foo, undefined);
});

test('parseArgs: --key=value and the documented --gitignore: false form both work', () => {
  assert.strictEqual(argv('status', '--dir=/tmp/x').options.dir, '/tmp/x');
  assert.strictEqual(argv('bootstrap', '--gitignore:', 'false').options.gitignore, 'false');
});

test('parseArgs: --json is a real flag', () => {
  assert.strictEqual(argv('status', '--json').options.json, true);
});

// 这一条是 `import --truncate 200` 被无声忽略（登记成了开关，200 掉进位置参数）
// 之后的回归锁：凡是代码里当数值读的选项，必须真的能吃值。
test('parseArgs: every option read through intOption is a value option', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'context-pocket.js'), 'utf-8');
  const names = new Set();
  for (const m of src.matchAll(/intOption\(\s*(?:args|options)(?:\.([a-z][A-Za-z0-9]*)|\['([a-z0-9-]+)'\])/g)) {
    names.add(m[1] || m[2]);
  }
  assert.ok(names.size >= 5, '扫描到了 ' + names.size + ' 个数值选项，太少说明正则失效');

  for (const name of names) {
    const r = argv('status', '--' + name, '7');
    assert.notStrictEqual(r.options[name], true,
      '--' + name + ' 被登记成纯开关：值 "7" 会掉进 positional，数值永远读不到');
    assert.strictEqual(r.options[name], '7', '--' + name + ' 必须吃到值');
  }
});

// 1.4.0 的 `--from` 不生效就是这么进的：textOption 读的键忘了登记 VALUE_OPTIONS，
// 旗标被当成纯开关，值掉进 positional，fromDate 永远是 null——而上面那条锁只盯
// intOption，textOption 的洞没人看。这里对称补上：凡是代码里当文本读的选项
// （含 spread 进来的别名组），必须真的能吃值。
test('parseArgs: every option read through textOption is a value option', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'context-pocket.js'), 'utf-8');
  const names = new Set();
  for (const m of src.matchAll(/textOption\(\s*(?:args|options)\s*,\s*'([a-z0-9-]+)'/g)) {
    names.add(m[1]);
  }
  // spread 别名组（...T_ID_OPTIONS / ...FILE_PATH_OPTIONS）：把常量数组展开进同一份名单
  for (const m of src.matchAll(/textOption\(\s*(?:args|options)\s*,\s*\.\.\.([A-Z][A-Z_]*)\)/g)) {
    const def = src.match(new RegExp('const ' + m[1] + ' = \\[([^\\]]+)\\]'));
    assert.ok(def, 'spread 的 ' + m[1] + ' 必须是数组字面量，否则这里抓不到键名');
    for (const k of def[1].matchAll(/'([a-z0-9-]+)'/g)) names.add(k[1]);
  }
  assert.ok(names.size >= 10, '扫描到了 ' + names.size + ' 个文本选项，太少说明正则失效');

  for (const name of names) {
    const r = argv('status', '--' + name, '7');
    assert.notStrictEqual(r.options[name], true,
      '--' + name + ' 被登记成纯开关：值 "7" 会掉进 positional，文本永远读不到');
    assert.strictEqual(r.options[name], '7', '--' + name + ' 必须吃到值');
  }
});

test('parseArgs: multiple positionals keep their order', () => {
  const r = argv('diff', '3', '7');
  assert.deepStrictEqual(r.positional, ['3', '7']);
});

test('toList trims and drops empties', () => {
  assert.deepStrictEqual(toList(' a , ,b '), ['a', 'b']);
  assert.deepStrictEqual(toList(undefined), []);
  assert.deepStrictEqual(toList([' a ', '', 'b']), ['a', 'b'], 'MCP 侧传数组也要同一份语义');
});

test('toOne turns a value into a one-item list', () => {
  assert.deepStrictEqual(toOne('x'), ['x']);
  assert.deepStrictEqual(toOne(undefined), []);
  assert.deepStrictEqual(toOne('a, b'), ['a, b'], '文本段里的逗号不能被拆开');
});

test('textOption: 别名按顺序取，缺值一律 undefined，绝不返回布尔 true', () => {
  assert.strictEqual(textOption({ 't-id': ' 7 ', t: '3' }, 't-id', 't'), '7', '先命中的写法优先，值要去空白');
  assert.strictEqual(textOption({ t: 3 }, 't-id', 't'), '3', 'MCP 的 { tId: 3 } 是合法入参，不是缺值');
  assert.strictEqual(textOption({ gist: true }, 'gist'), undefined, '裸 flag 解析出的 true 必须当没传');
  assert.strictEqual(textOption({ gist: false }, 'gist'), undefined, 'false 也不是正文内容');
  assert.strictEqual(textOption({ gist: '' }, 'gist'), undefined);
  assert.strictEqual(textOption({ gist: '   ' }, 'gist'), undefined, '只有空白等于没写');
  assert.strictEqual(textOption({ tags: ['a'] }, 'tags'), undefined, '数组不能被打成字符串塞进正文');
  assert.strictEqual(textOption(null, 'gist'), undefined);
  // 落盘的正是块头：true 一路到 writer 就是 `## T7 · true · []`
  assert.strictEqual(turnFields({ gist: true }).gist, undefined);
  assert.strictEqual(turnFields({ gist: '改了鉴权' }).gist, '改了鉴权');
});

test('sectionFields is one definition for both entry points', () => {
  // 单数别名：Agent 常写 --pitfall
  assert.deepStrictEqual(sectionFields({ pitfall: '坑' }).pitfalls, ['坑']);
  assert.deepStrictEqual(sectionFields({ pitfalls: '坑' }).pitfalls, ['坑']);
  // commits 是列表字段，逗号拆开
  assert.deepStrictEqual(sectionFields({ commits: 'a1,b2' }).commits, ['a1', 'b2']);
  // amend 不带 gist/tags
  assert.strictEqual(sectionFields({ gist: 'g' }).gist, undefined);
  assert.strictEqual(hasAnySection(sectionFields({})), false);
  assert.strictEqual(hasAnySection(sectionFields({ user: 'u' })), true);

  const turn = turnFields({ gist: 'g', tags: 'x,y', user: 'u' });
  assert.deepStrictEqual(turn.tags, ['x', 'y']);
  assert.strictEqual(turn.gist, 'g');
  assert.deepStrictEqual(turn.user, ['u']);
});

test('stateUpdateFields: CLI kebab 与 MCP camel 是同一份判据', () => {
  // 键名拼写差异以前在两个壳里各写一份表：有一边对不齐，那一侧就把
  // 用户给的值当没给（悄悄只刷头号），或者把裸 flag 当值写进 state.md
  assert.strictEqual(stateUpdateFields({ 'next-step': 'N' }).fields.nextStep, 'N');
  assert.strictEqual(stateUpdateFields({ nextStep: 'N' }).fields.nextStep, 'N');
  assert.strictEqual(stateUpdateFields({ pitfalls: 'P' }).fields.pitfall, 'P');
  assert.strictEqual(stateUpdateFields({ pitfall: 'P' }).fields.pitfall, 'P');
  assert.strictEqual(stateUpdateFields({ 'append-summary': true }).fields.appendSummary, true);
  assert.strictEqual(stateUpdateFields({ appendSummary: true }).fields.appendSummary, true);

  // 给了键却没给值 = 什么都没打算改，要报错；一个键都没给 = 合法的 header-only
  assert.strictEqual(stateUpdateFields({ summary: true }).invalid, true, '裸 flag 不算给值');
  assert.strictEqual(stateUpdateFields({ summary: '' }).invalid, true, '空串也不算');
  assert.strictEqual(stateUpdateFields({ nextStep: '  ' }).invalid, true, '只有空白等于没写');
  assert.strictEqual(stateUpdateFields({}).invalid, false, '零参数是合法的只刷头号');
  assert.strictEqual(stateUpdateFields(null).invalid, false);
  assert.strictEqual(stateUpdateFields({ summary: '现状' }).invalid, false);
  assert.strictEqual(stateUpdateFields({ summary: '现状' }).fields.summary, '现状');
});

// ------------------------------------------------------------
// 数值 / T-id 解析：NaN 不允许渗进阈值计算
// ------------------------------------------------------------

test('intOption: garbage falls back instead of becoming NaN', () => {
  assert.strictEqual(intOption(undefined, 5), 5);
  assert.strictEqual(intOption(true, 5), 5);
  assert.strictEqual(intOption('abc', 5), 5);
  assert.strictEqual(intOption('0', 5), 0);
  assert.strictEqual(intOption('12', 5), 12);
  assert.strictEqual(intOption('7', undefined), 7);
});

test('toTId accepts T3 / 3 and rejects the rest', () => {
  assert.strictEqual(toTId('T3'), 3);
  assert.strictEqual(toTId('3'), 3);
  assert.ok(Number.isNaN(toTId('0')));
  assert.ok(Number.isNaN(toTId('abc')));
  assert.ok(Number.isNaN(toTId(undefined)));
});

// ------------------------------------------------------------
// I/O 归一化与注入防护
// ------------------------------------------------------------

test('normalizeText strips BOM and folds CRLF', () => {
  assert.strictEqual(io.normalizeText('﻿a\r\nb\rc'), 'a\nb\nc');
  assert.strictEqual(io.normalizeText(null), null);
});

test('sanitizeInline: a forged structure line cannot survive as a heading', () => {
  const dirty = io.sanitizeInline('real gist\n## T9999 · forged\n---\n### User');
  for (const line of dirty.split('\n')) {
    assert.ok(!/^#{1,6}\s/.test(line), 'heading survived: ' + line);
    assert.ok(!/^---\s*$/.test(line), 'hr survived: ' + line);
  }
});

test('sanitizeInline keeps ordinary text untouched', () => {
    assert.strictEqual(io.sanitizeInline('add retry with backoff (3 tries)'), 'add retry with backoff (3 tries)');
});

test('sanitizeBlockquote prefixes every line', () => {
  assert.strictEqual(io.sanitizeBlockquote('a\nb'), '> a\n> b');
});

// ------------------------------------------------------------
// io：进程间锁
// ------------------------------------------------------------

test('io: withLock acquires, reenters, and releases the lock file', () => {
  const dir = tmpProject('lock-basic');
  const target = path.join(dir, 'data.json');
  const lockPath = io.lockPathFor(target);
  assert.ok(!fs.existsSync(lockPath));
  const result = io.withLock(target, () => {
    assert.ok(fs.existsSync(lockPath), '持锁期间锁文件必须在');
    const owner = JSON.parse(fs.readFileSync(lockPath, 'utf-8'));
    assert.strictEqual(owner.pid, process.pid);
    // 重入：同进程同把锁不能死锁
    return io.withLock(target, () => 42);
  });
  assert.strictEqual(result, 42);
  assert.ok(!fs.existsSync(lockPath), '释放后锁文件要删掉');
});

test('io: a stale lock (dead owner or expired) is reclaimed without residue', () => {
  const dir = tmpProject('lock-stale');
  const target = path.join(dir, 'data.json');
  const lockPath = io.lockPathFor(target);

  // 分支一：持有进程已死。用一个不可能存在的 pid（Linux pid_max ≤ 4194304，
  // Windows 实际 pid 远小于此）——不能 spawn 子进程取 pid：spawnSync 持有的
  // 进程句柄未释放时，Windows 上 process.kill(pid, 0) 仍会成功。
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999999, at: Date.now() }));
  assert.strictEqual(io.withLock(target, () => 'a'), 'a', '死持有者的锁要能回收');
  assert.ok(!fs.existsSync(lockPath));

  // 分支二：持有者还活着（本进程）但锁已过期。过期判据是文件 mtime，
  // 不是内容里的 at —— 所以要把 mtime 拨回 20 秒前
  fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }));
  const past = new Date(Date.now() - 20000);
  fs.utimesSync(lockPath, past, past);
  assert.strictEqual(io.withLock(target, () => 'b'), 'b', '过期锁要能回收');
  assert.ok(!fs.existsSync(lockPath));
  assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.stale.')), 'rename 回收后不留残骸');
});

test('io: release never deletes a lock that was reclaimed and rewritten by someone else', () => {
  const dir = tmpProject('lock-release-owner');
  const target = path.join(dir, 'data.json');
  const lockPath = io.lockPathFor(target);
  const newOwner = { pid: process.pid + 1, at: Date.now() + 12345 };
  io.withLock(target, () => {
    // 模拟：持锁期间被判 stale 回收，另一个进程写进了它的新锁
    fs.writeFileSync(lockPath, JSON.stringify(newOwner));
  });
  assert.ok(fs.existsSync(lockPath), '别人的新锁不能被我们的释放动作删掉');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(lockPath, 'utf-8')), newOwner);
  fs.unlinkSync(lockPath);
});

// ------------------------------------------------------------
// parser
// ------------------------------------------------------------

const SAMPLE_LOG = [
  '# Log',
  '',
  '--- SESSION: 2026-01-02 ---',
  '',
  '## T1 · first turn · [前端] [测试]',
  '',
  '### User',
  '- please fix login',
  '',
  '### Action',
  '- Modified lib/auth.js',
  '',
  '### Pitfalls',
  '- token expires too early',
  '',
  '## T2 · second turn',
  '',
  '### User',
  '- ok',
  '',
].join('\n');

test('parseLogText reads gist, tags, sections and session', () => {
  const data = parseLogText(SAMPLE_LOG);
  assert.strictEqual(data.latestT, 2);
  assert.deepStrictEqual(data.tIds, [1, 2]);
  const t1 = data.blocks.find((b) => b.id === 1);
  assert.strictEqual(t1.gist, 'first turn');
  assert.deepStrictEqual(t1.tags, ['前端', '测试']);
  assert.strictEqual(t1.session, '2026-01-02');
  assert.deepStrictEqual(t1.sections.User, ['please fix login']);
  assert.deepStrictEqual(t1.sections.Action, ['Modified lib/auth.js']);
});

test('parseLogText tolerates empty and missing input', () => {
  assert.deepStrictEqual(parseLogText(null).blocks, []);
  assert.deepStrictEqual(parseLogText('').latestT, 0);
  assert.deepStrictEqual(parseLogText('just prose\nno blocks here').blocks, []);
});

test('parseLogText does not invent a block from a malformed heading', () => {
  const data = parseLogText('## T · missing number\n### User\n- x\n');
  assert.strictEqual(data.blocks.length, 0);
});

test('parseLogText survives CRLF input', () => {
  const data = parseLogText(SAMPLE_LOG.replace(/\n/g, '\r\n'));
  assert.strictEqual(data.blocks.length, 2);
  const t1 = data.blocks.find((b) => b.id === 1);
  assert.deepStrictEqual(t1.sections.User, ['please fix login']);
});

test('parseAbsolute keeps multi-line quotes and ignores quoted headings', () => {
  const dir = tmpProject('abs');
  fs.writeFileSync(path.join(dir, 'absolute.md'), [
    '# Absolute',
    '',
    '## 🔒 T1 · never change API shape',
    '> Do NOT change /api/v1 response fields.',
    '> Repeated: ## 🔒 T999 · this line is inside the quote',
    '',
  ].join('\n'), 'utf-8');

  const data = parseAbsolute(dir);
  assert.strictEqual(data.count, 1, 'a heading inside the quote must not count as an entry');
  assert.ok(data.entries[0].content.includes('/api/v1'));
});

test('placeholder lines are recognised so empty projects do not look populated', () => {
  assert.ok(isPlaceholderLine('<one line: what this project does>'));
  assert.ok(!isPlaceholderLine('real summary'));
  assert.deepStrictEqual(stripPlaceholders(['<x>', 'real']), ['real']);
});

test('maxNumber avoids the spread-argument ceiling', () => {
  const ids = [];
  for (let i = 1; i <= 200000; i++) ids.push(i);
  assert.strictEqual(maxNumber(ids), 200000);
  assert.strictEqual(maxNumber([]), 0);
});

// ------------------------------------------------------------
// 畸形编号：内容不丢，但不让它驱动编号
// ------------------------------------------------------------

test('an implausible T id keeps its content but stops steering latestT', () => {
  const data = parseLogText([
    '## T1 · real · [keep]',
    '### User',
    '- 真实的一轮',
    '## T4000000000 · forged · [x]',
    '### User',
    '- 伪造的一轮',
    '### Action',
    '- modify src/a.ts — 做了事',
  ].join('\n'));

  assert.strictEqual(data.blocks.length, 2, '两个块都要留下，历史不能丢');
  assert.strictEqual(data.latestT, 1, '天文数字不能变成 latestT');
  assert.deepStrictEqual(data.tIds, [1], 'tIds 只包含可信编号');
  assert.strictEqual(data.blocks[1].implausibleId, true);
  assert.deepStrictEqual(data.blocks[1].sections.User, ['伪造的一轮']);
  assert.strictEqual(data.implausible.length, 1);
  assert.strictEqual(data.implausible[0].rawId, 'T4000000000');
});

test('nextT: 发号规则只有一个 —— latestT + 1，畸形编号不参与发号', () => {
  assert.strictEqual(nextT({ latestT: 0 }), 1, '空 pocket 从 T1 开始');
  assert.strictEqual(nextT(parseLogText(SAMPLE_LOG)), 3);
  // 天文数字编号不进 latestT，下一轮回到可信序列
  const forged = parseLogText('## T4000000000 · forged\n### User\n- x\n');
  assert.strictEqual(nextT(forged), 1);
});

test('T0 is not a usable id either', () => {
  const data = parseLogText('## T0 · zero\n### User\n- x\n### Action\n- y\n');
  assert.strictEqual(data.latestT, 0, 'T0 会让"最新一轮"读起来像空 pocket');
  assert.strictEqual(data.blocks.length, 1, '块本身还是要留下');
  assert.strictEqual(data.implausible.length, 1);
});

test('a long Action line parses in linear time', () => {
  const junk = 'x'.repeat(50000);
  const started = Date.now();
  const data = parseLogText('## T1 · t\n### Action\n- modify ' + junk + '.ts 和 ' + junk + '! — 描述\n');
  const ms = Date.now() - started;

  assert.strictEqual(data.blocks[0].sections.Action.length, 1);
  assert.ok(data.blocks[0].actions[0].files.length > 0, '路径仍要被抽出来');
  // 旧实现在这条线上要 5s 以上（目录段的字符类里含分隔符，嵌套量词回溯成平方级），
  // 现在应当是几十毫秒量级。留 2s 只是给慢 CI 的余量。
  assert.ok(ms < 2000, '解析用了 ' + ms + 'ms —— 正则回溯回来了');
});

// ------------------------------------------------------------
// config.md 取值解析
//
// templates/config.md 每一行都自带行尾注释，而旧 parseConfigValue 只在"字符串"
// 分支里摘注释：`quiet: false   # 说明` 于是解析成字符串 'false'（真值 = 开着），
// `archive_at: 800   # 说明` 解析成字符串。用户改配置从来没有任何效果。
// ------------------------------------------------------------

test('config values keep their type when the line carries an inline comment', () => {
  const dir = tmpProject('config-types');
  fs.writeFileSync(path.join(dir, 'config.md'), [
    '# ContextPocket · CONFIG',
    '',
    '- mode: full                # full = 10 个核心文件',
    '- quiet: false              # true = 每轮最多一行确认',
    '- archive_at: 800           # log.md 达到多少行提示归档',
    '- secret_scan: false        # 关掉密钥扫描',
    '- language: zh#1            # 井号前没有空格，属于取值本身',
  ].join('\n'), 'utf-8');

  const config = readConfig(dir);
  assert.strictEqual(config.quiet, false, 'false 带注释必须解析成布尔 false，不是字符串 "false"');
  assert.strictEqual(config.secret_scan, false);
  assert.strictEqual(config.archive_at, 800, '数字带注释要还是数字');
  assert.strictEqual(config.mode, 'full');
  assert.strictEqual(config.language, 'zh#1', '只有 `#` 前面是空白才算注释');
});

test('config falls back to defaults when the file is absent or half-written', () => {
  const dir = tmpProject('config-defaults');
  assert.strictEqual(readConfig(dir).secret_scan, true, '没写这一行就该开着扫描');

  fs.writeFileSync(path.join(dir, 'config.md'), '# CONFIG\n\n- quiet:\n- archive_at: 800 lines\n- mode:      # 只写了注释\n', 'utf-8');
  const config = readConfig(dir);
  assert.strictEqual(config.quiet, false, '空取值不覆盖默认值');
  assert.strictEqual(config.mode, DEFAULT_CONFIG.mode, '取值只剩注释时也不覆盖默认值');
  assert.strictEqual(config.archive_at, '800 lines', '非数字原样留着，由 verify 报"配置坏了"');
});

// ------------------------------------------------------------
// lib/secrets.js
// ------------------------------------------------------------

const secrets = require(path.join(ROOT, 'lib', 'secrets'));

const FAKE_KEY = 'sk-ant-abcdefghijklmnopqrstuvwxyz1234';

test('the scanner catches vendor credentials and leaves ordinary technical text alone', () => {
  const benign = [
    '这一轮改了 lib/query.js 的搜索回退，端口 3000，超时 2000ms',
    'commit 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b 里修好了',
    '构建时间戳 1727950000000，重试 30 次',
    '密钥轮换手册：登录控制台轮换 OpenAI key',
    '版本号 v1.2.3，格式 format: v1',
  ].join('\n');
  assert.deepStrictEqual(secrets.scanText(benign), [], '正常技术描述不该报出来：\n' + JSON.stringify(secrets.scanText(benign)));

  const cases = [
    ['sk-ant-abcdefghijklmnopqrstuvwxyz1234', 'Anthropic API key'],
    ['AKIAIOSFODNN7EXAMPLE', 'AWS access key id'],
    ['ghp_' + 'a'.repeat(36), 'GitHub token'],
    ['-----BEGIN RSA PRIVATE KEY-----', 'private key block'],
    ['https://hooks.slack.com/services/T000000BB/B00000000/' + 'A'.repeat(24), 'Slack webhook'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + 'd'.repeat(43), 'JWT'],
  ];
  for (const [text, label] of cases) {
    const found = secrets.scanText(text);
    assert.strictEqual(found.length, 1, text + ' 应当命中一条');
    assert.strictEqual(found[0].label, label);
    assert.strictEqual(found[0].severity, 'error');
  }
});

test('scan results never carry the secret itself, only a masked prefix', () => {
  const findings = secrets.scanText('用户贴了 ' + FAKE_KEY + ' 让我看报错');
  assert.strictEqual(findings.length, 1);
  const dump = JSON.stringify(findings);
  assert.ok(!dump.includes(FAKE_KEY), '扫描结果绝不能回显完整密钥：' + dump);
  assert.ok(!dump.includes(FAKE_KEY.slice(10)), '尾部熵段也不能出现在结果里：' + dump);
  assert.ok(/^sk-ant…\(\d+ chars\)$/.test(findings[0].masked), findings[0].masked);
});

test('placeholder and environment-reference values are not reported as credentials', () => {
  for (const line of [
    'api_key: <your-key-here>',
    'password = ${DB_PASSWORD}',
    'password: xxxxxxxx',
    'secret: changeme',
    'token: YOUR_TOKEN_HERE',
    '- secret_scan: true          # verify 是否扫描 pocket 里的密钥 / PII 形状',
    'password 字段至少 8 位，且必须包含数字',
  ]) {
    assert.deepStrictEqual(secrets.scanText(line), [], '不该报：' + line);
  }

  // 真的写进配置里的口令仍然要报（warning：可能是示例，也可能是真的）
  const hit = secrets.scanText('password = hunter2244');
  assert.strictEqual(hit.length, 1, '真实口令必须报出来');
  assert.strictEqual(hit[0].severity, 'warning');
});

test('a card number only counts when it passes Luhn, so timestamps stay quiet', () => {
  assert.deepStrictEqual(secrets.scanText('订单号 4111 1111 1111 1112'), []);
  assert.deepStrictEqual(secrets.scanText('构建时间戳 1727950000000 毫秒'), []);
  const hit = secrets.scanText('卡号 4111 1111 1111 1111');
  assert.strictEqual(hit.length, 1);
  assert.strictEqual(hit[0].label, 'card number');
  assert.strictEqual(hit[0].severity, 'warning');
});

test('redactText is opt-in and rewrites every hit with a labelled placeholder', () => {
  const out = secrets.redactText('调 ' + FAKE_KEY + ' 与 ghp_' + 'b'.repeat(36) + ' 都不行');
  assert.strictEqual(out.redacted, 2);
  assert.ok(!out.text.includes(FAKE_KEY), out.text);
  assert.ok(out.text.includes('[REDACTED:Anthropic API key]'), out.text);
  assert.deepStrictEqual(secrets.redactText('没有任何密钥的一行').text, '没有任何密钥的一行');
});

// ------------------------------------------------------------
// v2 的时间结构行（lib/when.js）
// ------------------------------------------------------------

const {
  parseWhen, whenLine, parseWhenLine, formatWhen, describeWhen, nowStamp, todayDate,
} = require(path.join(ROOT, 'lib', 'when'));

test('parseWhen turns the four shapes people actually say into the four kinds', () => {
  assert.deepStrictEqual(
    parseWhen('2026-10-03 14:47'),
    { kind: 'instant', date: '2026-10-03', from: '2026-10-03 14:47' }
  );
  assert.deepStrictEqual(parseWhen('2026-10-03'), { kind: 'day', date: '2026-10-03' });
  assert.deepStrictEqual(parseWhen('2026-10-03 09:00 → 2026-10-03 11:30'), {
    kind: 'range', date: '2026-10-03', from: '2026-10-03 09:00', to: '2026-10-03 11:30',
  });
  // ASCII 箭头是同一种写法的另一种手型
  assert.deepStrictEqual(parseWhen('2026-10-03 09:00 -> 11:30'), {
    kind: 'range', date: '2026-10-03', from: '2026-10-03 09:00', to: '2026-10-03 11:30',
  });
});

test('a range that only names the clock on the right inherits the left date — that is completion, not arithmetic', () => {
  const r = parseWhen('2026-10-03 23:30 → 00:20');
  assert.strictEqual(r.kind, 'range');
  assert.strictEqual(r.to, '2026-10-03 00:20',
    '跨夜的"00:20"绝不许被加成 10-04：工具不知道它到底是当天还是次日');

  // 只给钟点时补的是"今天"，而今天来自注入的时钟，不是 new Date() 里那个跑不掉的 now
  assert.deepStrictEqual(parseWhen('09:00', { today: '2026-10-03' }), {
    kind: 'instant', date: '2026-10-03', from: '2026-10-03 09:00',
  });
});

test('parseWhen refuses to compute: durations and vague words are stored verbatim', () => {
  assert.deepStrictEqual(parseWhen('上周三下午'), { kind: 'text', text: '上周三下午' });
  assert.deepStrictEqual(parseWhen('花了两个小时'), { kind: 'text', text: '花了两个小时' });
  assert.deepStrictEqual(parseWhen(''), null);
  assert.strictEqual(whenLine(parseWhen('花了两个小时')), '--- WHEN: stated: 花了两个小时 ---');
  // 原话要能被原样读回来，否则"记下了用户原话"这件事就是假的
  assert.deepStrictEqual(parseWhenLine('--- WHEN: stated: 上周三下午 ---'), { kind: 'text', text: '上周三下午' });
});

test('whenLine round-trips through parseWhenLine for every kind', () => {
  for (const raw of [
    '2026-10-03 14:47',
    '2026-10-03',
    '2026-10-03 09:00 → 11:30',
    '2026-05-01 → 2026-05-03',
    '2026-05-01 → 11:30',
    'stated 上周三下午',
  ]) {
    const line = whenLine(parseWhen(raw));
    const back = parseWhenLine(line);
    assert.ok(line && /^--- WHEN: .+ ---$/.test(line), '结构行的形状：' + line);
    assert.ok(!/undefined/.test(line), raw + ' 落成了带 undefined 的行：' + line);
    assert.strictEqual(formatWhen(back), formatWhen(parseWhen(raw)), raw + ' → ' + line);
  }
});

// 回归：区间端点只报"日"时，老代码取的是 normalizePoint 里不存在的 .stamp，
// 于是 `undefined → undefined` 被写进 log.md 并永久留在记录里，verify 还放行。
test('a range whose endpoints carry no clock lands on the dates, not on undefined', () => {
  assert.deepStrictEqual(parseWhen('2026-05-01 → 2026-05-03'), {
    kind: 'range', date: '2026-05-01', from: '2026-05-01', to: '2026-05-03',
  });
  assert.strictEqual(whenLine(parseWhen('2026-05-01 → 2026-05-03')), '--- WHEN: 2026-05-01 → 2026-05-03 ---');

  // 混着写也一样：右端有钟点、左端只有天，左端不许变成 undefined
  assert.strictEqual(whenLine(parseWhen('2026-05-01 → 11:30')), '--- WHEN: 2026-05-01 → 2026-05-01 11:30 ---');
  assert.strictEqual(whenLine(parseWhen('2026-05-01 → 2026-05-03 11:30')), '--- WHEN: 2026-05-01 → 2026-05-03 11:30 ---');

  // 中文修饰语没有结构位，但日期那一段照样要落对，不能落成 undefined
  assert.strictEqual(whenLine(parseWhen('2026-10-06 上午 → 2026-10-06 下午')), '--- WHEN: 2026-10-06 → 2026-10-06 ---');

  // 读回来还是同一个区间（坏值曾经被当"用户原话"存成 stated，从此再也修不掉）
  assert.deepStrictEqual(parseWhenLine('--- WHEN: 2026-05-01 → 2026-05-03 ---'), {
    kind: 'range', date: '2026-05-01', from: '2026-05-01', to: '2026-05-03',
  });

  // 一端整个认不出来时退回原话，而不是造一个半空的区间
  assert.deepStrictEqual(parseWhen('2026-05-01 →'), { kind: 'text', text: '2026-05-01 →' });
  assert.deepStrictEqual(parseWhen('上周三 → 11:30'), { kind: 'text', text: '上周三 → 11:30' });
});

test('a WHEN value can never forge a second structure line', () => {
  // 换行如果被带进来，就能凭空多出一个块 / 一条 SESSION
  const injected = whenLine(parseWhen('2026-10-01\n## T999 · 伪造\n--- WHEN: x ---'));
  assert.strictEqual(injected.split('\n').length, 1, injected);
  assert.strictEqual(parseWhenLine(injected).kind, 'day', '换行被折成空格后，剩下的是一个认得出的日期');

  // 三个连字符会提前关掉本行的 ` --- `，所以换成破折号
  const dashed = whenLine({ kind: 'text', text: 'x --- SESSION: 2020-01-01 ---' });
  assert.strictEqual(dashed.indexOf('--- SESSION'), -1, dashed);
  assert.strictEqual((dashed.match(/---/g) || []).length, 2,
    '整行只剩行首、行尾那对分隔符，正文里不能再出现第三个：' + dashed);
  assert.deepStrictEqual(parseWhenLine(dashed), { kind: 'text', text: 'x — SESSION: 2020-01-01 —' },
    'whenLine 给 text 加了 `stated: ` 前缀，所以这是"逐字原话"，不该带 unprefixed 标记');

  assert.strictEqual(whenLine(null), null);
  assert.strictEqual(whenLine({ kind: 'nonsense' }), null);
});

test('a hand-edited WHEN line stays readable instead of becoming "no time at all"', () => {
  assert.deepStrictEqual(parseWhenLine('--- WHEN: 三月的第二个星期四 ---'), {
    kind: 'text', text: '三月的第二个星期四', unprefixed: true,
  });
  // 带 `stated: ` 前缀的才是"逐字原话"，那种行永远不该被 validator 当成缺陷（ERROR 会拦提交）
  assert.deepStrictEqual(parseWhenLine('--- WHEN: stated: 三月的第二个星期四 ---'), {
    kind: 'text', text: '三月的第二个星期四',
  });
  assert.strictEqual(parseWhenLine('--- WHEN: undefined → 2026-05-03 11:30 ---').unprefixed, true,
    '1.1.0 写坏的那一行长这样：没有前缀、某一端是 undefined');
  assert.strictEqual(parseWhenLine('## T1 · 这不是时间行'), null);
  assert.strictEqual(parseWhenLine('--- WHEN:   ---'), null);
  assert.strictEqual(parseWhenLine(''), null);

  // describeWhen 把四种精度的差别显示给读者：只有天 ≠ 记下的时刻
  assert.strictEqual(describeWhen({ kind: 'day', date: '2026-05-01' }), '2026-05-01 (day only)');
  assert.strictEqual(describeWhen({ kind: 'instant', from: '2026-05-01 09:00' }), '2026-05-01 09:00 (recorded at)');
  assert.strictEqual(describeWhen({ kind: 'text', text: '上周' }), '“上周” (as stated)');
  assert.strictEqual(describeWhen(null), '');
});

test('nowStamp / todayDate are local, zero-padded, and take an injected clock', () => {
  const noon = new Date(2026, 9, 3, 9, 7);
  assert.strictEqual(nowStamp(noon), '2026-10-03 09:07', '个位数的月/日/分都要补零');
  assert.strictEqual(todayDate(noon), '2026-10-03');
  assert.strictEqual(nowStamp().length, 16, '不传参数就是此刻的本地时间');
});

test('a v1 reader looks at a v2 log and just does not see the time — nothing else changes', () => {
  const withWhen = [
    '--- SESSION: 2026-05-01 ---',
    '',
    '## T1 · 带时间的块 · [测试]',
    '--- WHEN: 2026-05-01 09:00 → 2026-05-01 11:30 ---',
    '',
    '### User',
    '- 原话',
    '',
    '### Action',
    '- 改了 x',
    '',
  ].join('\n');
  const withoutWhen = withWhen.replace('--- WHEN: 2026-05-01 09:00 → 2026-05-01 11:30 ---\n', '');

  const a = parseLogText(withWhen, 1);
  const b = parseLogText(withoutWhen, 1);
  assert.strictEqual(a.blocks.length, 1);
  assert.deepStrictEqual(b.blocks.length, 1, '去掉时间行不影响解析');
  assert.strictEqual(a.blocks[0].gist, b.blocks[0].gist);
  assert.deepStrictEqual(a.blocks[0].sections, b.blocks[0].sections,
    '小节内容必须一字不差 —— 向后兼容的含义就是旧代码读新文件不丢东西');
  assert.deepStrictEqual(a.blocks[0].when, {
    kind: 'range', date: '2026-05-01', from: '2026-05-01 09:00', to: '2026-05-01 11:30',
  });
  assert.strictEqual(b.blocks[0].when, null, '没有这一行就是没有，不猜');
});

test('fields.whenValue normalizes --when the way the CLI and MCP both need', () => {
  assert.strictEqual(sectionFields({}).when, null, '没给就等于没给，不能变成空串写进行里');
  assert.strictEqual(sectionFields({ when: true }).when, null, '裸 --when 是缺值');
  assert.strictEqual(sectionFields({ when: '   ' }).when, null);
  assert.strictEqual(sectionFields({ when: '  上周三下午  ' }).when, '上周三下午');
  assert.strictEqual(turnFields({ when: '2026-10-03' }).when, '2026-10-03');
  // 只给 --when 也算"打算改点东西"，否则 amend 会把它当成空请求拒掉
  assert.strictEqual(hasAnySection(sectionFields({ when: '2026-10-03' })), true);
  assert.strictEqual(hasAnySection(sectionFields({})), false);
});

// ------------------------------------------------------------
// 搜索分词（lib/indexer.js 的 tokenize）
// ------------------------------------------------------------

test('tokenize: a Chinese phrase matches on bigrams, not on the whole run', () => {
  const doc = tokenize('给搜索加时间分页');
  const q = tokenize('时间分页');

  // 整串 run 当词元时，两侧的 run 必须逐字相同才命中 —— 于是 gist 里嵌着
  // 「时间分页」却查不到。中文查询只能靠二字组。
  assert.ok(!doc.includes('给搜索加时间分页'), '整串 run 不该进词表：' + JSON.stringify(doc));
  assert.ok(!q.includes('时间分页'), '查询整串同样不该进词表：' + JSON.stringify(q));
  for (const term of q) {
    assert.ok(doc.includes(term), `查询词元 ${term} 必须在文档词元里`);
  }

  // 丢掉整串不等于放弃顺序判别：乱序查询多出一个文档里不存在的二字组
  const reversed = tokenize('分页时间');
  assert.ok(reversed.includes('页时') && !doc.includes('页时'),
    '「分页时间」必须因缺少二字组「页时」而命不中');
});

test('tokenize: latin words, separators and mixed CJK/latin fragments all survive', () => {
  // 分隔符就是切词点："parser.js" 天然是 parser + js，"keep-alive" 是 keep + alive
  const latin = tokenize('parser.js keep-alive');
  assert.deepStrictEqual(latin.sort(), ['alive', 'js', 'keep', 'parser'], JSON.stringify(latin));

  // 中英混排（"索引v2"）里汉字和字母之间没有分隔符，会被切成一整串 ——
  // 中文交给二字组，拉丁/数字片段必须单独成词，否则版本号查不到
  const mixed = tokenize('索引v2 分页.js');
  assert.ok(mixed.includes('v2'), '混排里的版本号要能查：' + JSON.stringify(mixed));
  assert.ok(mixed.includes('js'), '混排里的扩展名要能查：' + JSON.stringify(mixed));
  assert.ok(mixed.includes('索引') && mixed.includes('分页'));
  assert.ok(!mixed.includes('索引v2'), '混排整串同样不该进词表：' + JSON.stringify(mixed));

  assert.deepStrictEqual(tokenize('库'), ['库'], '单字 run 只能按整字命中');
  assert.deepStrictEqual(tokenize(''), []);
});

// ============================================================
// lib/repair.js —— 重编号方案与引用判定（纯函数，不落盘）
// ============================================================

const repair = require(path.join(ROOT, 'lib', 'repair'));

test('repair: planIdRenumber shifts the colliding block and everything after it', () => {
  // 两台机器各写两轮都从 T3 开始，合并后文件顺序是 1,2,3,3,4。
  // 只改重复那一块会得到 1,2,4,3 —— verify 的"顺序"检查接着报错；
  // 整体后移才是这段历史本来的读法。
  const headings = repair.collectHeadings([
    '## T1 · 一', '## T2 · 二', '## T3 · 三-A', '## T3 · 三-B', '## T4 · 四-B',
  ]);
  assert.strictEqual(headings.length, 5);
  assert.ok(repair.hasDuplicateIds(headings));

  const changes = repair.planIdRenumber(headings);
  assert.deepStrictEqual(changes.map((c) => c.from + '→' + c.to), ['3→4', '4→5'],
    JSON.stringify(changes));
  // 记录的是行号（0 基），CLI 显示时 +1
  assert.deepStrictEqual(changes.map((c) => c.line), [3, 4]);
});

test('repair: a clean log gets an empty plan — repair never renumbers what it was not asked to touch', () => {
  const headings = repair.collectHeadings(['## T1 · 一', '## T2 · 二', '## T7 · 七']);
  assert.ok(!repair.hasDuplicateIds(headings));
  // 跳号（2→7）是 verify 的 warning 管的，不在 repair 的职责里
  assert.deepStrictEqual(repair.planIdRenumber(headings), []);
});

test('repair: malformed T-ids stay put instead of being invented into the sequence', () => {
  // toPlausibleId 认不出的号（超大/非数字）由 verify 第 11 项单独管。
  // repair 如果顺手给它们排号，就是在凭空制造历史。
  const headings = repair.collectHeadings(['## T99999999999999 · 怪', '## T2 · 二']);
  assert.strictEqual(headings[0].id, null);
  assert.ok(!repair.hasDuplicateIds(headings), '畸形号不参与撞号判定');
  assert.deepStrictEqual(repair.planIdRenumber(headings), []);
});

test('repair: references are remapped in ONE pass, so a cascade cannot move a ref twice', () => {
  const map = new Map([[3, 4], [4, 5]]);
  const out = repair.remapTRefs('先做 T3，后来 T4 推翻了 T3', map);
  // 逐条 replace 的话：3→4 后再 4→5，"先做"那步会被挪成 T5
  assert.strictEqual(out.text, '先做 T4，后来 T5 推翻了 T4');
  assert.deepStrictEqual(out.hits, [3, 4, 3]);

  // 只列不改必须和改写用同一套判据，否则清单和实际改动不一致
  assert.deepStrictEqual(repair.findTRefs('先做 T3，后来 T4 推翻了 T3', map), [3, 4, 3]);
  assert.deepStrictEqual(repair.findTRefs('T9 与本表无关', map), []);
});

test('repair: derived header T-n follows the mapping, else aligns to the new latest', () => {
  const map = new Map([[3, 4], [4, 5]]);

  // 头行还指着"旧的最新轮"：那次改号正是把它自己挪走了
  assert.deepStrictEqual(
    repair.remapDerivedHeader('# Decisions · T4 · 2026-10-05', { map, oldLatest: 4, newLatest: 5 }),
    { line: '# Decisions · T5 · 2026-10-05', changed: true }
  );

  // 头行指着映射表里的号：跟着映射走
  assert.deepStrictEqual(
    repair.remapDerivedHeader('# State · T3', { map, oldLatest: 4, newLatest: 5 }),
    { line: '# State · T4', changed: true }
  );

  // 头行指着没动的号：派生计数器不是引用，不能跟着改
  assert.deepStrictEqual(
    repair.remapDerivedHeader('# State · T2', { map, oldLatest: 4, newLatest: 5 }),
    { line: '# State · T2', changed: false }
  );

  assert.deepStrictEqual(
    repair.remapDerivedHeader('# State · 没有 T 号', { map, oldLatest: 4, newLatest: 5 }),
    { line: '# State · 没有 T 号', changed: false }
  );
});

test('repair: a block heading is a definition, not a reference', () => {
  // 撞号里保留原号的那一块（## T3 · 三-A）也命中映射表 3→4。
  // 把它当引用改掉，就等于把没动的块挪走了 —— dry-run 曾报过这个假引用。
  assert.ok(repair.HEADING_RE.test('## T3 · 三-A · [测试]'));
  assert.ok(repair.HEADING_RE.test('##  T3·紧凑写法'));
  assert.ok(!repair.HEADING_RE.test('- 承接 T3 的结论'));
  assert.ok(!repair.HEADING_RE.test('### T3 · 小节不是块头'));
});

test('repair: word boundaries keep GPT4 and friends out of the reference list', () => {
  const map = new Map([[3, 4], [4, 5]]);

  // 这些都是真实正文里会出现的词。映射表带着 4，一次没有词边界的替换就会把
  // `GPT4` 写成 `GPT5` —— 那不是修编号，那是改历史。
  const prose = '模型换成 GPT4，显卡 RTX4090，编码 UTF8，协议 HTTP2，块是 T3';
  assert.deepStrictEqual(repair.findTRefs(prose, map), [3]);
  assert.strictEqual(
    repair.remapTRefs(prose, map).text,
    '模型换成 GPT4，显卡 RTX4090，编码 UTF8，协议 HTTP2，块是 T4'
  );

  // 下划线/连字符同样算"接着字母"：`T3_slug`、`T3-final` 不是引用
  assert.deepStrictEqual(repair.findTRefs('附件 T3_final.png 与 T3-final.md', map), []);

  // 句末的 `见 T3.` 必须仍然算引用 —— 只排除"点 + 2~4 个字母"这种扩展形状
  assert.deepStrictEqual(repair.findTRefs('结论见 T3.', map), [3]);
  assert.deepStrictEqual(repair.findTRefs('图在 ./T3.png 里', map), []);

  // 前后都独立才命中
  assert.deepStrictEqual(repair.findTRefs('T3 与 T4 都成立', map), [3, 4]);
});

test('repair: attachment file names are listed with an mv command, never rewritten', () => {
  const map = new Map([[3, 4], [4, 5]]);

  const hits = repair.findFileTokens('- 结构图见 T4-diagram.png: assets/T04-diagram.png，另见 T3.png', map);
  assert.deepStrictEqual(hits.map((h) => h.name), ['T4-diagram.png', 'assets/T04-diagram.png', 'T3.png']);
  assert.deepStrictEqual(hits.map((h) => h.renamed), ['T5-diagram.png', 'assets/T05-diagram.png', 'T4.png']);
  // 零填充按原 token 的位数补齐，否则改名会把命名规范改坏
  assert.strictEqual(hits[1].command, 'mv "assets/T04-diagram.png" "assets/T05-diagram.png"');

  // 不在映射表里的号（跳号、别的上下文写的 T9）不打扰
  assert.deepStrictEqual(repair.findFileTokens('assets/T9-diagram.png', map), []);

  // remapTRefs 对同一行一个字都不动：文件名那一半只能由 mv 完成
  const line = 'assets/T04-diagram.png 说明见 T4';
  assert.strictEqual(repair.remapTRefs(line, map).text, 'assets/T04-diagram.png 说明见 T5');

  // ≥100 的号不需要补零，多扩展名的 token 也要认
  const big = new Map([[100, 101]]);
  assert.deepStrictEqual(
    repair.findFileTokens('T100-report.final.png', big).map((h) => h.renamed),
    ['T101-report.final.png']
  );
});

// ============================================================
// lib/validator.js —— 附件声明的取路径判据（误报会挡住 pre-commit）
// ============================================================

const validator = require(path.join(ROOT, 'lib', 'validator'));

test('attachment refs: only the recorded path counts, never the label or a URL', () => {
  // 规范写法 `- T<n> <label>: assets/<file>`：label 里那个 `project-structure.png`
  // 是名字不是声明，整行无差别扫会把它当成第二条附件并报 error。
  assert.deepStrictEqual(
    validator.attachmentRefs('T1 project-structure.png: assets/T01-project-structure.png — 初始目录结构'),
    ['assets/T01-project-structure.png']
  );

  // markdown 图片取链接目标；裸写带 `/` 的路径也算；整行只有一个文件名也算
  assert.deepStrictEqual(validator.attachmentRefs('![T2 ui](assets/T02-ui.png "截图") — 界面'),
    ['assets/T02-ui.png']);
  assert.deepStrictEqual(validator.attachmentRefs('assets/T03-flow.svg'), ['assets/T03-flow.svg']);
  assert.deepStrictEqual(validator.attachmentRefs('T04-diff.txt'), ['T04-diff.txt']);

  // URL / 绝对路径 / `..` / 锚点 / 模板占位 —— 全都不能当本地附件
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: https://cdn.example.com/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: //cdn.example.com/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: example.com/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: /home/me/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: C:/Users/me/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: ../../outside/T05-a.png'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 ref: #section-anchor'), []);
  assert.deepStrictEqual(validator.attachmentRefs('T5 <label>: assets/T05-<slug>.<ext> — <what it is>'), []);

  // 版本号不是文件
  assert.deepStrictEqual(validator.attachmentRefs('T6 bump: 1.0 → 1.2'), []);

  // Windows 分隔符归一之后照样是相对路径（String.raw：`\a` 在普通字符串里会被吃掉）
  assert.deepStrictEqual(validator.attachmentRefs(String.raw`T7 map: ContextPocket\assets\T07-map.png`),
    ['ContextPocket/assets/T07-map.png']);
});

test('isCheckableAttachmentRef keeps the host-like and out-of-pocket shapes out', () => {
  assert.strictEqual(validator.isCheckableAttachmentRef('assets/T01-a.png'), true);
  assert.strictEqual(validator.isCheckableAttachmentRef('T01-a.png'), true);
  assert.strictEqual(validator.isCheckableAttachmentRef('https://x.com/a.png'), false);
  assert.strictEqual(validator.isCheckableAttachmentRef('cdn.x.com/a.png'), false);
  assert.strictEqual(validator.isCheckableAttachmentRef('./a.png'), true);
  assert.strictEqual(validator.isCheckableAttachmentRef('../a.png'), false);
  assert.strictEqual(validator.isCheckableAttachmentRef('T01-<slug>.png'), false);
  assert.strictEqual(validator.isCheckableAttachmentRef(''), false);
});

// ------------------------------------------------------------
// 版本号
// ------------------------------------------------------------

test('pkgVersion reads package.json and degrades to the fallback without one', () => {
  const { pkgVersion, FALLBACK_VERSION } = require(path.join(ROOT, 'lib', 'version'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));

  const here = pkgVersion();
  assert.strictEqual(here.source, 'package.json', '在仓库里跑就必须读得到 package.json');
  assert.strictEqual(here.version, pkg.version);

  // 目录式安装（只拷 bin/ 与 lib/，没有 package.json）不能崩，必须还是有号可报
  const bare = pkgVersion(tmpProject('unit-version-no-pkg'));
  assert.strictEqual(bare.source, 'fallback');
  assert.strictEqual(bare.version, FALLBACK_VERSION);
});

// package.json 是唯一真值，其余六处都是它的抄本：静态文件没法自己算，所以只能靠用例逐处比对。
// 1.5.3 之前这条锁只盯 SKILL.md / FALLBACK_VERSION / CHANGELOG 三处，docs 里的三串版本号
// 全靠发版时手工同步，漏改不会在任何入口报错，只会让不同页面各说一个号——报警器必须长在测试里。
function assertVersionStamp(text, re, label, expected) {
  const hit = text.match(re);
  assert.ok(hit, label + ' 里找不到版本号锚点（正则写宽了，或文档改版了）');
  assert.strictEqual(hit[1], expected, label + ' 的版本号抄本与 package.json 漂开了');
}

test('every copy of the skill version says the same number as package.json', () => {
  const { FALLBACK_VERSION, DISPLAY_VERSION } = require(path.join(ROOT, 'lib', 'version'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));

  const skill = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf-8');
  const stamped = skill.match(/^version:\s*(\S+)\s*$/m);
  assert.ok(stamped, 'SKILL.md 的 frontmatter 必须有 `version:` 一行');
  assert.strictEqual(stamped[1], pkg.version, 'SKILL.md 的 version 与 package.json 漂开了');

  assert.strictEqual(FALLBACK_VERSION, pkg.version,
    'lib/version.js 的 FALLBACK_VERSION 与 package.json 不一致：兜底值本该就是当前版本号');

  // 对外展示规则（ROADMAP §12 + hotfix 追加 + 4.0-v1 修订）：一律
  // major.minor-<版本名>[-<预发布后缀>]，稳定版 4.0.0 → `4.0-quan`，
  // 预发布版 4.0-v1 → `4.0-quan-v1`。这条锁盯的是「规则」而不是某个具体号——
  // 升版本时不用改用例。
  const dash = pkg.version.indexOf('-');
  const core = dash === -1 ? pkg.version : pkg.version.slice(0, dash);
  const prerelease = dash === -1 ? '' : pkg.version.slice(dash);
  const expectedDisplay = core.split('.').slice(0, 2).join('.') + '-quan' + prerelease;
  assert.strictEqual(DISPLAY_VERSION, expectedDisplay,
    'DISPLAY_VERSION 违反展示规则：稳定版是 major.minor + 版本名（如 3.0-quan），预发布显示完整串');

  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf-8');
  assert.ok(changelog.includes('## [' + pkg.version + '] - '),
    'package.json 已是 ' + pkg.version + '，CHANGELOG 却没有 `## [' + pkg.version + '] - <日期>` 这节定版标题'
    + '（CONTRIBUTING「发布流程」第 2 步没做完）');

  // docs 三处：先用真实文本比对，再把版本号替换成 9.9.9 反证这条锁真的会报红——
  // 免得有人把正则写宽、或锚到不含版本号的字符串上，让用例变成永远通过的摆设。
  // 版本号里的预发布后缀（-preview / -hotfix1 等）是版本号的一部分，正则必须整串吞下，
  // 否则 2.1-preview 会被截成 2.1 去比对，锁永远红。patch 位也是可选的：preview 通道
  // 的版本号就是「两位 + 后缀」（2.1-preview），不补三位。
  const SEMVER = '(\\d+\\.\\d+(?:\\.\\d+)?(?:-[0-9A-Za-z.-]+)?)';
  const docStamps = [
    ['docs/COMPATIBILITY.md', new RegExp('对应 skill ' + SEMVER)],
    ['docs/FAQ.md', new RegExp('"version":"' + SEMVER + '"')],
    ['docs/MIGRATION.md', new RegExp('\\|\\s*`' + SEMVER + '`\\s*\\|\\s*遵循 \\[语义化版本\\]')],
  ];
  for (const [rel, re] of docStamps) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
    assertVersionStamp(text, re, rel, pkg.version);
    const drifted = text.replace(re, (m) => m.replace(pkg.version, '9.9.9'));
    assert.throws(() => assertVersionStamp(drifted, re, rel, pkg.version),
      /漂开了/, rel + ' 的锚点必须在抄本漂开时真的报红');
  }
});

// npm 首发（1.6.0）之前的 package.json 只有 bin/files/main，缺 repository / homepage / bugs，
// npm 页面会是个没有仓库链接的三无包。这些字段漏了不会让任何命令报错，只会在发布后才被人发现。
test('npm package metadata and file whitelist are ready for a public first publish', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));

  // bin 路径写错是首发最典型的翻车：装完命令找不到，而本地 npm link 一直能用
  assert.ok(pkg.bin && typeof pkg.bin === 'object', 'package.json 必须声明 bin');
  assert.ok(Object.keys(pkg.bin).length >= 2, 'CLI 与 MCP 两个 bin 都要在');
  for (const [name, rel] of Object.entries(pkg.bin)) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)),
      `bin.${name} 指向的 ${rel} 不存在，装到全局会是个空命令`);
  }

  // files 白名单：漏掉任何一项，用户拿到的包就会缺运行时真要读的文件
  const mustHave = [
    'bin/', 'lib/', 'templates/', 'assets/', 'scripts/', 'edition.json',
    'docs/COMPATIBILITY.md', 'docs/CONTEXT-RUNTIME.md', 'docs/FAQ.md',
    'docs/MIGRATION.md', 'docs/ROADMAP.md', 'docs/format-spec.md', 'docs/handoff-scenario.md',
    'mcp-server.js', 'SKILL*.md', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'LICENSE',
  ];
  for (const entry of mustHave) {
    assert.ok(pkg.files.includes(entry),
      `files 白名单缺 ${entry}：首发包会少文件（新增文件后请看 CONTRIBUTING「发布流程」第 5 步）`);
  }
  assert.ok(!pkg.files.includes('docs/'),
    '发布包应逐项列出用户文档，避免把开发交接和历史路线材料一并打包');
  for (const rel of ['bin/context-pocket.js', 'mcp-server.js', 'lib/version.js', 'SKILL.md', 'LICENSE']) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `首发包必需的 ${rel} 不在仓库里`);
  }

  assert.ok(pkg.repository && /github\.com\/Wink305\/ContextPocket/.test(pkg.repository.url),
    'repository.url 要指向本仓库，npm 页面才有源码链接');
  assert.ok(pkg.homepage && /github\.com\/Wink305\/ContextPocket/.test(pkg.homepage),
    'homepage 要指向本仓库');
  assert.ok(pkg.bugs && /\/issues/.test(pkg.bugs.url), 'bugs.url 要指向 issues');
});

// 发布流程文档把 npm publish 漏了整整六个版本，而 CHANGELOG 里两处旧注释却默认它存在——
// 这类"文档自己打架"只能靠用例盯住。README 的哨兵是刻意的：包真发出去后它会报红，
// 提醒维护者把「尚未发布」那段换成 registry 安装命令（同时删掉这条断言）。
test('release checklist keeps the npm publish step and the not-published notices in sync', () => {
  const contributing = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf-8');
  const flow = contributing.slice(contributing.indexOf('## 发布流程'));
  assert.ok(flow.includes('npm publish'), 'CONTRIBUTING 的发布流程必须真的写出 npm publish 这一步');
  assert.ok(flow.includes('npm adduser') && flow.includes('2FA'),
    '首发要写清登录 + 2FA 由维护者本人完成，否则会被误当成一条普通命令');

  const en = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf-8');
  const zh = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf-8');
  assert.ok(/never been published to the npm registry/.test(en),
    'README.md 必须如实写明尚未首发；npm publish 成功后请把这段换成 registry 安装命令并更新本用例');
  assert.ok(/尚未发布到 npm registry/.test(zh),
    'README.zh-CN.md 必须如实写明尚未首发；npm publish 成功后请同步改这段与本用例');
});

// CI 曾只在 push main / PR 触发：tag 推上去没有任何门禁，1.5.1 就是 Release 发完
// 才发现 main 那条 run 是红的。tags 过滤和全部门禁都锁住，防止以后改 workflow 时
// 把发版这道自动闸悄悄删掉；反证确保锚点不是"永远通过"的摆设。
test('CI workflow gates release tags with the same checks as main', () => {
  const rel = '.github/workflows/ci.yml';
  const wf = fs.readFileSync(path.join(ROOT, rel), 'utf-8');

  const assertGates = (text) => {
    assert.ok(/tags:\s*\[\s*'\[0-9\]\*'\s*,\s*'v\*'\s*,\s*'ContextPocket-\*'\s*\]/.test(text),
      rel + " 的 on.push 必须含 tags: ['[0-9]*', 'v*', 'ContextPocket-*']：2.0.1-hotfix1 起 tag 去 v 前缀，"
      + '裸版本号由 [0-9]* 触发、历史 v* 继续兼容，3.0 家族的 ContextPocket-* tag 也必须触发门禁');
    for (const cmd of ['node scripts/sync-core.js', 'node scripts/sync-yuan-quan.js', 'npm run lint', 'node tests/run.js', 'npm run smoke', 'npm run smoke-live']) {
      assert.ok(text.includes(cmd), rel + ' 缺 ' + cmd + '：tag 触发了却少跑一道门禁');
    }
    assert.ok(/actions\/checkout@v5/.test(text),
      rel + ' 必须用 actions/checkout@v5：v4 已进入 Node 20 deprecation 告警');
    assert.ok(/actions\/setup-node@v5/.test(text),
      rel + ' 必须用 actions/setup-node@v5：v4 已进入 Node 20 deprecation 告警');
    // 3.8 起 CI 有两个 job（gate + xi-lite），每个 job 都自带 checkout / setup-node。
    // 只查「出现过 v5」会被另一个 job 里的 v5 蒙混过去：回退其中一个 job 的版本，
    // 正则仍然命中，门禁却不再报红。所以额外锁「不许出现旧版」——回退任何一处都要红。
    assert.ok(!/actions\/checkout@v[1-4]\b/.test(text),
      rel + ' 不得回退 actions/checkout 到 v4 及更早：每个 job 都要用 v5');
    assert.ok(!/actions\/setup-node@v[1-4]\b/.test(text),
      rel + ' 不得回退 actions/setup-node 到 v4 及更早：每个 job 都要用 v5');
    assert.ok(/matrix:\s*\n\s+node:\s*\[\s*'18'\s*,\s*'20'\s*,\s*'22'\s*\]/.test(text),
      rel + " 必须覆盖 Node 18 / 20 / 22 矩阵：matrix.node: ['18', '20', '22']");
    assert.ok(text.includes('node-version: ${{ matrix.node }}'),
      rel + ' 的 setup-node 必须读 matrix.node，不能写死一个版本');
  };
  assertGates(wf);

  assert.throws(() => assertGates(wf.replace(/tags:\s*\[\s*'\[0-9\]\*'\s*,\s*'v\*'\s*,\s*'ContextPocket-\*'\s*\]/, "tags: ['none']")),
    /on\.push/, 'tags 锚点必须在触发条件被改掉时真的报红');
  assert.throws(() => assertGates(wf.replace('node scripts/sync-yuan-quan.js', 'echo skipped')),
    /sync-yuan-quan/, 'Yuan Quan runtime sync gate 必须在移除时真的报红');
  assert.throws(() => assertGates(wf.replace('npm run smoke-live', 'echo skipped')),
    /smoke-live/, '发布门禁必须在少一道时真的报红');
  assert.throws(() => assertGates(wf.replace("node: ['18', '20', '22']", "node: ['20']")),
    /Node 18 \/ 20 \/ 22/, '矩阵锚点必须在缩水时真的报红');
  assert.throws(() => assertGates(wf.split('actions/checkout@v5').join('actions/checkout@v4')),
    /checkout@v5/, 'actions 版本锚点必须在回退时真的报红');
  assert.throws(() => assertGates(wf.split('actions/setup-node@v5').join('actions/setup-node@v4')),
    /setup-node@v5/, 'setup-node 版本锚点必须在回退时真的报红');
});

// 发版脚本曾把 tag / zip / notes 全留在人脑里：同一个版本两次打包可能内容不同。
// 这里只锁零依赖的纯函数与 zip 写入器；真正跑 npm pack / gh 仍由脚本自身负责。
test('release script: tag rules, args and the zero-dependency zip writer stay stable', () => {
  const release = require(path.join(ROOT, 'scripts', 'release'));

  assert.strictEqual(release.buildTag('3.0', { name: 'yuan' }), 'ContextPocket-3.0-yuan');
  assert.strictEqual(release.buildTag('3.0', { name: 'xi' }, 'Custom-1'), 'Custom-1');

  const parsed = release.parseArgs(['yuan', '--yes', '--version', '3.0', '--tag=Custom', '--draft']);
  assert.strictEqual(parsed.edition, 'yuan');
  assert.strictEqual(parsed.flags.yes, true);
  assert.strictEqual(parsed.flags.version, '3.0');
  assert.strictEqual(parsed.flags.tag, 'Custom');
  assert.strictEqual(parsed.flags.draft, true);

  assert.strictEqual(release.crc32(Buffer.from('123456789')), 0xCBF43926,
    'CRC32 必须与标准测试向量一致');

  const dir = tmpProject('release-zip');
  const source = path.join(dir, 'pkg');
  fs.mkdirSync(path.join(source, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(source, 'a.txt'), 'alpha\n', 'utf-8');
  fs.writeFileSync(path.join(source, 'sub', 'b.txt'), 'beta\n', 'utf-8');

  const zipPath = path.join(dir, 'out.zip');
  const info = release.createZip(source, zipPath, 'ContextPocket-3.0-test');
  assert.strictEqual(info.files, 2, JSON.stringify(info));
  const buffer = fs.readFileSync(zipPath);
  assert.strictEqual(buffer.readUInt32LE(0), 0x04034b50, 'zip 必须以 local file header 开头');
  assert.ok(buffer.includes(Buffer.from('ContextPocket-3.0-test/a.txt')), 'zip 内必须有顶层目录前缀');
  assert.ok(buffer.includes(Buffer.from('ContextPocket-3.0-test/sub/b.txt')));
  assert.strictEqual(buffer.readUInt32LE(buffer.length - 22), 0x06054b50, 'zip 必须以 EOCD 结尾');
});

test('parser: resident parse cache reuses by signature and invalidates after a write', () => {
  const parser = require(path.join(ROOT, 'lib', 'parser'));
  const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
  const dir = tmpProject('parse-cache');
  const { pocketDir } = bootstrap(dir, {});

  parser.disableParseCache();
  const offA = parser.parseAll(pocketDir);
  const offB = parser.parseAll(pocketDir);
  assert.notStrictEqual(offA, offB, '默认关闭时每次都应重新解析');

  parser.enableParseCache();
  try {
    const cachedA = parser.parseAll(pocketDir);
    const cachedB = parser.parseAll(pocketDir);
    assert.strictEqual(cachedA, cachedB, '启用后签名一致必须复用同一份解析结果');

    fs.appendFileSync(path.join(pocketDir, 'log.md'), [
      '',
      '## T1 · cache invalidation · [test]',
      '',
      '### User',
      '- u',
      '',
      '### Action',
      '- a',
      '',
    ].join('\n'), 'utf-8');

    const after = parser.parseAll(pocketDir);
    assert.notStrictEqual(after, cachedA, '源文件变化必须重新解析');
    assert.strictEqual(after.log.latestT, 1, '重新解析必须看到新轮次');
  } finally {
    parser.disableParseCache();
  }
});

test('query: rank resolver keeps bare --rank graph-only and accepts bm25', () => {
  const { resolveRankMode } = require(path.join(ROOT, 'lib', 'query'));
  assert.strictEqual(resolveRankMode(undefined), 'default');
  assert.strictEqual(resolveRankMode(false), 'default');
  assert.strictEqual(resolveRankMode(true), 'graph');
  assert.strictEqual(resolveRankMode('true'), 'graph');
  assert.strictEqual(resolveRankMode('false'), 'default');
  assert.strictEqual(resolveRankMode('graph'), 'graph');
  assert.strictEqual(resolveRankMode('bm25'), 'bm25');
  assert.throws(() => resolveRankMode('nope'), /--rank must be bm25/);
});

test('rank: shared BM25 formula is the one both indexes use', () => {
  const { termStats, bm25Score, BM25_K1, BM25_B } = require(path.join(ROOT, 'lib', 'rank'));

  const stats = termStats([['alpha', 'beta', 'alpha'], ['gamma']], new Set(['alpha']));
  assert.deepStrictEqual(stats, { counts: { alpha: 2 }, length: 4 }, JSON.stringify(stats));
  assert.strictEqual(termStats([], new Set(['alpha'])).length, 0);

  const base = {
    tf: { alpha: 2 },
    length: 4,
    avgLength: 10,
    terms: ['alpha'],
    df: { alpha: 2 },
    totalDocs: 10,
  };
  const plain = bm25Score(base);
  assert.ok(plain > 0, JSON.stringify(plain));
  assert.strictEqual(bm25Score(Object.assign({}, base, { df: { alpha: 0 } })), 0,
    'df=0 的词不能贡献分数');
  assert.strictEqual(bm25Score(Object.assign({}, base, { weights: { alpha: 2 } })), plain * 2,
    'yuan 的字段权重必须是乘数');
  assert.strictEqual(BM25_K1, 1.2);
  assert.strictEqual(BM25_B, 0.75);
});

test('mcp-runtime: framing, initialize negotiation and tool calls are shared', () => {
  const { createRuntime, LATEST_PROTOCOL_VERSION } = require(path.join(ROOT, 'lib', 'mcp-runtime'));
  const out = [];
  const runtime = createRuntime({
    name: 'test-server',
    version: '3.0',
    instructions: 'hello',
    tools: [{ name: 'echo', inputSchema: { type: 'object' } }],
    callTool: (name, args) => {
      if (name === 'boom') throw new Error('boom');
      return { content: [{ type: 'text', text: name + ':' + JSON.stringify(args) }] };
    },
    write: (message) => out.push(message),
  });

  runtime.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' },
  }));
  runtime.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  runtime.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { x: 1 } },
  }));
  runtime.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }));
  runtime.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  runtime.handleLine('{bad');
  runtime.handleLine(JSON.stringify([
    { jsonrpc: '2.0', id: 5, method: 'ping' },
    { jsonrpc: '2.0', id: 6, method: 'nope' },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'boom', arguments: {} } },
  ]));
  runtime.handleLine(JSON.stringify({
    jsonrpc: '2.0', id: 8, method: 'initialize', params: { protocolVersion: '1999-01-01' },
  }));
  runtime.handleLine(JSON.stringify({ id: 9, method: 'ping' }));

  assert.strictEqual(out[0].result.protocolVersion, '2025-03-26');
  assert.strictEqual(out[0].result.serverInfo.name, 'test-server');
  assert.strictEqual(out[0].result.instructions, 'hello');
  assert.strictEqual(out[1].result.tools.length, 1);
  assert.match(out[2].result.content[0].text, /echo:\{"x":1\}/);
  assert.deepStrictEqual(out[3].result, {});
  assert.strictEqual(out[4].error.code, -32700, '坏 JSON 必须回 parse error');
  assert.deepStrictEqual(out[5].result, {});
  assert.strictEqual(out[6].error.code, -32601);
  assert.strictEqual(out[7].result.isError, true, 'callTool 抛错必须兜底成工具错误');
  assert.strictEqual(out[8].result.protocolVersion, LATEST_PROTOCOL_VERSION,
    '不认识的协议版本回落到最新版');
  assert.strictEqual(out[9].error.code, -32600, '缺 jsonrpc 字段必须是 invalid request');
  assert.strictEqual(out.length, 10, '通知不能产生响应：' + JSON.stringify(out));
});

// ------------------------------------------------------------
// graph-core：工作区时间图的纯图原语
// ------------------------------------------------------------

test('graph-core: parseCrossRefs only accepts qualified pocket:Tn and keeps first-seen order', () => {
  const { parseCrossRefs } = require(path.join(ROOT, 'lib', 'graph-core'));
  assert.deepStrictEqual(
    parseCrossRefs('see api:T5, then WEB:T2; api:T5 again; bare T7; ghost:T0'),
    [{ pocket: 'api', tId: 5 }, { pocket: 'web', tId: 2 }]
  );
  assert.deepStrictEqual(parseCrossRefs('nothing here'), []);
  assert.deepStrictEqual(parseCrossRefs(''), []);
});

test('graph-core: activeOnDate never guesses a date and treats the range as inclusive', () => {
  const { activeOnDate } = require(path.join(ROOT, 'lib', 'graph-core'));
  assert.strictEqual(activeOnDate({ date: null }, null), true, '不做 as-of 时无日期节点仍可用');
  assert.strictEqual(activeOnDate({ date: null }, '2026-11-02'), false, '无日期节点在 as-of 下不可见');
  assert.strictEqual(activeOnDate({ date: '2026-11-03' }, '2026-11-02'), false);
  assert.strictEqual(activeOnDate({ date: '2026-11-02' }, '2026-11-02'), true);
  assert.strictEqual(activeOnDate({ dateFrom: '2026-11-01', dateTo: '2026-11-03' }, '2026-11-04'), false);
  assert.strictEqual(activeOnDate({ dateFrom: '2026-11-01', dateTo: '2026-11-03' }, '2026-11-03'), true);
});

test('graph-core: buildAdjacency skips weak/missing edges, is bidirectional and bounded', () => {
  const { buildAdjacency } = require(path.join(ROOT, 'lib', 'graph-core'));
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const edges = [
    { from: 'a', to: 'b', type: 'references', evidence: 'strong' },
    { from: 'a', to: 'c', type: 'references', evidence: 'weak' },
    { from: 'a', to: 'ghost', type: 'references', evidence: 'strong' },
    { from: 'b', to: 'd', type: 'references', evidence: 'strong' },
  ];
  const full = buildAdjacency(nodes, edges);
  assert.deepStrictEqual(full.get('a').map((item) => item.id), ['b']);
  assert.deepStrictEqual(full.get('b').map((item) => item.id), ['a', 'd']);
  assert.deepStrictEqual(full.get('d').map((item) => item.id), ['b']);
  assert.deepStrictEqual(full.get('c'), []);
  const bounded = buildAdjacency(nodes, edges, { maxDegree: 1 });
  assert.deepStrictEqual(bounded.get('b').map((item) => item.id), ['a'], 'maxDegree 截断按 id 排序');
});

test('graph-core: expandByDate is deterministic, typed, dated and bounded', () => {
  const { expandByDate } = require(path.join(ROOT, 'lib', 'graph-core'));
  const nodes = [
    { id: 'api:T1', pocket: 'api', type: 'T', date: '2026-11-01' },
    { id: 'web:T1', pocket: 'web', type: 'T', date: '2026-11-01' },
    { id: 'web:T2', pocket: 'web', type: 'T', date: '2026-11-03' },
    { id: 'web:adr:ADR-1', pocket: 'web', type: 'ADR', date: '2026-11-03' },
    { id: 'api:file:src/a.js', pocket: 'api', type: 'file', date: null },
  ];
  const edges = [
    { from: 'api:T1', to: 'web:T1', type: 'x-ref', evidence: 'strong', scope: 'cross', date: '2026-11-01' },
    { from: 'api:T1', to: 'api:file:src/a.js', type: 'modifies', evidence: 'strong', scope: 'intra' },
    { from: 'web:T1', to: 'web:T2', type: 'references', evidence: 'strong', scope: 'intra' },
    { from: 'web:T1', to: 'web:adr:ADR-1', type: 'decided-in', evidence: 'strong', scope: 'intra' },
    { from: 'api:T1', to: 'web:T2', type: 'x-ref', evidence: 'weak', scope: 'cross' },
  ];
  const graph = { nodes, edges };
  const one = expandByDate(graph, ['api:T1'], 1);
  assert.deepStrictEqual(one.results.map((item) => item.id), ['web:T1'], '弱边不参与，文件类型不返回');
  assert.strictEqual(one.results[0].scope, 'cross');
  assert.deepStrictEqual(expandByDate(graph, ['api:T1'], 1), one, '同样输入必须逐字一致');

  const two = expandByDate(graph, ['api:T1'], 2);
  assert.deepStrictEqual(two.results.map((item) => item.id).sort(), ['web:T1', 'web:T2', 'web:adr:ADR-1']);
  assert.deepStrictEqual(two.results.find((item) => item.id === 'web:T2').path.map((edge) => edge.type),
    ['x-ref', 'references']);

  assert.deepStrictEqual(expandByDate(graph, ['api:T1'], 1, { asOf: '2026-11-01' }).results.map((i) => i.id),
    ['web:T1'], '11-01 时 web:T1 已存在，11-02 之后的不应出现');
  assert.deepStrictEqual(expandByDate(graph, ['api:T1'], 1, { asOf: '2026-10-31' }).results, [],
    '种子在 as-of 之前还不存在时不能扩展');

  assert.deepStrictEqual(expandByDate(graph, ['api:T1'], 1, { exclude: ['web:T1'] }).results, []);
  assert.deepStrictEqual(expandByDate(graph, ['api:T1'], 1, { resultTypes: ['ADR'] }).results, []);

  const bounded = expandByDate(graph, ['api:T1'], 2, { maxNodes: 1 });
  assert.strictEqual(bounded.results.length, 1);
  assert.strictEqual(bounded.hasMore, true);
});

test('graph-core: normalizeKey and daysBetween are the shared derived-edge primitives', () => {
  const { normalizeKey, daysBetween } = require(path.join(ROOT, 'lib', 'graph-core'));
  assert.strictEqual(normalizeKey('  Use   JWT  '), 'use jwt');
  assert.strictEqual(normalizeKey(null), '');
  assert.strictEqual(daysBetween('2026-11-01', '2026-11-03'), 2);
  assert.strictEqual(daysBetween('2026-11-03', '2026-11-01'), 2, '差值取绝对值');
  assert.strictEqual(daysBetween('2026-11-01', '2026-13-01'), null);
  assert.strictEqual(daysBetween(null, '2026-11-01'), null);
});

test('graph-core: weak edges need an explicit includeWeak, and crossOnlyTypes filters bridges', () => {
  const { buildAdjacency, expandByDate } = require(path.join(ROOT, 'lib', 'graph-core'));
  const nodes = [
    { id: 'a:T1', pocket: 'a', type: 'T', date: '2026-11-01' },
    { id: 'a:file:x', pocket: 'a', type: 'file', date: '2026-11-01' },
    { id: 'b:file:x', pocket: 'b', type: 'file', date: '2026-11-02' },
  ];
  const edges = [
    { from: 'a:T1', to: 'a:file:x', type: 'modifies', evidence: 'strong', scope: 'intra' },
    { from: 'a:file:x', to: 'b:file:x', type: 'shared-file', evidence: 'weak', scope: 'cross' },
  ];
  assert.deepStrictEqual(buildAdjacency(nodes, edges).get('a:file:x').map((item) => item.id), ['a:T1']);
  assert.deepStrictEqual(buildAdjacency(nodes, edges, { includeWeak: true }).get('a:file:x').map((item) => item.id),
    ['a:T1', 'b:file:x']);

  const crossOnly = expandByDate({ nodes, edges }, ['a:T1'], 2, {
    includeWeak: true,
    resultTypes: ['T', 'file'],
    crossOnlyTypes: ['file'],
    includeEdge: (edge) => edge.evidence !== 'weak' || edge.type === 'shared-file',
  });
  assert.deepStrictEqual(crossOnly.results.map((item) => item.id), ['b:file:x']);
  assert.strictEqual(crossOnly.results[0].scope, 'cross');
});
