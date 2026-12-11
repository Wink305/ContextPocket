'use strict';

/**
 * ContextPocket Lite — 零写盘锁（3.8 P0）
 *
 * Xi 的产品身份是「无状态参考实现」：不给它缓存、不给它证明、不给它推演。
 * 这条锁就是那个身份本身 —— 只读命令跑完之后，口袋目录必须逐字节不变。
 * 任何版本、任何后续改动都不允许破坏它（不变量 12）。
 *
 * 覆盖矩阵：8 条只读命令 × 4 种口袋状态 × 2 种输出形态（人读 / --json）
 * = 64 组，远超 ROADMAP §6.4 要求的「至少抽 12 组」。
 *
 * 为什么要连项目根一起哈希：口袋目录不变还不够 —— 命令在口袋**外面**新建
 * `.contextpocket/` 之类的派生目录，同样违反「Xi 不写任何派生文件」。
 * 所以这里哈希整个项目根（口袋就在里面），比只盯口袋更严。
 *
 * Zero-dependency. Works in Node.js 14+.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  assert,
  test,
  makeLitePocket,
  writePocketFile,
  runCli,
  ROOT,
} = require('./harness');

const writer = require(path.join(ROOT, 'lib', 'writer'));
const links = require(path.join(ROOT, 'lib', 'links'));

// ============================================================
// 递归哈希
// ============================================================

/**
 * 递归列出一棵目录树的全部条目，并给每条算内容哈希。
 *
 * 条目里带 kind / size / sha256 三样：新增文件、删除文件、目录变文件、
 * 内容改一个字节，四种变化都会被 entries 的 deepStrictEqual 或 digest 抓到。
 * 目录本身也占一条（kind='dir'），所以「多建一层空目录」同样会红。
 *
 * @param {string} root
 * @returns {{entries: object[], digest: string}}
 */
function hashTree(root) {
  const entries = [];
  const walk = (dir, prefix) => {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const full = path.join(dir, name);
      const rel = prefix ? prefix + '/' + name : name;
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        entries.push({ path: rel, kind: 'dir' });
        walk(full, rel);
      } else if (stat.isSymbolicLink()) {
        entries.push({ path: rel, kind: 'symlink', target: fs.readlinkSync(full) });
      } else {
        const bytes = fs.readFileSync(full);
        entries.push({
          path: rel,
          kind: 'file',
          size: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        });
      }
    }
  };
  walk(root, '');
  const digest = crypto
    .createHash('sha256')
    .update(entries.map((entry) => JSON.stringify(entry)).join('\n'), 'utf8')
    .digest('hex');
  return { entries, digest };
}

// ============================================================
// 四种口袋状态
// ============================================================

/** 新建：刚 bootstrap 出来，log.md / state.md 全是模板占位符。 */
function buildNew() {
  const made = makeLitePocket('zero-new');
  return Object.assign(made, {
    label: 'new',
    keyword: 'ContextPocket',
    file: 'app.js',
    recallArgs: ['--since', '1', '--until', '9'],
  });
}

/** 有归档：两轮在 log.md，一轮在 log-archive.md，另外已生成 handoff.md。 */
function buildArchived() {
  const made = makeLitePocket('zero-archived');
  writer.appendLogBlock(made.pocketDir, {
    gist: 'zero-write live turn one',
    tags: ['zero'],
    user: ['zero-write setup'],
    action: ['Modified src/live.js — live fixture'],
    when: '2026-11-01',
  });
  writer.appendLogBlock(made.pocketDir, {
    gist: 'zero-write live turn two',
    tags: ['zero'],
    user: ['zero-write setup'],
    action: ['Corrects T1: boundary fix', 'Modified src/live.js — live fixture'],
    when: '2026-11-02',
  });
  writePocketFile(made.pocketDir, 'log-archive.md', [
    '# ContextPocket · LOG ARCHIVE',
    '',
    '--- SESSION: 2026-10-20 ---',
    '',
    '## T3 · zero-write archived turn · [zero]',
    '--- WHEN: 2026-10-20 ---',
    '',
    '### User',
    '- archived request',
    '',
    '### Action',
    '- Modified src/archived.js — archived fixture',
    '',
  ].join('\n'));
  // 归档把 latestT 抬到 T3，index.md 的头部得跟上，否则 verify 先在索引一致性上红。
  writer.updateIndexHeader(made.pocketDir, 3, '2026-11-02');
  // 让 `handoff --read` 走成功分支（读一份真实存在的 handoff.md）。
  writer.generateHandoff(made.pocketDir);
  return Object.assign(made, {
    label: 'archived',
    keyword: 'zero-write',
    file: 'src/archived.js',
    recallArgs: ['1'],
  });
}

