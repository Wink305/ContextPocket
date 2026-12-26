'use strict';

const fs = require('fs');
const path = require('path');
const {
  assert,
  test,
  makeLitePocket,
  writePocketFile,
  readPocketFile,
  runCli,
  runCliJson,
  runMcp,
  tmpProject,
  ROOT,
} = require('./harness');

const { LITE_CORE_FILES } = require(path.join(ROOT, 'lib', 'constants'));
const { appendLogBlock, amendLogBlock, generateHandoff } = require(path.join(ROOT, 'lib', 'writer'));
const { recall, recallWindow, searchAny, why, diff } = require(path.join(ROOT, 'lib', 'query'));
const { verify } = require(path.join(ROOT, 'lib', 'validator'));
const { deriveLinks } = require(path.join(ROOT, 'lib', 'links'));

function append(pocketDir, gist, fields = {}) {
  return appendLogBlock(pocketDir, {
    gist,
    user: [`Request ${gist}`],
    action: [`Changed src/${gist}.js`],
    ...fields,
  });
}

test('bootstrap creates exactly five markdown files, no config/assets, and refuses overwrite', () => {
  const { projectDir, pocketDir } = makeLitePocket('bootstrap');
  const names = fs.readdirSync(pocketDir).sort();
  assert.deepStrictEqual(names, [...LITE_CORE_FILES].sort());
  assert.strictEqual(names.includes('config.md'), false);
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'assets')), false);
  assert.throws(() => require(path.join(ROOT, 'lib', 'bootstrap')).bootstrap(projectDir), /refusing to overwrite/i);
});

test('log append numbers turns, writes the schema header and WHEN line, and reports skipped conflict checks', () => {
  const { pocketDir } = makeLitePocket('append');
  const first = append(pocketDir, 'gist', { tags: ['tag'], when: '2026-11-01' });
  const second = append(pocketDir, 'second');
  const log = readPocketFile(pocketDir, 'log.md');
  assert.strictEqual(first.tId, 1);
  assert.strictEqual(second.tId, 2);
  assert.match(log, /^## T1 · gist · \[tag\]$/m);
  assert.match(log, /^--- WHEN: 2026-11-01 \(day\) ---$/m);
  assert.deepStrictEqual({
    conflictCheckSkipped: first.conflictCheckSkipped,
    autoConflicts: first.autoConflicts,
    conflictsWritten: first.conflictsWritten,
  }, { conflictCheckSkipped: true, autoConflicts: [], conflictsWritten: 0 });
});

test('missing gist fails in CLI and MCP with explicit error shapes', () => {
  const { projectDir } = makeLitePocket('missing-gist');
  const cli = runCli(['log', 'append', '--user', 'test', '--action', 'test', '--json'], projectDir);
  assert.strictEqual(cli.status, 1);
  assert.strictEqual(JSON.parse(cli.stdout).ok, false);
  assert.match(JSON.parse(cli.stdout).error, /gist/i);

  const mcp = runMcp(projectDir, [{
    name: 'context_pocket_log_append',
    arguments: { user: ['test'], action: ['test'] },
  }]);
  assert.strictEqual(mcp.calls[0].isError, true);
  assert.match(mcp.calls[0].content[0].text, /gist is required/i);
});

test('recall supports full turns, T/date windows, pagination, and derived context', () => {
  const { projectDir, pocketDir } = makeLitePocket('recall');
  append(pocketDir, 'window-alpha', { when: '2026-11-01', action: ['Modified src/shared.js'] });
  append(pocketDir, 'window-beta', { when: '2026-11-02', action: ['Modified src/shared.js'] });
  append(pocketDir, 'window-gamma', { when: '2026-11-03', action: ['Modified src/shared.js'] });

  assert.strictEqual(recall(pocketDir, 1).gist, 'window-alpha');
  assert.deepStrictEqual(recallWindow(pocketDir, { sinceT: 2, untilT: 3 }).turns.map((turn) => turn.id), [2, 3]);
  assert.deepStrictEqual(recallWindow(pocketDir, { fromDate: '2026-11-02', toDate: '2026-11-03' }).turns.map((turn) => turn.id), [2, 3]);

  const windowCli = runCliJson(['recall', '--since', '1', '--until', '3', '--limit', '1', '--json'], projectDir);
  assert.strictEqual(windowCli.json.turns.length, 1);
  assert.strictEqual(windowCli.json.total, 3);
  assert.strictEqual(windowCli.json.hasMore, true);

  const contextCli = runCliJson(['recall', '1', '--with-context', '--json'], projectDir);
  assert.ok(contextCli.json.context);
  assert.strictEqual(contextCli.json.context.laterChanges.length, 2);
});

test('search reports scan mode and stable pagination, including limit zero', () => {
  const { pocketDir } = makeLitePocket('search');
  append(pocketDir, 'unique-search-needle');
  append(pocketDir, 'unique-search-needle');
  append(pocketDir, 'unique-search-needle');

  const first = searchAny(pocketDir, 'unique-search-needle', { limit: 1 });
  const second = searchAny(pocketDir, 'unique-search-needle', { limit: 1, offset: 1 });
  const all = searchAny(pocketDir, 'unique-search-needle', { limit: 0 });
  assert.strictEqual(first.viaIndex, false);
  assert.strictEqual(first.total, 3);
  assert.strictEqual(first.results.length, 1);
  assert.strictEqual(first.hasMore, true);
  assert.strictEqual(second.offset, 1);
  assert.strictEqual(second.results.length, 1);
  assert.strictEqual(all.limit, null);
  assert.strictEqual(all.results.length, 3);
  assert.strictEqual(all.hasMore, false);
});

test('why distinguishes changed files from mentioned files', () => {
  const { pocketDir } = makeLitePocket('why');
  append(pocketDir, 'file evidence', {
    action: ['Modified src/changed.js'],
    uncertain: ['Check src/mentioned.js later'],
  });
  assert.strictEqual(why(pocketDir, 'src/changed.js')[0].evidence, 'changed');
  assert.strictEqual(why(pocketDir, 'src/mentioned.js')[0].evidence, 'mentioned');
});

test('verify passes a clean pocket, blocks a credential-shaped key, and detects T gaps', () => {
  const clean = makeLitePocket('verify-clean');
  assert.strictEqual(verify(clean.pocketDir).errorCount, 0);

  const secretPocket = makeLitePocket('verify-secret');
  writePocketFile(secretPocket.pocketDir, 'log.md', readPocketFile(secretPocket.pocketDir, 'log.md') + '\nAKIA1234567890ABCDEF\n');
  const secretResult = verify(secretPocket.pocketDir);
  assert.ok(secretResult.results.some((item) => item.category === 'secret-leak' && item.severity === 'error'));

  const gap = makeLitePocket('verify-gap');
  append(gap.pocketDir, 'gap-one');
  append(gap.pocketDir, 'gap-two');
  const log = readPocketFile(gap.pocketDir, 'log.md').replace('## T2 · gap-two', '## T3 · gap-two');
  writePocketFile(gap.pocketDir, 'log.md', log);
  const gapResult = verify(gap.pocketDir);
  assert.ok(gapResult.results.some((item) => item.category === 't-id-continuity' && item.severity === 'error'));
});

test('graph derives runtime edges without creating files', () => {
  const { pocketDir } = makeLitePocket('graph');
  append(pocketDir, 'graph-test', { action: ['Modified src/graph.js'] });
  const before = fs.readdirSync(pocketDir).sort();
  const graph = deriveLinks(pocketDir);
  const after = fs.readdirSync(pocketDir).sort();
  assert.deepStrictEqual(after, before);
  assert.ok(graph.edges.some((edge) => edge.type === 'modifies' && edge.from === 'T1' && edge.to === 'file:src/graph.js'));
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'assets')), false);
});

