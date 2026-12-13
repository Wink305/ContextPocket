'use strict';

/**
 * 3.9 §4.3E Neighbor Read —— `graph --from <node>` 的单跳邻接。
 *
 * 这个套件盯三件事：
 *   1. 节点写法能翻译成图上真实 id，且**不造节点**（未知就是未知）；
 *   2. 邻接是结构查询：入边出边都算、弱边照列、自环不冒充邻居、顺序走码点序；
 *   3. CLI 与 MCP 两条入口给同一份邻接，`--json` 两次调用字节相同。
 *
 * 与 `--expand` 的分工也在最后一条测试里钉住：`--expand` 走相关性、滤掉弱边；
 * `--from` 走结构、保留弱边。两者不是同一件事，别被"看起来都是找邻居"骗了。
 */

const path = require('path');
const {
  assert,
  test,
  makeLitePocket,
  writePocketFile,
  runCli,
  runCliJson,
  runMcp,
  ROOT,
} = require('./harness');

const links = require(path.join(ROOT, 'lib', 'links'));

const LOG = [
  '# Context Log',
  '',
  '--- SESSION: 2026-12-01 ---',
  '',
  '## T1 · add search prefilter · [perf]',
  '',
  '### User',
  '- search is slow on big pockets',
  '',
  '### Action',
  '- search: lite/lib/search.js — added the prefilter',
  '- search: lite/lib/query.js — wired it in',
  '',
  '## T2 · stream the log · [perf]',
  '',
  '### User',
  '- why re-reads the whole log every time',
  '',
  '### Action',
  '- query: lite/lib/search.js — single pass',
  '',
  '### Pitfalls',
  '- lite/lib/links.js also reads the log',
  '',
  '## T3 · tighten prefilter',
  '',
  '### Action',
  '- search: lite/lib/search.js — tightened',
  '',
].join('\n');

function fixture(tag) {
  const { projectDir, pocketDir } = makeLitePocket(tag);
  writePocketFile(pocketDir, 'log.md', LOG);
  return { projectDir, pocketDir };
}

// --- 纯函数：节点名解析 ---------------------------------------------------

test('neighbor: every accepted spelling resolves to the same node id', () => {
  const graph = {
    nodes: [
      { id: 'T7', type: 'turn', label: 'x' },
      { id: 'T7-fix', type: 'correction', label: 'fix' },
      { id: 'adr:ADR-7', type: 'decision', label: 'd' },
      { id: 'req:R3', type: 'requirement', label: 'r' },
      { id: 'tag:perf', type: 'tag', label: 'perf' },
      { id: 'file:lite/lib/search.js', type: 'file', label: 'lite/lib/search.js' },
    ],
    edges: [],
  };

  const cases = [
    ['T7', 'T7'],
    ['t7', 'T7'],
    ['T7-fix', 'T7-fix'],
    ['t7-fix', 'T7-fix'],
    ['ADR-7', 'adr:ADR-7'],
    ['adr:ADR-7', 'adr:ADR-7'],
    ['ADR-0007', 'adr:ADR-7'],
    ['R3', 'req:R3'],
    ['req:R3', 'req:R3'],
    ['tag:perf', 'tag:perf'],
    ['file:lite/lib/search.js', 'file:lite/lib/search.js'],
    ['lite/lib/search.js', 'file:lite/lib/search.js'],
    // Windows 写法的反斜杠：与 normFile 同一套归一，不能因为分隔符不同就找不到节点
    ['lite\\lib\\search.js', 'file:lite/lib/search.js'],
    ['./lite/lib/search.js', 'file:lite/lib/search.js'],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(links.resolveNodeId(graph, input), expected, `"${input}" must resolve to ${expected}`);
  }

  // 不造节点：翻不出来就是 null，由调用方报错
  assert.strictEqual(links.resolveNodeId(graph, 'T99'), null, 'a missing turn must not be invented');
  assert.strictEqual(links.resolveNodeId(graph, 'nope.js'), null, 'a missing file must not be invented');
  assert.strictEqual(links.resolveNodeId(graph, ''), null);
  assert.strictEqual(links.resolveNodeId(graph, undefined), null);
});