/** 有 preferences：preferences.md 里有真实条目，参与 status / search / handoff。 */
function buildWithPreferences() {
  const made = makeLitePocket('zero-preferences');
  writer.appendLogBlock(made.pocketDir, {
    gist: 'zero-write preference turn',
    tags: ['zero'],
    user: ['zero-write setup'],
    action: ['Modified src/pref.js — preference fixture'],
    when: '2026-11-03',
  });
  writePocketFile(made.pocketDir, 'preferences.md', [
    '# Preferences · T1',
    '',
    '- Zero-write: read-only commands must never touch the pocket',
    '- Zero-write: derived caches belong to the full package, not to Lite',
    '',
  ].join('\n'));
  return Object.assign(made, {
    label: 'preferences',
    keyword: 'preference',
    file: 'src/pref.js',
    recallArgs: ['1'],
  });
}

/** 空：log.md 只剩文件头，一个 T-block 都没有 —— 多数命令会走「没有结果」分支。 */
function buildEmpty() {
  const made = makeLitePocket('zero-empty');
  writePocketFile(made.pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '> Append-only. One T-block per conversation turn.',
    '',
  ].join('\n'));
  writer.updateIndexHeader(made.pocketDir, 0, '');
  return Object.assign(made, {
    label: 'empty',
    keyword: 'no-such-keyword',
    file: 'src/does-not-exist.js',
    recallArgs: ['--since', '1', '--until', '9'],
  });
}

const STATES = [
  { label: 'new', build: buildNew },
  { label: 'archived', build: buildArchived },
  { label: 'preferences', build: buildWithPreferences },
  { label: 'empty', build: buildEmpty },
];

// ============================================================
// 只读命令清单
// ============================================================

/**
 * 8 条只读命令。
 *
 * `handoff` 只测 `--read`：不带旗标的 handoff 是显式写入（生成 handoff.md），
 * 不属于只读命令面 —— 把写命令塞进零写盘锁里只会让这条锁永远红。
 */
const READ_ONLY_COMMANDS = [
  { name: 'status', args: () => [] },
  { name: 'recall', args: (state) => state.recallArgs },
  { name: 'search', args: (state) => [state.keyword] },
  { name: 'why', args: (state) => [state.file] },
  { name: 'graph', args: () => [] },
  { name: 'diff', args: () => ['1', '2'] },
  { name: 'handoff', args: () => ['--read'] },
  { name: 'verify', args: () => [] },
];

// ============================================================
// 用例
// ============================================================

for (const state of STATES) {
  test(`zero-write: every read-only command leaves the "${state.label}" pocket byte-identical`, () => {
    const pocket = state.build();
    let combos = 0;

    for (const command of READ_ONLY_COMMANDS) {
      for (const json of [false, true]) {
        const args = [command.name].concat(command.args(pocket), json ? ['--json'] : []);
        const before = hashTree(pocket.projectDir);
        // 只关心「命令跑过且没写盘」：退出码可以是 0 也可以是非 0
        // （空口袋上 recall / diff / verify 本来就该报没有内容）。
        runCli(args, pocket.projectDir);
        const after = hashTree(pocket.projectDir);

        const label = `${command.name}${json ? ' --json' : ''} (${pocket.label})`;
        assert.deepStrictEqual(
          after.entries,
          before.entries,
          `${label} changed the pocket tree: ${describeDiff(before.entries, after.entries)}`
        );
        assert.strictEqual(
          after.digest,
          before.digest,
          `${label} changed the pocket bytes (digest ${before.digest} -> ${after.digest})`
        );
        combos++;
      }
    }

    // 8 条命令 × 2 种输出形态，单个状态就 16 组
    assert.strictEqual(combos, READ_ONLY_COMMANDS.length * 2);
  });
}

test('zero-write: the full matrix covers at least 12 command × state combinations', () => {
  assert.ok(READ_ONLY_COMMANDS.length * STATES.length >= 12,
    `matrix is ${READ_ONLY_COMMANDS.length} commands × ${STATES.length} states`);
  // 8 × 4 × 2（人读 / --json）
  assert.strictEqual(READ_ONLY_COMMANDS.length * STATES.length * 2, 64);
});