test('graph --as-of slices by turn id, keeps timeless nodes, and reports traversal budget', () => {
  const { projectDir, pocketDir } = makeLitePocket('graph-as-of');
  append(pocketDir, 'first', { action: ['Changed src/a.js'] });
  append(pocketDir, 'second', { action: ['Changed src/b.js'] });

  // 不切片：asOf 为 null，预算等于实际输出的规模（切片与截断都没有发生）。
  const full = runCliJson(['graph', '--json'], projectDir).json;
  assert.strictEqual(full.asOf, null);
  assert.strictEqual(full.visitedNodes, full.nodes.length);
  assert.strictEqual(full.visitedEdges, full.edgeCount);
  const fullNodeIds = full.nodes.map((n) => n.id);
  assert.ok(fullNodeIds.includes('T1') && fullNodeIds.includes('T2'));

  // T1 那一刻：T2 还没发生，但 file 节点没有轮次身份，不能被 asOf 凭空砍掉。
  const t1 = runCliJson(['graph', '--as-of', '1', '--json'], projectDir).json;
  assert.strictEqual(t1.asOf, 1);
  const t1NodeIds = t1.nodes.map((n) => n.id);
  assert.ok(t1NodeIds.includes('T1'));
  assert.strictEqual(t1NodeIds.includes('T2'), false, 'T2 must not exist as of T1');
  assert.ok(t1NodeIds.includes('file:src/b.js'), 'timeless file nodes must survive the slice');
  // 边的两端必须同时在场：T2 的边指向 T2 自己，T2 不在场所以边也不该在场。
  assert.ok(t1.edges.some((e) => e.from === 'T1' && e.to === 'file:src/a.js'));
  assert.strictEqual(t1.edges.some((e) => e.from === 'T2'), false, 'edges of absent turns must be dropped');
  // 预算报的是「看了多少」，不是「留下多少」—— 切片后两者必须分开。
  assert.strictEqual(t1.visitedNodes, full.visitedNodes);
  assert.strictEqual(t1.visitedEdges, full.visitedEdges);
  assert.ok(t1.visitedNodes > t1.nodes.length, 'budget must exceed the sliced result');

  // 边界：asOf 恰好等于某个轮次时算「已生效」，不是「还没发生」。
  const t2 = runCliJson(['graph', '--as-of', '2', '--json'], projectDir).json;
  assert.ok(t2.nodes.map((n) => n.id).includes('T2'), 'asOf == recordedAt must be inclusive');
  assert.strictEqual(t2.edges.length, full.edgeCount);

  // asOf=0：没有任何轮次发生过，只剩与轮次无关的节点。
  const t0 = runCliJson(['graph', '--as-of', '0', '--json'], projectDir).json;
  assert.strictEqual(t0.edges.length, 0);
  assert.strictEqual(t0.nodes.some((n) => n.id === 'T1'), false);

  // 非法值：口径是「非负整数 T-id」，不是日期。
  for (const bad of ['abc', '-1', '1.5']) {
    const rejected = runCli(['graph', '--as-of', bad, '--json'], projectDir);
    assert.strictEqual(rejected.status, 1, `--as-of ${bad} must be rejected`);
    assert.strictEqual(JSON.parse(rejected.stdout).ok, false);
  }
});

test('graph --as-of is sliced identically by CLI and MCP', () => {
  const { projectDir, pocketDir } = makeLitePocket('graph-as-of-parity');
  append(pocketDir, 'first', { action: ['Changed src/a.js'] });
  append(pocketDir, 'second', { action: ['Changed src/b.js'] });

  const cli = runCliJson(['graph', '--as-of', '1', '--json'], projectDir).json;
  const mcp = runMcp(projectDir, [{ name: 'context_pocket_graph', arguments: { asOf: 1 } }]);
  const text = mcp.calls[0].content[0].text;
  assert.match(text, /As of T1/);
  // 两个入口同源：MCP 报的切片规模必须与 CLI 一致。
  assert.match(text, new RegExp(`- Nodes: ${cli.nodes.length} `));
  assert.match(text, new RegExp(`- Edges: ${cli.edgeCount}`));
  // 工具面必须真的声明了这个参数，否则调用方传不进来。
  const declared = mcp.tools.find((tool) => tool.name === 'context_pocket_graph');
  assert.ok(declared.inputSchema.properties.asOf, 'asOf must be advertised in inputSchema');

  const bad = runMcp(projectDir, [{ name: 'context_pocket_graph', arguments: { asOf: 'nope' } }]);
  assert.strictEqual(bad.calls[0].isError, true);
  assert.match(bad.calls[0].content[0].text, /non-negative integer T-id/);
});

