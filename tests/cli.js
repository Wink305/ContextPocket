'use strict';

/**
 * CLI 契约测试：以子进程方式跑真实入口，重点验证 --json 的承诺
 * （SKILL.md 写着 "Use --json for machine-readable output"，那就必须成立）
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, makePocket, makeLinkedPocket, makeV1Pocket, tmpProject, ROOT, writePocketFile, readPocketFile } = require('./harness');

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const { HELP_COL } = require(path.join(ROOT, 'lib', 'help'));
const sessionKernel = require(path.join(ROOT, 'lib', 'session-kernel'));

function runCli(args, dir) {
  const argv = [...args];
  if (dir) argv.push('--dir', dir);
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...argv], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

/** --json 的输出必须是"一行能 JSON.parse 的东西"，不能混进排版 */
function parseJsonLine(result) {
  const lines = result.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  assert.strictEqual(lines.length, 1, '--json 只应输出一行，实际：\n' + result.stdout);
  return JSON.parse(lines[0]);
}

/** hub 里的项目 key 统一为绝对路径 + 正斜杠（Windows / macOS / Linux 同一份） */
function hubKey(dir) {
  return path.resolve(dir).replace(/\\/g, '/');
}

test('cli: status --json is one parseable line', () => {
  const { pocketDir } = makePocket('cli-status');
  const r = runCli(['status', '--json'], pocketDir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, true);
  assert.strictEqual(typeof data.latestT, 'number');
  assert.strictEqual(typeof data.requirements.open, 'number');
});