test('zero-write: graph --json is byte-identical across calls and declares schema xi-graph/v2', () => {
  const state = buildArchived();

  const first = runCli(['graph', '--json'], state.projectDir);
  const second = runCli(['graph', '--json'], state.projectDir);
  assert.strictEqual(first.status, 0, `graph --json failed: ${first.stderr}`);
  assert.strictEqual(second.status, 0, `graph --json failed: ${second.stderr}`);
  // 逐字节相同 —— 不是「解析后 deepEqual」，是原始 stdout 一模一样
  assert.strictEqual(second.stdout, first.stdout, 'two graph --json calls must emit identical bytes');

  const payload = JSON.parse(first.stdout.trim());
  assert.strictEqual(payload.schema, 'xi-graph/v2');
  assert.strictEqual(payload.derived, 'runtime');
  assert.ok(Array.isArray(payload.nodes) && payload.nodes.length > 0);
  assert.ok(Array.isArray(payload.edges) && payload.edges.length > 0);

  // 排序键：节点 id 升序；边 (from, to, type) 升序
  const nodeIds = payload.nodes.map((node) => node.id);
  assert.deepStrictEqual(nodeIds, nodeIds.slice().sort(links.compareByCodePoint));
  const edgeKeys = payload.edges.map((edge) => [edge.from, edge.to, edge.type].join('\u0000'));
  assert.deepStrictEqual(edgeKeys, edgeKeys.slice().sort((a, b) => links.compareByCodePoint(a, b)));
});

test('zero-write: graph --json sorts by code point, not by locale', () => {
  // `tag:Zeta` 与 `tag:alpha`：localeCompare 认为 alpha < Zeta（不区分大小写的
  // 字母序），而码点序是 Zeta(0x5A) < alpha(0x61)。两条必须按码点序排 ——
  // 这正是「换机器 / 换 ICU 版本也不会漂」的保证。
  const made = makeLitePocket('zero-order');
  writer.appendLogBlock(made.pocketDir, {
    gist: 'ordering fixture',
    tags: ['Zeta', 'alpha'],
    user: ['ordering setup'],
    action: ['Modified src/order.js — ordering fixture'],
    when: '2026-11-04',
  });

  const result = runCli(['graph', '--json'], made.projectDir);
  assert.strictEqual(result.status, 0, `graph --json failed: ${result.stderr}`);
  const payload = JSON.parse(result.stdout.trim());
  const nodeIds = payload.nodes.map((node) => node.id);
  const zeta = nodeIds.indexOf('tag:Zeta');
  const alpha = nodeIds.indexOf('tag:alpha');
  assert.ok(zeta !== -1 && alpha !== -1, `expected both tag nodes, got ${nodeIds.join(', ')}`);
  assert.ok(zeta < alpha, 'tag:Zeta must sort before tag:alpha (code-point order, not locale order)');
});

test('zero-write: stableGraphView is pure — it never reorders the shared derivation', () => {
  const state = buildArchived();
  const graph = links.deriveLinks(state.pocketDir);
  const snapshot = JSON.stringify(graph);

  const view = links.stableGraphView(graph);
  assert.strictEqual(JSON.stringify(graph), snapshot, 'stableGraphView must not mutate its input');
  assert.strictEqual(view.nodes.length, graph.nodes.length);
  assert.strictEqual(view.edges.length, graph.edges.length);
  // 边的集合不变，只是顺序从 deriveLinks 的 (type, from, to) 换成 (from, to, type)
  const key = (edge) => [edge.from, edge.type, edge.to].join('\u0000');
  assert.deepStrictEqual(view.edges.map(key).sort(), graph.edges.map(key).sort());
});

function describeDiff(before, after) {
  const beforeByPath = new Map(before.map((entry) => [entry.path, entry]));
  const afterByPath = new Map(after.map((entry) => [entry.path, entry]));
  const notes = [];
  for (const [p, entry] of afterByPath) {
    if (!beforeByPath.has(p)) notes.push('added ' + p);
    else if (JSON.stringify(beforeByPath.get(p)) !== JSON.stringify(entry)) notes.push('modified ' + p);
  }
  for (const p of beforeByPath.keys()) {
    if (!afterByPath.has(p)) notes.push('removed ' + p);
  }
  return notes.length ? notes.join(', ') : '(entries identical, digest differed)';
}