test('search and why expand walk the runtime graph and leave the direct results untouched', () => {
  const { pocketDir } = makeLitePocket('expand');
  // T1/T2 共用 src/shared.js（两跳可达）；T3 只碰 src/noise.js
  append(pocketDir, 'alpha shared', { action: ['Modified src/shared.js'] });
  append(pocketDir, 'beta shared', { action: ['Modified src/shared.js'] });
  append(pocketDir, 'gamma noise', { action: ['Modified src/noise.js'] });
  // why 的种子：T4 只在 Uncertain 里提到 src/target.js，同时改了 src/shared.js，
  // 于是 why target 的扩展经过 file:src/shared.js 才到达 T1/T2
  append(pocketDir, 'delta mentions target', {
    action: ['Modified src/shared.js'],
    uncertain: ['Check src/target.js later'],
  });

  const plain = searchAny(pocketDir, 'alpha', {});
  assert.strictEqual(plain.expandedCount, 0);
  assert.deepStrictEqual(plain.results.map((r) => r.id), [1]);

  const expanded = searchAny(pocketDir, 'alpha', { expand: 2 });
  // T2 与 T4 都经 file:src/shared.js 在第二跳到达
  assert.strictEqual(expanded.expandedCount, 2);
  assert.strictEqual(expanded.total, 1);
  assert.strictEqual(expanded.results[0].id, 1);
  const linked = expanded.results.filter((r) => r.expanded);
  assert.deepStrictEqual(linked.map((r) => r.id).sort(), [2, 4]);
  assert.ok(linked.every((r) => r.distance === 2 && r.via === 'modifies'));

  // 一跳只够到 file 节点，不产生 linked 轮次
  assert.strictEqual(searchAny(pocketDir, 'alpha', { expand: 1 }).expandedCount, 0);

  const whyPlain = why(pocketDir, 'src/target.js');
  assert.deepStrictEqual(whyPlain.map((r) => r.id), [4]);
  const whyExpanded = why(pocketDir, 'src/target.js', { expand: 2 });
  const whyLinked = whyExpanded.filter((r) => r.evidence === 'linked');
  assert.deepStrictEqual(whyLinked.map((r) => r.id).sort(), [1, 2]);
  assert.ok(whyLinked.every((r) => r.distance === 2 && r.references.length === 0));

  // CLI 的 --expand 与库层同一条路径
  const cli = runCliJson(['search', 'alpha', '--expand', '2', '--json'], path.dirname(pocketDir));
  assert.strictEqual(cli.json.expand, 2);
  assert.strictEqual(cli.json.expandedCount, 2);
});

test('graph expansion ignores weak mention edges', () => {
  const { pocketDir } = makeLitePocket('expand-weak');
  append(pocketDir, 'direct hit', { action: ['Modified src/shared.js'] });
  append(pocketDir, 'weak mention', {
    action: ['Modified src/other.js'],
    uncertain: ['Check src/shared.js later'],
  });

  const expanded = searchAny(pocketDir, 'direct hit', { expand: 2 });
  assert.deepStrictEqual(expanded.results.filter((result) => result.expanded), []);
});

test('rank reorders graph expansion by relevance, keeps the default path verbatim, and guards its prerequisite', () => {
  const { projectDir, pocketDir } = makeLitePocket('rank');
  const links = require(path.join(ROOT, 'lib', 'links'));
  append(pocketDir, 'alpha shared', { action: ['Modified src/shared.js'] });
  append(pocketDir, 'beta shared', { action: ['Modified src/shared.js'] });
  append(pocketDir, 'gamma noise', { action: ['Modified src/noise.js'] });
  append(pocketDir, 'delta mentions target', {
    action: ['Modified src/shared.js'],
    uncertain: ['Check src/target.js later'],
  });
  const graph = links.deriveLinks(pocketDir);

  // 打分器：确定性 + 质量守恒（与主包逐字同源的 rankNeighbors）
  const scores = links.rankNeighbors(graph, ['T1']);
  assert.deepStrictEqual(scores, links.rankNeighbors(graph, ['T1']));
  let sum = 0;
  for (const v of scores.values()) sum += v;
  assert.ok(Math.abs(sum - 1) < 1e-9, `rank 总和应守恒为 1，实际 ${sum}`);

  // expandFrom：rank-off 不带 rank 字段；rank-on 同成员、按分值降序
  const plain = links.expandFrom(graph, ['T1'], 2);
  const ranked = links.expandFrom(graph, ['T1'], 2, { rank: true });
  assert.ok(plain.nodes.every((n) => !('rank' in n)), '默认路径不得长出 rank 字段');
  assert.deepStrictEqual(ranked.nodes.map((n) => n.id).sort(), plain.nodes.map((n) => n.id).sort(), 'rank 只重排不增删');
  assert.ok(ranked.nodes.every((n) => typeof n.rank === 'number'));
  for (let i = 1; i < ranked.nodes.length; i++) {
    assert.ok(ranked.nodes[i - 1].rank >= ranked.nodes[i].rank, 'rank 结果按分值降序');
  }

  // searchAny / why 收下 rank：扩展成员不变（顺序可能按相关度重排）
  const sPlain = searchAny(pocketDir, 'alpha', { expand: 2 });
  const sRank = searchAny(pocketDir, 'alpha', { expand: 2, rank: true });
  assert.deepStrictEqual(
    sRank.results.filter((r) => r.expanded).map((r) => r.id).sort(),
    sPlain.results.filter((r) => r.expanded).map((r) => r.id).sort()
  );
  const wPlain = why(pocketDir, 'src/target.js', { expand: 2 });
  const wRank = why(pocketDir, 'src/target.js', { expand: 2, rank: true });
  assert.deepStrictEqual(
    wRank.filter((r) => r.evidence === 'linked').map((r) => r.id).sort(),
    wPlain.filter((r) => r.evidence === 'linked').map((r) => r.id).sort()
  );

  // CLI 守卫：--rank 缺前提旗标必须报错，不静默丢旗标
  const searchGuard = runCliJson(['search', 'alpha', '--rank', '--json'], projectDir);
  assert.strictEqual(searchGuard.json.ok, false);
  assert.ok(/--expand/.test(searchGuard.json.error), searchGuard.json.error);
  const whyGuard = runCliJson(['why', 'src/target.js', '--rank', '--json'], projectDir);
  assert.strictEqual(whyGuard.json.ok, false);
  assert.ok(/--expand/.test(whyGuard.json.error), whyGuard.json.error);
  const recallGuard = runCliJson(['recall', '1', '--rank', '--json'], projectDir);
  assert.strictEqual(recallGuard.json.ok, false);
  assert.ok(/--with-context/.test(recallGuard.json.error), recallGuard.json.error);
  // 带上前提旗标就放行
  assert.strictEqual(runCliJson(['search', 'alpha', '--expand', '2', '--rank', '--json'], projectDir).json.ok, true);

  // MCP 守卫：同一套互斥
  const mcp = runMcp(projectDir, [
    { name: 'context_pocket_search', arguments: { keyword: 'alpha', rank: true } },
    { name: 'context_pocket_why', arguments: { filePath: 'src/target.js', rank: true } },
    { name: 'context_pocket_recall', arguments: { tId: 1, rank: true } },
    { name: 'context_pocket_search', arguments: { keyword: 'alpha', expand: 2, rank: true } },
  ]);
  assert.strictEqual(mcp.calls[0].isError, true);
  assert.match(mcp.calls[0].content[0].text, /expand/);
  assert.strictEqual(mcp.calls[1].isError, true);
  assert.strictEqual(mcp.calls[2].isError, true);
  assert.match(mcp.calls[2].content[0].text, /withContext/);
  assert.ok(!mcp.calls[3].isError, JSON.stringify(mcp.calls[3]));
});