// --- 纯函数：邻接视图 -----------------------------------------------------

test('neighbor: the view is structural — both directions, weak edges kept, self-loops not neighbors', () => {
  const graph = {
    nodes: [
      { id: 'T1', type: 'turn', label: 'one' },
      { id: 'T2', type: 'turn', label: 'two' },
      { id: 'T3', type: 'turn', label: 'three' },
      { id: 'file:a.js', type: 'file', label: 'a.js' },
    ],
    edges: [
      { from: 'T1', to: 'file:a.js', type: 'modifies', evidence: 'strong', source: 'log.md', tId: 1 },
      { from: 'T2', to: 'file:a.js', type: 'modifies', evidence: 'strong', source: 'log.md', tId: 2 },
      { from: 'T3', to: 'file:a.js', type: 'mentions', evidence: 'weak', source: 'log.md', tId: 3 },
      { from: 'T2', to: 'T1', type: 'references', evidence: 'strong', source: 'log.md', tId: 2 },
      // 与中心节点无关的边：一条都不该混进来
      { from: 'T2', to: 'T3', type: 'references', evidence: 'strong', source: 'log.md', tId: 2 },
      // 自环：留在 edges 里（它是一条真实存在的边），但节点不该把自己算成邻居
      { from: 'file:a.js', to: 'file:a.js', type: 'tagged', evidence: 'strong', source: 'log.md', tId: null },
    ],
  };

  const view = links.neighborView(graph, 'file:a.js');
  assert.deepStrictEqual(view.neighbors, ['T1', 'T2', 'T3'], 'one-hop neighbours in code-point order');
  assert.strictEqual(view.stats.neighbors, 3);
  assert.strictEqual(view.stats.edges, 4, 'three incident edges plus the self-loop');
  assert.strictEqual(view.stats.inbound, 4, 'all four arrive at the file');
  assert.strictEqual(view.stats.outbound, 1, 'the self-loop is the only one leaving it');
  assert.strictEqual(view.stats.weak, 1, 'the weak mention is counted, not hidden');
  assert.deepStrictEqual(view.stats.byType, { modifies: 2, mentions: 1, tagged: 1 });

  // 边的顺序：(from, to, type) 码点序 —— 与 stableGraphView 同一套
  assert.deepStrictEqual(view.edges.map((e) => [e.from, e.type, e.to]), [
    ['T1', 'modifies', 'file:a.js'],
    ['T2', 'modifies', 'file:a.js'],
    ['T3', 'mentions', 'file:a.js'],
    ['file:a.js', 'tagged', 'file:a.js'],
  ], 'edges must be ordered by (from, to, type)');

  // nodes 含中心节点，且整体按 id 排序
  assert.deepStrictEqual(view.nodes.map((n) => n.id), ['T1', 'T2', 'T3', 'file:a.js']);

  // 类型过滤只影响边，不影响"中心节点是谁"
  const modifiesOnly = links.neighborView(graph, 'file:a.js', { type: 'modifies' });
  assert.deepStrictEqual(modifiesOnly.neighbors, ['T1', 'T2']);
  assert.strictEqual(modifiesOnly.stats.edges, 2);

  // 图上没有的节点 → null，调用方必须报错而不是给一个空邻接
  assert.strictEqual(links.neighborView(graph, 'T404'), null);
});

// --- 集成：CLI ------------------------------------------------------------