test('cli: human output is untouched by --json support', () => {
  const { pocketDir } = makePocket('cli-human');
  const r = runCli(['status'], pocketDir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(/ContextPocket · Status/.test(r.stdout));
  assert.ok(!/^\{/.test(r.stdout.trim()));
});

test('cli: log append --json reports the id the next status uses', () => {
  const { pocketDir } = makePocket('cli-append');
  const before = parseJsonLine(runCli(['status', '--json'], pocketDir)).latestT;
  const appended = parseJsonLine(runCli(['log', 'append', '--gist', 'cli probe', '--user', 'u', '--action', 'a', '--json'], pocketDir));
  assert.strictEqual(appended.ok, true);
  assert.strictEqual(appended.tId, before + 1);
  assert.strictEqual(parseJsonLine(runCli(['status', '--json'], pocketDir)).latestT, before + 1);
});

test('cli: missing T-id is a JSON error with exit 1', () => {
  const { pocketDir } = makePocket('cli-recall-missing');
  const r = runCli(['recall', '--json'], pocketDir);
  assert.strictEqual(r.code, 1);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.ok(/T-id/.test(data.error));
});

test('cli: unknown command is a JSON error, not a stack trace', () => {
  const { pocketDir } = makePocket('cli-unknown');
  const r = runCli(['such', 'command', '--json'], pocketDir);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(parseJsonLine(r).ok, false);
});

test('cli: no pocket is a JSON error with exit 1', () => {
  const projectDir = tmpProject('cli-nopocket');
  const r = runCli(['status', '--json'], projectDir);
  assert.strictEqual(r.code, 1);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.ok(/ContextPocket/.test(data.error));
});

test('cli: verify --json keeps the non-zero exit code', () => {
  const { pocketDir } = makePocket('cli-verify');
  // 直接造一个缺 User 段的块，让 verify 报错
  const logPath = path.join(pocketDir, 'log.md');
  fs.appendFileSync(logPath, '\n## T900 · broken block\n\n### Action\n- touched x.js\n\n', 'utf-8');
  const r = runCli(['verify', '--json'], pocketDir);
  assert.strictEqual(r.code, 1, '有 error 时 verify 必须返回 1：' + r.stdout);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.ok(data.errorCount > 0);
});

test('cli: search --json count matches the result list', () => {
  const { pocketDir } = makePocket('cli-search');
  runCli(['log', 'append', '--gist', 'uniquekw turn', '--user', 'u', '--json'], pocketDir);
  const data = parseJsonLine(runCli(['search', 'uniquekw', '--json'], pocketDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.count, data.results.length);
  assert.ok(data.count >= 1);
});

const rowKey = (r) => (r.type === 'T' ? 'T' + r.id
  : r.type === 'ADR' ? 'ADR' + r.adrId
    : r.type === 'R' ? 'R' + r.rId
      : 'pref:' + r.line);

test('cli: index vs --no-index search return the same hits in the same order', () => {
  const { pocketDir } = makePocket('cli-search-parity');
  for (let i = 1; i <= 3; i++) {
    runCli(['log', 'append', '--gist', 'parity turn ' + i, '--user', 'u', '--no-index', '--json'], pocketDir);
  }
  runCli(['decision', 'add', '--title', 'parity decision', '--json'], pocketDir);
  runCli(['req', 'add', 'parity requirement', '--json'], pocketDir);

  const viaIndex = parseJsonLine(runCli(['search', 'parity', '--json'], pocketDir));
  const scanned = parseJsonLine(runCli(['search', 'parity', '--no-index', '--json'], pocketDir));

  // 不只是数量一致：顺序也要一致，否则 --offset 翻页会随路径丢条或重条
  assert.deepStrictEqual(viaIndex.results.map(rowKey), scanned.results.map(rowKey),
    '两条搜索路径的命中序列必须完全相同');
  assert.strictEqual(viaIndex.total, scanned.total);
  assert.ok(viaIndex.results.some((r) => r.type === 'ADR'), 'ADR 应可被搜到');
  assert.ok(viaIndex.results.some((r) => r.type === 'R'), '需求应可被搜到');
});

test('cli: search --rank bm25 reorders matches without changing the hit set', () => {
  const { pocketDir } = makePocket('cli-search-bm25');
  runCli(['log', 'append', '--gist', 'alpha short', '--user', 'u', '--action', 'a', '--json'], pocketDir);
  const filler = Array.from({ length: 80 }, (_, i) => 'filler' + i).join(' ');
  runCli(['log', 'append', '--gist', 'alpha long', '--user', 'u',
    '--action', 'touched ' + filler + ' files', '--json'], pocketDir);

  const plain = parseJsonLine(runCli(['search', 'alpha', '--json'], pocketDir));
  const bm25 = parseJsonLine(runCli(['search', 'alpha', '--rank', 'bm25', '--json'], pocketDir));

  assert.strictEqual(plain.rank, undefined, '默认排序不应新增 rank 字段');
  assert.strictEqual(bm25.rank, 'bm25');
  assert.strictEqual(bm25.total, plain.total, 'BM25 只换顺序，不换命中集合');
  assert.deepStrictEqual(
    bm25.results.map(rowKey).slice().sort(),
    plain.results.map(rowKey).slice().sort(),
    '两条排序的命中集合必须相同'
  );
  assert.notDeepStrictEqual(plain.results.map(rowKey), bm25.results.map(rowKey),
    'BM25 必须真的重排：' + JSON.stringify({ plain: plain.results, bm25: bm25.results }));
  assert.strictEqual(bm25.results[0].gist, 'alpha short', '短文档在 BM25 下应排前');

  const scanned = parseJsonLine(runCli(['search', 'alpha', '--rank', 'bm25', '--no-index', '--json'], pocketDir));
  assert.deepStrictEqual(scanned.results.map(rowKey), bm25.results.map(rowKey),
    'BM25 在索引与现场扫描两条路径上必须同序');

  const bad = runCli(['search', 'alpha', '--rank', 'nope', '--json'], pocketDir);
  assert.strictEqual(bad.code, 1);
  assert.match(parseJsonLine(bad).error, /--rank must be bm25/);
});

test('cli: search --limit/--offset page without hiding the total', () => {
  const { pocketDir } = makePocket('cli-search-page');
  for (let i = 1; i <= 5; i++) {
    runCli(['log', 'append', '--gist', 'paged turn ' + i, '--user', 'u', '--no-index', '--json'], pocketDir);
  }

  const page1 = parseJsonLine(runCli(['search', 'paged', '--limit', '2', '--json'], pocketDir));
  assert.strictEqual(page1.total, 5, 'total 必须是全量命中数，不是本页条数');
  assert.strictEqual(page1.count, 2);
  assert.strictEqual(page1.offset, 0);
  assert.strictEqual(page1.limit, 2);
  assert.strictEqual(page1.hasMore, true);

  const page3 = parseJsonLine(runCli(['search', 'paged', '--limit', '2', '--offset', '4', '--json'], pocketDir));
  assert.strictEqual(page3.count, 1);
  assert.strictEqual(page3.hasMore, false);

  // 逐页拼起来 = 一次全量：分页不能引入重条或漏条
  const all = parseJsonLine(runCli(['search', 'paged', '--limit', '0', '--json'], pocketDir));
  assert.strictEqual(all.count, 5, '--limit 0 应返回全部');
  assert.strictEqual(all.hasMore, false);
  const paged = [];
  for (let off = 0; off < all.total; off += 2) {
    const p = parseJsonLine(runCli(['search', 'paged', '--limit', '2', '--offset', String(off), '--json'], pocketDir));
    paged.push(...p.results.map(rowKey));
  }
  assert.deepStrictEqual(paged, all.results.map(rowKey));

  // 扫描路径翻的是同一份结果
  const scanPage = parseJsonLine(runCli(['search', 'paged', '--limit', '2', '--offset', '2', '--no-index', '--json'], pocketDir));
  assert.deepStrictEqual(scanPage.results.map(rowKey), all.results.slice(2, 4).map(rowKey));
});

test('cli: bootstrap surfaces what it could not do instead of staying silent', () => {
  const dir = tmpProject('cli-init-warn');
  fs.writeFileSync(path.join(dir, 'package.json'), '{ this is not valid json', 'utf-8');

  const data = parseJsonLine(runCli(['bootstrap', '--json'], dir));
  assert.strictEqual(data.ok, true);
  assert.ok(Array.isArray(data.warnings), 'warnings 要进 JSON：' + JSON.stringify(data));
  assert.ok(data.warnings.some((w) => /package\.json/.test(w)),
    '坏掉的 package.json 必须留下话，否则项目类型是猜的却看不出来：' + JSON.stringify(data.warnings));

  // 人读输出同样要说，否则只有 --json 的调用方知道有问题
  const dir2 = tmpProject('cli-init-warn-human');
  fs.writeFileSync(path.join(dir2, 'package.json'), '{ nope', 'utf-8');
  const human = runCli(['bootstrap'], dir2);
  assert.strictEqual(human.code, 0, '有 warning 不该让 bootstrap 失败');
  assert.ok(/warning/i.test(human.stdout), human.stdout);
});

test('cli: past-the-end offset is an empty page, not an error', () => {
  const { pocketDir } = makePocket('cli-search-overshoot');
  runCli(['log', 'append', '--gist', 'only turn', '--user', 'u', '--no-index', '--json'], pocketDir);
  const data = parseJsonLine(runCli(['search', 'only', '--offset', '99', '--json'], pocketDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.total, 1);
  assert.strictEqual(data.count, 0);
  assert.strictEqual(data.hasMore, false);
});

test('cli: a second bootstrap is a no-op, not an error', () => {
  // 激活是全自动的（SKILL.md：用户永远不需要执行命令）。用户表达开始记录的意图时
  // 项目往往已经有 ContextPocket/：旧实现在这里退 1，--json 还会吐出带 emoji 的
  // 人读文本，Agent 于是以为"初始化失败"，转而放弃记录或去手改 markdown。
  const { projectDir, pocketDir } = makePocket('cli-init-twice');
  assert.throws(() => require(path.join(ROOT, 'lib', 'bootstrap')).bootstrap(projectDir),
    /refusing to overwrite/i, '直接调用库仍须拒绝覆盖，不能把入口层 no-op 泄漏到库层');
  runCli(['log', 'append', '--gist', 'real turn', '--user', 'u', '--action', '修改 src/a.ts — x', '--json'], pocketDir);
  const snapshot = () => {
    const files = {};
    const walk = (dir, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix + entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel + '/');
        else files[rel] = fs.readFileSync(path.join(dir, entry.name)).toString('base64');
      }
    };
    walk(pocketDir);
    return files;
  };
  const before = snapshot();

  const human = runCli(['bootstrap'], projectDir);
  assert.strictEqual(human.code, 0, '已有 pocket 时 bootstrap 不该失败：\n' + human.stdout + human.stderr);
  assert.ok(/already exists/i.test(human.stdout), human.stdout);

  const data = parseJsonLine(runCli(['bootstrap', '--json'], projectDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.alreadyExists, true, JSON.stringify(data));

  // 幂等的真正含义：Pocket 里每个文件（含派生缓存）一个字节都不能动
  assert.deepStrictEqual(snapshot(), before);
  const status = parseJsonLine(runCli(['status', '--json'], pocketDir));
  assert.strictEqual(status.latestT, 1, '重跑 bootstrap 不该把历史清零');
});

test('cli: bootstrap --no-hub keeps the user hub clean while the default still registers', () => {
  // bootstrap 唯一的家目录副作用就是往 hub.json 里加一行。脚本试跑、临时目录、CI
  // 每跑一次都会在用户的项目清单里留下一条永久记录，而用户从没要求过这件事。
  const hubFile = path.join(process.env.CONTEXTPOCKET_HOME, 'hub.json');
  const key = (dir) => path.resolve(dir).replace(/\\/g, '/');
  const hubKeys = () => {
    try {
      return Object.keys(JSON.parse(fs.readFileSync(hubFile, 'utf-8')).projects || {});
    } catch (e) {
      return [];
    }
  };

  const plain = tmpProject('cli-hub-default');
  const dataPlain = parseJsonLine(runCli(['bootstrap', '--json'], plain));
  assert.strictEqual(dataPlain.ok, true, JSON.stringify(dataPlain));
  assert.strictEqual(dataPlain.hubSkipped, false, JSON.stringify(dataPlain));
  assert.ok(dataPlain.hub && dataPlain.hub.key === key(plain), '默认仍要注册：' + JSON.stringify(dataPlain));
  assert.ok(hubKeys().indexOf(key(plain)) >= 0, 'hub.json 里应有一条：' + JSON.stringify(hubKeys()));

  const skipped = tmpProject('cli-hub-skip');
  const dataSkip = parseJsonLine(runCli(['bootstrap', '--json', '--no-hub'], skipped));
  assert.strictEqual(dataSkip.ok, true, JSON.stringify(dataSkip));
  assert.ok(fs.existsSync(path.join(skipped, 'ContextPocket')), '--no-hub 只关注册，pocket 照样要建出来');
  assert.strictEqual(dataSkip.hub, null, JSON.stringify(dataSkip));
  assert.strictEqual(dataSkip.hubSkipped, true, JSON.stringify(dataSkip));
  assert.ok(hubKeys().indexOf(key(skipped)) < 0, '--no-hub 之后 hub.json 不该多这一条：' + JSON.stringify(hubKeys()));
  assert.ok(hubKeys().indexOf(key(plain)) >= 0, '跳过一条不该把别的项目清掉');

  // 人类输出必须说清"没写"，不然调用方以为已经进了项目清单
  const humanSkip = runCli(['bootstrap', '--no-hub'], tmpProject('cli-hub-skip-human'));
  assert.strictEqual(humanSkip.code, 0, humanSkip.stdout + humanSkip.stderr);
  assert.ok(/Hub: skipped \(--no-hub\)/.test(humanSkip.stdout), humanSkip.stdout);

  // 已有 pocket 的幂等分支同样认这个开关（它也会注册）
  const existing = tmpProject('cli-hub-existing');
  parseJsonLine(runCli(['bootstrap', '--json'], existing));
  assert.ok(hubKeys().indexOf(key(existing)) >= 0);
  const again = parseJsonLine(runCli(['bootstrap', '--json', '--no-hub'], existing));
  assert.strictEqual(again.alreadyExists, true, JSON.stringify(again));
  assert.strictEqual(again.hub, null, JSON.stringify(again));
  assert.strictEqual(again.hubSkipped, true, JSON.stringify(again));
  assert.ok(hubKeys().indexOf(key(existing)) >= 0, '跳过注册不等于删掉已有条目');

  // 幂等分支的人类输出也要把 hub 这件事说出来：README/SKILL 教用户"去掉 --no-hub 重跑就
  // 能补登记"，而这条分支原本一句话都不提 hub，重跑之后屏幕上找不到任何证据。
  const humanExistingSkip = runCli(['bootstrap', '--no-hub'], existing);
  assert.ok(/already exists/i.test(humanExistingSkip.stdout), humanExistingSkip.stdout);
  assert.ok(/Hub: skipped \(--no-hub\)/.test(humanExistingSkip.stdout), '幂等分支要说清没写：\n' + humanExistingSkip.stdout);
  const humanExistingReg = runCli(['bootstrap'], existing);
  assert.ok(/Hub: registered in /.test(humanExistingReg.stdout), '补登记要在屏幕上看得见：\n' + humanExistingReg.stdout);
  assert.ok(hubKeys().indexOf(key(existing)) >= 0);

  // --no-hub 是开关，绝不吞掉后面的裸词（parseArgs 的老毛病）
  const swallowed = tmpProject('cli-hub-flag-eats');
  const parsed = runCli(['bootstrap', '--json', '--no-hub', '--mode', 'lite'], swallowed);
  assert.strictEqual(parseJsonLine(parsed).mode, 'lite', '--no-hub 不能把 --mode 挤掉：' + parsed.stdout);
});

test('cli: bootstrap --no-hub does not suppress later write-time hub registration', () => {
  const dir = tmpProject('cli-hub-write-later');
  const key = path.resolve(dir).replace(/\\/g, '/');
  const hubFile = path.join(process.env.CONTEXTPOCKET_HOME, 'hub.json');
  const hubKeys = () => {
    try {
      return Object.keys(JSON.parse(fs.readFileSync(hubFile, 'utf-8')).projects || {});
    } catch (e) {
      return [];
    }
  };

  const initial = parseJsonLine(runCli(['bootstrap', '--json', '--no-hub'], dir));
  assert.strictEqual(initial.hubSkipped, true);
  assert.ok(hubKeys().indexOf(key) < 0, '这次 bootstrap 不该登记');

  const appended = parseJsonLine(runCli(['log', 'append', '--gist', 'after no-hub', '--user', 'u', '--action', 'a', '--no-index', '--json'], dir));
  assert.strictEqual(appended.ok, true);
  assert.ok(hubKeys().indexOf(key) >= 0, '后续写入仍会通过 touchProject 补登记');
});

test('cli: first-use output closes bootstrap -> append -> recall without editing markdown', () => {
  const projectDir = tmpProject('cli-first-use');
  const boot = runCli(['bootstrap', '--no-hub'], projectDir);
  assert.strictEqual(boot.code, 0, boot.stderr);
  assert.ok(boot.stdout.includes(path.join(projectDir, 'ContextPocket')), boot.stdout);
  assert.match(boot.stdout, /context-pocket-quan log append --gist "What changed" --user "Who requested it" --action "Changed path\/to\/file"/);
  assert.match(boot.stdout, /context-pocket-quan recall 1/);
  assert.ok(!/\x1b\[/.test(boot.stdout), '非 TTY 的 bootstrap 不能输出 ANSI：' + JSON.stringify(boot.stdout.slice(0, 120)));

  const empty = runCli(['status'], projectDir);
  assert.strictEqual(empty.code, 0, empty.stderr);
  assert.match(empty.stdout, /Get started:/);
  assert.match(empty.stdout, /context-pocket-quan log append/);
  assert.match(empty.stdout, /context-pocket-quan recall 1/);
  assert.ok(!/\x1b\[/.test(empty.stdout), '非 TTY 的 status 不能输出 ANSI');

  runCli(['state', 'update', '--next-step', 'Review the first turn'], projectDir);
  const planned = runCli(['status'], projectDir);
  assert.match(planned.stdout, /Review the first turn/);
  assert.doesNotMatch(planned.stdout, /Get started:/, '真实 nextSteps 优先于空态引导');

  const appended = parseJsonLine(runCli(['log', 'append', '--gist', 'What changed', '--user', 'Who requested it', '--action', 'Changed path/to/file', '--no-index', '--json'], projectDir));
  assert.strictEqual(appended.tId, 1);
  const recalled = runCli(['recall', '1'], projectDir);
  assert.strictEqual(recalled.code, 0, recalled.stderr);
  assert.match(recalled.stdout, /T1 · What changed/);
  assert.match(recalled.stdout, /Who requested it/);
  assert.match(recalled.stdout, /Changed path\/to\/file/);
  const verified = runCli(['verify'], projectDir);
  assert.strictEqual(verified.code, 0, verified.stdout + verified.stderr);
  assert.match(verified.stdout, /All checks passed/);
});

test('cli: missing Action is appended, amended with a real path, then verified clean', () => {
  const { projectDir, pocketDir } = makePocket('cli-missing-action-repair');
  const appended = parseJsonLine(runCli([
    'log', 'append', '--gist', '漏记 Action', '--user', '把这一轮改完整', '--json',
  ], projectDir));
  assert.strictEqual(appended.ok, true, '缺 Action 不能吞掉 P0 历史');
  assert.strictEqual(appended.tId, 1);
  assert.deepStrictEqual(appended.missingSections, ['Action']);

  const broken = runCli(['verify'], projectDir);
  assert.strictEqual(broken.code, 1, broken.stdout + broken.stderr);
  assert.match(broken.stdout + broken.stderr, /T1 missing Action section/);
  assert.match(broken.stdout + broken.stderr, /log amend 1 --action/);

  const action = '修改 app.js — 补齐 Agent 写入契约';
  const amended = parseJsonLine(runCli(['log', 'amend', '1', '--action', action, '--json'], projectDir));
  assert.strictEqual(amended.ok, true, JSON.stringify(amended));
  const recalled = runCli(['recall', '1'], projectDir);
  assert.strictEqual(recalled.code, 0, recalled.stderr);
  assert.match(recalled.stdout, /T1 · 漏记 Action/);
  assert.match(recalled.stdout, /把这一轮改完整/);
  assert.ok(recalled.stdout.includes(action), recalled.stdout);

  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  runCli(['log', 'amend', '1', '--action', '覆盖 app.js — 不应发生', '--json'], projectDir);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), logBefore, 'amend 不得覆盖已有 Action');

  const fixed = runCli(['verify'], projectDir);
  assert.strictEqual(fixed.code, 0, fixed.stdout + fixed.stderr);
  assert.match(fixed.stdout, /All checks passed/);
});

test('cli: one T id has one meaning — positional / --t-id / --t / --id all land', () => {
  // 一个 T 号曾有三种拼写：recall 只认 --id、log amend 只认 --t、absolute add 只认 --t-id。
  // 三个名字都在 VALUE_OPTIONS 里，所以猜错的那一种会被 parseArgs 正常解析、再被命令丢掉，
  // 报错于是谎称"你没传"——而用户明明传了。这里把四种写法钉住。
  const { pocketDir } = makePocket('cli-tid-alias');
  for (const gist of ['第一轮', '第二轮', '第三轮']) {
    const r = runCli(['log', 'append', '--gist', gist, '--user', '原话', '--action', '新增 a.js', '--json'], pocketDir);
    assert.strictEqual(r.code, 0, r.stderr);
  }
  const logText = () => fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');

  // recall：三种选项写法都要取到同一块
  const byPos = runCli(['recall', '2'], pocketDir);
  assert.strictEqual(byPos.code, 0, byPos.stderr);
  assert.ok(byPos.stdout.includes('第二轮'), byPos.stdout);
  for (const argv of [['recall', '--t-id', '2'], ['recall', '--t', '2'], ['recall', '--id', '2']]) {
    const r = runCli(argv, pocketDir);
    assert.strictEqual(r.code, 0, argv.join(' ') + ' 该和位置参数等价：\n' + (r.stderr || r.stdout));
    assert.strictEqual(r.stdout, byPos.stdout, argv.join(' ') + ' 取到的不是同一块');
  }

  // diff：位置一对，或按 MCP 的 tA / tB 写成 --t-a / --t-b
  const diffPos = runCli(['diff', '1', '2'], pocketDir);
  assert.strictEqual(diffPos.code, 0, diffPos.stderr);
  const diffOpt = runCli(['diff', '--t-a', '1', '--t-b', '2'], pocketDir);
  assert.strictEqual(diffOpt.code, 0, diffOpt.stderr);
  assert.strictEqual(diffOpt.stdout, diffPos.stdout, '--t-a/--t-b 必须与位置参数同解');

  // log amend：别名不再谎称"没传"
  const amendAlias = runCli(['log', 'amend', '--id', '3', '--pitfalls', '别名写法'], pocketDir);
  assert.strictEqual(amendAlias.code, 0, amendAlias.stderr + amendAlias.stdout);
  assert.ok(/别名写法/.test(logText()), 'amend 得真的写进 T3：\n' + logText());

  // absolute add：--t 1 把红线盖在 T1 上，而不是默认的 latest T（3）
  const abs = runCli(['absolute', 'add', '--text', '绝不允许改 /api/v1 的响应字段', '--t', '1', '--json'], pocketDir);
  assert.strictEqual(abs.code, 0, abs.stderr);
  assert.strictEqual(parseJsonLine(abs).absolute.tId, 1, JSON.stringify(parseJsonLine(abs)));
  assert.ok(/## 🔒 T1 ·/.test(fs.readFileSync(path.join(pocketDir, 'absolute.md'), 'utf-8')), '🔒 条目的号要跟传进来的一致');

  // 只写 flag 不给值 = 真的没传，这时报"required"才是实话
  const noValue = runCli(['recall', '--t'], pocketDir);
  assert.strictEqual(noValue.code, 1);
  assert.ok(/T-id is required/.test(noValue.stderr), '缺值应如实报 required：\n' + noValue.stderr);

  // 无效值不会被别名口径吞掉
  const bad = runCli(['recall', '--t-id', 'abc'], pocketDir);
  assert.strictEqual(bad.code, 1);
  assert.ok(/Invalid T-id/.test(bad.stderr), bad.stderr);

  // absolute add 指名的号如果不成数字，过去会被 intOption 静默丢掉、盖到最新 T 上
  const badAbs = runCli(['absolute', 'add', '--text', '不许动这条', '--t', 'abc', '--json'], pocketDir);
  assert.strictEqual(badAbs.code, 1, '非法 T 号必须报错：\n' + badAbs.stdout + badAbs.stdout);
  assert.ok(/Invalid T-id/.test(badAbs.stderr + badAbs.stdout), badAbs.stderr + badAbs.stdout);
  assert.ok(!/## 🔒 T3 · 不许动这条/.test(fs.readFileSync(path.join(pocketDir, 'absolute.md'), 'utf-8')),
    '报错的那条不能被悄悄盖到最新 T 上：\n' + fs.readFileSync(path.join(pocketDir, 'absolute.md'), 'utf-8'));
  // 带 T 前缀的写法与 recall 同一判据（toTId），能落到指名的那一轮
  const prefixed = runCli(['absolute', 'add', '--text', '带前缀的写法', '--t', 'T2', '--json'], pocketDir);
  assert.strictEqual(prefixed.code, 0, prefixed.stderr);
  assert.strictEqual(parseJsonLine(prefixed).absolute.tId, 2, JSON.stringify(parseJsonLine(prefixed)));

  // migrate 的 --list-only 是 --list 的别名，帮助里必须教、行为必须同
  const listHelp = runCli(['migrate', '--help'], pocketDir);
  assert.ok(/--list-only/.test(listHelp.stdout), 'migrate --help 没教 --list-only：\n' + listHelp.stdout);
  const listOnly = runCli(['migrate', '--list-only', '--json'], pocketDir);
  assert.strictEqual(listOnly.code, 0, listOnly.stderr);
  assert.deepStrictEqual(parseJsonLine(listOnly), parseJsonLine(runCli(['migrate', '--list', '--json'], pocketDir)),
    '--list-only 与 --list 必须同解');

  // 帮助文本得教这几种写法，否则下一个人照样猜错
  const helps = [
    [['recall', '--help'], '--t-id'],
    [['diff', '--help'], '--t-a'],
    [['log', 'amend', '--help'], '--t-id'],
    [['absolute', 'add', '--help'], '--t <n>'],
  ];
  for (const [argv, needle] of helps) {
    const h = runCli(argv, pocketDir);
    assert.strictEqual(h.code, 0, h.stderr);
    assert.ok(h.stdout.includes(needle), argv.join(' ') + ' 的帮助里没教 "' + needle + '"：\n' + h.stdout);
  }
});

test('cli: one file path has one meaning — positional / --file-path / --file / -f all land', () => {
  // "文件路径"在 MCP 叫 filePath、在 CLI 只认 --file：写成 --file-path 会被 parseArgs
  // 正常解析再丢掉，why 于是谎称"你没传"。三种写法 + 位置参数必须同解，且缺值仍要报错。
  const { projectDir, pocketDir } = makePocket('cli-filepath-alias');
  const r = runCli(['log', 'append', '--gist', '改了鉴权', '--user', '原话', '--action', '新增 src/auth.js', '--json'], projectDir);
  assert.strictEqual(r.code, 0, r.stderr);

  const byPos = runCli(['why', 'src/auth.js'], pocketDir);
  assert.strictEqual(byPos.code, 0, byPos.stderr);
  assert.ok(byPos.stdout.includes('src/auth.js'), byPos.stdout);
  for (const argv of [['why', '--file-path', 'src/auth.js'], ['why', '--file', 'src/auth.js'], ['why', '-f', 'src/auth.js']]) {
    const hit = runCli(argv, pocketDir);
    assert.strictEqual(hit.code, 0, argv.join(' ') + ' 该和位置参数等价：\n' + (hit.stderr || hit.stdout));
    assert.strictEqual(hit.stdout, byPos.stdout, argv.join(' ') + ' 查的不是同一个路径');
  }

  // 只写 flag 不给值 = 真的没传，报 required 才是实话
  const whyNoValue = runCli(['why', '--file-path'], pocketDir);
  assert.strictEqual(whyNoValue.code, 1);
  assert.ok(/file path is required/.test(whyNoValue.stderr), whyNoValue.stderr);

  // import 的会话文件同理：--file-path 要与 --file 同解，缺值要报错且一个字都不写
  const session = path.join(tmpProject('cli-filepath-session'), 'sess.jsonl');
  fs.writeFileSync(session, JSON.stringify({
    type: 'user', timestamp: '2026-09-01T08:00:00.000Z', message: { role: 'user', content: '把导入路径的写法钉住' },
  }) + '\n' + JSON.stringify({
    type: 'assistant', timestamp: '2026-09-01T08:01:00.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
  }) + '\n', 'utf-8');
  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  const byFile = runCli(['import', '--file', session, '--dry-run', '--json'], projectDir);
  assert.strictEqual(byFile.code, 0, byFile.stderr);
  for (const flag of ['--file-path', '-f']) {
    const alt = runCli(['import', flag, session, '--dry-run', '--json'], projectDir);
    assert.strictEqual(alt.code, 0, flag + ' 该与 --file 同解：\n' + (alt.stderr || alt.stdout));
    assert.strictEqual(alt.stdout, byFile.stdout, flag + ' 读到的不是同一个会话文件');
  }
  const importNoValue = runCli(['import', '--file-path'], projectDir);
  assert.strictEqual(importNoValue.code, 1);
  assert.ok(/session file is required/.test(importNoValue.stderr), importNoValue.stderr);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8'), logBefore, '报错的 import 不能写任何东西');

  // 帮助文本得教这几种写法
  for (const [argv, needle] of [[['why', '--help'], '--file-path'], [['import', '--help'], '--file-path']]) {
    const h = runCli(argv, pocketDir);
    assert.strictEqual(h.code, 0, h.stderr);
    assert.ok(h.stdout.includes(needle), argv.join(' ') + ' 的帮助里没教 "' + needle + '"：\n' + h.stdout);
  }
});

test('cli: a flag with no value is "not given" — never a literal true in the record', () => {
  // parseArgs 把 `--summary --json` 解析成 summary === true。这些值型选项全在
  // VALUE_OPTIONS 里，所以 true 会一路走到写入层，在 markdown 里留下一句谎话。
  // 22 个命令 × 全部带值选项扫过的结果：absolute add --gist、req add --status、
  // decision add 的五节、state update 的三个字段曾经都会落盘 "true"。这里全钉住。
  const { projectDir, pocketDir } = makePocket('cli-bare-flag');
  const r = runCli(['log', 'append', '--gist', '基准轮', '--user', '原话', '--action', '新增 a.js', '--json'], projectDir);
  assert.strictEqual(r.code, 0, r.stderr);
  const pocketFile = (f) => fs.readFileSync(path.join(pocketDir, f), 'utf-8');

  const cases = [
    [['absolute', 'add', '--text', '红线一条', '--gist'], 'absolute.md'],
    [['req', 'add', '一条需求', '--status'], 'requirements.md'],
    [['decision', 'add', '--title', '用 A 不用 B', '--context'], 'decisions.md'],
    [['decision', 'add', '--title', '用 A 不用 B', '--options'], 'decisions.md'],
    [['decision', 'add', '--title', '用 A 不用 B', '--decision'], 'decisions.md'],
    [['decision', 'add', '--title', '用 A 不用 B', '--consequences'], 'decisions.md'],
    [['decision', 'add', '--title', '用 A 不用 B', '--supersedes'], 'decisions.md'],
    [['state', 'update', '--summary'], 'state.md'],
    [['state', 'update', '--next-step'], 'state.md'],
    [['state', 'update', '--pitfall'], 'state.md'],
    [['state', 'update', '--pitfalls'], 'state.md'],
  ];
  for (const [argv, file] of cases) {
    const before = pocketFile(file);
    const run = runCli(argv, projectDir);
    const text = pocketFile(file);
    const added = text.split('\n').filter((l, i) => before.split('\n').indexOf(l) < 0);
    assert.ok(!added.some((l) => /(^|[\s:>-])true(\s|$)/.test(l)),
      argv.join(' ') + ' 不该往 ' + file + ' 里写下 true（exit=' + run.code + '）：\n' + added.join('\n'));
  }

  // state update 三个字段全空 = 什么都没打算改，报错而不是"成功"
  const nothing = runCli(['state', 'update', '--summary'], projectDir);
  assert.strictEqual(nothing.code, 1, nothing.stdout);
  assert.ok(/At least one option is required/.test(nothing.stderr + nothing.stdout), nothing.stderr);
  // --json 下也不能留字面量 true：判据在 lib/fields.js textOption，两个入口共用
  const asJson = runCli(['log', 'append', '--gist', 'true 的字符串值', '--json'], projectDir);
  assert.strictEqual(asJson.code, 0, asJson.stderr);
  assert.ok(/## T\d+ · true 的字符串值/.test(pocketFile('log.md')), '文本 "true" 是合法内容，别误伤：\n' + pocketFile('log.md'));
});

test('cli: state update with no arguments refreshes only the header T, body untouched', () => {
  // 帮助文本承诺 "Updates the T-number in the header automatically" —— 零参数调用
  // 就是这句话的用法。库层（lib/writer.js updateState）本来就支持 header-only，
  // 曾经被 CLI/MCP 的守卫直接挡住。
  const { pocketDir } = makePocket('cli-state-noargs');
  runCli(['log', 'append', '--gist', '第一轮', '--user', '原话', '--action', '新增 a.js', '--json'], pocketDir);
  runCli(['state', 'update', '--summary', '现状快照', '--next-step', '下一步', '--pitfall', '坑', '--json'], pocketDir);
  const before = fs.readFileSync(path.join(pocketDir, 'state.md'), 'utf-8');

  runCli(['log', 'append', '--gist', '第二轮', '--user', '原话', '--action', '新增 b.js', '--json'], pocketDir);
  const r = runCli(['state', 'update'], pocketDir);
  assert.strictEqual(r.code, 0, '零参数是合法调用（只刷头号）：\n' + r.stderr + r.stdout);

  const after = fs.readFileSync(path.join(pocketDir, 'state.md'), 'utf-8');
  assert.ok(/^# State · T2 · /m.test(after), '头号要刷成最新一轮 T2：\n' + after);
  // Summary / Next Steps / Pitfalls 三节一字未改（只比掉头号行）
  const body = (text) => text.split('\n').filter((l) => !/^# State · T\d+ · /.test(l)).join('\n');
  assert.strictEqual(body(after), body(before), '零参数只许刷头号，正文不能动：\n' + after);

  // 给了字段却没给值仍然是错误 —— 那是什么都没打算改，不能算"只刷头号"
  const bareFlag = runCli(['state', 'update', '--summary'], pocketDir);
  assert.strictEqual(bareFlag.code, 1, bareFlag.stdout);
});

test('cli: status --json reports the archive threshold it reads', () => {
  const { pocketDir } = makePocket('cli-status-archive');
  // 刚 bootstrap 的 log.md 只有表头（6 行），阈值压到 3 才算"已过阈值"
  fs.writeFileSync(path.join(pocketDir, 'config.md'), '# Config\n\n- archive_at: 3\n', 'utf-8');
  const data = parseJsonLine(runCli(['status', '--json'], pocketDir));
  assert.strictEqual(typeof data.logLines, 'number', JSON.stringify(data));
  assert.ok(data.logLines >= 3, 'logLines 要能对上阈值：' + JSON.stringify(data));
  assert.strictEqual(data.archiveAt, 3);
  const human = runCli(['status'], pocketDir);
  assert.ok(/archive is due/.test(human.stdout), '超阈值要在状态里看得见：\n' + human.stdout);
});

test('cli: help --json lists every command, and the docs list them too', () => {
  const json = parseJsonLine(runCli(['help', '--json']));
  const commands = json.groups.reduce((acc, g) => acc.concat(g.commands.map((c) => c.command)), []);
  assert.strictEqual(commands.length, 39, 'help 与 main() 分发的命令数必须一致：\n' + commands.join(', '));
  assert.ok(!commands.some((c) => c === 'help'), 'help 自己不进清单');

  // 人类版与 JSON 版由同一张表渲染，两者不能漂移
  const human = runCli(['help']).stdout;
  for (const c of commands) {
    assert.ok(human.includes('    ' + c.padEnd(HELP_COL)), '人类帮助里缺 ' + c + '：\n' + human);
  }

  // README（中英）的 CLI 表是用户/Agent 找命令的第一入口，漏一条就等于没实现
  for (const readme of ['README.md', 'README.zh-CN.md']) {
    const text = fs.readFileSync(path.join(ROOT, readme), 'utf-8');
    for (const c of commands) {
      const name = c.replace(/<[^>]*>/g, '').trim();
      assert.ok(text.includes('context-pocket-quan ' + name + ' '), `${readme} 的 CLI 表里没有 "${name}"`);
    }
  }
});

// ------------------------------------------------------------
// --when（v2 的每轮时间）
// ------------------------------------------------------------

test('cli: log append --when puts the line in the file and one sentence on the screen', () => {
  const { pocketDir } = makePocket('cli-when');
  const json = parseJsonLine(runCli([
    'log', 'append', '--gist', '时间入档', '--user', 'u', '--action', 'a',
    '--when', '2026-05-01 09:00 → 11:30', '--json',
  ], pocketDir));
  assert.strictEqual(json.ok, true, JSON.stringify(json));
  // 右边只继承左边的日期，不做跨天算术
  assert.strictEqual(json.when, '--- WHEN: 2026-05-01 09:00 → 2026-05-01 11:30 ---', JSON.stringify(json));
  const log = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  assert.ok(log.includes(json.when), '--json 报的行必须就是落盘的那一行：\n' + log);
  assert.ok(!/\\---/.test(log), '转义过的结构行解析器读不到：\n' + log);

  // 不带 --when：默认"此刻记下的"，精确到分钟
  const stamped = parseJsonLine(runCli([
    'log', 'append', '--gist', '默认时间', '--user', 'u', '--action', 'a', '--json',
  ], pocketDir));
  assert.ok(/^\--- WHEN: \d{4}-\d{2}-\d{2} \d{2}:\d{2} ---$/.test(stamped.when), JSON.stringify(stamped));

  // 人类可读的输出讲时间，不讲格式
  const human = runCli([
    'log', 'append', '--gist', '另一轮', '--user', 'u', '--action', 'a', '--when', '上周三下午',
  ], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.ok(/⏱\s+“上周三下午” \(as stated\)/.test(human.stdout), '⏱ 要说人话：\n' + human.stdout);
  assert.ok(!/⏱.*---/.test(human.stdout), '不该把结构行原样打给用户：\n' + human.stdout);
});

test('cli: recall prints the recorded time next to the session date', () => {
  const { pocketDir } = makePocket('cli-when-recall');
  const appended = parseJsonLine(runCli([
    'log', 'append', '--gist', '要回读的一轮', '--user', 'u', '--action', 'a',
    '--when', '2026-06-07', '--json',
  ], pocketDir));
  assert.strictEqual(appended.when, '--- WHEN: 2026-06-07 (day) ---', JSON.stringify(appended));

  const human = runCli(['recall', String(appended.tId)], pocketDir);
  assert.ok(/When:\s+2026-06-07 \(day only\)/.test(human.stdout), '只有天的精度不能假装知道钟点：\n' + human.stdout);

  const json = parseJsonLine(runCli(['recall', String(appended.tId), '--json'], pocketDir));
  assert.deepStrictEqual(json.t.when, { kind: 'day', date: '2026-06-07' }, JSON.stringify(json));
});

// 端到端钉住那次实测复现的数据损坏：整天区间曾被写成 `--- WHEN: undefined → undefined ---`
// 落进 log.md，而且 verify 一声不响（它不解析行内值）。
test('cli: a day-only range given to --when is written as dates, never as undefined', () => {
  const { pocketDir } = makePocket('cli-when-day-range');

  for (const [raw, expect] of [
    ['2026-05-01 → 2026-05-03', '--- WHEN: 2026-05-01 → 2026-05-03 ---'],
    ['2026-05-01 → 11:30', '--- WHEN: 2026-05-01 → 2026-05-01 11:30 ---'],
  ]) {
    const appended = parseJsonLine(runCli([
      'log', 'append', '--gist', '区间 ' + raw, '--user', 'u', '--action', 'a', '--when', raw, '--json',
    ], pocketDir));
    assert.strictEqual(appended.when, expect, JSON.stringify(appended));

    const log = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
    assert.ok(log.includes(expect + '\n'), '文件里应有：' + expect);

    const human = runCli(['recall', String(appended.tId)], pocketDir);
    assert.ok(!/undefined/.test(human.stdout), 'recall 不能读出 undefined：\n' + human.stdout);

    const reread = parseJsonLine(runCli(['recall', String(appended.tId), '--json'], pocketDir));
    assert.strictEqual(reread.t.when.kind, 'range', JSON.stringify(reread.t.when));
  }

  const whole = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  assert.ok(!/undefined/.test(whole), 'log.md 里不该有 undefined 字样');
});

test('cli: log amend --when reports the note in --json and on screen', () => {
  const { pocketDir } = makePocket('cli-when-amend');
  const first = parseJsonLine(runCli([
    'log', 'append', '--gist', '先记一轮', '--user', 'u', '--action', 'a', '--json',
  ], pocketDir));

  // 刚写下的时间是历史，第二次 amend 只能给一句话说明，不能改文件
  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  const human = runCli(['log', 'amend', String(first.tId), '--when', '2026-05-01 23:00'], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.ok(/⏱/.test(human.stdout), 'amend 要把时间上的处理结果说回来：\n' + human.stdout);
  assert.ok(/不覆盖历史/.test(human.stdout), JSON.stringify(human.stdout));
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8'), logBefore, '拒绝就等于真的不改');

  // "unchanged" 不等于"什么也没说"：只有时间说明的一轮也必须打印出来
  assert.ok(!/already has those sections/.test(human.stdout),
    '不能把 --when 的说明当成空请求吞掉：\n' + human.stdout);

  const json = parseJsonLine(runCli([
    'log', 'amend', String(first.tId), '--when', '2026-05-01 23:00', '--json',
  ], pocketDir));
  assert.deepStrictEqual(json.filled, [], JSON.stringify(json));
  assert.ok(/不覆盖历史/.test(json.whenNote), JSON.stringify(json));
});

test('cli: --when on a v1 pocket is reported, not swallowed', () => {
  const { pocketDir } = makeV1Pocket('cli-when-v1');

  const human = runCli([
    'log', 'append', '--gist', '在 v1 里给了时间', '--user', 'u', '--action', 'a',
    '--when', '2026-05-01 09:00 → 11:30',
  ], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.ok(/⚠️/.test(human.stdout), '没落盘的时间必须说一声：\n' + human.stdout);
  assert.ok(/v1/.test(human.stdout) && /migrate/.test(human.stdout), JSON.stringify(human.stdout));
  assert.ok(!/⏱/.test(human.stdout), '⏱ 只说真的记下的时间：\n' + human.stdout);
  assert.ok(!/^--- WHEN: /m.test(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8')),
    'v1 的内容不能超出它自己声明的格式版本');

  const json = parseJsonLine(runCli([
    'log', 'append', '--gist', '再来一轮', '--user', 'u', '--action', 'a',
    '--when', '上周三下午', '--json',
  ], pocketDir));
  assert.strictEqual(json.ok, true, JSON.stringify(json));
  assert.strictEqual(json.when, null, JSON.stringify(json));
  assert.ok(/v1 格式/.test(json.whenSkipped), JSON.stringify(json));

  // 没给 --when 就不该有话说：默认时间是写入时刻，v1 本来也不写这一行
  const quiet = parseJsonLine(runCli([
    'log', 'append', '--gist', '没给时间', '--user', 'u', '--action', 'a', '--json',
  ], pocketDir));
  assert.strictEqual(quiet.whenSkipped, null, JSON.stringify(quiet));
});

test('cli: --author signs the block and the write-time conflict gate says what it found', () => {
  const { pocketDir } = makePocket('cli-author-gate');
  runCli(['log', 'append', '--gist', '第一轮', '--user', 'u', '--action', 'a', '--json'], pocketDir);
  // decision add 把自己盖在 `latestT + 1` 上，也就是"紧接着要记的那一轮"，
  // 所以撞它的块必须是再往后一轮：这里 T2 记下决定，T3 才可能与之冲突。
  const adr = runCli(['decision', 'add', '--title', 'use react for the frontend',
    '--context', '选型', '--options', 'react / vue', '--decision', 'react',
    '--consequences', '生态统一', '--json'], pocketDir);
  assert.strictEqual(adr.code, 0, adr.stderr);
  runCli(['log', 'append', '--gist', '定了前端框架', '--user', 'u', '--action', 'a', '--json'], pocketDir);

  const json = parseJsonLine(runCli(['log', 'append', '--gist', '首页改用 vue',
    '--user', 'u', '--action', 'a', '--author', 'qoder-agent-a', '--json'], pocketDir));
  assert.strictEqual(json.conflictsWritten, 1, JSON.stringify(json.autoConflicts));
  assert.strictEqual(json.autoConflicts[0].category, '技术栈 / Tech Stack');
  assert.strictEqual(json.conflictCheckSkipped, false);
  assert.strictEqual(json.conflictCheckError, null);

  const log = () => fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  assert.ok(/### Author\n- qoder-agent-a\n/.test(log()), '--author 必须落成 Author 节');
  assert.ok(/\[auto\] ADR-1/.test(log()), '检出的冲突要进 log.md，不能只在屏幕上闪过');

  // 不看 --json 的人同样要看得见：两个入口说同一件事
  const human = runCli(['log', 'append', '--gist', '又一次改用 vue', '--user', 'u', '--action', 'a'], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.ok(/⚔️/.test(human.stdout), '冲突要在输出里说一声：\n' + human.stdout);
  assert.ok(/技术栈|Tech Stack|ADR-1/.test(human.stdout), JSON.stringify(human.stdout));

  // 关掉扫描：块照写，且不出现任何 [auto] 项
  const off = parseJsonLine(runCli(['log', 'append', '--gist', '第三次 vue', '--user', 'u',
    '--action', 'a', '--no-conflict-check', '--json'], pocketDir));
  assert.strictEqual(off.conflictCheckSkipped, true);
  assert.strictEqual(off.conflictsWritten, 0);
  assert.ok(!/\[auto\]/.test(log().split('## T' + off.tId)[1]), '关掉了就不该写检出项');
});

test('cli: --no-index on a write means "do not refresh the cache", and the next search heals it', () => {
  // 代码在 log append / log amend 里读这个开关（bin:1098 / :1166），可过去只有
  // search --help 教过它 —— 写入侧等于不存在：想省掉每轮一次刷新的人找不到入口，
  // 而在帮助里读到它的人又只会往"跳过索引"那个方向理解。
  const { pocketDir } = makePocket('cli-no-index-write');
  const indexFile = path.join(pocketDir, 'assets', 'search-index.json');
  const dropIndex = () => { if (fs.existsSync(indexFile)) fs.unlinkSync(indexFile); };

  for (const argv of [['log', 'append', '--help'], ['log', 'amend', '--help']]) {
    const h = runCli(argv, pocketDir);
    assert.strictEqual(h.code, 0, h.stderr);
    assert.ok(/--no-index/.test(h.stdout), argv.join(' ') + ' 没教 --no-index：\n' + h.stdout);
  }

  dropIndex();
  const appended = parseJsonLine(runCli(['log', 'append', '--gist', 'bulk turn 自愈', '--user', 'u',
    '--action', 'a', '--no-index', '--json'], pocketDir));
  assert.strictEqual(appended.ok, true, JSON.stringify(appended));
  assert.ok(/bulk turn 自愈/.test(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8')),
    '跳过刷索引不能跳过记录本身');
  assert.ok(!fs.existsSync(indexFile), '--no-index 的那次写入不该把缓存建回来（省下的就是这一次）');

  // 自愈：下一次 search 必须搜得到那一轮，并把缓存重建出来
  const found = parseJsonLine(runCli(['search', '自愈', '--json'], pocketDir));
  assert.strictEqual(found.total, 1, JSON.stringify(found));
  assert.strictEqual(found.results[0].gist, 'bulk turn 自愈', JSON.stringify(found.results));
  assert.strictEqual(found.viaIndex, true, '索引重建后应走索引路径：' + JSON.stringify(found));
  assert.ok(fs.existsSync(indexFile), 'search 之后 search-index.json 要回到磁盘上');

  // amend 走同一条路：补写的小节照样搜得到
  dropIndex();
  const amended = runCli(['log', 'amend', String(appended.tId), '--pitfalls', 'amend 自愈坑', '--no-index'], pocketDir);
  assert.strictEqual(amended.code, 0, amended.stderr + amended.stdout);
  assert.ok(!fs.existsSync(indexFile), 'log amend --no-index 也不该刷缓存');
  const foundAmend = parseJsonLine(runCli(['search', '自愈坑', '--json'], pocketDir));
  assert.strictEqual(foundAmend.total, 1, JSON.stringify(foundAmend));
  assert.ok(fs.existsSync(indexFile), 'amend 之后也是由 search 重建缓存');

  // 省掉刷新不改变结果：索引路径与全量扫描给同一批命中
  const scanned = parseJsonLine(runCli(['search', '自愈', '--no-index', '--json'], pocketDir));
  assert.deepStrictEqual(scanned.results.map((r) => 'T' + r.id), found.results.map((r) => 'T' + r.id));
  assert.strictEqual(scanned.total, found.total);
});

test('cli: a missing, corrupt or stale index rebuilds itself instead of falling back to the scan', () => {
  // SKILL.md / docs/FAQ.md / lib/indexer.js 的头注释过去都写成"索引损坏或缺失 →
  // 回退全量扫描"。实测三种情况（缺失、坏 JSON、INDEX_VERSION 对不上）走的都是
  // 现场重建 + 仍然用索引这条路，viaIndex 一直是 true；只有连重建都做不成才是 false。
  // 行为是有意的（ensureFreshIndex 的注释就是这么写的），所以修的是口径，并在
  // 这里把它钉住：谁再改这条路径，测试会指出是哪一面漂了。
  const { pocketDir } = makePocket('cli-index-selfheal');
  const indexFile = path.join(pocketDir, 'assets', 'search-index.json');
  runCli(['log', 'append', '--gist', 'selfheal 索引', '--user', 'u', '--no-index', '--json'], pocketDir);

  const search = () => parseJsonLine(runCli(['search', 'selfheal', '--json'], pocketDir));

  assert.ok(!fs.existsSync(indexFile), '前置条件：--no-index 那轮没建缓存');
  const rebuilt = search();
  assert.strictEqual(rebuilt.viaIndex, true, '缺失时应现场重建后仍走索引：' + JSON.stringify(rebuilt));
  assert.strictEqual(rebuilt.total, 1);

  fs.writeFileSync(indexFile, '{ this is not json', 'utf-8');
  assert.strictEqual(search().viaIndex, true, '坏 JSON 应被重建掉，不是退回扫描');

  const stale = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
  stale.version -= 1;
  fs.writeFileSync(indexFile, JSON.stringify(stale), 'utf-8');
  const viaVersion = search();
  assert.strictEqual(viaVersion.viaIndex, true, 'INDEX_VERSION 对不上同样要重建');
  assert.strictEqual(viaVersion.total, 1);

  // 唯一真的走扫描的情况：索引根本写不成（这里用目录把那个路径占住）
  fs.unlinkSync(indexFile);
  fs.mkdirSync(indexFile);
  try {
    const blocked = search();
    assert.strictEqual(blocked.viaIndex, false, '重建失败时才该回退全量扫描：' + JSON.stringify(blocked));
    assert.strictEqual(blocked.total, 1, '回退扫描也必须搜到同一轮');
    assert.deepStrictEqual(blocked.results.map(rowKey), viaVersion.results.map(rowKey),
      '两条路径的命中与顺序必须一致');
  } finally {
    fs.rmdirSync(indexFile);
  }
});

/** 对着指定 cwd 跑一次（runCli 只会加 --dir，这里要的是"当前目录本身没有 pocket"） */
function runRaw(args, cwd) {
  try {
    return { code: 0, stdout: execFileSync(process.execPath, [CLI, ...args], {
      cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    }) };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

test('cli: --version answers with the number from package.json instead of the whole help', () => {
  // 在此之前 `context-pocket --version` / `-v` / `version` 全都掉进 main() 的默认分支
  // （`args.command || 'help'`），输出整页 help、退出 0：要问的号码被帮助盖掉。
  // 现在三种写法同解，值取自 package.json —— MCP initialize 回包读的是同一处（tests/mcp.js 钉住）。
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const empty = tmpProject('cli-version-cwd');

  const byFlag = {};
  for (const argv of [['--version'], ['-v'], ['version']]) {
    const r = runRaw(argv, empty);
    assert.strictEqual(r.code, 0, argv.join(' ') + ' 应当退出 0：' + r.stderr);
    assert.ok(r.stdout.includes(pkg.version), argv.join(' ') + ' 要报 package.json 里的号：' + r.stdout);
    assert.ok(!/Usage:/.test(r.stdout), argv.join(' ') + ' 不该再吐整页帮助：\n' + r.stdout);
    byFlag[argv.join(' ')] = r.stdout;
  }
  assert.strictEqual(byFlag['--version'], byFlag['-v'], '-v 与 --version 必须同解');
  assert.strictEqual(byFlag['--version'], byFlag['version'], 'version 命令与 flag 必须同解');

  const json = parseJsonLine(runRaw(['--version', '--json'], empty));
  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.version, pkg.version);
  assert.strictEqual(json.source, 'package.json', '仓库里跑就该从 package.json 读到，而不是兜底值');

  // 只读操作：不该要求 pocket，也不该在 cwd 留下任何东西
  assert.deepStrictEqual(fs.readdirSync(empty), [], '问版本跑完，空目录还得是空的');

  // 全局优先：命令后面带 --version 也按"就是要问版本"处理，此时一个字都不写
  const { pocketDir } = makePocket('cli-version-precedence');
  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8');
  const afterFlag = runCli(['log', 'append', '--gist', '这轮不该被写进去', '--version'], pocketDir);
  assert.strictEqual(afterFlag.code, 0, afterFlag.stderr);
  assert.ok(afterFlag.stdout.includes(pkg.version), afterFlag.stdout);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf-8'), logBefore,
    '--version 不许顺手追加一轮');

  // 代码读了这个开关，帮助就得教
  assert.match(runRaw(['help'], empty).stdout, /--version/, '全局 Options 要列出 --version');
});

test('cli: an append that omits a required section says so on the same screen it claims success', () => {
  // 实测踩过：`log append --gist X --user u` 退 0、只有一句 ✅，写出来的块却缺 ### Action，
  // 而 lib/validator.js 把缺 Action 判成 ERROR —— 于是下一次 archive / migrate / 提交才被拦。
  // 提示必须在写成的当场给，而且只给本轮这一块（老 pocket 里别人的漏记不该刷屏）。
  const { pocketDir } = makePocket('cli-append-missing-section');

  const human = runCli(['log', 'append', '--gist', '忘了写 action 的一轮', '--user', 'u'], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.match(human.stdout, /⚠️\s*T\d+ 没有 Action 节/, '缺必需小节要当场说：\n' + human.stdout);
  assert.match(human.stdout, /log amend \d+ --action/, '要给可直接跑的修法：\n' + human.stdout);

  const json = parseJsonLine(runCli([
    'log', 'append', '--gist', '又忘了', '--user', 'u', '--json',
  ], pocketDir));
  assert.deepStrictEqual(json.missingSections, ['Action'], JSON.stringify(json));

  // 两节都缺时报两条
  const both = parseJsonLine(runCli(['log', 'append', '--gist', '光一句概要', '--json'], pocketDir));
  assert.deepStrictEqual(both.missingSections, ['User', 'Action'], JSON.stringify(both));

  // 写齐了就只能有一个字都不提 —— 这条是给"每次都喊一遍"留的刹车
  const complete = runCli([
    'log', 'append', '--gist', '写齐的一轮', '--user', 'u', '--action', 'a',
  ], pocketDir);
  assert.strictEqual(complete.code, 0, complete.stderr);
  assert.ok(!/没有 (User|Action) 节/.test(complete.stdout), '不该没事找事：\n' + complete.stdout);
  const completeJson = parseJsonLine(runCli([
    'log', 'append', '--gist', '写齐的第二轮', '--user', 'u', '--action', 'a', '--json',
  ], pocketDir));
  assert.deepStrictEqual(completeJson.missingSections, [], JSON.stringify(completeJson));

  // 这条 ERROR 会拦住 archive —— 顺手钉一次"闸门确实连着"
  const blocked = runCli(['archive', '--json'], pocketDir);
  assert.strictEqual(blocked.code, 1, 'archive 该被缺 Action 拦住');
});

test('cli: distill --json reports the window it actually applied', () => {
  // 曾经报的是"旗标给没给"：没传 --recent-keep 就给 null，而 lib/distill.js 一直在用
  // config.recent_keep —— 判据是对的，数字会骗人（实测 config=3、8 个块时扫出 5 个，正是 8-3）。
  const { pocketDir } = makePocket('cli-distill-window');
  for (let i = 0; i < 6; i++) {
    runCli(['log', 'append', '--gist', '第 ' + i + ' 轮', '--user', 'u', '--action', 'a'], pocketDir);
  }
  const cfgPath = path.join(pocketDir, 'config.md');
  fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, 'utf-8').replace(/recent_keep:\s*\d+/, 'recent_keep: 2'), 'utf-8');

  const fromConfig = parseJsonLine(runCli(['distill', '--dry-run', '--json'], pocketDir));
  assert.strictEqual(fromConfig.recentKeep, 2, '没给旗标时要报 config 里那个生效值：' + JSON.stringify(fromConfig));

  const fromFlag = parseJsonLine(runCli(['distill', '--dry-run', '--recent-keep', '4', '--json'], pocketDir));
  assert.strictEqual(fromFlag.recentKeep, 4, '旗标压过 config');
  assert.ok(fromFlag.scannedBlocks <= fromConfig.scannedBlocks, '窗口变大，扫到的旧块不会变多');
});

test('cli: distill --knowledge --apply writes K notes and search/graph/handoff see them', () => {
  const { pocketDir } = makePocket('cli-knowledge');
  const writer = require(path.join(ROOT, 'lib', 'writer'));
  writer.appendLogBlock(pocketDir, {
    gist: 'auth work',
    when: '2026-11-01',
    tags: ['auth'],
    user: ['do auth'],
    action: ['Changed src/auth.js — token'],
    pitfalls: ['并发刷新会误判重放'],
  });

  const dry = parseJsonLine(runCli(['distill', '--knowledge', '--dry-run', '--recent-keep', '0', '--json'], pocketDir));
  assert.strictEqual(dry.knowledge.candidates.length, 1, JSON.stringify(dry.knowledge));
  assert.ok(!fs.existsSync(path.join(pocketDir, 'knowledge.md')), 'dry-run must not write knowledge.md');

  const applied = parseJsonLine(runCli([
    'distill', '--knowledge', '--apply', '--activate', '--recent-keep', '0', '--json',
  ], pocketDir));
  assert.strictEqual(applied.knowledge.promotion.added, 1, JSON.stringify(applied.knowledge.promotion));
  assert.strictEqual(applied.knowledge.promotion.activated, 1);
  const knowledge = fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf-8');
  assert.match(knowledge, /## K1 · 并发刷新会误判重放/);
  assert.match(knowledge, /- Status: active/);
  assert.match(knowledge, /- Sources: T1, tag:auth/);

  const searched = parseJsonLine(runCli(['search', '并发', '--type', 'K', '--json'], pocketDir));
  assert.strictEqual(searched.count, 1, JSON.stringify(searched));
  assert.strictEqual(searched.results[0].type, 'K');
  assert.strictEqual(searched.results[0].id, 'K1');

  const graph = parseJsonLine(runCli(['graph', '--json'], pocketDir));
  assert.ok(graph.nodes.some((node) => node.type === 'K' && node.id === 'k:K1'), JSON.stringify(graph.nodes));
  assert.ok(graph.edges.some((edge) => edge.type === 'derived-from' && edge.from === 'k:K1' && edge.to === 'T1'),
    JSON.stringify(graph.edges));

  const handoff = runCli(['handoff'], pocketDir);
  assert.strictEqual(handoff.code, 0);
  assert.match(fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf-8'), /### Knowledge \(active only\)/);

  const verify = runCli(['verify', '--json'], pocketDir);
  assert.strictEqual(verify.code, 0, verify.stdout);
});

// 子进程 + stdin 管道：交互命令的测试专用
function runCliWithInput(args, pocketDir, input) {
  const argv = [...args, '--dir', pocketDir];
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...argv], {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      input,
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

test('cli: code-map update --diff --json 报变更清单但不写盘', () => {
  const { pocketDir } = makePocket('cli-codemap-diff');
  const projectDir = path.dirname(pocketDir);
  fs.mkdirSync(path.join(projectDir, 'src'));
  fs.writeFileSync(path.join(projectDir, 'src', 'a.ts'), '// a');
  // 先落一版缓存
  runCli(['code-map', 'update', '--quiet'], pocketDir);
  fs.writeFileSync(path.join(projectDir, 'src', 'a.ts'), '// a changed body with different size');
  fs.writeFileSync(path.join(projectDir, 'src', 'b.ts'), '// b new');

  const dry = parseJsonLine(runCli(['code-map', 'update', '--diff', '--json'], pocketDir));
  assert.strictEqual(dry.ok, true);
  assert.strictEqual(dry.wrote, false, '--diff 一个字节都不许写');
  assert.deepStrictEqual(dry.modified, ['src/a.ts']);
  assert.ok(dry.added.includes('src/b.ts'));

  const mapAfter = fs.readFileSync(path.join(pocketDir, 'code-map.md'), 'utf-8');
  assert.ok(!mapAfter.includes('b.ts'), '--diff 后新文件不该出现在地图里');

  // 不带 --diff 再跑一次：真写，变更还在（证明 diff 没偷刷缓存）
  const applied = parseJsonLine(runCli(['code-map', 'update', '--json'], pocketDir));
  assert.strictEqual(applied.wrote, true);
  assert.deepStrictEqual(applied.modified, ['src/a.ts'], 'diff 不得提前消费 modified 信号');
  assert.ok(applied.added.includes('src/b.ts'));
});

test('cli: code-map update --interactive 回车采纳建议、s 跳过、EOF 不挂起', () => {
  const { pocketDir } = makePocket('cli-codemap-interactive');
  const projectDir = path.dirname(pocketDir);
  fs.mkdirSync(path.join(projectDir, 'src'));
  fs.writeFileSync(path.join(projectDir, 'src', 'accept.ts'), '// accept');
  fs.writeFileSync(path.join(projectDir, 'src', 'skip.ts'), '// skip');
  fs.writeFileSync(path.join(projectDir, 'src', 'silent.ts'), '// silent');
  runCli(['log', 'append', '--gist', 'g', '--user', 'u',
    '--action', '新增 src/accept.ts — 交互式建议文本', '--quiet'], pocketDir);

  // makePocket 自带一个 app.js（同样无描述），字母序下目标是：
  // app.js → s 跳过；accept.ts → 空行采纳；skip.ts → s；silent.ts 直接 EOF
  const r = runCliWithInput(['code-map', 'update', '--interactive'], pocketDir, 's\n\ns\n');
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /采纳建议 1/, r.stdout);
  assert.match(r.stdout, /跳过 3/, 'app.js/skip 显式跳过 + silent EOF 跳过都要计数');
  assert.match(r.stdout, /输入已结束/, 'EOF 要给人话提示而不是静默退出');

  const map = fs.readFileSync(path.join(pocketDir, 'code-map.md'), 'utf-8');
  assert.ok(map.includes('accept.ts → 交互式建议文本（T1）'), '回车必须把建议写进地图');
  assert.ok(map.includes('skip.ts → ⚠️ TODO: add description'));
  assert.ok(map.includes('silent.ts → ⚠️ TODO: add description'));

  // --interactive --json 是矛盾组合，必须拒绝而不是在半道等输入
  const bad = runCli(['code-map', 'update', '--interactive', '--json'], pocketDir);
  assert.strictEqual(bad.code, 1);
});

// ============================================================
// recall 窗口模式（1.4.0 的 search 旗标在 recall 侧的对称补齐）
// ============================================================

/** 追加一轮，返回它的 T 号；when 省略就用记录时刻 */
function appendTurn(pocketDir, gist, when) {
  const args = ['log', 'append', '--gist', gist, '--user', 'u', '--action', 'a'];
  if (when) args.push('--when', when);
  args.push('--json');
  return parseJsonLine(runCli(args, pocketDir)).tId;
}

test('cli: recall --since/--until lists turns with the window JSON contract', () => {
  const { pocketDir } = makePocket('cli-recall-window-t');
  const ids = [
    appendTurn(pocketDir, 'alpha', '2026-10-01'),
    appendTurn(pocketDir, 'beta', '2026-10-10'),
    appendTurn(pocketDir, 'gamma', '2026-11-01'),
  ];

  const data = parseJsonLine(runCli(['recall', '--since', String(ids[1]), '--until', String(ids[2]), '--json'], pocketDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.mode, 'window', '窗口模式要有 mode 标记，别让调用方猜回包形状');
  assert.strictEqual(data.sinceT, ids[1]);
  assert.strictEqual(data.untilT, ids[2]);
  assert.strictEqual(data.fromDate, null);
  assert.strictEqual(data.total, 2);
  assert.strictEqual(data.hasMore, false);
  assert.deepStrictEqual(data.turns.map((t) => t.id), [ids[1], ids[2]]);
  assert.strictEqual(data.turns[0].gist, 'beta');
  assert.ok(data.turns[0].when && data.turns[0].when.kind === 'day', 'when 要把结构行原样交给机器');

  // 人类输出是另一种形态，不能混进 --json 那一行
  const human = runCli(['recall', '--since', String(ids[0]), '--until', String(ids[2])], pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.ok(/Recall: 3 turns/.test(human.stdout), human.stdout);
  assert.ok(/T1/.test(human.stdout) && /gamma/.test(human.stdout), human.stdout);
  assert.ok(!/^\{/.test(human.stdout.trim()));
});

test('cli: recall --from/--to filters by WHEN date and echoes the flags', () => {
  const { pocketDir } = makePocket('cli-recall-window-date');
  appendTurn(pocketDir, 'old', '2026-10-01');
  appendTurn(pocketDir, 'middle', '2026-10-10');
  appendTurn(pocketDir, 'new', '2026-11-01');

  const data = parseJsonLine(runCli(['recall', '--from', '2026-10-05', '--to', '2026-10-20', '--json'], pocketDir));
  assert.strictEqual(data.fromDate, '2026-10-05');
  assert.strictEqual(data.toDate, '2026-10-20');
  assert.strictEqual(data.total, 1);
  assert.strictEqual(data.turns[0].gist, 'middle');
});

test('cli: recall window pages after filtering, --limit 0 means all', () => {
  const { pocketDir } = makePocket('cli-recall-window-page');
  for (const g of ['a', 'b', 'c']) appendTurn(pocketDir, g, '2026-10-01');

  const page1 = parseJsonLine(runCli(['recall', '--since', '1', '--limit', '1', '--json'], pocketDir));
  assert.strictEqual(page1.total, 3, 'total 不能被 limit 截小');
  assert.strictEqual(page1.count, 1);
  assert.strictEqual(page1.hasMore, true);
  assert.strictEqual(page1.turns[0].id, 1);

  const page2 = parseJsonLine(runCli(['recall', '--since', '1', '--limit', '1', '--offset', '1', '--json'], pocketDir));
  assert.strictEqual(page2.turns[0].id, 2);

  const all = parseJsonLine(runCli(['recall', '--since', '1', '--limit', '0', '--json'], pocketDir));
  assert.strictEqual(all.limit, null);
  assert.strictEqual(all.count, 3);
  assert.strictEqual(all.hasMore, false);
});

test('cli: recall rejects a T-id combined with a window instead of silently dropping it', () => {
  const { pocketDir } = makePocket('cli-recall-window-conflict');
  appendTurn(pocketDir, 'only', '2026-10-01');

  const r = runCli(['recall', '1', '--since', '1', '--json'], pocketDir);
  assert.strictEqual(r.code, 1);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.ok(/window/i.test(data.error), data.error);
});

test('cli: recall with no T-id and no window still errors, and now teaches both forms', () => {
  const { pocketDir } = makePocket('cli-recall-window-missing');
  const r = runCli(['recall', '--json'], pocketDir);
  assert.strictEqual(r.code, 1);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.ok(/T-id/.test(data.error));
  assert.ok(/window/i.test(data.error), '报错要教会窗口用法，不能只说 T-id is required');
  // --json 走 failJson 直接退出，人类提示只在非 --json 模式下出现
  const human = runCli(['recall'], pocketDir);
  assert.strictEqual(human.code, 1);
  assert.ok(human.stderr.includes('--from') && human.stderr.includes('--since'), human.stderr);
});

test('cli: recall <T-id> is unchanged by the window mode', () => {
  const { pocketDir } = makePocket('cli-recall-window-single');
  const tId = appendTurn(pocketDir, 'single turn', '2026-10-01');
  const data = parseJsonLine(runCli(['recall', String(tId), '--json'], pocketDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.t.id, tId);
  assert.ok(!data.mode, '单轮形态不该凭空多出 mode 字段');
  assert.ok(data.t.rawText.includes('single turn'));
});

// ------------------------------------------------------------
// Phase 0：recall --with-context（只读入向上下文）
// ------------------------------------------------------------

test('cli: recall --with-context adds context to --json and leaves the plain form untouched', () => {
  const { pocketDir } = makeLinkedPocket('cli-links-json');

  const plain = parseJsonLine(runCli(['recall', '1', '--json'], pocketDir));
  assert.strictEqual(plain.ok, true);
  assert.strictEqual(plain.context, undefined, '不给旗标时输出必须逐字不变');

  const data = parseJsonLine(runCli(['recall', '1', '--with-context', '--json'], pocketDir));
  assert.strictEqual(data.ok, true);
  assert.strictEqual(data.t.id, 1);
  assert.deepStrictEqual(data.context.referencedBy.map((r) => r.ref), ['T2']);
  assert.deepStrictEqual(data.context.laterChanges.map((c) => c.tId), [2, 3]);
  assert.deepStrictEqual(data.context.decisions.map((d) => d.adr), ['ADR-1']);
});

test('cli: recall --with-context prints a human-readable inbound context block', () => {
  const { pocketDir } = makeLinkedPocket('cli-links-human');
  const r = runCli(['recall', '1', '--with-context'], pocketDir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('Inbound context (derived, read-only)'), r.stdout);
  assert.ok(r.stdout.includes('Referenced by: T2'), r.stdout);
  assert.ok(r.stdout.includes('Later change: src/a.ts'), r.stdout);
  assert.ok(r.stdout.includes('Decision: ADR-1'), r.stdout);
});

test('cli: recall --with-context rejects window mode instead of silently dropping the flag', () => {
  const { pocketDir } = makeLinkedPocket('cli-links-conflict');
  const j = parseJsonLine(runCli(['recall', '--since', '1', '--with-context', '--json'], pocketDir));
  assert.strictEqual(j.ok, false);
  assert.ok(/single T-id/.test(j.error), j.error);

  const human = runCli(['recall', '--since', '1', '--with-context'], pocketDir);
  assert.strictEqual(human.code, 1);
  assert.ok(human.stderr.includes('--with-context'), human.stderr);
});

test('cli: recall --rank requires --with-context and reorders inbound context by relevance', () => {
  const { pocketDir } = makeLinkedPocket('cli-rank-recall');
  // 没有 --with-context：--rank 无处可排，必须报错而不是悄悄丢掉旗标
  const guard = parseJsonLine(runCli(['recall', '1', '--rank', '--json'], pocketDir));
  assert.strictEqual(guard.ok, false);
  assert.ok(/--with-context/.test(guard.error), guard.error);
  const guardHuman = runCli(['recall', '1', '--rank'], pocketDir);
  assert.strictEqual(guardHuman.code, 1);
  assert.ok(guardHuman.stderr.includes('--rank'), guardHuman.stderr);

  const plain = parseJsonLine(runCli(['recall', '1', '--with-context', '--json'], pocketDir));
  const ranked = parseJsonLine(runCli(['recall', '1', '--with-context', '--rank', '--json'], pocketDir));
  assert.strictEqual(ranked.ok, true);
  // 成员不变，rank 只重排
  assert.deepStrictEqual(ranked.context.referencedBy.map((r) => r.ref).sort(), plain.context.referencedBy.map((r) => r.ref).sort());
  assert.deepStrictEqual(ranked.context.laterChanges.map((c) => c.tId).sort(), plain.context.laterChanges.map((c) => c.tId).sort());
  assert.deepStrictEqual(ranked.context.counts, plain.context.counts);
});

test('cli: search --rank requires --expand and ranks the expanded graph context', () => {
  const { pocketDir } = makeLinkedPocket('cli-rank-search');
  const guard = parseJsonLine(runCli(['search', '闭区间', '--rank', '--json'], pocketDir));
  assert.strictEqual(guard.ok, false);
  assert.ok(/--expand/.test(guard.error), guard.error);

  const ranked = parseJsonLine(runCli(['search', '闭区间', '--expand', '2', '--rank', '--json'], pocketDir));
  assert.strictEqual(ranked.ok, true);
  assert.ok(ranked.graphContext, 'expand 要带回 graphContext');
  assert.ok(ranked.graphContext.results.every((n) => typeof n.rank === 'number'), 'rank 节点都带分值');
  for (let i = 1; i < ranked.graphContext.results.length; i++) {
    assert.ok(ranked.graphContext.results[i - 1].rank >= ranked.graphContext.results[i].rank, 'graphContext 按分值降序');
  }
});

test('cli: pack emits a bounded context pack with citations', () => {
  const { pocketDir } = makeLinkedPocket('cli-context-pack');
  const pack = parseJsonLine(runCli(['pack', '闭区间', '--no-index', '--json'], pocketDir));
  assert.strictEqual(pack.ok, true);
  assert.ok(pack.items.length > 0);
  assert.ok(pack.items.some((item) => item.source === 'log.md#T2'));
  assert.ok(pack.budget.used <= pack.budget.max);
  assert.strictEqual(pack.budget.used, Array.from(pack.text).length);
});

test('cli: pack --semantic loads only an explicitly configured local provider', () => {
  const { pocketDir } = makePocket('cli-context-pack-semantic');
  const writer = require(path.join(ROOT, 'lib', 'writer'));
  writer.appendLogBlock(pocketDir, {
    gist: 'Nebula credential rotation',
    user: ['Rotate credentials without interrupting sessions'],
    action: ['Updated src/nebula-auth.js — preserve active sessions'],
    conflictCheck: false,
  });
  const providerPath = path.join(tmpProject('semantic-provider'), 'provider.js');
  fs.writeFileSync(providerPath, [
    'module.exports = {',
    '  id: "cli-fixture-v1",',
    '  localOnly: true,',
    '  embed: function(texts) { return texts.map(function(text) {',
    '    return /quartz semaphore/i.test(text) ? [1, 0] : /nebula credential/i.test(text) ? [0.98, 0.2] : [0, 1];',
    '  }); }',
    '};',
  ].join('\n'), 'utf8');

  const previous = process.env.CONTEXTPOCKET_SEMANTIC_PROVIDER;
  process.env.CONTEXTPOCKET_SEMANTIC_PROVIDER = providerPath;
  try {
    const pack = parseJsonLine(runCli(['pack', 'quartz semaphore', '--semantic', '--no-diff', '--json'], pocketDir));
    assert.strictEqual(pack.ok, true, JSON.stringify(pack));
    assert.strictEqual(pack.retrieval.mode, 'hybrid');
    assert.strictEqual(pack.retrieval.provider, 'cli-fixture-v1');
    assert.ok(pack.items.some((item) => item.title === 'Nebula credential rotation'));
  } finally {
    if (previous === undefined) delete process.env.CONTEXTPOCKET_SEMANTIC_PROVIDER;
    else process.env.CONTEXTPOCKET_SEMANTIC_PROVIDER = previous;
  }
});

test('cli: pack can include sourced graph neighbors', () => {
  const { pocketDir } = makeLinkedPocket('cli-context-pack-graph');
  const pack = parseJsonLine(runCli(['pack', '初版索引', '--expand', '1', '--no-index', '--json'], pocketDir));
  assert.strictEqual(pack.ok, true);
  assert.ok(pack.related.some((item) => item.ref === 'file:src/a.ts'));
  assert.ok(pack.text.includes('why included: connected by modifies'));
  assert.ok(pack.budget.used <= pack.budget.max);
});

test('cli: pack --trust exposes source-backed review signals', () => {
  const { pocketDir } = makeLinkedPocket('cli-context-pack-trust');
  const pack = parseJsonLine(runCli(['pack', '初版索引', '--trust', '--no-index', '--json'], pocketDir));
  assert.strictEqual(pack.ok, true);
  const oldTurn = pack.items.find((item) => item.ref === 'T1');
  assert.strictEqual(oldTurn.trust.status, 'explicitly_corrected');
  assert.ok(pack.text.includes('log.md#T2'));
});

test('cli: pack applies the optional token estimate and supports disabling Git context', () => {
  const { pocketDir } = makeLinkedPocket('cli-context-pack-token-budget');
  const pack = parseJsonLine(runCli([
    'pack', '初版索引', '--max-tokens', '512', '--no-diff', '--no-index', '--audit', '--json',
  ], pocketDir));

  assert.strictEqual(pack.budget.maxTokens, 512);
  assert.ok(pack.budget.estimatedTokens <= 512);
  assert.strictEqual(pack.workingTree.status, 'disabled');
  assert.ok(pack.audit.sourceCoverage.length > 0);
});

test('cli: review emits bounded JSON findings and leaves the pocket unchanged', () => {
  const { pocketDir } = makeLinkedPocket('cli-memory-review');
  const filesBefore = fs.readdirSync(path.join(pocketDir, 'assets')).sort();
  const report = parseJsonLine(runCli(['review', '--limit', '2', '--json'], pocketDir));

  assert.strictEqual(report.ok, true);
  assert.strictEqual(report.findings.length, 2);
  assert.ok(report.omitted > 0);
  assert.ok(report.findings.every((finding) => finding.source && finding.certainty));
  assert.deepStrictEqual(fs.readdirSync(path.join(pocketDir, 'assets')).sort(), filesBefore,
    'review must not refresh derived caches');
  const help = runCli(['review', '--help'], pocketDir);
  assert.strictEqual(help.code, 0, help.stderr);
  assert.match(help.stdout, /read-only/);

  const checked = parseJsonLine(runCli(['review', '--check', '--json'], pocketDir));
  assert.strictEqual(checked.ok, true);
  assert.strictEqual(checked.quality.ok, true);

  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge · K1',
    '',
    '## K1 · Unsupported assertion',
    '- Topic: test/unsupported',
    '- Kind: fact',
    '- Status: active',
    '- Confidence: inferred',
    '- Sources:',
    '- Updated: 2026-11-03',
    '',
    '### Facts',
    '- This claim has no evidence.',
    '',
  ].join('\n'));
  const blocked = runCli(['review', '--check', '--json'], pocketDir);
  assert.strictEqual(blocked.code, 1);
  assert.strictEqual(parseJsonLine(blocked).ok, false);
});

test('cli: ChangeSet review previews without writes, then applies only explicitly approved ids', () => {
  const { pocketDir } = makeLinkedPocket('cli-memory-changeset');
  const state = readPocketFile(pocketDir, 'state.md');
  const target = state.split(/\r?\n/).find((line) => line.startsWith('- <'));
  const changeSet = require(path.join(ROOT, 'lib', 'memory-changeset')).prepareChangeSet(pocketDir, [{
    id: 'state-summary',
    file: 'state.md',
    before: target,
    after: target + ' approved',
    rationale: 'Make the reviewed status explicit.',
    evidence: ['log.md#T2'],
  }]);
  const changeSetPath = path.join(pocketDir, 'candidate-changeset.json');
  fs.writeFileSync(changeSetPath, JSON.stringify(changeSet), 'utf8');

  const preview = parseJsonLine(runCli(['review', '--changeset', changeSetPath, '--json'], pocketDir));
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(readPocketFile(pocketDir, 'state.md'), state);
  const applied = parseJsonLine(runCli([
    'review', '--changeset', changeSetPath, '--apply', '--approve', 'state-summary', '--json',
  ], pocketDir));
  assert.deepStrictEqual(applied.applied.appliedIds, ['state-summary']);
  assert.ok(readPocketFile(pocketDir, 'state.md').includes(target + ' approved'));
});

test('cli: diff-scoped memory review reports changed files linked to remembered evidence', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli-memory-diff-review');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'init', '-q'], { cwd: projectDir });
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A'], { cwd: projectDir });
  execFileSync('git', ['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'fixture'], { cwd: projectDir });
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'a.ts'), 'changed\n', 'utf8');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', 'src/a.ts'], { cwd: projectDir });
  execFileSync('git', ['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'change linked source'], { cwd: projectDir });

  const report = parseJsonLine(runCli([
    'review', '--check', '--diff-base', 'HEAD~1', '--json',
  ], pocketDir));
  assert.strictEqual(report.ok, true);
  assert.strictEqual(report.quality.scope.type, 'incremental');
  assert.ok(report.quality.advisories.some((finding) =>
    finding.type === 'changed_code_file_linked_to_memory' && finding.evidence === 'src/a.ts'
  ), JSON.stringify(report.quality.advisories));
});

test('cli: why --rank requires --expand and ranks the expanded graph context', () => {
  const { pocketDir } = makeLinkedPocket('cli-rank-why');
  const guard = parseJsonLine(runCli(['why', 'src/a.ts', '--rank', '--json'], pocketDir));
  assert.strictEqual(guard.ok, false);
  assert.ok(/--expand/.test(guard.error), guard.error);

  const ranked = parseJsonLine(runCli(['why', 'src/a.ts', '--expand', '2', '--rank', '--json'], pocketDir));
  assert.strictEqual(ranked.ok, true);
  assert.ok(ranked.graphContext, 'expand 要带回 graphContext');
  assert.ok(ranked.graphContext.results.every((n) => typeof n.rank === 'number'));
});


// ------------------------------------------------------------
// Phase 1：graph 命令（派生关联图 + assets/graph.jsonl 缓存）
// ------------------------------------------------------------

test('cli: graph view builds the cache on first call and reports it fresh afterwards', () => {
  const { pocketDir } = makeLinkedPocket('cli-graph-view');
  assert.ok(!fs.existsSync(path.join(pocketDir, 'assets', 'graph.jsonl')), '起点：没有缓存');

  const r = runCli(['graph'], pocketDir);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('Derived link graph'), r.stdout);
  assert.ok(r.stdout.includes('modifies'), r.stdout);
  assert.ok(fs.existsSync(path.join(pocketDir, 'assets', 'graph.jsonl')), '第一次查看要落缓存');

  const j = parseJsonLine(runCli(['graph', '--json'], pocketDir));
  assert.strictEqual(j.ok, true, JSON.stringify(j));
  assert.strictEqual(j.cache.status, 'fresh');
  assert.strictEqual(j.cache.rebuilt, false, '第二次走缓存，不再写盘');
  assert.strictEqual(j.stats.edges, Object.values(j.stats.byType).reduce((a, b) => a + b, 0),
    'byType 各类之和必须等于总边数（类型集合随派生规则演进，不钉死名单）');
  assert.ok(j.edges.every((e) => typeof e.source === 'string' && typeof e.tId === 'number'));
});

test('cli: graph --type filters edges and rejects unknown types by name', () => {
  const { pocketDir } = makeLinkedPocket('cli-graph-type');
  runCli(['graph'], pocketDir);

  const j = parseJsonLine(runCli(['graph', '--type', 'modifies', '--json'], pocketDir));
  assert.strictEqual(j.type, 'modifies');
  assert.ok(j.edges.length > 0);
  assert.ok(j.edges.every((e) => e.type === 'modifies'), '过滤后不该混进别的类型');
  assert.strictEqual(j.edgeCount, j.edges.length);

  const bad = runCli(['graph', '--type', 'wires', '--json'], pocketDir);
  assert.strictEqual(bad.code, 1, '拼错的类型名是错误，不是空结果');
  const err = parseJsonLine(bad);
  assert.strictEqual(err.ok, false);
  assert.ok(/unknown edge type/.test(err.error), err.error);
});

test('cli: graph rebuild / verify / tamper detection round-trip', () => {
  const { pocketDir } = makeLinkedPocket('cli-graph-verify');
  // 没有缓存：verify 通过（缓存是可选物），并说明怎么建
  const missing = runCli(['graph', 'verify'], pocketDir);
  assert.strictEqual(missing.code, 0, missing.stderr);
  assert.ok(missing.stdout.includes('not present'), missing.stdout);

  const rb = parseJsonLine(runCli(['graph', 'rebuild', '--json'], pocketDir));
  assert.strictEqual(rb.ok, true);
  assert.strictEqual(rb.action, 'rebuild');
  assert.ok(rb.edges > 0);
  const first = fs.readFileSync(path.join(pocketDir, 'assets', 'graph.jsonl'), 'utf-8');

  fs.unlinkSync(path.join(pocketDir, 'assets', 'graph.jsonl'));
  runCli(['graph', 'rebuild'], pocketDir);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'assets', 'graph.jsonl'), 'utf-8'), first,
    '删掉重建必须逐字一致（缓存是派生品的回归锁）');

  // 源动了 → verify 退 1，修法指向 rebuild
  writePocketFile(pocketDir, 'decisions.md', readPocketFile(pocketDir, 'decisions.md')
    .replace('- Supersedes: ADR-1', '- Supersedes: none'));
  const stale = runCli(['graph', 'verify'], pocketDir);
  assert.strictEqual(stale.code, 1, 'stale 缓存要退 1：' + stale.stdout);
  assert.ok(stale.stdout.includes('graph rebuild'), stale.stdout);

  // 篡改（签名没动、字节变了）同样要抓到；--json 也是 ok:false
  runCli(['graph', 'rebuild'], pocketDir);
  const cachePath = path.join(pocketDir, 'assets', 'graph.jsonl');
  fs.writeFileSync(cachePath, fs.readFileSync(cachePath, 'utf-8').replace('"evidence":"strong"', '"evidence":"weak"'), 'utf-8');
  const tampered = runCli(['graph', 'verify', '--json'], pocketDir);
  assert.strictEqual(tampered.code, 1);
  assert.strictEqual(parseJsonLine(tampered).ok, false);

  // rebuild 之后回到绿
  assert.strictEqual(runCli(['graph', 'rebuild'], pocketDir).code, 0);
  assert.strictEqual(runCli(['graph', 'verify'], pocketDir).code, 0);
});

test('cli: search and why append multi-hop graph context with as-of validity filtering', () => {
  const { pocketDir } = makeLinkedPocket('cli-graph-expansion');

  const plain = parseJsonLine(runCli(['search', '闭区间', '--json'], pocketDir));
  const expanded = parseJsonLine(runCli([
    'search', '闭区间', '--expand', '2', '--as-of', '2', '--json',
  ], pocketDir));
  assert.deepStrictEqual(expanded.results, plain.results, 'graph expansion must not reorder or alter text matches');
  assert.strictEqual(expanded.graphContext.depth, 2);
  assert.strictEqual(expanded.graphContext.asOf, 2);
  assert.ok(expanded.graphContext.results.some((n) => n.id === 'T1'), JSON.stringify(expanded.graphContext));
  assert.ok(expanded.graphContext.results.every((n) => n.path.every((edge) => edge.source)),
    'every returned path is traceable');

  const whyResult = parseJsonLine(runCli([
    'why', 'src/a.ts', '--expand', '2', '--as-of', '1', '--json',
  ], pocketDir));
  assert.strictEqual(whyResult.graphContext.asOf, 1);
  assert.ok(whyResult.graphContext.results.some((n) => n.id === 'adr:ADR-1'),
    JSON.stringify(whyResult.graphContext));

  const invalid = runCli(['why', 'src/a.ts', '--expand', '4', '--json'], pocketDir);
  assert.strictEqual(invalid.code, 1);
  assert.match(parseJsonLine(invalid).error, /expand must be an integer from 1 to 3/);
  const asOfWithoutExpand = runCli(['search', '闭区间', '--as-of', '2', '--json'], pocketDir);
  assert.strictEqual(asOfWithoutExpand.code, 1);
  assert.match(parseJsonLine(asOfWithoutExpand).error, /requires expand/);
});

// ------------------------------------------------------------
// hub search（跨项目只读检索）
// ------------------------------------------------------------

test('cli: hub search aggregates matches across registered projects', () => {
  const a = makePocket('cli-hubsearch-a');
  const b = makePocket('cli-hubsearch-b');
  const kw = 'hubsearch7741';
  runCli(['log', 'append', '--gist', kw + ' alpha', '--user', 'u', '--no-index', '--json'], a.pocketDir);
  runCli(['log', 'append', '--gist', kw + ' beta', '--user', 'u', '--no-index', '--json'], b.pocketDir);

  const data = parseJsonLine(runCli(['hub', 'search', kw, '--json'], a.pocketDir));
  assert.strictEqual(data.ok, true, JSON.stringify(data));
  assert.ok(data.projects >= 2, JSON.stringify(data));
  assert.ok(data.matched >= 2, JSON.stringify(data));
  assert.ok(data.total >= 2, JSON.stringify(data));
  const keys = data.results.map((g) => g.key);
  assert.ok(keys.includes(hubKey(a.projectDir)), JSON.stringify(keys));
  assert.ok(keys.includes(hubKey(b.projectDir)), JSON.stringify(keys));
  for (const g of data.results) {
    assert.ok(Array.isArray(g.rows) && g.rows.length > 0, JSON.stringify(g));
    assert.ok(g.count >= 1 && g.total >= g.count, JSON.stringify(g));
  }

  const human = runCli(['hub', 'search', kw], a.pocketDir);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.match(human.stdout, /Hub search/);
  assert.ok(human.stdout.includes(hubKey(a.projectDir)), '人类输出要能定位到项目：\n' + human.stdout);
});

test('cli: hub search never writes indexes or hub.json', () => {
  const { pocketDir } = makePocket('cli-hubsearch-ro');
  const kw = 'hubsearchro7741';
  runCli(['log', 'append', '--gist', kw, '--user', 'u', '--no-index', '--json'], pocketDir);

  const idx = path.join(pocketDir, 'assets', 'search-index.json');
  const hubFile = path.join(process.env.CONTEXTPOCKET_HOME, 'hub.json');
  const beforeIdx = fs.existsSync(idx) ? fs.readFileSync(idx, 'utf-8') : null;
  const beforeHub = fs.readFileSync(hubFile, 'utf-8');

  const r = runCli(['hub', 'search', kw, '--json'], pocketDir);
  assert.strictEqual(r.code, 0, r.stderr);
  const afterIdx = fs.existsSync(idx) ? fs.readFileSync(idx, 'utf-8') : null;
  assert.strictEqual(afterIdx, beforeIdx, 'hub search 不能建/刷新索引');
  assert.strictEqual(fs.readFileSync(hubFile, 'utf-8'), beforeHub, 'hub search 不能写 hub.json');
});

test('cli: hub search skips isolated projects without leaking content', () => {
  const a = makePocket('cli-hubsearch-iso');
  const b = makePocket('cli-hubsearch-iso-run');
  const kw = 'hubsearchiso7741';
  runCli(['log', 'append', '--gist', kw + ' secret', '--user', 'u', '--no-index', '--json'], a.pocketDir);

  const marker = path.join(a.projectDir, '.contextpocket-isolate');
  fs.writeFileSync(marker, 'isolate\n');
  try {
    const data = parseJsonLine(runCli(['hub', 'search', kw, '--json'], b.pocketDir));
    assert.ok(!JSON.stringify(data.results).includes(kw + ' secret'), '隔离项目的内容不能出现');
    const skipped = data.skipped.find((s) => s.key === hubKey(a.projectDir));
    assert.ok(skipped, JSON.stringify(data.skipped));
    assert.strictEqual(skipped.reason, 'isolated');
  } finally {
    fs.rmSync(marker, { force: true });
  }
});

test('cli: hub search reports a missing pocket without failing', () => {
  const a = makePocket('cli-hubsearch-missing');
  const kw = 'hubsearchmissing7741';
  runCli(['log', 'append', '--gist', kw, '--user', 'u', '--no-index', '--json'], a.pocketDir);
  fs.rmSync(a.pocketDir, { recursive: true, force: true });

  const r = runCli(['hub', 'search', kw, '--json'], a.projectDir);
  assert.strictEqual(r.code, 0, r.stderr);
  const data = parseJsonLine(r);
  const skipped = data.skipped.find((s) => s.key === hubKey(a.projectDir));
  assert.ok(skipped, JSON.stringify(data.skipped));
  assert.strictEqual(skipped.reason, 'missing-pocket');
});

test('cli: hub search --limit interleaves projects instead of one project eating all', () => {
  const a = makePocket('cli-hubsearch-limit-a');
  const b = makePocket('cli-hubsearch-limit-b');
  const kw = 'hubsearchlimit7741';
  for (const g of ['one', 'two']) {
    runCli(['log', 'append', '--gist', kw + ' ' + g, '--user', 'u', '--no-index', '--json'], a.pocketDir);
  }
  runCli(['log', 'append', '--gist', kw + ' three', '--user', 'u', '--no-index', '--json'], b.pocketDir);

  const data = parseJsonLine(runCli(['hub', 'search', kw, '--limit', '1', '--json'], a.pocketDir));
  assert.strictEqual(data.count, 1, JSON.stringify(data));
  assert.ok(data.total >= 3, JSON.stringify(data));
  assert.strictEqual(data.results.length, 1, JSON.stringify(data.results));
  assert.strictEqual(data.results[0].count, 1);
});

test('cli: hub search without a keyword fails with usage', () => {
  const { pocketDir } = makePocket('cli-hubsearch-noarg');
  const r = runCli(['hub', 'search', '--json'], pocketDir);
  assert.strictEqual(r.code, 1);
  const data = parseJsonLine(r);
  assert.strictEqual(data.ok, false);
  assert.match(data.error, /keyword is required/);
});

test('cli: merge --json is one parseable line and dry-run writes nothing', () => {
  const target = makePocket('cli-merge-target');
  const source = makePocket('cli-merge-source');
  runCli(['log', 'append', '--gist', 'merge cli turn', '--user', 'u', '--action', 'a', '--json'], source.pocketDir);
  const before = fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf-8');

  const data = parseJsonLine(runCli([
    'merge', '--from', source.pocketDir, '--dry-run', '--json',
  ], target.pocketDir));
  assert.strictEqual(data.ok, true, JSON.stringify(data));
  assert.strictEqual(data.dryRun, true);
  assert.ok(data.turns.added >= 1, JSON.stringify(data));
  assert.strictEqual(fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf-8'), before);
});

test('cli: hub search with an empty hub is a normal empty result', () => {
  const prevHome = process.env.CONTEXTPOCKET_HOME;
  process.env.CONTEXTPOCKET_HOME = tmpProject('cli-hubsearch-emptyhome');
  try {
    const dir = tmpProject('cli-hubsearch-empty');
    const r = runCli(['hub', 'search', 'anything', '--json'], dir);
    assert.strictEqual(r.code, 0, r.stderr);
    const data = parseJsonLine(r);
    assert.strictEqual(data.projects, 0, JSON.stringify(data));
    assert.strictEqual(data.total, 0, JSON.stringify(data));
  } finally {
    process.env.CONTEXTPOCKET_HOME = prevHome;
  }
});

test('cli: handoff --max-tokens trims only optional sections and reports the budget', () => {
  const { pocketDir } = makePocket('cli-handoff-budget');
  for (let i = 1; i <= 6; i++) {
    runCli(['log', 'append', '--gist', 'budget turn ' + i, '--user', '原话', '--action', '新增 a' + i + '.js', '--json'], pocketDir);
  }

  const plain = parseJsonLine(runCli(['handoff', '--json'], pocketDir));
  assert.strictEqual(plain.handoff.maxTokens, null, '不传预算时保持原样');
  const full = fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf-8');
  assert.ok(full.includes('### Code Map'), '默认视图必须保留可选小节');
  assert.ok(!full.includes('token budget:'), '默认视图不该出现预算注记');

  const budgeted = parseJsonLine(runCli(['handoff', '--max-tokens', '60', '--json'], pocketDir));
  assert.strictEqual(budgeted.handoff.maxTokens, 60, JSON.stringify(budgeted));
  assert.ok(budgeted.handoff.trimmed.length > 0, '预算足够小时必须裁掉可选小节：' + JSON.stringify(budgeted.handoff));
  const trimmed = fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf-8');
  assert.match(trimmed, /## 0 · Start here/, 'section 0 永不裁');
  assert.match(trimmed, /🔒 Red lines/, '红线区永不裁');
  assert.ok(!trimmed.includes('### Code Map'), 'Code Map 是最先被裁的可选小节：\n' + trimmed);
  assert.match(trimmed, /token budget: ~\d+ \/ 60 tokens/);
});

test('cli: handoff v2 is opt-in and rejects unsupported formats', () => {
  const { projectDir, pocketDir } = makePocket('cli-handoff-v2');
  const checkpoint = sessionKernel.checkpoint(pocketDir, {
    projectDir,
    goal: 'Keep an explicit handoff pointer',
    record: true,
  });

  const legacy = parseJsonLine(runCli(['handoff', '--json'], pocketDir));
  assert.strictEqual(legacy.handoff.session, undefined);
  assert.ok(!fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf-8').includes('handoff/v2'));

  const v2 = parseJsonLine(runCli(['handoff', '--format', 'v2', '--json'], pocketDir));
  assert.strictEqual(v2.handoff.session.taskId, checkpoint.taskId);
  assert.ok(fs.readFileSync(path.join(pocketDir, 'handoff.md'), 'utf-8').includes('schema: "handoff/v2"'));

  const unsupported = runCli(['handoff', '--format', 'v1', '--json'], pocketDir);
  assert.strictEqual(unsupported.code, 1);
  assert.strictEqual(parseJsonLine(unsupported).code, 'INVALID_HANDOFF_FORMAT');
});

test('cli: merge report lists and prints the generated reports', () => {
  const target = makePocket('cli-merge-report-target');
  const source = makePocket('cli-merge-report-source');
  runCli(['log', 'append', '--gist', 'report source turn', '--user', 'u', '--action', 'a', '--json'], source.pocketDir);

  const merged = parseJsonLine(runCli(['merge', '--from', source.pocketDir, '--json'], target.pocketDir));
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));

  const list = parseJsonLine(runCli(['merge', 'report', '--json'], target.pocketDir));
  assert.strictEqual(list.ok, true);
  assert.ok(list.count >= 1, JSON.stringify(list));
  assert.ok(list.reports[0].file.startsWith('merge-'));

  const one = parseJsonLine(runCli(['merge', 'report', '--file', list.reports[0].file, '--json'], target.pocketDir));
  assert.match(one.content, /MERGE REPORT/);

  const missing = runCli(['merge', 'report', '--file', 'merge-nope.md', '--json'], target.pocketDir);
  assert.strictEqual(missing.code, 1);
  assert.strictEqual(parseJsonLine(missing).ok, false);
});

test('cli: merge report --apply replays state, preference and requirement suggestions', () => {
  const target = makePocket('cli-merge-apply-target');
  const source = makePocket('cli-merge-apply-source');

  runCli(['req', 'add', 'shared requirement', '--json'], target.pocketDir);
  runCli(['preferences', 'update', '--key', 'language', '--value', 'zh', '--json'], target.pocketDir);
  runCli(['state', 'update', '--summary', 'target baseline', '--json'], target.pocketDir);

  runCli(['req', 'add', 'shared requirement', '--status', 'Done', '--json'], source.pocketDir);
  runCli(['preferences', 'update', '--key', 'language', '--value', 'en', '--json'], source.pocketDir);
  runCli(['state', 'update', '--summary', 'source-only state', '--json'], source.pocketDir);

  const merged = parseJsonLine(runCli(['merge', '--from', source.pocketDir, '--json'], target.pocketDir));
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.ok(merged.reviewId, '有冲突时 merge 必须落一份可复核记录：' + JSON.stringify(merged));
  assert.strictEqual(merged.docs.reqStatusConflicts.length, 1);
  assert.strictEqual(merged.docs.prefConflicts.length, 1);

  const listed = parseJsonLine(runCli(['merge', 'report', '--json'], target.pocketDir));
  const review = listed.reviews.find((r) => r.id === merged.reviewId);
  assert.ok(review, 'merge report 必须列出 sidecar 复核记录：' + JSON.stringify(listed));
  assert.ok(review.pending >= 3, 'pending 至少包含需求 / 偏好 / state 三项：' + JSON.stringify(review));

  const applied = parseJsonLine(runCli(['merge', 'report', '--apply', merged.reviewId, '--json'], target.pocketDir));
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));
  assert.strictEqual(applied.alreadyApplied, false);
  assert.ok(applied.applied.length >= 3, JSON.stringify(applied));

  const requirements = fs.readFileSync(path.join(target.pocketDir, 'requirements.md'), 'utf-8');
  assert.match(requirements, /## Done[\s\S]*- \[x\] R\d+ shared requirement/, requirements);
  const preferences = fs.readFileSync(path.join(target.pocketDir, 'preferences.md'), 'utf-8');
  assert.match(preferences, /- language: en/, preferences);
  const state = fs.readFileSync(path.join(target.pocketDir, 'state.md'), 'utf-8');
  assert.ok(state.includes('source-only state'), state);
  const verified = runCli(['verify', '--json'], target.pocketDir);
  assert.strictEqual(verified.code, 0, verified.stdout + verified.stderr);

  const again = parseJsonLine(runCli(['merge', 'report', '--apply', merged.reviewId, '--json'], target.pocketDir));
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.alreadyApplied, true, '重复 apply 必须是无害的 no-op');
});

test('cli: a refused merge or apply exits 1 under --json (never a silent 0)', () => {
  const target = makePocket('cli-merge-refuse-target');
  const source = makePocket('cli-merge-refuse-source');
  runCli(['log', 'append', '--gist', 'refuse turn', '--user', 'u', '--action', 'a', '--json'], source.pocketDir);

  const before = fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf-8');

  // 过期 planId / base hash 必须被拒绝，而且机器读到的退出码不能是 0
  const stale = runCli([
    'merge', '--from', source.pocketDir,
    '--plan-id', 'expired-plan', '--base-snapshot-hash', 'deadbeef',
    '--approve', 'expired-plan', '--json',
  ], target.pocketDir);
  assert.strictEqual(stale.code, 1, '被拒绝的合并必须以 1 退出：' + stale.stdout);
  const staleData = parseJsonLine(stale);
  assert.strictEqual(staleData.ok, false, JSON.stringify(staleData));
  assert.match(String(staleData.error), /planId|baseSnapshotHash/);
  assert.strictEqual(fs.readFileSync(path.join(target.pocketDir, 'log.md'), 'utf-8'), before, '被拒绝的合并不能改动目标');

  // 未知 review id 的 apply 同理
  const badApply = runCli(['merge', 'report', '--apply', 'no-such-review-id', '--json'], target.pocketDir);
  assert.strictEqual(badApply.code, 1, '失败的 apply 必须以 1 退出：' + badApply.stdout);
  const badApplyData = parseJsonLine(badApply);
  assert.strictEqual(badApplyData.ok, false, JSON.stringify(badApplyData));
});

test('cli: --edition-mode validates the mode, strips colors and refuses prompts', () => {
  const { pocketDir } = makePocket('cli-edition-mode');

  const agent = runCli(['status', '--edition-mode', 'agent'], pocketDir);
  assert.strictEqual(agent.code, 0, agent.stderr);
  assert.ok(agent.stdout.includes('ContextPocket'), agent.stdout);
  assert.ok(!/\x1b\[/.test(agent.stdout), 'agent 模式不能输出 ANSI 颜色：' + JSON.stringify(agent.stdout.slice(0, 120)));

  const bad = runCli(['status', '--edition-mode', 'turbo', '--json'], pocketDir);
  assert.strictEqual(bad.code, 1);
  const badJson = parseJsonLine(bad);
  assert.strictEqual(badJson.ok, false);
  assert.match(badJson.error, /unknown edition mode/);

  const prompt = runCli(['code-map', 'update', '--interactive', '--edition-mode', 'agent'], pocketDir);
  assert.strictEqual(prompt.code, 1, 'agent 模式不能停在交互提问上');
  assert.match(prompt.stdout + prompt.stderr, /agent/);
});

test('cli: hub merge resolves a registered project by name', () => {
  const target = makePocket('cli-hub-merge-target');
  const source = makePocket('cli-hub-merge-source');
  runCli(['log', 'append', '--gist', 'hub merge source', '--user', 'u', '--action', 'a', '--json'], source.pocketDir);

  const hub = parseJsonLine(runCli(['hub', 'list', '--json'], target.pocketDir));
  const entry = hub.projects.find((p) => p.key === hubKey(source.projectDir));
  assert.ok(entry && entry.name, '源项目必须先注册进 hub：' + JSON.stringify(hub.projects));

  const r = parseJsonLine(runCli(['hub', 'merge', entry.name, '--dry-run', '--json'], target.pocketDir));
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(path.resolve(r.source.pocketDir), path.resolve(source.pocketDir));

  const missing = runCli(['hub', 'merge', 'no-such-project-xyz', '--json'], target.pocketDir);
  assert.strictEqual(missing.code, 1);
  assert.strictEqual(parseJsonLine(missing).ok, false);
});

// ---- Query IR 命名查询 CLI 子动作差分（3.9 M2）：CLI --json 与纯逻辑执行器真值对齐 ----
// 节点 id 从真图里挑真实存在的，不能假设成 T1 这样的口袋轮次号（图里是 event:/claim: 派生 id）。

test('cli: graph named queries match the Query IR reference on the same graph', () => {
  const { pocketDir } = makeLinkedPocket('cli-graph-named');
  const bridge = require(path.join(ROOT, 'lib', 'graph-store-bridge'));
  const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));
  const graph = bridge.loadGraph(pocketDir).graph;
  const fileNode = graph.nodes.find((n) => n.type === 'File');
  const claimNode = graph.nodes.find((n) => n.type === 'Claim');
  const eventNode = graph.nodes.find((n) => n.type === 'Event');
  const activeClaim = graph.nodes.find((n) => n.type === 'Claim' && n.status === 'active');
  assert.ok(fileNode && claimNode && eventNode && activeClaim, '夹具图结构前提不成立');

  const ids = (res) => res.nodes.map((n) => n.id);
  const edgeKeys = (res) => res.edges.map((e) => e.from + '->' + e.to + ':' + e.type);

  // 节点型：deps-of / evidence-for / tests-for-claim（tests 在这份派生图上真值为空）
  for (const [sub, nodeId] of [['deps-of', eventNode.id], ['evidence-for', claimNode.id], ['tests-for-claim', claimNode.id]]) {
    const truth = graphQuery.runNamedQuery(graph, sub, { node: nodeId });
    const r = runCli(['graph', sub, nodeId, '--json'], pocketDir);
    assert.strictEqual(r.code, 0, sub + ' stderr: ' + r.stderr);
    const data = parseJsonLine(r);
    assert.strictEqual(data.action, sub);
    assert.strictEqual(data.plan.mode, 'full-scan-reference');
    assert.deepStrictEqual(ids(data), ids(truth), sub + ' 节点序列');
    assert.deepStrictEqual(edgeKeys(data), edgeKeys(truth), sub + ' 边序列');
    assert.strictEqual(data.complete, truth.complete);
  }

  // 文件型：claims-by-file（真值里 affects 只连到 Event，故 Claim 过滤后可能为空——照样逐字比）
  {
    const truth = graphQuery.runNamedQuery(graph, 'claims-by-file', { path: fileNode.id.slice('file:'.length) });
    const r = runCli(['graph', 'claims-by-file', fileNode.id.slice('file:'.length), '--json'], pocketDir);
    assert.strictEqual(r.code, 0, r.stderr);
    const data = parseJsonLine(r);
    assert.strictEqual(data.action, 'claims-by-file');
    assert.deepStrictEqual(ids(data), ids(truth));
    assert.deepStrictEqual(edgeKeys(data), edgeKeys(truth));
  }

  // 时间型：active-at（epoch-day 直用 + 日期串经 toEpochDay 转，同一口径）
  {
    const truth = graphQuery.runNamedQuery(graph, 'active-at', { asOf: 19000 });
    const r = runCli(['graph', 'active-at', '19000', '--json'], pocketDir);
    assert.strictEqual(r.code, 0, r.stderr);
    const data = parseJsonLine(r);
    assert.strictEqual(data.action, 'active-at');
    assert.deepStrictEqual(ids(data), ids(truth));
    assert.ok(ids(data).includes(activeClaim.id), 'active-at 19000 应含唯一 active claim：' + JSON.stringify(ids(data)));
  }

  // 全图型：conflicts / orphans（这份夹具上真值为空集，但计数口径要对得上）
  for (const sub of ['conflicts', 'orphans']) {
    const truth = graphQuery.runNamedQuery(graph, sub, {});
    const r = runCli(['graph', sub, '--json'], pocketDir);
    assert.strictEqual(r.code, 0, sub + ' stderr: ' + r.stderr);
    const data = parseJsonLine(r);
    assert.strictEqual(data.action, sub);
    assert.strictEqual(data.plan.mode, 'full-scan-reference');
    assert.deepStrictEqual(ids(data), ids(truth), sub + ' 节点序列');
    assert.deepStrictEqual(edgeKeys(data), edgeKeys(truth), sub + ' 边序列');
  }

  // 错误分支：缺参 / 坏日期 / 不存在节点都是 JSON 错误 + exit 1 + code，不吐栈
  const missingArg = runCli(['graph', 'deps-of', '--json'], pocketDir);
  assert.strictEqual(missingArg.code, 1);
  const missingData = parseJsonLine(missingArg);
  assert.strictEqual(missingData.ok, false);
  assert.strictEqual(missingData.code, 'INVALID_QUERY');

  const badDate = runCli(['graph', 'active-at', 'garbage', '--json'], pocketDir);
  assert.strictEqual(badDate.code, 1);
  assert.strictEqual(parseJsonLine(badDate).code, 'INVALID_QUERY');

  const noNode = runCli(['graph', 'deps-of', 'claim:no-such-node', '--json'], pocketDir);
  assert.strictEqual(noNode.code, 1);
  assert.strictEqual(parseJsonLine(noNode).code, 'MISSING_NODE');
});