test('expansion truncates at 100 nodes and the flag reaches library, CLI, and MCP', () => {
  const { projectDir, pocketDir } = makeLitePocket('expand-cap');
  const files = [];
  for (let i = 1; i <= 150; i++) files.push(`Modified src/f${String(i).padStart(3, '0')}.js`);
  appendLogBlock(pocketDir, { gist: 'wide turn', user: ['cap fixture'], action: files, when: '2026-11-01' });
  append(pocketDir, 'narrow turn', { action: ['Modified src/f001.js'] });

  // 库层：150 个文件节点把 100 位占满，第二跳的 T2 被截掉 —— 旗标必须如实说
  const expanded = searchAny(pocketDir, 'wide turn', { expand: 2 });
  assert.strictEqual(expanded.expansionTruncated, true);
  assert.strictEqual(expanded.expandedCount, 0, '被截掉的轮次不能冒充扩展结果');
  assert.strictEqual(searchAny(pocketDir, 'wide turn', {}).expansionTruncated, false);

  const whyRows = why(pocketDir, 'src/f001.js', { expand: 1 });
  assert.strictEqual(whyRows.expansionTruncated, true);
  assert.deepStrictEqual(whyRows.map((r) => r.id).sort(), [1, 2], '直接命中不受截断影响');

  // CLI：--json 带旗标，人读输出带提示
  const cliJson = runCliJson(['search', 'wide turn', '--expand', '2', '--json'], projectDir);
  assert.strictEqual(cliJson.json.expansionTruncated, true);
  const cliHuman = runCli(['search', 'wide turn', '--expand', '2'], projectDir);
  assert.ok(cliHuman.stdout.includes('100-node safety limit'), cliHuman.stdout);
  const whyJson = runCliJson(['why', 'src/f001.js', '--expand', '1', '--json'], projectDir);
  assert.strictEqual(whyJson.json.expanded.truncated, true);

  // MCP：两个工具的人读输出都要提示
  const mcp = runMcp(projectDir, [
    { name: 'context_pocket_search', arguments: { keyword: 'wide turn', expand: 2 } },
    { name: 'context_pocket_why', arguments: { filePath: 'src/f001.js', expand: 1 } },
  ]);
  for (const call of mcp.calls) {
    assert.ok(!call.isError, JSON.stringify(call));
    assert.ok(call.content[0].text.includes('100-node safety limit'), call.content[0].text);
  }

  // 小口袋不截断：旗标与提示都不出现
  const small = makeLitePocket('expand-cap-small');
  append(small.pocketDir, 'tiny', { action: ['Modified src/tiny.js'] });
  assert.strictEqual(searchAny(small.pocketDir, 'tiny', { expand: 2 }).expansionTruncated, false);
  const smallCli = runCli(['search', 'tiny', '--expand', '2'], small.projectDir);
  assert.ok(!smallCli.stdout.includes('100-node safety limit'), smallCli.stdout);
});