test('neighbor: graph --from answers one hop and only one hop', () => {
  const { projectDir } = fixture('neighbor-cli');
  const { json } = runCliJson(['graph', '--from', 'T2', '--json'], projectDir);

  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.action, 'neighbor');
  assert.strictEqual(json.schema, 'xi-graph/v2');
  assert.strictEqual(json.from, 'T2');
  assert.strictEqual(json.node.id, 'T2');

  // T2 的入出边：tagged→perf、modifies→search.js、mentions→links.js（弱）、
  // 以及 T1? 没有 —— T2 不引用 T1，这就是"只回答一跳"的证据
  const triples = json.edges.map((e) => `${e.from}|${e.type}|${e.to}`).sort();
  assert.deepStrictEqual(triples, [
    'T2|mentions|file:lite/lib/links.js',
    'T2|modifies|file:lite/lib/search.js',
    'T2|tagged|tag:perf',
  ], JSON.stringify(json.edges));
  assert.deepStrictEqual(json.neighbors.slice().sort(), ['file:lite/lib/links.js', 'file:lite/lib/search.js', 'tag:perf']);
  assert.strictEqual(json.edgeCount, 3);
  assert.strictEqual(json.truncated, false);
  // 全量图要每个节点每条边，扫描必须走完
  assert.strictEqual(json.read.complete, true);
  assert.strictEqual(json.read.truncated, false);

  // 弱边带 evidence 字段，且被计入 stats.weak
  const weak = json.edges.find((e) => e.to === 'file:lite/lib/links.js');
  assert.strictEqual(weak.evidence, 'weak');
  assert.strictEqual(json.stats.weak, 1);
});

test('neighbor: an inbound-only node reads as inbound, and a bare path finds it', () => {
  const { projectDir } = fixture('neighbor-inbound');
  const { json } = runCliJson(['graph', '--from', 'lite/lib/search.js', '--json'], projectDir);

  assert.strictEqual(json.node.id, 'file:lite/lib/search.js');
  assert.strictEqual(json.stats.outbound, 0, 'a file node never points at a turn');
  assert.strictEqual(json.stats.inbound, 3, 'T1, T2 and T3 all modify it');
  assert.deepStrictEqual(json.neighbors, ['T1', 'T2', 'T3']);
});

test('neighbor: --type and --as-of compose with --from', () => {
  const { projectDir } = fixture('neighbor-compose');

  const typed = runCliJson(['graph', '--from', 'T2', '--type', 'modifies', '--json'], projectDir).json;
  assert.deepStrictEqual(typed.edges.map((e) => e.type), ['modifies']);
  assert.deepStrictEqual(typed.neighbors, ['file:lite/lib/search.js']);

  // T1 那一刻还没有 T2 / T3 的边：切片先做，邻接在切片后的图上做
  const asOf = runCliJson(['graph', '--from', 'lite/lib/search.js', '--as-of', '1', '--json'], projectDir).json;
  assert.deepStrictEqual(asOf.neighbors, ['T1'], 'only the edge that existed at T1 survives');
  assert.strictEqual(asOf.asOf, 1);
});

test('neighbor: --limit pages the edges but never fakes the count', () => {
  const { projectDir } = fixture('neighbor-limit');
  const { json } = runCliJson(['graph', '--from', 'lite/lib/search.js', '--limit', '1', '--json'], projectDir);

  assert.strictEqual(json.edges.length, 1, 'the page is cut');
  assert.strictEqual(json.edgeCount, 3, 'the total is not');
  assert.strictEqual(json.truncated, true);
  assert.strictEqual(json.read.complete, true, 'paging the output is not truncating the scan');
});

test('neighbor: an unknown node is an error, not an empty answer', () => {
  const { projectDir } = fixture('neighbor-missing');

  const human = runCli(['graph', '--from', 'T999'], projectDir);
  assert.strictEqual(human.status, 1, 'unknown node must exit 1');
  assert.ok(/no node matches "T999"/.test(human.stderr), human.stderr);

  const machine = runCliJson(['graph', '--from', 'T999', '--json'], projectDir);
  assert.strictEqual(machine.status, 1);
  assert.strictEqual(machine.json.ok, false);
  assert.ok(/no node matches/.test(machine.json.error), machine.json.error);

  const missingValue = runCliJson(['graph', '--from', '--json'], projectDir);
  assert.strictEqual(missingValue.status, 1, '--from without a value must not be treated as the whole graph');
});