test('log amend fills only missing sections, preserves WHEN, and diff/handoff round-trip', () => {
  const { projectDir, pocketDir } = makeLitePocket('amend-diff-handoff');
  append(pocketDir, 'first', { when: '2026-11-01', action: ['Modified src/a.js'] });
  append(pocketDir, 'second', { action: ['Modified src/b.js'] });

  const amend = amendLogBlock(pocketDir, 1, { decisions: ['chose A'] });
  assert.strictEqual(amend.success, true);
  assert.deepStrictEqual(amend.filled, ['Decisions & Constraints']);
  let log = readPocketFile(pocketDir, 'log.md');
  assert.match(log, /^--- WHEN: 2026-11-01 \(day\) ---$/m);
  assert.match(log, /### Decisions & Constraints\n- chose A/);

  // amend 从不覆盖已有小节
  const again = amendLogBlock(pocketDir, 1, { decisions: ['chose B'], user: ['hijack'] });
  assert.strictEqual(again.success, true);
  assert.strictEqual(again.unchanged, true);
  assert.deepStrictEqual(again.skipped.sort(), ['Decisions & Constraints', 'User']);
  log = readPocketFile(pocketDir, 'log.md');
  assert.doesNotMatch(log, /chose B/);

  const d = diff(pocketDir, 1, 2);
  assert.strictEqual(d.tA, 1);
  assert.strictEqual(d.gistB, 'second');
  assert.deepStrictEqual(d.files.added, ['src/b.js']);
  assert.deepStrictEqual(d.files.removed, ['src/a.js']);

  const handoff = generateHandoff(pocketDir);
  assert.strictEqual(handoff.tId, 2);
  assert.ok(fs.existsSync(path.join(pocketDir, 'handoff.md')));
  assert.match(readPocketFile(pocketDir, 'handoff.md'), /T2/);
  assert.strictEqual(verify(pocketDir).errorCount, 0);

  // MCP 面：同样的 3 个工具都在
  const mcp = runMcp(projectDir, [
    { name: 'context_pocket_diff', arguments: { tA: 1, tB: 2 } },
    { name: 'context_pocket_log_amend', arguments: { tId: 2, pitfalls: 'none' } },
    { name: 'context_pocket_handoff' },
  ]);
  assert.strictEqual(mcp.calls[0].isError, undefined);
  assert.match(mcp.calls[0].content[0].text, /## Diff: T1 → T2/);
  assert.match(mcp.calls[1].content[0].text, /T2 amended/);
  assert.match(mcp.calls[2].content[0].text, /Handoff generated/);
});

test('recall raw text is byte-identical through the block-hint fast path', () => {
  const { pocketDir } = makeLitePocket('recall-raw');
  append(pocketDir, 'one', { action: ['Modified src/one.js'] });
  append(pocketDir, 'two', { action: ['Modified src/two.js'] });

  const log = readPocketFile(pocketDir, 'log.md');
  const first = recall(pocketDir, 1);
  const second = recall(pocketDir, 2);
  assert.ok(log.includes(first.rawText));
  assert.ok(log.includes(second.rawText));
  assert.match(first.rawText, /^## T1 · one/m);
  assert.doesNotMatch(first.rawText, /## T2 · two/);
  assert.match(second.rawText, /^## T2 · two/m);

  // 块头 id 与请求不一致时退回全文扫描，而不是切错块（T1 不匹配 T10）
  const fromCli = runCliJson(['recall', '2', '--json'], path.dirname(pocketDir));
  assert.strictEqual(fromCli.json.t.rawText, second.rawText);
});

test('Lite token-lean output tier: search/why compact by default, --full restores, recall --brief, --json always complete', () => {
  const { projectDir, pocketDir } = makeLitePocket('token-tier');
  // 三轮同关键词命中，每轮都有 User/Action → search 必有 highlights 片段
  append(pocketDir, 'tier-needle alpha', { action: ['Modified src/tier.js'] });
  append(pocketDir, 'tier-needle beta', { action: ['Modified src/tier.js'] });
  append(pocketDir, 'tier-needle gamma', { action: ['Modified src/tier.js'], uncertain: ['Check src/tier.js later'] });

  // ---- search：默认紧凑（无片段预览），--full 展开；命中行仍在 ----
  const searchCompact = runCli(['search', 'tier-needle'], projectDir);
  const searchFull = runCli(['search', 'tier-needle', '--full'], projectDir);
  assert.strictEqual(searchCompact.status, 0);
  assert.ok(searchCompact.stdout.includes('T1') && searchCompact.stdout.includes('tier-needle alpha'), searchCompact.stdout);
  assert.ok(!searchCompact.stdout.includes('↳ ['), '默认紧凑不该有命中片段预览:\n' + searchCompact.stdout);
  assert.ok(searchFull.stdout.includes('↳ ['), '--full 应展开命中片段预览:\n' + searchFull.stdout);
  assert.ok(searchCompact.stdout.length < searchFull.stdout.length, '紧凑输出必须比 --full 省 token');

  // --json 与分级无关：始终给全量 highlights，两种旗标下逐字一致
  const searchJsonCompact = runCliJson(['search', 'tier-needle', '--json'], projectDir).json;
  const searchJsonFull = runCliJson(['search', 'tier-needle', '--full', '--json'], projectDir).json;
  assert.deepStrictEqual(searchJsonCompact, searchJsonFull);
  assert.ok(searchJsonCompact.results.every((r) => Array.isArray(r.highlights) && r.highlights.length > 0), '--json 必须保留全量 highlights');

  // MCP 同一套分级
  const mcpSearch = runMcp(projectDir, [
    { name: 'context_pocket_search', arguments: { keyword: 'tier-needle' } },
    { name: 'context_pocket_search', arguments: { keyword: 'tier-needle', full: true } },
  ]);
  assert.ok(!mcpSearch.calls[0].isError && !mcpSearch.calls[1].isError);
  assert.ok(!mcpSearch.calls[0].content[0].text.includes('- *['), 'MCP 默认紧凑不该有片段:\n' + mcpSearch.calls[0].content[0].text);
  assert.ok(mcpSearch.calls[1].content[0].text.includes('- *['), 'MCP full:true 应展开片段');
  assert.ok(mcpSearch.calls[0].content[0].text.length < mcpSearch.calls[1].content[0].text.length, 'MCP 紧凑必须更省 token');

  // ---- why：默认紧凑（证据徽章 + gist），--full 展开引用片段 ----
  const whyCompact = runCli(['why', 'src/tier.js'], projectDir);
  const whyFull = runCli(['why', 'src/tier.js', '--full'], projectDir);
  assert.ok(whyCompact.stdout.includes('[changed]'), whyCompact.stdout);
  assert.ok(!whyCompact.stdout.includes('↳ ['), 'why 默认紧凑不该有引用片段:\n' + whyCompact.stdout);
  assert.ok(whyFull.stdout.includes('↳ ['), 'why --full 应展开引用片段');
  assert.ok(whyCompact.stdout.length < whyFull.stdout.length, 'why 紧凑必须更省 token');
  const whyJsonCompact = runCliJson(['why', 'src/tier.js', '--json'], projectDir).json;
  const whyJsonFull = runCliJson(['why', 'src/tier.js', '--full', '--json'], projectDir).json;
  assert.deepStrictEqual(whyJsonCompact, whyJsonFull);
  assert.ok(whyJsonCompact.results.some((r) => r.references.length > 0), '--json 必须保留全量 references');

  const mcpWhy = runMcp(projectDir, [
    { name: 'context_pocket_why', arguments: { filePath: 'src/tier.js' } },
    { name: 'context_pocket_why', arguments: { filePath: 'src/tier.js', full: true } },
  ]);
  assert.ok(!mcpWhy.calls[0].content[0].text.includes('- *['), 'MCP why 默认紧凑');
  assert.ok(mcpWhy.calls[1].content[0].text.includes('- *['), 'MCP why full:true 展开');

  // ---- recall：默认全文逐字；--brief 关键事实 + 省略指针；--json 始终全量 ----
  const rich = makeLitePocket('token-tier-recall');
  appendLogBlock(rich.pocketDir, {
    gist: 'rich turn',
    user: ['USER-REQUEST-CONTENT'],
    action: ['Modified src/brief.js'],
    decisions: ['DECISION-CONTENT'],
    pitfalls: ['PITFALL-CONTENT'],
    conflicts: ['CONFLICT-CONTENT'],
    preferences: ['PREF-CONTENT-ABC'],
    attachments: ['SECRET-ATTACHMENT-XYZ screenshot.png'],
    uncertain: ['UNCERTAIN-CONTENT-DEF'],
    when: '2026-11-01',
  });

  const recallFull = runCli(['recall', '1'], rich.projectDir);
  const recallBrief = runCli(['recall', '1', '--brief'], rich.projectDir);
  assert.ok(recallFull.stdout.includes('SECRET-ATTACHMENT-XYZ'), '默认 recall 必须给逐字全文');
  // 关键事实（含安全相关的 Pitfalls/Conflicts）保留
  for (const key of ['USER-REQUEST-CONTENT', 'Modified src/brief.js', 'DECISION-CONTENT', 'PITFALL-CONTENT', 'CONFLICT-CONTENT']) {
    assert.ok(recallBrief.stdout.includes(key), '--brief 应保留关键事实 ' + key + ':\n' + recallBrief.stdout);
  }
  // 冗余小节折叠成指针，内容不出现
  assert.ok(recallBrief.stdout.includes('omitted') && recallBrief.stdout.includes('Attachments'), '--brief 应有省略指针');
  for (const hidden of ['SECRET-ATTACHMENT-XYZ', 'PREF-CONTENT-ABC', 'UNCERTAIN-CONTENT-DEF']) {
    assert.ok(!recallBrief.stdout.includes(hidden), '--brief 不该展开冗余小节内容 ' + hidden);
  }
  assert.ok(recallBrief.stdout.length < recallFull.stdout.length, '--brief 必须比全文省 token');

  // --json 与 brief 无关：rawText 始终全量，两种旗标逐字一致
  const recallJsonFull = runCliJson(['recall', '1', '--json'], rich.projectDir).json;
  const recallJsonBrief = runCliJson(['recall', '1', '--brief', '--json'], rich.projectDir).json;
  assert.deepStrictEqual(recallJsonBrief, recallJsonFull);
  assert.ok(recallJsonBrief.t.rawText.includes('SECRET-ATTACHMENT-XYZ'), '--json 必须保留全量 rawText');

  const mcpRecall = runMcp(rich.projectDir, [
    { name: 'context_pocket_recall', arguments: { tId: 1 } },
    { name: 'context_pocket_recall', arguments: { tId: 1, brief: true } },
  ]);
  assert.ok(mcpRecall.calls[0].content[0].text.includes('SECRET-ATTACHMENT-XYZ'), 'MCP 默认全文');
  assert.ok(mcpRecall.calls[1].content[0].text.includes('omitted'), 'MCP brief 有省略指针');
  assert.ok(!mcpRecall.calls[1].content[0].text.includes('SECRET-ATTACHMENT-XYZ'), 'MCP brief 折叠冗余小节');
  assert.ok(mcpRecall.calls[1].content[0].text.length < mcpRecall.calls[0].content[0].text.length, 'MCP brief 更省 token');

  // ---- brief 与窗口互斥（与 --with-context 同一份守卫）----
  const briefWindowCli = runCli(['recall', '--since', '1', '--brief', '--json'], rich.projectDir);
  assert.strictEqual(briefWindowCli.status, 1);
  assert.match(JSON.parse(briefWindowCli.stdout).error, /brief/i);
  const briefWindowMcp = runMcp(rich.projectDir, [
    { name: 'context_pocket_recall', arguments: { sinceT: 1, brief: true } },
  ]);
  assert.strictEqual(briefWindowMcp.calls[0].isError, true);
  assert.match(briefWindowMcp.calls[0].content[0].text, /brief/i);
});

test('Lite missing Action -> amend -> verify works in CLI and MCP', () => {
  const { projectDir, pocketDir } = makeLitePocket('missing-action-repair-cli');
  const appended = runCliJson(['log', 'append', '--gist', '漏记 Action', '--user', '把这一轮改完整', '--json'], projectDir);
  assert.strictEqual(appended.json.ok, true, '缺 Action 不能吞掉 P0 历史');
  assert.deepStrictEqual(appended.json.missingSections, ['Action']);
  const broken = runCli(['verify'], projectDir);
  assert.strictEqual(broken.status, 1, broken.stdout + broken.stderr);
  assert.match(broken.stdout + broken.stderr, /T1 missing Action section/);

  const action = '修改 app.js — 补齐 Lite 写入契约';
  const amended = runCliJson(['log', 'amend', '1', '--action', action, '--json'], projectDir);
  assert.strictEqual(amended.json.ok, true, JSON.stringify(amended.json));
  const recalled = runCli(['recall', '1'], projectDir);
  assert.strictEqual(recalled.status, 0, recalled.stderr);
  assert.match(recalled.stdout, /T1 · 漏记 Action/);
  assert.ok(recalled.stdout.includes(action), recalled.stdout);
  const logBefore = readPocketFile(pocketDir, 'log.md');
  runCli(['log', 'amend', '1', '--action', '覆盖 app.js — 不应发生', '--json'], projectDir);
  assert.strictEqual(readPocketFile(pocketDir, 'log.md'), logBefore, 'amend 不得覆盖已有 Action');
  const fixed = runCli(['verify'], projectDir);
  assert.strictEqual(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.match(fixed.stdout, /All checks passed/);

  const { projectDir: mcpProject } = makeLitePocket('missing-action-repair-mcp');
  const mcp = runMcp(mcpProject, [
    { name: 'context_pocket_log_append', arguments: { gist: '漏记 Action', user: '把这一轮改完整' } },
    { name: 'context_pocket_verify', arguments: {} },
    { name: 'context_pocket_log_amend', arguments: { tId: 1, action } },
    { name: 'context_pocket_recall', arguments: { tId: 1 } },
    { name: 'context_pocket_verify', arguments: {} },
  ]);
  const text = (index) => mcp.calls[index].content[0].text;
  assert.match(text(0), /missing Action/);
  assert.match(text(0), /Verification found 1 error/);
  assert.strictEqual(mcp.calls[1].isError, true);
  assert.match(text(1), /T1 missing Action section/);
  assert.match(text(2), /filled: Action/);
  assert.match(text(3), /T1 · 漏记 Action/);
  assert.ok(text(3).includes(action), text(3));
  assert.ok(!mcp.calls[4].isError, text(4));
  assert.match(text(4), /All checks passed/);
});

test('Lite first-use output closes bootstrap -> append -> recall in CLI and MCP', () => {
  const projectDir = tmpProject('first-use-cli');
  const boot = runCli(['bootstrap'], projectDir);
  assert.strictEqual(boot.status, 0, boot.stderr);
  assert.ok(boot.stdout.includes(path.join(projectDir, 'ContextPocket')), boot.stdout);
  assert.match(boot.stdout, /context-pocket-xi log append --gist "What changed" --user "Who requested it" --action "Changed path\/to\/file"/);
  assert.match(boot.stdout, /context-pocket-xi recall 1/);
  assert.ok(!/\x1b\[/.test(boot.stdout), 'Lite 非 TTY bootstrap 不能输出 ANSI');

  const empty = runCli(['status'], projectDir);
  assert.strictEqual(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /Get started:/);
  assert.match(empty.stdout, /context-pocket-xi log append/);
  assert.match(empty.stdout, /context-pocket-xi recall 1/);
  assert.ok(!/\x1b\[/.test(empty.stdout), 'Lite 非 TTY status 不能输出 ANSI');

  const appended = runCliJson(['log', 'append', '--gist', 'What changed', '--user', 'Who requested it', '--action', 'Changed path/to/file', '--json'], projectDir);
  assert.strictEqual(appended.json.tId, 1);
  const recalled = runCli(['recall', '1'], projectDir);
  assert.strictEqual(recalled.status, 0, recalled.stderr);
  assert.match(recalled.stdout, /T1 · What changed/);
  assert.match(recalled.stdout, /Who requested it/);
  assert.match(recalled.stdout, /Changed path\/to\/file/);
  assert.strictEqual(runCli(['verify'], projectDir).status, 0);
  assert.doesNotMatch(runCli(['status'], projectDir).stdout, /Get started:/);

  const mcpProject = tmpProject('first-use-mcp');
  const mcp = runMcp(mcpProject, [
    { name: 'context_pocket_bootstrap', arguments: {} },
    { name: 'context_pocket_status', arguments: {} },
    { name: 'context_pocket_log_append', arguments: { gist: 'What changed', user: 'Who requested it', action: 'Changed path/to/file' } },
    { name: 'context_pocket_recall', arguments: { tId: 1 } },
    { name: 'context_pocket_status', arguments: {} },
  ]);
  const text = (index) => mcp.calls[index].content[0].text;
  assert.ok(text(0).includes(path.join(mcpProject, 'ContextPocket')), text(0));
  assert.match(text(0), /context_pocket_log_append/);
  assert.match(text(0), /context_pocket_recall.*"tId": 1/);
  assert.match(text(1), /\*\*Get started:\*\*/);
  assert.match(text(3), /T1 · What changed/);
  assert.match(text(3), /Who requested it/);
  assert.match(text(3), /Changed path\/to\/file/);
  assert.doesNotMatch(text(4), /\*\*Get started:\*\*/);
});

test('CLI help, MCP tool list, version, unknown commands, and command-specific help stay in contract', () => {
  const { projectDir } = makeLitePocket('surface');
  const help = runCliJson(['help', '--json'], projectDir).json;
  const commandCount = help.groups.reduce((sum, group) => sum + group.commands.length, 0);
  const mcp = runMcp(projectDir);
  assert.strictEqual(commandCount, 11);
  assert.strictEqual(mcp.tools.length, 11);
  assert.strictEqual(mcp.initialize.serverInfo.name, 'context-pocket-xi');
  assert.strictEqual(mcp.initialize.protocolVersion, '2025-06-18');
  const tools = Object.fromEntries(mcp.tools.map((tool) => [tool.name, tool]));
  const appendSchema = tools.context_pocket_log_append.inputSchema;
  assert.deepStrictEqual(appendSchema.required, ['gist'], '缺 User/Action 仍须先落盘，再 amend 修复');
  assert.match(appendSchema.properties.user.description, /original request/);
  assert.match(appendSchema.properties.action.description, /repo-relative file path/);
  assert.match(appendSchema.properties.action.description, /name every changed file/);
  assert.match(appendSchema.properties.when.description, /default is the write clock/);
  assert.match(tools.context_pocket_log_amend.inputSchema.properties.action.description, /never overwrites/);
  assert.match(tools.context_pocket_verify.description, /isError=true/);

  const version = runCli(['--version'], projectDir);
  assert.strictEqual(version.status, 0);
  assert.match(version.stdout, /4\.0-xi/);
  const versionJson = runCliJson(['version', '--json'], projectDir).json;
  assert.strictEqual(versionJson.version, '4.0-v1');
  assert.strictEqual(versionJson.display, '4.0-xi-v1');

  assert.strictEqual(runCli(['unknown-command'], projectDir).status, 1);
  const commandHelp = runCli(['status', '--help'], projectDir);
  assert.strictEqual(commandHelp.status, 0);
  assert.match(commandHelp.stdout, /Usage: context-pocket-xi status/);
  assert.doesNotMatch(commandHelp.stdout, /No ContextPocket\/ directory found/i);
  const aliasHelp = runCli(['help', 'log', 'append'], projectDir);
  assert.strictEqual(aliasHelp.status, 0, aliasHelp.stderr);
  assert.match(aliasHelp.stdout, /Usage: context-pocket-xi log append/);
  const aliasJson = runCliJson(['help', 'status', '--json'], projectDir).json;
  assert.strictEqual(aliasJson.command, 'status');
  assert.match(aliasJson.text, /Usage: context-pocket-xi status/);
});

test('lite version copies stay aligned: package.json, lib/version.js, SKILL.md', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const { FALLBACK_VERSION, DISPLAY_VERSION } = require(path.join(ROOT, 'lib', 'version'));
  assert.strictEqual(FALLBACK_VERSION, pkg.version, 'lite FALLBACK_VERSION drifted from lite/package.json');
  // 展示规则与主包同一条（ROADMAP §12 + hotfix 追加 + 4.0-v1 修订）：
  // 一律 major.minor-<版本名>[-<预发布后缀>]。
  const dash = pkg.version.indexOf('-');
  const core = dash === -1 ? pkg.version : pkg.version.slice(0, dash);
  const prerelease = dash === -1 ? '' : pkg.version.slice(dash);
  const expectedDisplay = core.split('.').slice(0, 2).join('.') + '-xi' + prerelease;
  assert.strictEqual(DISPLAY_VERSION, expectedDisplay, 'lite DISPLAY_VERSION violates the display rule');
  const skill = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
  const stamped = skill.match(/^version:\s*(\S+)\s*$/m);
  assert.ok(stamped, 'lite SKILL.md frontmatter needs a version: line');
  assert.strictEqual(stamped[1], pkg.version, 'lite SKILL.md version drifted from lite/package.json');
});

test('handoff uses the three-tier layout with a stop condition and node chains', () => {
  const { pocketDir } = makeLitePocket('handoff-tiers');
  append(pocketDir, 'one');
  append(pocketDir, 'two');
  generateHandoff(pocketDir);
  const text = readPocketFile(pocketDir, 'handoff.md');
  assert.match(text, /## 0 · Start here/);
  assert.match(text, /STOP CONDITION/);
  assert.match(text, /## 1 · On demand/);
  assert.match(text, /## 2 · Pointers/);
  assert.match(text, /### Node chains/);
  assert.match(text, /generated-at: T2/);
});

test('handoff --read prints section 0 and refuses a stale view', () => {
  const { projectDir, pocketDir } = makeLitePocket('handoff-read');
  append(pocketDir, 'one');
  generateHandoff(pocketDir);
  const fresh = runCli(['handoff', '--read'], projectDir);
  assert.strictEqual(fresh.status, 0);
  assert.match(fresh.stdout, /## 0 · Start here/);
  assert.match(fresh.stdout, /STOP CONDITION/);

  append(pocketDir, 'two');
  const stale = runCli(['handoff', '--read'], projectDir);
  assert.strictEqual(stale.status, 1);
  assert.match(stale.stdout, /STALE/);

  const forced = runCli(['handoff', '--read', '--force'], projectDir);
  assert.strictEqual(forced.status, 0);
});

test('isolated runs refuse every pocket command and leak no history', () => {
  const { projectDir, pocketDir } = makeLitePocket('isolate');
  const isolate = require(path.join(ROOT, 'lib', 'isolate'));
  const { spawnSync } = require('child_process');
  const bin = path.join(ROOT, 'bin', 'context-pocket-lite.js');
  const run = (argv, env) => spawnSync(process.execPath, [bin].concat(argv), {
    cwd: projectDir, encoding: 'utf8', env: Object.assign({}, process.env, env || {}),
  });
  const gist = 'UNIQUE-LITE-GIST-7741';
  append(pocketDir, gist);
  const marker = path.join(projectDir, isolate.ISOLATE_MARKER);
  fs.writeFileSync(marker, '');
  for (const argv of [['recall', '1'], ['search', 'UNIQUE'], ['handoff', '--read'], ['status']]) {
    const r = run(argv);
    const out = (r.stdout || '') + (r.stderr || '');
    assert.ok(!out.includes(gist), 'leak: ' + out.slice(0, 160));
    assert.match(out, /ISOLATED/);
    assert.strictEqual(r.status, argv[0] === 'status' ? 0 : 1);
  }
  const viaDir = spawnSync(process.execPath, [bin, 'recall', '1', '--dir', projectDir, '--json'], {
    cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env),
  });
  assert.strictEqual(viaDir.status, 1);
  assert.ok(!viaDir.stdout.includes(gist), '--dir isolated leak: ' + viaDir.stdout.slice(0, 160));
  assert.strictEqual(JSON.parse(viaDir.stdout.trim()).source, 'marker');
  fs.unlinkSync(marker);
  assert.strictEqual(run(['recall', '1']).status, 0);
  const byEnv = run(['recall', '1', '--json'], { CONTEXTPOCKET_ISOLATED: '1' });
  assert.strictEqual(JSON.parse(byEnv.stdout.trim()).source, 'env');
});

test('isolated Lite MCP refuses tools over the wire and status reports isolation only', () => {
  const { projectDir, pocketDir } = makeLitePocket('mcp-isolate');
  const isolate = require(path.join(ROOT, 'lib', 'isolate'));
  const gist = 'UNIQUE-LITE-MCP-GIST-6612';
  append(pocketDir, gist);
  const marker = path.join(projectDir, isolate.ISOLATE_MARKER);
  fs.writeFileSync(marker, '');
  const textOf = (res) => res.content.map((c) => c.text).join('\n');

  const mcp = runMcp(projectDir, [
    { name: 'context_pocket_recall', arguments: { tId: 1 } },
    { name: 'context_pocket_log_append', arguments: { gist: 'pollution', user: 'u', action: 'a' } },
    { name: 'context_pocket_status' },
  ]);
  const recall = mcp.calls[0];
  assert.strictEqual(recall.isError, true, '隔离态 recall 必须是 isError');
  assert.strictEqual(JSON.parse(textOf(recall)).error, 'isolated');
  assert.strictEqual(JSON.parse(textOf(recall)).source, 'marker');
  assert.ok(!JSON.stringify(recall).includes(gist), '隔离态 Lite MCP 漏了历史');
  const appendRes = mcp.calls[1];
  assert.strictEqual(appendRes.isError, true, '隔离态写入必须被拒');
  assert.strictEqual(JSON.parse(textOf(appendRes)).error, 'isolated');
  const status = mcp.calls[2];
  assert.ok(!status.isError, 'status 是唯一安全例外');
  const sp = JSON.parse(textOf(status));
  assert.strictEqual(sp.ok, true);
  assert.strictEqual(sp.isolated, true);
  assert.ok(!JSON.stringify(status).includes(gist), 'status 不该带任何历史');

  fs.unlinkSync(marker);
  const lifted = runMcp(projectDir, [{ name: 'context_pocket_recall', arguments: { tId: 1 } }]);
  assert.ok(!lifted.calls[0].isError);
  assert.match(textOf(lifted.calls[0]), /UNIQUE-LITE-MCP-GIST-6612/, '解除隔离后 recall 经 wire 恢复');
});