test('neighbor: --json is byte-stable across runs', () => {
  const { projectDir } = fixture('neighbor-stable');
  const first = runCli(['graph', '--from', 'T1', '--json'], projectDir).stdout;
  const second = runCli(['graph', '--from', 'T1', '--json'], projectDir).stdout;
  assert.strictEqual(first, second, 'two calls on the same pocket must emit identical bytes');
});

// --- 集成：MCP 与 CLI 同源 ------------------------------------------------

test('neighbor: the MCP graph tool answers the same adjacency as the CLI', () => {
  const { projectDir } = fixture('neighbor-mcp');

  const cli = runCliJson(['graph', '--from', 'T1', '--json'], projectDir).json;
  const mcp = runMcp(projectDir, [{ name: 'context_pocket_graph', arguments: { from: 'T1' } }]);
  const text = mcp.calls[0].content[0].text;

  assert.ok(/Neighbor read/.test(text), text);
  assert.ok(/Neighbors: 3/.test(text), text);
  // 三个邻居都要在正文里出现 —— 工具面不能比命令面少说一条边
  for (const id of cli.neighbors) {
    assert.ok(text.includes(id), `MCP output must mention ${id}:\n${text}`);
  }
  // 弱边标记必须保留：结构查询里"弱"是信息，不是噪声
  assert.ok(/weak/.test(text), text);

  // 未知节点在 MCP 侧也是错误，不是空结果
  const bad = runMcp(projectDir, [{ name: 'context_pocket_graph', arguments: { from: 'T999' } }]);
  assert.strictEqual(bad.calls[0].isError, true);
  assert.ok(/no node matches/.test(bad.calls[0].content[0].text));
});

test('neighbor: a node outside the --as-of slice says so, instead of "not found"', () => {
  const { projectDir } = fixture('neighbor-asof-miss');

  // T2 在今天的图上，但 T1 那一刻还没有它。这两种"找不到"必须分开说，
  // 否则用户会去翻一份明明写着 T2 的日志。
  const human = runCli(['graph', '--from', 'T2', '--as-of', '1'], projectDir);
  assert.strictEqual(human.status, 1);
  assert.ok(/exists, but not at T1/.test(human.stderr), human.stderr);

  const machine = runCliJson(['graph', '--from', 'T2', '--as-of', '1', '--json'], projectDir);
  assert.strictEqual(machine.json.ok, false);
  assert.ok(/exists but is not present at T1/.test(machine.json.error), machine.json.error);

  const mcp = runMcp(projectDir, [{ name: 'context_pocket_graph', arguments: { from: 'T2', asOf: 1 } }]);
  assert.strictEqual(mcp.calls[0].isError, true);
  assert.ok(/exists but is not present at T1/.test(mcp.calls[0].content[0].text));

  // 而在 T2 那一刻它是存在的，邻接照常给出
  const inSlice = runCliJson(['graph', '--from', 'T2', '--as-of', '2', '--json'], projectDir).json;
  assert.strictEqual(inSlice.node.id, 'T2');
  assert.ok(inSlice.edges.length > 0);
});

test('neighbor: --from does not add a command or a tool', () => {
  const { projectDir } = fixture('neighbor-surface');

  const help = JSON.parse(runCli(['help', '--json'], projectDir).stdout);
  const commandCount = help.groups.reduce((sum, group) => sum + group.commands.length, 0);
  assert.strictEqual(commandCount, 11, 'CLI stays at 11 commands');

  const mcp = runMcp(projectDir);
  assert.strictEqual(mcp.tools.length, 11, 'MCP stays at 11 tools');
  const graph = mcp.tools.find((tool) => tool.name === 'context_pocket_graph');
  assert.ok(graph.inputSchema.properties.from, 'from is a parameter of the existing graph tool, not a new tool');
});
