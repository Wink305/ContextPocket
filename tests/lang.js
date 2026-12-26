'use strict';

/**
 * lang workspace / repo map / context 预览契约
 *
 * 只锁预览版已经承诺的九件事：
 *   - workspace 清单 + 跨口袋限定 id
 *   - repo map 扫描、缓存与漂移
 *   - context build 的分层与预算裁剪
 *   - forget 的默认计划与归档前缀
 *   - consolidate 的重复检测与安全 apply
 *   - merge 的默认 dry-run 与按口袋名合并
 *   - audit 的健康 / 活动窗口 / 待办汇总
 *   - decay 的冷轮次前缀与 forget 建议
 *   - capture 的摘要提取、默认计划与凭据拒绝
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');

const writer = require(path.join(ROOT, 'lib', 'writer'));
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const capture = require(path.join(ROOT, 'lang', 'lib', 'capture'));
const CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const MCP = path.join(ROOT, 'lang', 'mcp-server-yuan.js');

function runLang(args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

function parseJson(result) {
  const lines = String(result.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  assert.strictEqual(lines.length, 1, '--json 只应输出一行：\n' + result.stdout + result.stderr);
  return JSON.parse(lines[0]);
}

function makePocketIn(root, name) {
  const projectDir = path.join(root, name);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n', 'utf-8');
  const result = bootstrap(projectDir, {});
  return { projectDir, pocketDir: result.pocketDir };
}

function addTurn(pocketDir, gist, extra = {}) {
  return writer.appendLogBlock(pocketDir, Object.assign({
    gist,
    user: ['u'],
    action: ['Changed src/' + gist.replace(/\s+/g, '-') + '.js'],
    conflictCheck: false,
  }, extra));
}

test('yuan: help <command> prints and serializes the same command help', () => {
  const workspace = tmpProject('yuan-help');
  const human = runLang(['help', 'workspace'], workspace);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.match(human.stdout, /Usage: context-pocket-yuan workspace <action>/);
  const json = parseJson(runLang(['help', 'workspace', '--json'], workspace));
  assert.strictEqual(json.command, 'workspace');
  assert.match(json.text, /Usage: context-pocket-yuan workspace <action>/);

  const missing = runLang(['help', 'no-such-command'], workspace);
  assert.strictEqual(missing.code, 1);
  assert.match(missing.stderr, /No help for command "no-such-command"/);
  const missingJson = runLang(['help', 'no-such-command', '--json'], workspace);
  assert.strictEqual(missingJson.code, 1);
  const error = parseJson(missingJson);
  assert.strictEqual(error.ok, false);
  assert.match(error.error, /No help for command/);
});

test('yuan: pocket commands run Quan operations against only the selected registered pocket', () => {
  const workspace = tmpProject('yuan-pocket-bridge');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api seed');
  addTurn(web.pocketDir, 'web seed');
  parseJson(runLang(['workspace', 'init', '--name', 'bridge', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const help = runLang(['help', 'pocket'], workspace);
  assert.strictEqual(help.code, 0, help.stderr);
  assert.match(help.stdout, /pocket <name> <Quan command>/);

  const appended = runLang([
    'pocket', 'api', 'log', 'append',
    '--gist', 'recorded through Yuan',
    '--user', 'remember this',
    '--action', 'Changed app.js — recorded through Yuan',
    '--json',
  ], workspace);
  assert.strictEqual(appended.code, 0, appended.stderr);
  assert.strictEqual(parseJson(appended).ok, true);

  const packed = runLang(['pocket', 'api', 'pack', 'token refresh', '--no-index', '--json'], workspace);
  assert.strictEqual(packed.code, 0, packed.stderr);
  assert.strictEqual(parseJson(packed).ok, true, packed.stdout);

  const status = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(status.pockets.find((pocket) => pocket.name === 'api').latestT, 2);
  assert.strictEqual(status.pockets.find((pocket) => pocket.name === 'web').latestT, 1,
    'the selected pocket must not redirect a write to another registered pocket');

  const missing = runLang(['pocket', 'unknown', 'status', '--json'], workspace);
  assert.strictEqual(missing.code, 1);
  assert.match(parseJson(missing).error, /Pocket not found/);
  const elsewhere = tmpProject('yuan-pocket-workspace-dir');
  const located = runLang(['pocket', 'api', 'status', '--workspace-dir', workspace, '--json'], elsewhere);
  assert.strictEqual(located.code, 0, located.stderr);
  assert.strictEqual(parseJson(located).latestT, 2);
  const override = runLang(['pocket', 'api', 'status', '--dir', workspace, '--json'], workspace);
  assert.strictEqual(override.code, 1);
  assert.match(parseJson(override).error, /selected pocket sets --dir/);

  const manifestPath = path.join(workspace, 'contextpocket.workspace.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.pockets.find((pocket) => pocket.name === 'api').path = path.join('..', 'outside', 'ContextPocket');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const escaped = runLang(['pocket', 'api', 'status', '--json'], workspace);
  assert.strictEqual(escaped.code, 1);
  assert.match(parseJson(escaped).error, /Pocket path must remain inside the workspace/);
});

test('yuan: pocket graph actions reach the 3.8 store bridge over CLI and MCP', () => {
  const workspace = tmpProject('yuan-pocket-graph');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'graph seed');
  parseJson(runLang(['workspace', 'init', '--name', 'graphws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  // 少了 lang/lib 的 5 个 store 模块时，下面每一条都会是 MODULE_NOT_FOUND；
  // 这里逐条走真实 CLI，任何一条退非 0 都算回归。
  const rebuilt = runLang(['pocket', 'api', 'graph', 'rebuild', '--json'], workspace);
  assert.strictEqual(rebuilt.code, 0, rebuilt.stderr);
  const rebuiltJson = parseJson(rebuilt);
  assert.strictEqual(rebuiltJson.ok, true, rebuilt.stdout);
  assert.ok(rebuiltJson.store && rebuiltJson.store.nodes >= 1, 'rebuild 必须同时写 store：' + rebuilt.stdout);

  const stats = parseJson(runLang(['pocket', 'api', 'graph', 'stats', '--json'], workspace));
  assert.strictEqual(stats.ok, true, JSON.stringify(stats));
  assert.strictEqual(stats.schema, 'graph-store-bridge/v1');
  assert.strictEqual(stats.storeSchema, 'graph-store/v1');
  assert.strictEqual(stats.graphSchema, 'node-graph/v5');
  assert.ok(stats.nodes >= 1, JSON.stringify(stats));
  assert.match(stats.graphRoot, /^sha256:[0-9a-f]{64}$/);

  const shown = parseJson(runLang(['pocket', 'api', 'graph', 'show', 'event:T1', '--json'], workspace));
  assert.strictEqual(shown.ok, true, JSON.stringify(shown));
  assert.strictEqual(shown.node.id, 'event:T1', 'show 必须走 store 图，不是 legacy view');

  const pathResult = parseJson(runLang(['pocket', 'api', 'graph', 'path', 'event:T1', 'event:T1', '--json'], workspace));
  assert.strictEqual(pathResult.ok, true, JSON.stringify(pathResult));
  assert.deepStrictEqual(pathResult.path, ['event:T1']);

  const impact = parseJson(runLang(['pocket', 'api', 'graph', 'impact', 'event:T1', '--depth', '1', '--json'], workspace));
  assert.strictEqual(impact.ok, true, JSON.stringify(impact));
  assert.strictEqual(impact.target, 'event:T1');

  const lint = parseJson(runLang(['pocket', 'api', 'graph', 'lint', '--json'], workspace));
  assert.strictEqual(lint.ok, true, JSON.stringify(lint));
  assert.strictEqual(lint.counts.errors, 0);

  const verified = parseJson(runLang(['pocket', 'api', 'graph', 'verify', '--deep', '--json'], workspace));
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));
  assert.strictEqual(verified.store.status, 'fresh');
  assert.strictEqual(verified.legacy.status, 'fresh');

  const proof = parseJson(runLang(['pocket', 'api', 'graph', 'merkle', '--proof', 'event:T1', '--json'], workspace));
  assert.strictEqual(proof.ok, true, JSON.stringify(proof));
  assert.strictEqual(proof.proof.nodeId, 'event:T1');
  assert.strictEqual(proof.graphRoot, stats.graphRoot, 'store 根必须与 stats 一致');

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
      name: 'context_pocket_pocket_graph', arguments: { pocket: 'api', positionals: ['stats'] },
    } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'context_pocket_pocket_graph', arguments: { pocket: 'api', positionals: ['verify', '--deep'] },
    } },
    { jsonrpc: '2.0', id: 4, method: 'tools/list' },
  ];
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 20000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const mcpStats = JSON.parse(messages[1].result.content[0].text);
  assert.notStrictEqual(messages[1].result.isError, true, 'MCP graph stats 不该报错：' + messages[1].result.content[0].text);
  assert.strictEqual(mcpStats.ok, true, JSON.stringify(mcpStats));
  assert.ok(mcpStats.byType && mcpStats.byType.Evidence >= 1,
    'store 图必须带 Evidence 节点（3.8 修掉的缺口）：' + JSON.stringify(mcpStats.byType));
  assert.ok(mcpStats.byType.Event >= 1, 'Event 节点不能丢：' + JSON.stringify(mcpStats.byType));
  assert.strictEqual(mcpStats.graphRoot, stats.graphRoot, 'MCP 与 CLI 必须派生同一张图');
  const mcpVerify = JSON.parse(messages[2].result.content[0].text);
  assert.strictEqual(mcpVerify.ok, true, JSON.stringify(mcpVerify));
  assert.strictEqual(mcpVerify.store.status, 'fresh');
  const graphTool = messages[3].result.tools.find((tool) => tool.name === 'context_pocket_pocket_graph');
  assert.ok(graphTool, 'Yuan MCP 必须暴露 context_pocket_pocket_graph');
  assert.match(graphTool.description, /stats/, 'graph 工具描述必须提到 stats（3.8 新 action）');
  assert.match(graphTool.description, /store/, 'graph 工具描述必须说明 3.8 store 缓存');
});

test('yuan: quan-pocket resolves every module it requires from lang/lib', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lang', 'bin', 'quan-pocket.js'), 'utf8');
  const names = [...new Set([...source.matchAll(/require\(['"]\.\.\/lib\/([^'"]+)['"]\)/g)]
    .map((match) => match[1]))];
  assert.ok(names.length >= 30, 'quan-pocket 的 lib 依赖数异常：' + names.length);

  const resolved = (name) => {
    const bare = path.join(ROOT, 'lang', 'lib', name);
    return fs.existsSync(bare) || fs.existsSync(bare + '.js');
  };
  const missing = names.filter((name) => !resolved(name));
  // 3.8 的回归就是这条：bin 同步到 lang/bin，但 5 个 store 模块没进 lang/lib，
  // 于是 graph 的每个 action 都在运行期 MODULE_NOT_FOUND。
  assert.deepStrictEqual(missing, [], 'lang/lib 缺少 quan-pocket 需要的模块：' + missing.join(', '));

  // 除两处改名与一处 require 改写外，副本必须与 lib/ 逐字一致。
  const renamed = new Set(['quan-help', 'quan-modes']);
  const transformed = new Set(['formatter']);
  const drifted = names.filter((name) => {
    if (renamed.has(name)) return false;
    const target = name.endsWith('.js') ? name : name + '.js';
    const from = path.join(ROOT, 'lib', target);
    const to = path.join(ROOT, 'lang', 'lib', target);
    if (!fs.existsSync(from)) return false;
    return transformed.has(name)
      ? false
      : !fs.readFileSync(from).equals(fs.readFileSync(to));
  });
  assert.deepStrictEqual(drifted, [], 'lang/lib 副本与 lib/ 漂开：' + drifted.join(', '));
});

test('yuan: session CLI routes a continuity action to the selected pocket', () => {
  const workspace = tmpProject('yuan-session-cli');
  const api = makePocketIn(workspace, 'api');
  parseJson(runLang(['workspace', 'init', '--name', 'session-ws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const result = runLang([
    'session', 'checkpoint', '--goal', 'Checkpoint from the Yuan session command',
    '--record', '--pocket', 'api', '--json',
  ], workspace);
  assert.strictEqual(result.code, 0, result.stderr);
  const checkpoint = parseJson(result);
  assert.strictEqual(checkpoint.action, 'checkpoint');
  assert.strictEqual(checkpoint.recorded, true);
});

test('yuan: CLI commands and MCP tools stay in a 15 ↔ 55 mapping', () => {
  const workspace = tmpProject('yuan-command-surface');
  parseJson(runLang(['workspace', 'init', '--name', 'surface', '--json'], workspace));

  const help = parseJson(runLang(['help', '--json'], workspace));
  const cliCommands = help.groups.reduce((all, group) => all.concat(group.commands.map((c) => c.command)), []);
  assert.strictEqual(cliCommands.length, 15, 'Yuan CLI 命令数变了：' + cliCommands.join(', '));
  assert.strictEqual(new Set(cliCommands).size, 15, 'Yuan CLI 命令名重复');
  assert.ok(cliCommands.includes('pocket'), 'pocket 是 Quan 命令的唯一扇出入口');

  // Yuan 的 Quan 命令面必须与 Quan 的帮助表逐条一致：Yuan 落后一拍就会在这里红。
  const quanGroups = require(path.join(ROOT, 'lib', 'help')).HELP_GROUPS;
  const yuanGroups = require(path.join(ROOT, 'lang', 'lib', 'quan-help')).HELP_GROUPS;
  assert.deepStrictEqual(yuanGroups, quanGroups, 'lang/lib/quan-help.js 与 lib/help.js 的命令面不一致');

  const bridge = require(path.join(ROOT, 'lang', 'lib', 'quan-bridge'));
  assert.strictEqual(bridge.QUAN_COMMANDS.length, 41, 'Quan pocket 命令数变了');
  for (const command of bridge.QUAN_COMMANDS) {
    const expected = 'context_pocket_pocket_' + command.tokens.join('_').replace(/-/g, '_');
    assert.strictEqual(command.toolName, expected, command.label + ' 的工具名不符合命名规则');
  }

  const expectedTools = cliCommands
    .filter((command) => command !== 'pocket')
    .map((command) => 'context_pocket_' + command)
    .concat(bridge.QUAN_TOOLS.map((tool) => tool.name));
  assert.strictEqual(expectedTools.length, 55, '预期工具数应为 14 个工作区工具 + 41 个 pocket 工具');
  assert.strictEqual(new Set(expectedTools).size, 55, '工具名重复：' + expectedTools.join(', '));

  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const actualTools = messages[1].result.tools.map((tool) => tool.name);
  assert.deepStrictEqual(actualTools.slice().sort(), expectedTools.slice().sort(),
    'MCP 工具面与 CLI 命令面不对称');

  const edition = JSON.parse(fs.readFileSync(path.join(ROOT, 'lang', 'edition.json'), 'utf8'));
  assert.strictEqual(edition.commands, cliCommands.length, 'edition.json 的命令数与 CLI 不一致');
  assert.strictEqual(edition.tools, actualTools.length, 'edition.json 的工具数与 MCP 不一致');
  for (const tool of messages[1].result.tools) {
    assert.ok(tool.description && tool.description.length > 20, tool.name + ' 缺少描述');
  }
});

test('yuan: context --schema reports the two-layer graph contract without writing', () => {
  const workspace = tmpProject('yuan-context-schema');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'schema seed');
  parseJson(runLang(['workspace', 'init', '--name', 'schema', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  const cachePath = path.join(workspace, '.contextpocket', 'workspace-graph.json');

  const before = parseJson(runLang(['context', '--schema', '--json'], workspace));
  assert.strictEqual(before.ok, true);
  assert.strictEqual(before.schema, 'workspace-graph/v6');
  assert.strictEqual(before.version, 'workspace-graph/v6');
  assert.strictEqual(before.collected, false, '--schema 只读描述，不收集图');
  assert.strictEqual(before.migrated, true, 'v6 起工作区图就是 node-graph/v5 投影');
  assert.deepStrictEqual(before.pockets, ['api']);
  assert.strictEqual(before.cache.exists, false);
  // 两层必须分开声明：规范层进图根，注记层不进。
  assert.deepStrictEqual(before.layers.canonical.nodes, ['Event', 'Claim', 'Evidence', 'File', 'Conflict']);
  assert.strictEqual(before.layers.canonical.graphRoot, true);
  assert.deepStrictEqual(before.layers.annotation.nodes, ['tag', 'pref', 'K']);
  assert.strictEqual(before.layers.annotation.graphRoot, false);
  assert.ok(before.vocabulary.nodes.includes('Event'), JSON.stringify(before.vocabulary.nodes));
  assert.ok(before.vocabulary.nodes.includes('pref'));
  assert.ok(before.vocabulary.edges.includes('temporal-near'), JSON.stringify(before.vocabulary.edges));
  assert.strictEqual(fs.existsSync(cachePath), false, 'context --schema 不能顺手建缓存');

  parseJson(runLang(['context', '--expand', '1', '--max-tokens', '2000', '--json'], workspace));
  assert.ok(fs.existsSync(cachePath), 'context --expand 1 应建立工作区图缓存');

  const after = parseJson(runLang(['context', '--schema', '--json'], workspace));
  assert.strictEqual(after.cache.exists, true);
  assert.strictEqual(after.cache.version, 'workspace-graph/v6');
  assert.strictEqual(after.cache.stale, false);
  assert.ok(after.cache.nodes >= 1, JSON.stringify(after.cache));
  // 观测到的类型必须落在声明里：词汇表写漏会在这里红。
  const declaredNodes = new Set(after.vocabulary.nodes);
  const declaredEdges = new Set(after.vocabulary.edges);
  for (const type of Object.keys(after.cache.byNodeType || {})) {
    assert.ok(declaredNodes.has(type), '节点类型 ' + type + ' 不在声明的词汇表里');
  }
  for (const type of Object.keys(after.cache.byEdgeType || {})) {
    assert.ok(declaredEdges.has(type), '边类型 ' + type + ' 不在声明的词汇表里');
  }

  const human = runLang(['context', '--schema'], workspace);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.match(human.stdout, /workspace-graph\/v6/);
  assert.match(human.stdout, /collected: false/);
  assert.match(human.stdout, /temporal-near/);

  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'context_pocket_context', arguments: { action: 'schema' },
      } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const mcpSchema = JSON.parse(messages[1].result.content[0].text);
  assert.strictEqual(mcpSchema.schema, after.schema, 'MCP 与 CLI 的 schema 标识必须一致');
  assert.strictEqual(mcpSchema.collected, false);
  assert.deepStrictEqual(mcpSchema.vocabulary.nodes, after.vocabulary.nodes);
});

test('yuan: workspace graph declares a string schema and orders by code point', () => {
  const workspace = tmpProject('yuan-graph-v4');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'first');
  addTurn(api.pocketDir, 'second');
  parseJson(runLang(['workspace', 'init', '--name', 'g4', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  parseJson(runLang(['context', '--expand', '1', '--max-tokens', '4000', '--json'], workspace));
  const cachePath = path.join(workspace, '.contextpocket', 'workspace-graph.json');
  const firstBytes = fs.readFileSync(cachePath);
  const first = JSON.parse(firstBytes.toString('utf8'));
  assert.strictEqual(first.version, 'workspace-graph/v6', '缓存必须写字符串 schema');
  assert.ok(!('schema' in first) || first.schema === first.version);

  const { compareByCodePoint } = require(path.join(ROOT, 'lang', 'lib', 'graph-primitives'));
  const ids = first.nodes.map((node) => node.id);
  assert.deepStrictEqual(ids, ids.slice().sort(compareByCodePoint), '节点必须按码点序写盘');
  const edgeKeys = first.edges.map((edge) => [edge.from, edge.to, String(edge.type)]);
  const sortedEdgeKeys = edgeKeys.slice().sort((a, b) => compareByCodePoint(a[0], b[0])
    || compareByCodePoint(a[1], b[1]) || compareByCodePoint(a[2], b[2]));
  assert.deepStrictEqual(edgeKeys, sortedEdgeKeys, '边必须按 from/to/type 的码点序写盘');

  // 同一源第二次构建：不重写缓存，字节必须完全一致（时间戳也不许动）。
  parseJson(runLang(['context', '--expand', '1', '--max-tokens', '4000', '--json'], workspace));
  assert.ok(firstBytes.equals(fs.readFileSync(cachePath)), '没有源变化时不应重写 workspace-graph.json');

  // 旧整数版本 3 必须被识别并重建，不做静默兼容。
  const legacy = JSON.parse(firstBytes.toString('utf8'));
  legacy.version = 3;
  fs.writeFileSync(cachePath, JSON.stringify(legacy, null, 2) + '\n', 'utf8');
  parseJson(runLang(['context', '--expand', '1', '--max-tokens', '4000', '--json'], workspace));
  const rebuilt = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.strictEqual(rebuilt.version, 'workspace-graph/v6', '旧整数版本缓存必须被重建成 v6');
  assert.deepStrictEqual(rebuilt.nodes.map((n) => n.id), ids, '重建后的节点集合不能变');

  // 比较器本身：码点序，不是 UTF-16 码元序，也不受 ICU 影响。
  assert.deepStrictEqual(['b', 'A', 'a', 'T2', 'T10'].sort(compareByCodePoint), ['A', 'T10', 'T2', 'a', 'b']);
  assert.strictEqual(compareByCodePoint('\u{1F600}', '\uFFFF'), 1, '代理对必须按码点排');
  assert.strictEqual(compareByCodePoint(null, 'a'), -1);
  assert.strictEqual(compareByCodePoint('a', 'a'), 0);
});

test('yuan: workspace graph reports per-pocket store status without rebuilding', () => {
  const workspace = tmpProject('yuan-ws-graph-status');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'status seed one');
  addTurn(web.pocketDir, 'status seed two');
  parseJson(runLang(['workspace', 'init', '--name', 'g5', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));
  const storeDir = path.join(api.pocketDir, 'assets', 'graph');

  // 1) 一个缓存都没有：两个 missing，但不算失败，且绝不许代为建缓存。
  const empty = runLang(['workspace', 'graph', '--json'], workspace);
  assert.strictEqual(empty.code, 0, empty.stderr);
  const emptyJson = parseJson(empty);
  assert.strictEqual(emptyJson.ok, true);
  assert.deepStrictEqual(emptyJson.pockets.map((p) => p.status), ['missing', 'missing']);
  assert.strictEqual(emptyJson.summary.missing, 2);
  assert.strictEqual(fs.existsSync(storeDir), false, 'workspace graph 不能顺手建缓存');

  // 2) 只给 api 建 store：api fresh、web missing，数字必须与 pocket 侧 rebuild 一致。
  const rebuilt = parseJson(runLang(['pocket', 'api', 'graph', 'rebuild', '--json'], workspace));
  assert.strictEqual(rebuilt.ok, true, JSON.stringify(rebuilt));
  const fresh = parseJson(runLang(['workspace', 'graph', '--json'], workspace));
  assert.deepStrictEqual(fresh.pockets.map((p) => p.status), ['fresh', 'missing']);
  assert.strictEqual(fresh.pockets[0].nodes, rebuilt.store.nodes);
  assert.strictEqual(fresh.pockets[0].edges, rebuilt.store.edges);
  assert.strictEqual(fresh.pockets[0].graphRoot, rebuilt.store.graphRoot);
  assert.strictEqual(fresh.pockets[0].leafCount, rebuilt.store.leafCount);

  // 3) --deep 复用同一套校验：fresh 的叶重算必须过，missing 不报失败。
  const deep = parseJson(runLang(['workspace', 'graph', '--deep', '--json'], workspace));
  assert.strictEqual(deep.pockets[0].deep.ok, true);
  assert.strictEqual(deep.pockets[0].deep.status, 'fresh');
  assert.strictEqual(deep.pockets[1].deep.status, 'missing');
  assert.strictEqual(deep.ok, true);

  // 4) 改源文件 → stale，仍是只读、ok 不为 false。
  fs.appendFileSync(path.join(api.pocketDir, 'log.md'), '\n<!-- stale probe -->\n', 'utf8');
  const stale = parseJson(runLang(['workspace', 'graph', '--json'], workspace));
  assert.strictEqual(stale.pockets[0].status, 'stale');
  assert.ok(stale.pockets[0].reason, 'stale 必须给出原因');
  assert.strictEqual(stale.ok, true, 'stale 不是失败');

  // 5) 段文件被改坏 → corrupt，exit 1、ok:false。
  parseJson(runLang(['pocket', 'api', 'graph', 'rebuild', '--json'], workspace));
  fs.appendFileSync(path.join(storeDir, 'nodes.bin'), Buffer.from([0x20]));
  const corrupt = runLang(['workspace', 'graph', '--json'], workspace);
  assert.strictEqual(corrupt.code, 1, 'corrupt 必须以非 0 退出');
  const corruptJson = parseJson(corrupt);
  assert.strictEqual(corruptJson.ok, false);
  assert.strictEqual(corruptJson.pockets[0].status, 'corrupt');
  assert.ok(corruptJson.pockets[0].issues.length > 0);

  // 6) MCP 与 CLI 同源：同一个 action=graph 返回同一 summary（这里趁 store 还是坏的）。
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'context_pocket_workspace', arguments: { action: 'graph', deep: true },
      } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const result = messages[1].result;
  assert.notStrictEqual(result.isError, true, JSON.stringify(result));
  const mcp = JSON.parse(result.content[0].text);
  assert.strictEqual(mcp.ok, false, 'MCP 必须同样报出 corrupt');
  assert.deepStrictEqual(mcp.summary, corruptJson.summary);
  assert.deepStrictEqual(mcp.pockets.map((p) => p.status), corruptJson.pockets.map((p) => p.status));
});

test('yuan: workspace overlap reports cross-pocket assertions read-only', () => {
  const workspace = tmpProject('yuan-ws-overlap');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  const offline = '必须支持离线模式，断网时也能查询本地缓存数据';
  const latency = '所有接口必须在 200ms 内返回';
  writer.addRequirement(api.pocketDir, { text: offline });
  writer.addRequirement(web.pocketDir, { text: offline });
  writer.addRequirement(api.pocketDir, { text: latency });
  writer.addRequirement(web.pocketDir, { text: latency });
  writer.addDecision(web.pocketDir, { title: '使用 SQLite 作为本地缓存', decision: '不引入 Redis' });
  parseJson(runLang(['workspace', 'init', '--name', 'ov', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const result = runLang(['workspace', 'overlap', '--json'], workspace);
  assert.strictEqual(result.code, 0, result.stderr);
  const json = parseJson(result);
  assert.strictEqual(json.ok, true, JSON.stringify(json));
  assert.strictEqual(json.action, 'overlap');
  assert.strictEqual(json.threshold, 0.85);
  assert.strictEqual(json.limit, 20);
  assert.deepStrictEqual(json.pockets, [{ name: 'api', assertions: 2 }, { name: 'web', assertions: 3 }]);
  assert.deepStrictEqual(json.skipped, []);
  assert.strictEqual(json.total, 2, '两条同文需求应各成一对');
  assert.strictEqual(json.truncated, false);
  assert.match(json.note, /not evidence/);
  for (const pair of json.pairs) {
    assert.strictEqual(pair.a, 'api');
    assert.strictEqual(pair.b, 'web');
    assert.strictEqual(pair.typeA, 'Claim');
    assert.strictEqual(pair.typeB, 'Claim');
    assert.strictEqual(pair.jaccard, 1);
    assert.strictEqual(pair.minhash, 1);
    assert.ok(pair.confirmed, '精确复核通过必须标 confirmed');
    assert.strictEqual(pair.idA, pair.idB, '同文 Claim 的内容哈希 id 相同');
  }
  const ids = json.pairs.map((pair) => pair.idA);
  const { compareByCodePoint } = require(path.join(ROOT, 'lang', 'lib', 'graph-primitives'));
  assert.deepStrictEqual(ids, ids.slice().sort(compareByCodePoint), '输出必须按 idA 码点序');
  assert.ok(!ids.some((id) => id.indexOf('event:adr:') === 0), '只有单边的 ADR 不成对');

  // 只读：既不建单口袋 store，也不建工作区图缓存。
  assert.strictEqual(fs.existsSync(path.join(api.pocketDir, 'assets', 'graph')), false, 'overlap 不能建 store 缓存');
  assert.strictEqual(fs.existsSync(path.join(web.pocketDir, 'assets', 'graph')), false, 'overlap 不能建 store 缓存');
  assert.strictEqual(fs.existsSync(path.join(workspace, '.contextpocket', 'workspace-graph.json')), false,
    'overlap 不能建工作区图缓存');

  // 确定性：同一快照两次输出逐字节一致。
  const again = runLang(['workspace', 'overlap', '--json'], workspace);
  assert.strictEqual(again.stdout, result.stdout, '同一快照下报告必须逐字节稳定');

  // 截断：limit 只影响展示，total 与 truncated 如实报。
  const limited = parseJson(runLang(['workspace', 'overlap', '--limit', '1', '--json'], workspace));
  assert.strictEqual(limited.pairs.length, 1);
  assert.strictEqual(limited.total, 2);
  assert.strictEqual(limited.truncated, true);
  const all = parseJson(runLang(['workspace', 'overlap', '--limit', '0', '--json'], workspace));
  assert.strictEqual(all.pairs.length, 2);
  assert.strictEqual(all.truncated, false);

  // 人类可读必须把"检索辅助、非证据"写在标题里。
  const human = runLang(['workspace', 'overlap'], workspace);
  assert.strictEqual(human.code, 0, human.stderr);
  assert.match(human.stdout, /retrieval aid, not evidence/);
  assert.match(human.stdout, /confirmed/);

  // MCP 同源：action=overlap + limit 与 CLI 同 summary。
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'context_pocket_workspace', arguments: { action: 'overlap', limit: 1 },
      } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const mcpResult = messages[1].result;
  assert.notStrictEqual(mcpResult.isError, true, JSON.stringify(mcpResult));
  const mcp = JSON.parse(mcpResult.content[0].text);
  assert.strictEqual(mcp.total, 2);
  assert.strictEqual(mcp.pairs.length, 1);
  assert.strictEqual(mcp.truncated, true);
  assert.deepStrictEqual(mcp.pockets, json.pockets);
});

test('yuan: workspace add can bootstrap a new pocket before registering it', () => {
  const workspace = tmpProject('yuan-bootstrap-pocket');
  const project = path.join(workspace, 'new-project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'app.js'), '// fixture\n', 'utf-8');
  parseJson(runLang(['workspace', 'init', '--json'], workspace));

  const added = parseJson(runLang(['workspace', 'add', 'new', project, '--bootstrap', '--json'], workspace));
  assert.strictEqual(added.ok, true);
  assert.strictEqual(added.bootstrapped, true);
  const status = parseJson(runLang(['pocket', 'new', 'status', '--json'], workspace));
  assert.strictEqual(status.ok, true);
  assert.strictEqual(status.latestT, 0);
});

test('yuan: workspace manifest registers pockets by relative path and qualified ids', () => {
  const workspace = tmpProject('yuan-ws');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'login flow needle');
  addTurn(web.pocketDir, 'web layout');

  const version = parseJson(runLang(['version', '--json'], workspace));
  assert.strictEqual(version.version, '4.0-v1');
  assert.strictEqual(version.display, '4.0-yuan-v1');
  assert.strictEqual(version.edition, 'yuan');

  assert.strictEqual(parseJson(runLang(['workspace', 'init', '--name', 'payments', '--json'], workspace)).name, 'payments');
  assert.strictEqual(parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace)).path, 'api/ContextPocket');
  assert.strictEqual(parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace)).path, 'web/ContextPocket');

  const manifest = JSON.parse(fs.readFileSync(path.join(workspace, 'contextpocket.workspace.json'), 'utf-8'));
  assert.strictEqual(manifest.version, 1);
  assert.deepStrictEqual(manifest.pockets.map((p) => p.name), ['api', 'web']);
  assert.ok(manifest.pockets.every((p) => !path.isAbsolute(p.path) && !p.path.includes('\\')),
    '清单只存正斜杠相对路径：' + JSON.stringify(manifest.pockets));

  const list = parseJson(runLang(['workspace', 'list', '--json'], workspace));
  assert.strictEqual(list.count, 2);
  assert.ok(list.pockets.every((p) => p.ok && p.latestT === 1), JSON.stringify(list.pockets));

  const search = parseJson(runLang(['workspace', 'search', 'needle', '--json'], workspace));
  assert.strictEqual(search.total, 1, JSON.stringify(search));
  assert.strictEqual(search.results[0].pocket, 'api');

  const recall = parseJson(runLang(['workspace', 'recall', 'api:T1', '--json'], workspace));
  assert.strictEqual(recall.pocket, 'api');
  assert.strictEqual(recall.block.gist, 'login flow needle');

  const bare = runLang(['workspace', 'recall', 'T1', '--json'], workspace);
  assert.strictEqual(bare.code, 1, '跨口袋 recall 必须拒绝裸 T 号');
  assert.match(parseJson(bare).error, /qualified id/);
});

test('yuan: workspace index builds a BM25 cache and search filters by pocket/type', () => {
  const workspace = tmpProject('yuan-index');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'login needle');
  addTurn(web.pocketDir, 'web layout');
  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });

  parseJson(runLang(['workspace', 'init', '--name', 'indexws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const built = parseJson(runLang(['workspace', 'index', '--json'], workspace));
  assert.ok(built.docsCount >= 3, JSON.stringify(built));
  assert.ok(built.termsCount > 0, JSON.stringify(built));
  assert.ok(fs.existsSync(path.join(workspace, '.contextpocket', 'search-index.json')));

  const search = parseJson(runLang(['workspace', 'search', 'needle', '--json'], workspace));
  assert.strictEqual(search.mode, 'index', JSON.stringify(search));
  assert.strictEqual(search.total, 1, JSON.stringify(search));
  assert.strictEqual(search.results[0].pocket, 'api');
  assert.ok(search.results[0].score > 0, JSON.stringify(search.results[0]));

  const wrongType = parseJson(runLang(['workspace', 'search', 'JWT', '--type', 'T', '--json'], workspace));
  assert.strictEqual(wrongType.total, 0, JSON.stringify(wrongType));
  const adr = parseJson(runLang(['workspace', 'search', 'JWT', '--type', 'ADR', '--json'], workspace));
  assert.strictEqual(adr.total, 1, JSON.stringify(adr));
  assert.strictEqual(adr.results[0].id, 'ADR-1');

  const otherPocket = parseJson(runLang(['workspace', 'search', 'needle', '--pocket', 'web', '--json'], workspace));
  assert.strictEqual(otherPocket.total, 0, JSON.stringify(otherPocket));

  const scan = parseJson(runLang(['workspace', 'search', 'needle', '--no-index', '--json'], workspace));
  assert.strictEqual(scan.mode, 'scan');
  assert.strictEqual(scan.total, 1, JSON.stringify(scan));

  addTurn(api.pocketDir, 'fresh otter');
  const fresh = parseJson(runLang(['workspace', 'search', 'otter', '--json'], workspace));
  assert.strictEqual(fresh.mode, 'index');
  assert.strictEqual(fresh.total, 1, '索引过期必须按签名自动重建：' + JSON.stringify(fresh));
});

test('yuan: repo map scans JS/TS/Python, skips ignored dirs and reports drift', () => {
  const workspace = tmpProject('yuan-map');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'map seed');
  parseJson(runLang(['workspace', 'init', '--name', 'mapws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  fs.mkdirSync(path.join(api.projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(api.projectDir, 'src', 'login.js'),
    'export function login() {}\nexport class Session {}\n', 'utf-8');
  fs.writeFileSync(path.join(api.projectDir, 'src', 'app.py'),
    'def serve():\n  pass\n\nclass App:\n  pass\n', 'utf-8');
  fs.mkdirSync(path.join(api.projectDir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(api.projectDir, 'node_modules', 'ignored.js'),
    'export function nope() {}\n', 'utf-8');

  const updated = parseJson(runLang(['map', 'update', '--json'], workspace));
  assert.ok(updated.count >= 2, JSON.stringify(updated));
  assert.ok(fs.existsSync(path.join(workspace, '.contextpocket', 'repo-map.json')));

  const view = parseJson(runLang(['map', 'view', '--json'], workspace));
  const paths = view.rows.map((row) => row.path);
  assert.ok(paths.includes('api/src/login.js'), JSON.stringify(paths));
  assert.ok(paths.includes('api/src/app.py'), JSON.stringify(paths));
  assert.ok(!paths.some((p) => p.includes('node_modules')), 'node_modules 必须被跳过：' + JSON.stringify(paths));
  const login = view.rows.find((row) => row.path === 'api/src/login.js');
  assert.deepStrictEqual(login.symbols.sort(), ['Session', 'login']);

  const verified = parseJson(runLang(['map', 'verify', '--json'], workspace));
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));

  fs.appendFileSync(path.join(api.projectDir, 'src', 'login.js'), 'export const x = 1;\n', 'utf-8');
  const drift = runLang(['map', 'verify', '--json'], workspace);
  assert.strictEqual(drift.code, 1, '漂移必须退 1');
  const driftJson = parseJson(drift);
  assert.strictEqual(driftJson.ok, false);
  assert.ok(driftJson.changed.includes('api/src/login.js'), JSON.stringify(driftJson));
});

test('yuan: context build keeps section 0, cites sources and reports budget trims', () => {
  const workspace = tmpProject('yuan-context');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'context needle turn', {
    uncertain: ['要确认 token 刷新策略'],
  });
  writer.addAbsoluteEntry(api.pocketDir, { text: '不要改 /api/v1 的响应结构', gist: 'API 形状' });
  writer.updateState(api.pocketDir, { summary: '登录已通', nextStep: '补 token 刷新' });

  parseJson(runLang(['workspace', 'init', '--name', 'ctxws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['map', 'update', '--json'], workspace));

  const full = parseJson(runLang(['context', 'build', '--max-tokens', '50000', '--query', 'needle', '--json'], workspace));
  assert.ok(full.content.includes('## 0 · Start here'), full.content);
  assert.ok(full.content.includes('不要改 /api/v1 的响应结构'), full.content);
  assert.ok(full.content.includes('要确认 token 刷新策略'), full.content);
  assert.ok(full.content.includes('## 1 · Facts'), full.content);
  assert.ok(full.content.includes('## 2 · Related'), full.content);
  assert.ok(full.content.includes('api:T1'), '检索命中必须带口袋来源：' + full.content);
  assert.deepStrictEqual(full.sources.pockets.map((p) => p.name), ['api']);

  const tight = parseJson(runLang(['context', 'build', '--max-tokens', '120', '--query', 'needle', '--json'], workspace));
  assert.ok(tight.content.includes('## 0 · Start here'), '固定层永不裁：' + tight.content);
  assert.ok(tight.content.includes('不要改 /api/v1 的响应结构'), '红线永不裁：' + tight.content);
  assert.ok(tight.trimmed.length > 0, JSON.stringify(tight));
  assert.match(tight.content, /token budget: ~\d+ \/ 120 tokens/);

  const explain = parseJson(runLang(['context', 'explain', '--max-tokens', '50000', '--query', 'needle', '--json'], workspace));
  assert.strictEqual(explain.trimmed.length, 0, JSON.stringify(explain));
  assert.ok(explain.sections.startHere.redLines >= 1, JSON.stringify(explain.sections));
  assert.strictEqual(explain.sections.related.searchHits, 1, JSON.stringify(explain.sections.related));
  assert.strictEqual(explain.sections.related.repoMap.present, true);
  assert.deepStrictEqual(explain.budgets.map((b) => b.maxTokens), [2000, 6000, 12000]);
  assert.ok(explain.content.includes('## Budget simulation'), explain.content);

  const tightExplain = parseJson(runLang(['context', 'explain', '--max-tokens', '120', '--query', 'needle', '--json'], workspace));
  assert.ok(tightExplain.trimmed.length > 0, JSON.stringify(tightExplain));
  assert.strictEqual(tightExplain.overBudget, tight.overBudget);
});

test('yuan: edition modes provide defaults without overriding explicit flags', () => {
  const workspace = tmpProject('yuan-modes');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'mode needle');
  parseJson(runLang(['workspace', 'init', '--name', 'modews', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const focus = parseJson(runLang(['context', 'explain', '--edition-mode', 'focus', '--json'], workspace));
  assert.strictEqual(focus.maxTokens, 1500);
  assert.strictEqual(focus.sections.related.repoMap.enabled, false);

  const explicit = parseJson(runLang([
    'context', 'explain', '--edition-mode', 'focus', '--max-tokens', '9000', '--json',
  ], workspace));
  assert.strictEqual(explicit.maxTokens, 9000, '显式预算必须压过模式预设');

  const auditMode = parseJson(runLang(['context', 'explain', '--edition-mode', 'audit', '--json'], workspace));
  assert.strictEqual(auditMode.maxTokens, 12000);
  assert.strictEqual(auditMode.sections.related.repoMap.enabled, true);

  const search = parseJson(runLang(['workspace', 'search', 'needle', '--edition-mode', 'focus', '--json'], workspace));
  assert.strictEqual(search.limit, 5);

  const recap = parseJson(runLang(['recap', '--edition-mode', 'focus', '--json'], workspace));
  assert.strictEqual(recap.maxTokens, 1500);

  const bad = runLang(['context', 'explain', '--edition-mode', 'nope', '--json'], workspace);
  assert.strictEqual(bad.code, 1);
  assert.match(parseJson(bad).error, /unknown edition mode/);
});

test('yuan: verify --deep checks cross-pocket refs and repair only applies safe fixes', () => {
  const workspace = tmpProject('yuan-verify');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api calls web', { action: ['Changed src/api.js — depends on web:T1'] });
  addTurn(web.pocketDir, 'web endpoint');
  parseJson(runLang(['workspace', 'init', '--name', 'verifyws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const ok = parseJson(runLang(['workspace', 'verify', '--deep', '--json'], workspace));
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.ok(ok.warnings.some((w) => /repo map/.test(w)), '缺 repo map 应是 warning：' + JSON.stringify(ok.warnings));

  parseJson(runLang(['workspace', 'index', '--json'], workspace));
  addTurn(api.pocketDir, 'index drift turn');
  const staleIndex = parseJson(runLang(['workspace', 'verify', '--deep', '--json'], workspace));
  assert.ok(staleIndex.warnings.some((w) => /index is stale/.test(w)),
    '过期索引应被 verify --deep 报出来：' + JSON.stringify(staleIndex.warnings));
  assert.strictEqual(staleIndex.checks.index.fresh, false);

  addTurn(api.pocketDir, 'api points at missing turn', { action: ['Changed src/api.js — depends on web:T99'] });
  const missingTurn = parseJson(runLang(['workspace', 'verify', '--deep', '--json'], workspace));
  assert.strictEqual(missingTurn.ok, true, '缺失的跨口袋轮次是 warning，不是 error');
  assert.ok(missingTurn.checks.crossRefWarnings.some((w) => w.ref === 'web:T99'), JSON.stringify(missingTurn.checks));

  fs.rmSync(web.projectDir, { recursive: true, force: true });
  const broken = runLang(['workspace', 'verify', '--deep', '--json'], workspace);
  assert.strictEqual(broken.code, 1, '口袋缺失必须退 1');
  const brokenJson = parseJson(broken);
  assert.ok(brokenJson.checks.missingPockets.includes('web'));
  assert.ok(brokenJson.checks.crossRefErrors.some((e) => e.ref === 'web:T1' || e.ref === 'web:T99'));

  const plan = parseJson(runLang(['workspace', 'repair', '--json'], workspace));
  assert.ok(plan.actions.some((a) => a.id === 'rebuild-repo-map' && a.safe));
  assert.ok(plan.actions.some((a) => a.id === 'remove-pocket-web' && !a.safe));

  const applied = parseJson(runLang(['workspace', 'repair', '--apply', '--json'], workspace));
  assert.ok(applied.applied.some((a) => a.id === 'rebuild-repo-map'), JSON.stringify(applied));
  assert.ok(applied.skipped.some((a) => a.id === 'remove-pocket-web'), '删除口袋不能自动执行');
});

test('yuan: recap filters by T range and pockets, and trims oldest turns first', () => {
  const workspace = tmpProject('yuan-recap');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'one', { when: '2026-11-01' });
  addTurn(api.pocketDir, 'two', { when: '2026-11-02' });
  addTurn(api.pocketDir, 'three', { when: '2026-11-03' });
  addTurn(web.pocketDir, 'web one', { when: '2026-11-02' });

  parseJson(runLang(['workspace', 'init', '--name', 'recapws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const range = parseJson(runLang(['recap', '--since', '2', '--until', '3', '--json'], workspace));
  const apiRecap = range.pockets.find((p) => p.name === 'api');
  assert.deepStrictEqual(apiRecap.turns.map((t) => t.id), [2, 3], JSON.stringify(range));
  assert.ok(range.content.includes('T3'), range.content);
  assert.ok(!/T1 ·/.test(range.content), 'T1 不应出现在 2–3 区间：' + range.content);

  const onlyApi = parseJson(runLang(['recap', '--pockets', 'api', '--json'], workspace));
  assert.deepStrictEqual(onlyApi.pockets.map((p) => p.name), ['api']);

  const dateRange = parseJson(runLang(['recap', '--from', '2026-11-02', '--to', '2026-11-02', '--json'], workspace));
  assert.deepStrictEqual(dateRange.pockets.find((p) => p.name === 'api').turns.map((t) => t.id), [2]);

  const tight = parseJson(runLang(['recap', '--max-tokens', '80', '--json'], workspace));
  assert.ok(tight.droppedTurns > 0 || tight.overBudget, JSON.stringify(tight));
  assert.match(tight.content, /recap budget:/);
});

test('yuan: forget plans by default and archives the oldest prefix with --apply', () => {
  const workspace = tmpProject('yuan-forget');
  const api = makePocketIn(workspace, 'api');
  for (let i = 1; i <= 5; i++) addTurn(api.pocketDir, 'turn ' + i, { when: '2026-11-0' + i });
  parseJson(runLang(['workspace', 'init', '--name', 'forgetws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const logPath = path.join(api.pocketDir, 'log.md');
  const archivePath = path.join(api.pocketDir, 'log-archive.md');

  const plan = parseJson(runLang(['forget', '--before', 'T3', '--json'], workspace));
  assert.strictEqual(plan.mode, 'plan');
  assert.strictEqual(plan.totals.plannedArchived, 2);
  assert.deepStrictEqual(plan.pockets[0].archivedIds, [1, 2]);
  assert.match(fs.readFileSync(logPath, 'utf-8'), /## T1 ·/);
  assert.ok(!fs.existsSync(archivePath), 'plan 不能写归档文件');

  const applied = parseJson(runLang(['forget', '--before', 'T3', '--apply', '--json'], workspace));
  assert.strictEqual(applied.mode, 'apply');
  assert.strictEqual(applied.totals.archived, 2);
  const log = fs.readFileSync(logPath, 'utf-8');
  assert.ok(!/## T1 ·/.test(log), '已归档的轮次必须离开 log.md');
  assert.ok(/## T3 ·/.test(log), '未归档的轮次必须原地保留');
  const archive = fs.readFileSync(archivePath, 'utf-8');
  assert.ok(/## T1 ·/.test(archive) && /## T2 ·/.test(archive), archive);
  assert.ok(!/## T3 ·/.test(archive), '归档只搬最旧的前缀：' + archive);

  const byDate = parseJson(runLang(['forget', '--before-date', '2026-11-05', '--json'], workspace));
  assert.deepStrictEqual(byDate.pockets[0].archivedIds, [3, 4]);

  const keep = parseJson(runLang(['forget', '--keep-last', '5', '--json'], workspace));
  assert.strictEqual(keep.totals.plannedArchived, 0);
  assert.strictEqual(keep.pockets[0].skipped, true);

  const none = runLang(['forget', '--json'], workspace);
  assert.strictEqual(none.code, 1);
  assert.match(parseJson(none).error, /needs one selector/);

  const both = runLang(['forget', '--before', 'T2', '--keep-last', '1', '--json'], workspace);
  assert.strictEqual(both.code, 1, '两个选区必须被拒绝');
  assert.match(parseJson(both).error, /only one selector/);

  const unknown = parseJson(runLang(['forget', '--before', 'T2', '--pockets', 'api,ghost', '--json'], workspace));
  assert.strictEqual(unknown.ok, false);
  assert.ok(unknown.pockets.some((p) => p.name === 'ghost' && !p.ok), JSON.stringify(unknown.pockets));

  const archivedRecall = parseJson(runLang(['recap', '--since', '1', '--until', '2', '--json'], workspace));
  assert.deepStrictEqual(archivedRecall.pockets[0].turns.map((t) => t.id), [1, 2],
    '归档后的轮次仍然可读：' + JSON.stringify(archivedRecall));
});

test('yuan: consolidate reports duplicates and only applies safe preference cleanup', () => {
  const workspace = tmpProject('yuan-consolidate');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'consolidate seed');

  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });
  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });

  writer.updatePreferences(api.pocketDir, { key: 'style', value: 'tabs' });
  const prefsPath = path.join(api.pocketDir, 'preferences.md');
  fs.appendFileSync(prefsPath, '\n- Style:   tabs\n- Style: spaces\n- reviewer: alice\n- reviewer: alice\n', 'utf-8');
  writer.updateIndexPrefCount(api.pocketDir);

  parseJson(runLang(['workspace', 'init', '--name', 'cws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const plan = parseJson(runLang(['consolidate', '--json'], workspace));
  assert.strictEqual(plan.mode, 'plan');
  assert.strictEqual(plan.totals.adrGroups, 1);
  assert.strictEqual(plan.totals.duplicateAdrs, 1);
  assert.strictEqual(plan.totals.requirementGroups, 1);
  assert.strictEqual(plan.totals.duplicateRequirements, 1);
  assert.strictEqual(plan.totals.preferenceDuplicates, 2, JSON.stringify(plan.pockets[0].preferences));
  assert.strictEqual(plan.totals.preferenceConflicts, 1);
  assert.match(fs.readFileSync(prefsPath, 'utf-8'), /- Style:   tabs/, 'plan 不能改文件');

  const applied = parseJson(runLang(['consolidate', '--apply', '--json'], workspace));
  assert.strictEqual(applied.totals.removedPreferences, 2);
  assert.strictEqual(applied.totals.duplicateAdrs, 1, 'ADR 永远只报告，不自动删');
  assert.strictEqual(applied.totals.duplicateRequirements, 1);

  const after = fs.readFileSync(prefsPath, 'utf-8');
  const styleLines = after.split('\n').filter((line) => /^-\s*style\s*:/i.test(line.trim()));
  const reviewerLines = after.split('\n').filter((line) => /^-\s*reviewer\s*:/i.test(line.trim()));
  assert.strictEqual(styleLines.length, 2, '同 key 不同 value 是冲突，必须保留：' + after);
  assert.strictEqual(reviewerLines.length, 1, '完全重复的行只留第一条：' + after);

  const verify = parseJson(runLang(['workspace', 'verify', '--json'], workspace));
  assert.strictEqual(verify.ok, true, 'index.md 的偏好计数必须同步：' + JSON.stringify(verify));
});

test('yuan: merge plans by default and merges one workspace pocket into another with --apply', () => {
  const workspace = tmpProject('yuan-merge');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api base');
  addTurn(web.pocketDir, 'web feature');
  writer.addRequirement(web.pocketDir, { text: 'web 需求' });

  parseJson(runLang(['workspace', 'init', '--name', 'mergews', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const logBefore = fs.readFileSync(path.join(api.pocketDir, 'log.md'), 'utf-8');
  const plan = parseJson(runLang(['merge', 'web', '--into', 'api', '--json'], workspace));
  assert.strictEqual(plan.mode, 'plan');
  assert.strictEqual(plan.merge.dryRun, true, JSON.stringify(plan.merge));
  assert.strictEqual(plan.merge.turns.added, 1);
  assert.strictEqual(fs.readFileSync(path.join(api.pocketDir, 'log.md'), 'utf-8'), logBefore, 'dry run 不能改目标 log');

  const applied = parseJson(runLang(['merge', 'web', '--into', 'api', '--apply', '--json'], workspace));
  assert.strictEqual(applied.mode, 'apply');
  assert.strictEqual(applied.merge.ok, true, JSON.stringify(applied.merge));
  assert.strictEqual(applied.merge.turns.added, 1);
  assert.strictEqual(applied.merge.target.latestTBefore, 1);
  assert.strictEqual(applied.merge.target.latestTAfter, 3, 'T2 = 合入轮次，T3 = 合并记录');

  const status = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(status.pockets.find((p) => p.name === 'api').latestT, 3);
  assert.strictEqual(status.pockets.find((p) => p.name === 'web').latestT, 1, '源口袋只读');

  const verify = parseJson(runLang(['workspace', 'verify', '--json'], workspace));
  assert.strictEqual(verify.ok, true, JSON.stringify(verify));

  const same = runLang(['merge', 'web', '--into', 'web', '--json'], workspace);
  assert.strictEqual(same.code, 1);
  assert.match(parseJson(same).error, /must be different/);

  const unknown = runLang(['merge', 'ghost', '--into', 'api', '--json'], workspace);
  assert.strictEqual(unknown.code, 1);
  assert.match(parseJson(unknown).error, /Pocket not found/);
});

test('yuan: audit reports health, activity window and open items', () => {
  const workspace = tmpProject('yuan-audit');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'audit first', { when: '2026-11-02', uncertain: ['确认审计口径'] });
  addTurn(api.pocketDir, 'audit second', { when: '2026-11-03' });
  addTurn(web.pocketDir, 'web audit', { when: '2026-11-02' });
  addTurn(web.pocketDir, 'web second', { when: '2026-11-03' });
  writer.addRequirement(api.pocketDir, { text: '未完成需求' });
  writer.addRequirement(api.pocketDir, { text: '已完成需求', status: 'Done' });
  writer.addDecision(api.pocketDir, { title: 'Audit ADR', decision: '审计视图只读' });

  parseJson(runLang(['workspace', 'init', '--name', 'auditws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'index', '--json'], workspace));
  parseJson(runLang(['map', 'update', '--json'], workspace));

  const audit = parseJson(runLang(['audit', '--json'], workspace));
  assert.strictEqual(audit.ok, true, JSON.stringify(audit.health));
  assert.strictEqual(audit.totals.turns, 4, JSON.stringify(audit.totals));
  assert.strictEqual(audit.totals.openRequirements, 1);
  assert.strictEqual(audit.totals.uncertain, 1);
  assert.strictEqual(audit.totals.adrs, 1);
  assert.strictEqual(audit.health.index.fresh, true, JSON.stringify(audit.health.index));
  assert.ok(audit.health.repoMap && audit.health.repoMap.ok, JSON.stringify(audit.health.repoMap));
  assert.ok(audit.content.includes('## Health'), audit.content);
  assert.ok(audit.content.includes('## Open items'), audit.content);

  const windowed = parseJson(runLang(['audit', '--since', '2', '--until', '2', '--json'], workspace));
  assert.strictEqual(windowed.pockets.find((p) => p.name === 'api').turns, 1, JSON.stringify(windowed.pockets));
  assert.strictEqual(windowed.pockets.find((p) => p.name === 'web').turns, 1);

  const onlyApi = parseJson(runLang(['audit', '--pockets', 'api', '--json'], workspace));
  assert.deepStrictEqual(onlyApi.pockets.map((p) => p.name), ['api']);
});

test('yuan: workspace memory review gates quality and applies hash-bound approved ChangeSets', () => {
  const workspace = tmpProject('yuan-memory-review');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'memory review seed', { action: ['Changed src/auth.js — updated the auth contract'] });
  parseJson(runLang(['workspace', 'init', '--name', 'reviewws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const checked = parseJson(runLang(['review', '--check', '--pocket', 'api', '--json'], workspace));
  assert.strictEqual(checked.ok, true, JSON.stringify(checked));
  assert.strictEqual(checked.pockets[0].quality.ok, true);
  assert.strictEqual(checked.pockets[0].review.schema, 'memory-ir/2');

  const state = fs.readFileSync(path.join(api.pocketDir, 'state.md'), 'utf8');
  const target = state.split(/\r?\n/).find((line) => line.startsWith('- <'));
  const changeSet = require(path.join(ROOT, 'lib', 'memory-changeset')).prepareChangeSet(api.pocketDir, [{
    id: 'state-update',
    file: 'state.md',
    before: target,
    after: target + ' approved',
    rationale: 'Record a user-approved status refinement.',
    evidence: ['log.md#T1'],
  }]);
  const file = path.join(workspace, 'proposal.json');
  fs.writeFileSync(file, JSON.stringify(changeSet), 'utf8');
  const preview = parseJson(runLang(['review', '--pocket', 'api', '--changeset', file, '--json'], workspace));
  assert.strictEqual(preview.pockets[0].changeSet.ready, true);
  assert.strictEqual(fs.readFileSync(path.join(api.pocketDir, 'state.md'), 'utf8'), state);
  const unapproved = runLang([
    'review', '--pocket', 'api', '--changeset', file, '--apply', '--approve', 'not-approved', '--json',
  ], workspace);
  assert.strictEqual(unapproved.code, 1);
  assert.match(parseJson(unapproved).error, /Unknown approved change id/);
  assert.strictEqual(fs.readFileSync(path.join(api.pocketDir, 'state.md'), 'utf8'), state);
  const applied = parseJson(runLang([
    'review', '--pocket', 'api', '--changeset', file, '--apply', '--approve', 'state-update', '--json',
  ], workspace));
  assert.deepStrictEqual(applied.pockets[0].applied.appliedIds, ['state-update']);
  assert.ok(fs.existsSync(path.join(api.pocketDir, 'review-ledger.jsonl')));

  const updatedState = fs.readFileSync(path.join(api.pocketDir, 'state.md'), 'utf8');
  const updatedTarget = updatedState.split(/\r?\n/).find((line) => line.startsWith('- <'));
  const staleChangeSet = require(path.join(ROOT, 'lib', 'memory-changeset')).prepareChangeSet(api.pocketDir, [{
    id: 'stale-update',
    file: 'state.md',
    before: updatedTarget,
    after: updatedTarget + ' stale',
    rationale: 'Exercise stale-base refusal.',
    evidence: ['log.md#T1'],
  }]);
  const staleFile = path.join(workspace, 'stale-proposal.json');
  fs.writeFileSync(staleFile, JSON.stringify(staleChangeSet), 'utf8');
  fs.appendFileSync(path.join(api.pocketDir, 'state.md'), '\n<!-- newer edit -->\n', 'utf8');
  const stalePreview = parseJson(runLang([
    'review', '--pocket', 'api', '--changeset', staleFile, '--json',
  ], workspace));
  assert.strictEqual(stalePreview.pockets[0].changeSet.ready, false);
  assert.strictEqual(stalePreview.pockets[0].changeSet.problems[0].reason, 'stale_base');
  const stale = runLang([
    'review', '--pocket', 'api', '--changeset', staleFile, '--apply', '--approve', 'stale-update', '--json',
  ], workspace);
  assert.strictEqual(stale.code, 1);
  assert.match(parseJson(stale).error, /ChangeSet.*blocked/);
});

test('yuan: diff-base scopes advisory findings to Git paths changed since the base', () => {
  const workspace = tmpProject('yuan-memory-diff-review');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'auth source', { action: ['Changed src/auth.js — updated the auth contract'] });
  parseJson(runLang(['workspace', 'init', '--name', 'diffws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  const git = (args) => execFileSync('git', args, { cwd: workspace, stdio: 'ignore' });
  git(['-c', 'core.autocrlf=false', 'init', '-q']);
  git(['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'add', '-A']);
  git(['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'fixture']);
  const baseRef = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim();
  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'src', 'auth.js'), 'updated\n', 'utf8');
  git(['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'add', 'src/auth.js']);
  git(['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'change linked source']);

  const report = parseJson(runLang(['review', '--check', '--diff-base', baseRef, '--json'], workspace));
  assert.ok(Array.isArray(report.pockets), JSON.stringify(report));
  assert.strictEqual(report.pockets[0].quality.scope.type, 'incremental', JSON.stringify(report));
  assert.deepStrictEqual(report.pockets[0].quality.scope.changedFiles, ['src/auth.js']);
  assert.ok(report.pockets[0].quality.advisories.some((finding) =>
    finding.type === 'changed_code_file_linked_to_memory' && finding.evidence === 'src/auth.js'
  ), JSON.stringify(report.pockets[0].quality.advisories));
  assert.strictEqual(report.ok, true, 'diff advisories must not become quality blockers');
});

test('yuan: decay reports cold turns and a prefix-safe forget recommendation', () => {
  const workspace = tmpProject('yuan-decay');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  for (let i = 1; i <= 5; i++) addTurn(api.pocketDir, 'old turn ' + i, { when: '2026-01-0' + i });
  addTurn(web.pocketDir, 'recent turn', { when: '2026-05-30' });
  writer.addRequirement(api.pocketDir, { text: 'cold requirement', openedAt: 1 });

  parseJson(runLang(['workspace', 'init', '--name', 'decayws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const result = parseJson(runLang([
    'decay', '--today', '2026-06-01', '--max-age-days', '90',
    '--keep-last', '2', '--min-turns', '1', '--json',
  ], workspace));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.policy.cutoff, '2026-03-03', JSON.stringify(result.policy));
  assert.strictEqual(result.totals.archiveCandidates, 3, JSON.stringify(result.totals));

  const apiDecay = result.pockets.find((p) => p.name === 'api');
  assert.strictEqual(apiDecay.turns, 5);
  assert.strictEqual(apiDecay.coldTurns, 5);
  assert.strictEqual(apiDecay.candidate.count, 3);
  assert.strictEqual(apiDecay.candidate.fromT, 1);
  assert.strictEqual(apiDecay.candidate.toT, 3);
  assert.strictEqual(apiDecay.candidate.keep, 2);
  assert.strictEqual(apiDecay.coldRequirements.length, 1);
  assert.match(apiDecay.recommendation.command, /forget --before T4 --pockets api --apply/);

  const webDecay = result.pockets.find((p) => p.name === 'web');
  assert.strictEqual(webDecay.candidate.count, 0);
  assert.strictEqual(webDecay.recommendation, null);

  assert.ok(result.content.includes('## Recommendations'), result.content);
});

test('yuan: capture writes a PR summary only with --apply and refuses credentials', () => {
  const workspace = tmpProject('yuan-capture');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  fs.writeFileSync(path.join(workspace, 'pr.md'), [
    '# Fix login redirect',
    '',
    '- Preserve the returnTo query',
    '- Add regression test',
    '',
    'See https://github.com/acme/app/pull/42 for context.',
    '',
  ].join('\n'), 'utf-8');

  parseJson(runLang(['workspace', 'init', '--name', 'capturews', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const plan = parseJson(runLang(['capture', 'pr.md', '--pocket', 'api', '--json'], workspace));
  assert.strictEqual(plan.mode, 'plan');
  assert.strictEqual(plan.captured, false);
  assert.strictEqual(plan.gist, 'Fix login redirect');
  assert.deepStrictEqual(plan.tags, ['pr']);
  assert.strictEqual(plan.url, 'https://github.com/acme/app/pull/42');
  assert.ok(plan.action.includes('[pr] Fix login redirect'), JSON.stringify(plan.action));
  assert.ok(plan.action.some((line) => line.includes('Preserve the returnTo query')), JSON.stringify(plan.action));

  const before = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(before.pockets.find((p) => p.name === 'api').latestT, 0, 'plan 不能写 T-block');

  const applied = parseJson(runLang(['capture', 'pr.md', '--pocket', 'api', '--apply', '--json'], workspace));
  assert.strictEqual(applied.captured, true);
  assert.strictEqual(applied.tId, 1);
  const recall = parseJson(runLang(['workspace', 'recall', 'api:T1', '--json'], workspace));
  assert.strictEqual(recall.block.gist, 'Fix login redirect');
  assert.deepStrictEqual(recall.block.tags, ['pr']);
  assert.ok(recall.block.sections.Action.some((line) => line.includes('Source: https://github.com/acme/app/pull/42')),
    JSON.stringify(recall.block.sections.Action));

  const ambiguous = runLang(['capture', 'pr.md', '--json'], workspace);
  assert.strictEqual(ambiguous.code, 1, '多口袋时必须显式 --pocket');
  assert.match(parseJson(ambiguous).error, /--pocket/);

  fs.writeFileSync(path.join(workspace, 'secret.md'),
    '# Token leak\n\n- token ghp_abcdefghijklmnopqrstuvwxyz0123456789\n', 'utf-8');
  const refused = runLang(['capture', 'secret.md', '--pocket', 'api', '--apply', '--json'], workspace);
  assert.strictEqual(refused.code, 1);
  assert.match(parseJson(refused).error, /capture refused/);
  const after = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(after.pockets.find((p) => p.name === 'api').latestT, 1, '拒绝时不能写入');
});

test('yuan: workspace status reports index and repo-map health without verify', () => {
  const workspace = tmpProject('yuan-health');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'health seed');
  fs.mkdirSync(path.join(api.projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(api.projectDir, 'src', 'health.js'),
    'export function health() {}\n', 'utf-8');

  parseJson(runLang(['workspace', 'init', '--name', 'healthws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const cold = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(cold.health.index.present, false, JSON.stringify(cold.health));
  assert.strictEqual(cold.health.repoMap.present, false, JSON.stringify(cold.health));

  parseJson(runLang(['workspace', 'index', '--json'], workspace));
  parseJson(runLang(['map', 'update', '--json'], workspace));

  const warm = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(warm.health.index.present, true, JSON.stringify(warm.health));
  assert.strictEqual(warm.health.index.fresh, true, JSON.stringify(warm.health.index));
  assert.ok(warm.health.index.docsCount >= 1, JSON.stringify(warm.health.index));
  assert.strictEqual(warm.health.repoMap.present, true, JSON.stringify(warm.health.repoMap));
  assert.ok(warm.health.repoMap.files >= 1, JSON.stringify(warm.health.repoMap));

  addTurn(api.pocketDir, 'health drift');
  const stale = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(stale.health.index.fresh, false, '新轮次后索引必须报 stale：' + JSON.stringify(stale.health.index));

  const human = runLang(['workspace', 'status'], workspace).stdout;
  assert.match(human, /Health/);
  assert.match(human, /index: stale/);
  assert.match(human, /repo map: 2 file\(s\)/);
});

test('yuan: repo map update reuses unchanged symbols and only rescans changed files', () => {
  const workspace = tmpProject('yuan-incremental');
  const api = makePocketIn(workspace, 'api');
  fs.rmSync(path.join(api.projectDir, 'app.js'), { force: true });
  addTurn(api.pocketDir, 'map seed');
  parseJson(runLang(['workspace', 'init', '--name', 'incws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  fs.mkdirSync(path.join(api.projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(api.projectDir, 'src', 'a.js'), 'export function alpha() {}\n', 'utf-8');
  fs.writeFileSync(path.join(api.projectDir, 'src', 'b.js'), 'export function beta() {}\n', 'utf-8');

  const first = parseJson(runLang(['map', 'update', '--json'], workspace));
  assert.strictEqual(first.count, 2, JSON.stringify(first));
  assert.strictEqual(first.rescanned, 2, JSON.stringify(first));
  assert.strictEqual(first.reused, 0, JSON.stringify(first));

  const second = parseJson(runLang(['map', 'update', '--json'], workspace));
  assert.strictEqual(second.reused, 2, '未变化的文件必须复用旧符号：' + JSON.stringify(second));
  assert.strictEqual(second.rescanned, 0, JSON.stringify(second));

  fs.appendFileSync(path.join(api.projectDir, 'src', 'b.js'), 'export class Gamma {}\n', 'utf-8');
  const third = parseJson(runLang(['map', 'update', '--json'], workspace));
  assert.strictEqual(third.reused, 1, JSON.stringify(third));
  assert.strictEqual(third.rescanned, 1, JSON.stringify(third));

  const view = parseJson(runLang(['map', 'view', '--json'], workspace));
  const b = view.rows.find((row) => row.path === 'api/src/b.js');
  assert.deepStrictEqual(b.symbols.sort(), ['Gamma', 'beta']);

  const verify = parseJson(runLang(['map', 'verify', '--json'], workspace));
  assert.strictEqual(verify.ok, true, JSON.stringify(verify));
});

test('yuan: consolidate reports duplicates that span pockets and never auto-removes them', () => {
  const workspace = tmpProject('yuan-cross');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api seed');
  addTurn(web.pocketDir, 'web seed');

  for (const pocket of [api.pocketDir, web.pocketDir]) {
    writer.addDecision(pocket, { title: 'Use JWT', decision: 'JWT for API auth' });
    writer.addRequirement(pocket, { text: '支持 token 刷新' });
    writer.updatePreferences(pocket, { key: 'reviewer', value: 'alice' });
  }
  writer.updatePreferences(api.pocketDir, { key: 'style', value: 'tabs' });
  writer.updatePreferences(web.pocketDir, { key: 'style', value: 'spaces' });

  parseJson(runLang(['workspace', 'init', '--name', 'crossws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const before = {
    api: fs.readFileSync(path.join(api.pocketDir, 'decisions.md'), 'utf-8'),
    web: fs.readFileSync(path.join(web.pocketDir, 'decisions.md'), 'utf-8'),
  };

  const plan = parseJson(runLang(['consolidate', '--json'], workspace));
  assert.strictEqual(plan.totals.crossPocketAdrGroups, 1, JSON.stringify(plan.totals));
  assert.strictEqual(plan.totals.crossPocketRequirementGroups, 1, JSON.stringify(plan.totals));
  assert.strictEqual(plan.totals.crossPocketPreferenceDuplicates, 1, JSON.stringify(plan.totals));
  assert.strictEqual(plan.totals.crossPocketPreferenceConflicts, 1, JSON.stringify(plan.totals));
  assert.deepStrictEqual(plan.crossPocket.adrs.groups[0].pockets, ['api', 'web']);
  assert.strictEqual(plan.crossPocket.adrs.groups[0].conflict, false, JSON.stringify(plan.crossPocket.adrs));
  assert.deepStrictEqual(plan.crossPocket.preferences.conflicts[0].pockets, ['api', 'web']);

  const applied = parseJson(runLang(['consolidate', '--apply', '--json'], workspace));
  assert.strictEqual(applied.totals.crossPocketAdrGroups, 1, 'apply 不能清掉跨口袋报告');
  assert.strictEqual(fs.readFileSync(path.join(api.pocketDir, 'decisions.md'), 'utf-8'), before.api,
    '跨口袋 ADR 永远只报告');
  assert.strictEqual(fs.readFileSync(path.join(web.pocketDir, 'decisions.md'), 'utf-8'), before.web);
  assert.match(fs.readFileSync(path.join(api.pocketDir, 'preferences.md'), 'utf-8'), /style:\s*tabs/i,
    '跨口袋偏好冲突不能自动选一个');
  assert.match(fs.readFileSync(path.join(web.pocketDir, 'preferences.md'), 'utf-8'), /style:\s*spaces/i);

  const human = runLang(['consolidate'], workspace).stdout;
  assert.match(human, /Cross-pocket/);
  assert.match(human, /cross-pocket group/);
});

test('yuan: decay --apply archives exactly the reported prefix and keeps the newest turns', () => {
  const workspace = tmpProject('yuan-decay-apply');
  const api = makePocketIn(workspace, 'api');
  for (let i = 1; i <= 5; i++) addTurn(api.pocketDir, 'old turn ' + i, { when: '2026-01-0' + i });
  parseJson(runLang(['workspace', 'init', '--name', 'decayapply', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const logPath = path.join(api.pocketDir, 'log.md');
  const archivePath = path.join(api.pocketDir, 'log-archive.md');
  const options = ['--today', '2026-06-01', '--max-age-days', '90', '--keep-last', '2', '--min-turns', '1'];

  const plan = parseJson(runLang(['decay', ...options, '--json'], workspace));
  assert.strictEqual(plan.mode, 'plan');
  assert.strictEqual(plan.totals.archiveCandidates, 3, JSON.stringify(plan.totals));
  assert.strictEqual(plan.totals.archivedNow, 0, JSON.stringify(plan.totals));
  assert.ok(!fs.existsSync(archivePath), 'plan 不能写归档文件');

  const applied = parseJson(runLang(['decay', ...options, '--apply', '--json'], workspace));
  assert.strictEqual(applied.mode, 'apply');
  assert.strictEqual(applied.totals.archivedNow, 3, JSON.stringify(applied.totals));
  assert.strictEqual(applied.pockets[0].applied, true, JSON.stringify(applied.pockets[0]));
  assert.strictEqual(applied.ok, true, JSON.stringify(applied));

  const log = fs.readFileSync(logPath, 'utf-8');
  assert.ok(!/## T1 ·/.test(log) && !/## T3 ·/.test(log), log);
  assert.ok(/## T4 ·/.test(log) && /## T5 ·/.test(log), log);
  const archive = fs.readFileSync(archivePath, 'utf-8');
  assert.ok(/## T1 ·/.test(archive) && /## T3 ·/.test(archive), archive);
  assert.ok(!/## T4 ·/.test(archive), archive);

  const again = parseJson(runLang(['decay', ...options, '--apply', '--json'], workspace));
  assert.strictEqual(again.totals.archivedNow, 0, '已归档的轮次不能被二次归档：' + JSON.stringify(again.totals));
});

test('yuan: context facts and repo map lines name their pocket', () => {
  const workspace = tmpProject('yuan-sources');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'source needle', { when: '2026-11-02' });
  addTurn(web.pocketDir, 'web turn', { when: '2026-11-02' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });
  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });
  writer.updateState(api.pocketDir, { summary: '登录已通', nextStep: '补 token 刷新' });
  fs.mkdirSync(path.join(api.projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(api.projectDir, 'src', 'login.js'), 'export function login() {}\n', 'utf-8');

  parseJson(runLang(['workspace', 'init', '--name', 'srcws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));
  parseJson(runLang(['map', 'update', '--json'], workspace));

  const built = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'needle', '--json',
  ], workspace));

  assert.ok(built.content.includes('api — State: 登录已通'), built.content);
  assert.ok(built.content.includes('api:R1 — 支持 token 刷新'), built.content);
  assert.ok(built.content.includes('api:ADR-1 — Use JWT'), built.content);
  assert.ok(built.content.includes('api:T1 — source needle'), built.content);
  assert.ok(built.content.includes('web:T1 — web turn'), built.content);
  assert.ok(built.content.includes('[api] api/src/login.js'), built.content);
  assert.ok(built.content.includes('api:T1 [T] source needle'), built.content);
});

test('yuan: capture accepts gh PR / CI summaries and validates the source choice', () => {
  const pr = capture.summarizePrJson(JSON.stringify({
    number: 42,
    title: 'Fix login redirect',
    body: '- Preserve the returnTo query\n- Add regression test',
    url: 'https://github.com/acme/app/pull/42',
    state: 'MERGED',
  }));
  assert.strictEqual(pr.gist, 'PR #42 · Fix login redirect (merged)');
  assert.strictEqual(pr.url, 'https://github.com/acme/app/pull/42');
  assert.match(pr.text, /Preserve the returnTo query/);

  const log = [
    '2026-11-22T10:00:00.1234567Z ##[group]Run npm test',
    '2026-11-22T10:00:01.1234567Z FAIL src/login.test.js',
    '2026-11-22T10:00:02.1234567Z   expected 200, got 500',
    '',
  ].join('\n');
  const failures = capture.extractFailureLines(log);
  assert.deepStrictEqual(failures, ['FAIL src/login.test.js', 'expected 200, got 500'], JSON.stringify(failures));

  const run = capture.summarizeRunOutput(JSON.stringify({
    workflowName: 'CI',
    displayTitle: 'fix: login redirect',
    conclusion: 'failure',
    url: 'https://github.com/acme/app/actions/runs/7',
    headBranch: 'fix-login',
  }), log);
  assert.strictEqual(run.gist, 'CI · fix: login redirect (failure)');
  assert.strictEqual(run.url, 'https://github.com/acme/app/actions/runs/7');
  assert.match(run.text, /- FAIL src\/login\.test\.js/);

  const workspace = tmpProject('yuan-capture-gh');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'capture seed');
  parseJson(runLang(['workspace', 'init', '--name', 'ghws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const noSource = runLang(['capture', '--pocket', 'api', '--json'], workspace);
  assert.strictEqual(noSource.code, 1);
  assert.match(parseJson(noSource).error, /one source/);

  const both = runLang(['capture', 'pr.md', '--pr', '42', '--pocket', 'api', '--json'], workspace);
  assert.strictEqual(both.code, 1);
  assert.match(parseJson(both).error, /only one source/);

  const emptyPr = runLang(['capture', '--pr', '--pocket', 'api', '--json'], workspace);
  assert.strictEqual(emptyPr.code, 1);
  assert.match(parseJson(emptyPr).error, /--pr needs a value/);
});

test('yuan: MCP exposes the workspace tools and serves status over stdio', () => {
  const workspace = tmpProject('yuan-mcp');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'mcp seed');
  parseJson(runLang(['workspace', 'init', '--name', 'mcpws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'context_pocket_workspace', arguments: { action: 'status' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'context_pocket_workspace', arguments: { action: 'index' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'context_pocket_review', arguments: { check: true, pockets: 'api' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'context_pocket_pocket_status', arguments: { pocket: 'api' } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'context_pocket_workspace', arguments: {
      action: 'add', name: 'worker', path: path.join(workspace, 'worker'), bootstrap: true, language: 'en',
    } } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'context_pocket_pocket_status', arguments: { pocket: 'worker' } } },
  ];
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.strictEqual(messages[0].result.serverInfo.name, 'context-pocket-yuan');
  const tools = messages[1].result.tools.map((t) => t.name).sort();
  const workspaceTools = [
    'context_pocket_audit',
    'context_pocket_capture',
    'context_pocket_consolidate',
    'context_pocket_context',
    'context_pocket_decay',
    'context_pocket_forget',
    'context_pocket_frame',
    'context_pocket_map',
    'context_pocket_merge',
    'context_pocket_recap',
    'context_pocket_review',
    'context_pocket_workspace',
  ];
  assert.strictEqual(tools.length, 55, 'Yuan MCP 应同时暴露工作区工具与完整 Quan pocket 命令集');
  for (const tool of workspaceTools) assert.ok(tools.includes(tool), '缺少工作区工具 ' + tool);
  assert.ok(tools.includes('context_pocket_pocket_pack'));
  assert.ok(tools.includes('context_pocket_pocket_policy'));
  assert.ok(tools.includes('context_pocket_pocket_scenario'));
  assert.strictEqual(new Set(tools).size, tools.length, 'MCP tool names must be unique');
  const workspaceTool = messages[1].result.tools.find((tool) => tool.name === 'context_pocket_workspace');
  assert.ok(workspaceTool.inputSchema.properties.bootstrap, 'workspace MCP add must expose optional pocket bootstrap');
  const pocketTool = messages[1].result.tools.find((tool) => tool.name === 'context_pocket_pocket_status');
  assert.deepStrictEqual(pocketTool.inputSchema.required, ['pocket']);
  const status = JSON.parse(messages[2].result.content[0].text);
  assert.strictEqual(status.pockets[0].name, 'api');
  assert.strictEqual(status.health.index.present, false, 'status 必须同时带缓存健康摘要：' + JSON.stringify(status.health));
  assert.strictEqual(status.health.repoMap.present, false, JSON.stringify(status.health));
  const index = JSON.parse(messages[3].result.content[0].text);
  assert.ok(index.docsCount >= 1, 'MCP action=index 应返回索引计数：' + JSON.stringify(index));
  const review = JSON.parse(messages[4].result.content[0].text);
  assert.strictEqual(review.ok, true, JSON.stringify(review));
  assert.strictEqual(review.pockets[0].quality.ok, true);
  const pocketStatus = JSON.parse(messages[5].result.content[0].text);
  assert.strictEqual(pocketStatus.ok, true, JSON.stringify(pocketStatus));
  const added = JSON.parse(messages[6].result.content[0].text);
  assert.strictEqual(added.name, 'worker');
  const bootstrappedStatus = JSON.parse(messages[7].result.content[0].text);
  assert.strictEqual(bootstrappedStatus.ok, true, JSON.stringify(bootstrappedStatus));
  assert.ok(fs.existsSync(path.join(workspace, 'worker', 'ContextPocket', 'log.md')));
});

test('yuan: context --expand follows cross-pocket x-refs and caches the workspace graph', () => {
  const workspace = tmpProject('yuan-graph');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api calls web', {
    when: '2026-11-02',
    action: ['Changed src/api.js — depends on web:T1'],
  });
  addTurn(web.pocketDir, 'web endpoint', { when: '2026-11-01' });
  addTurn(web.pocketDir, 'web followup one', { when: '2026-11-03' });
  addTurn(web.pocketDir, 'web followup two', { when: '2026-11-04' });
  addTurn(web.pocketDir, 'web followup three', { when: '2026-11-05' });

  parseJson(runLang(['workspace', 'init', '--name', 'graphws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const cachePath = path.join(workspace, '.contextpocket', 'workspace-graph.json');
  const plain = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls', '--json',
  ], workspace));
  assert.ok(!plain.content.includes('### Graph'), '默认 expand=0 不出现 Graph 段：' + plain.content);
  assert.strictEqual(plain.sources.graph.enabled, false);
  assert.ok(!fs.existsSync(cachePath), '默认 context build 不能创建图缓存');

  const plainExplain = parseJson(runLang([
    'context', 'explain', '--max-tokens', '50000', '--query', 'calls', '--json',
  ], workspace));
  assert.strictEqual(plainExplain.sections.related.graph.enabled, false);
  assert.ok(!plainExplain.content.includes('· graph '), '默认 explain 不出现 graph 行：' + plainExplain.content);
  assert.ok(!fs.existsSync(cachePath), '默认 context explain 不能创建图缓存');

  const expanded = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls', '--expand', '1', '--json',
  ], workspace));
  assert.strictEqual(expanded.sources.graph.enabled, true, JSON.stringify(expanded.sources));
  assert.ok(expanded.sources.graph.neighbors >= 1, JSON.stringify(expanded.sources.graph));
  assert.ok(expanded.sources.graph.crossPocketEdges >= 1, JSON.stringify(expanded.sources.graph));
  assert.ok(expanded.content.includes('### Graph'), expanded.content);
  // 收编后 id 是 v4 形态：pocket:event:T<n>。测试锁住形态，防止静默回退。
  assert.ok(expanded.content.includes('- web:event:T1 · web endpoint (1 hop, cross)'), expanded.content);
  assert.ok(expanded.content.includes('Path: api:event:T1 → x-ref → web:event:T1 [api:event:T1 · 2026-11-02]'),
    expanded.content);

  assert.ok(fs.existsSync(cachePath), '--expand 必须建立工作区图缓存');
  const expandedExplain = parseJson(runLang([
    'context', 'explain', '--max-tokens', '50000', '--query', 'calls', '--expand', '1', '--json',
  ], workspace));
  assert.strictEqual(expandedExplain.sections.related.graph.enabled, true, JSON.stringify(expandedExplain.sections.related));
  assert.ok(expandedExplain.content.includes('· graph '), expandedExplain.content);

  const tight = parseJson(runLang([
    'context', 'build', '--max-tokens', '120', '--query', 'calls', '--expand', '1', '--json',
  ], workspace));
  assert.ok(tight.trimmed.includes('Related'), JSON.stringify(tight.trimmed));
  assert.ok(!tight.content.includes('### Graph'), 'Graph 必须随 Related 一起被裁掉：' + tight.content);
  const cache = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
  assert.strictEqual(cache.version, 'workspace-graph/v6');
  assert.deepStrictEqual(cache.pockets.api.crossRefs, [
    { fromT: 1, toPocket: 'web', toT: 1, date: '2026-11-02' },
  ]);
  assert.ok(cache.edges.some((edge) => edge.type === 'x-ref'
    && edge.from === 'api:event:T1' && edge.to === 'web:event:T1'), JSON.stringify(cache.edges));
  // 两层必须可分辨：规范层参与图根，注记层不参与。
  assert.ok(cache.nodes.every((node) => node.layer === 'canonical' || node.layer === 'annotation'),
    '每个节点都要声明自己在哪一层');

  const status = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(status.health.graph.present, true, JSON.stringify(status.health));
  assert.strictEqual(status.health.graph.fresh, true, JSON.stringify(status.health.graph));
  assert.ok(status.health.graph.crossPocketEdges >= 1, JSON.stringify(status.health.graph));
  assert.match(runLang(['workspace', 'status'], workspace).stdout, /graph: fresh/);

  const audit = parseJson(runLang(['audit', '--json'], workspace));
  assert.strictEqual(audit.health.graph.present, true, JSON.stringify(audit.health));
  assert.ok(audit.totals.crossPocketEdges >= 1, JSON.stringify(audit.totals));
  assert.ok(audit.content.includes('- graph: fresh'), audit.content);

  const before = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls',
    '--expand', '1', '--as-of', '2026-10-31', '--json',
  ], workspace));
  assert.strictEqual(before.sources.graph.asOf, '2026-10-31');
  assert.ok(!before.content.includes('web:event:T1'), 'as-of 之前的节点不能出现：' + before.content);

  const atRef = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls',
    '--expand', '1', '--as-of', 'web:T2', '--json',
  ], workspace));
  assert.strictEqual(atRef.sources.graph.asOf, '2026-11-03', 'pocket:Tn 必须用该轮 WHEN 解析');
  assert.ok(atRef.content.includes('web:event:T1'), atRef.content);

  const asOfOnly = runLang(['context', 'build', '--as-of', '2026-11-02', '--json'], workspace);
  assert.strictEqual(asOfOnly.code, 1);
  assert.match(parseJson(asOfOnly).error, /requires --expand/);

  const badDepth = runLang(['context', 'build', '--expand', '3', '--json'], workspace);
  assert.strictEqual(badDepth.code, 1);
  assert.match(parseJson(badDepth).error, /must be 1 or 2/);

  const bareDepth = runLang(['context', 'build', '--expand', '--json'], workspace);
  assert.strictEqual(bareDepth.code, 1);
  assert.match(parseJson(bareDepth).error, /needs a depth/);

  const badAsOf = runLang(['context', 'build', '--expand', '1', '--as-of', 'nope', '--json'], workspace);
  assert.strictEqual(badAsOf.code, 1);
  assert.match(parseJson(badAsOf).error, /YYYY-MM-DD or pocket:Tn/);

  addTurn(web.pocketDir, 'web drift', { when: '2026-11-06' });
  const stale = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(stale.health.graph.fresh, false, '源文件变化后图必须报 stale：' + JSON.stringify(stale.health.graph));

  const refreshed = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls', '--expand', '1', '--json',
  ], workspace));
  assert.ok(refreshed.content.includes('### Graph'), refreshed.content);
  const freshAgain = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(freshAgain.health.graph.fresh, true, JSON.stringify(freshAgain.health.graph));

  const workspaceGraph = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  const corrupted = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
  const claimId = 'web:claim:forbidden-target';
  corrupted.nodes.push({ id: claimId, type: 'Claim' });
  const xRef = corrupted.edges.find((edge) => edge.type === 'x-ref');
  assert.ok(xRef, 'fixture must contain an x-ref edge');
  xRef.to = claimId;
  fs.writeFileSync(cachePath, JSON.stringify(corrupted));
  assert.strictEqual(workspaceGraph.readWorkspaceGraph(workspace), null,
    'cached x-ref edges must not target Claim nodes');

  const recovered = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'calls', '--expand', '1', '--json',
  ], workspace));
  assert.ok(recovered.content.includes('### Graph'), recovered.content);
  const repaired = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
  assert.ok(repaired.edges.some((edge) => edge.type === 'x-ref' && edge.to === 'web:event:T1'),
    'invalid cache must rebuild its valid Event target');
});

test('yuan: workspace graph rebuilds only changed pockets and counts dangling refs', () => {
  const workspace = tmpProject('yuan-graph-inc');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api points at web', {
    when: '2026-11-02',
    action: ['depends on web:T1'],
  });
  addTurn(web.pocketDir, 'web target', { when: '2026-11-02' });

  parseJson(runLang(['workspace', 'init', '--name', 'graphinc', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));

  const first = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(first.cacheStatus, 'rebuilt');
  assert.deepStrictEqual(first.rebuiltPockets, ['api', 'web']);
  assert.strictEqual(first.stats.crossPocketEdges, 1, JSON.stringify(first.stats));
  assert.strictEqual(first.stats.danglingCrossRefs, 0, JSON.stringify(first.stats));

  const second = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(second.cacheStatus, 'fresh');
  assert.deepStrictEqual(second.rebuiltPockets, []);

  addTurn(web.pocketDir, 'web second', { when: '2026-11-03' });
  const third = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(third.cacheStatus, 'partial');
  assert.deepStrictEqual(third.rebuiltPockets, ['web'], '只重建签名变化的口袋');
  assert.strictEqual(third.stats.crossPocketEdges, 1, '跨口袋边用缓存 crossRefs 重算');

  addTurn(api.pocketDir, 'api missing target', {
    when: '2026-11-04',
    action: ['depends on web:T99'],
  });
  const fourth = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(fourth.stats.danglingCrossRefs, 1, JSON.stringify(fourth.stats));
  assert.strictEqual(fourth.stats.crossPocketEdges, 1, JSON.stringify(fourth.stats));

  const inspected = wg.inspectWorkspaceGraph(workspace);
  assert.strictEqual(inspected.present, true);
  assert.strictEqual(inspected.fresh, true, JSON.stringify(inspected));
  assert.strictEqual(inspected.danglingCrossRefs, 1, JSON.stringify(inspected));

  const forced = wg.ensureWorkspaceGraph(workspace, { force: true });
  assert.strictEqual(forced.cacheStatus, 'rebuilt');
  assert.deepStrictEqual(forced.rebuiltPockets, ['api', 'web']);
});

test('yuan: pocketSignature hashes source content, not mtime or size', () => {
  const workspace = tmpProject('yuan-sig');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'sig turn', { when: '2026-11-02', tags: ['auth'] });

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  const logPath = path.join(api.pocketDir, 'log.md');

  const FIXED = new Date('2026-11-02T00:00:00.000Z');
  const beforeText = fs.readFileSync(logPath, 'utf-8');
  const afterText = beforeText.replace('[auth]', '[autx]');
  assert.notStrictEqual(afterText, beforeText, 'fixture must contain the [auth] tag header');
  assert.strictEqual(Buffer.byteLength(afterText, 'utf-8'), Buffer.byteLength(beforeText, 'utf-8'),
    'the mutation must keep the byte size identical, otherwise a size-based fence would catch it');

  fs.utimesSync(logPath, FIXED, FIXED);
  const before = wg.pocketSignature(api.pocketDir);
  const beforeStat = fs.statSync(logPath);

  fs.writeFileSync(logPath, afterText, 'utf-8');
  fs.utimesSync(logPath, FIXED, FIXED);
  const afterStat = fs.statSync(logPath);

  // 旧栅栏的两个输入都完全没变 —— 这正是它会漏掉的那种改动。
  assert.strictEqual(afterStat.size, beforeStat.size, 'size must stay identical');
  assert.strictEqual(afterStat.mtimeMs, beforeStat.mtimeMs, 'mtime must stay identical');

  const after = wg.pocketSignature(api.pocketDir);
  assert.match(before['log.md'], /^sha256:[0-9a-f]{64}$/, 'signature must be a content hash');
  assert.match(after['log.md'], /^sha256:[0-9a-f]{64}$/, 'signature must be a content hash');
  assert.notStrictEqual(after['log.md'], before['log.md'],
    'same size + same mtime but different content must change the signature');
  assert.strictEqual(after['decisions.md'], before['decisions.md'],
    'untouched source files keep their hash');
  assert.strictEqual(after['knowledge.md'], 'missing', 'missing sources stay "missing", never a fabricated hash');

  // 同一份内容再算一次，签名必须逐字相同（可复核的身份）。
  assert.deepStrictEqual(wg.pocketSignature(api.pocketDir), after);
});

test('yuan: workspace graph cache invalidates when content changes but size and mtime do not', () => {
  const workspace = tmpProject('yuan-graph-fence');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'fence turn', { when: '2026-11-02', tags: ['auth'] });
  addTurn(web.pocketDir, 'untouched turn', { when: '2026-11-02', tags: ['auth'] });

  parseJson(runLang(['workspace', 'init', '--name', 'fence', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));

  // 把所有源文件的 mtime 钉死在同一时刻：「mtime 没变」因此是一个可断言的事实，
  // 而不是「大概没变」。
  const FIXED = new Date('2026-11-02T00:00:00.000Z');
  for (const pocket of [api, web]) {
    for (const name of wg.WORKSPACE_GRAPH_SOURCE_FILES) {
      const file = path.join(pocket.pocketDir, name);
      if (fs.existsSync(file)) fs.utimesSync(file, FIXED, FIXED);
    }
  }

  const built = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(built.cacheStatus, 'rebuilt');
  assert.ok(built.graph.nodes.some((node) => node.id === 'api:tag:auth'),
    'fixture must produce the auth tag node: ' + built.graph.nodes.map((node) => node.id).join(', '));
  assert.strictEqual(wg.ensureWorkspaceGraph(workspace).cacheStatus, 'fresh');

  const logPath = path.join(api.pocketDir, 'log.md');
  const beforeText = fs.readFileSync(logPath, 'utf-8');
  const beforeStat = fs.statSync(logPath);
  const afterText = beforeText.replace('[auth]', '[autx]');
  assert.notStrictEqual(afterText, beforeText, 'fixture must contain the [auth] tag header');

  fs.writeFileSync(logPath, afterText, 'utf-8');
  fs.utimesSync(logPath, FIXED, FIXED);
  const afterStat = fs.statSync(logPath);
  assert.strictEqual(afterStat.size, beforeStat.size, 'size must stay identical');
  assert.strictEqual(afterStat.mtimeMs, beforeStat.mtimeMs, 'mtime must stay identical');

  // 只读检查也必须看穿这次改动。
  const inspected = wg.inspectWorkspaceGraph(workspace);
  assert.strictEqual(inspected.fresh, false, 'content-hash fence must report the cache stale');
  assert.deepStrictEqual(inspected.stalePockets, ['api'], JSON.stringify(inspected));

  const rebuilt = wg.ensureWorkspaceGraph(workspace);
  assert.strictEqual(rebuilt.cacheStatus, 'partial', 'only the changed pocket may be rebuilt');
  assert.deepStrictEqual(rebuilt.rebuiltPockets, ['api'], 'web must be reused from the cache');
  const ids = rebuilt.graph.nodes.map((node) => node.id);
  assert.ok(!ids.includes('api:tag:auth'), 'the stale tag node must be gone: ' + ids.join(', '));
  assert.ok(ids.includes('api:tag:autx'), 'the new tag node must be present: ' + ids.join(', '));
  assert.ok(ids.includes('web:tag:auth'), 'the untouched pocket keeps its nodes: ' + ids.join(', '));

  // 增量结果必须与全量逐字节一致（不变量 2）。比的是序列化后的字节：
  // 缓存里的节点是 JSON 往返过的（`status: undefined` 这类键在写盘时已经消失），
  // 而全量重建的节点还带着它 —— deepStrictEqual 会把这两者判成不同，
  // 那不是增量算错了，那是两种内存形状的差别。
  const full = wg.ensureWorkspaceGraph(workspace, { force: true });
  assert.strictEqual(JSON.stringify(full.graph), JSON.stringify(rebuilt.graph),
    'incremental result must be byte-identical to the full rebuild');
  assert.strictEqual(wg.inspectWorkspaceGraph(workspace).fresh, true);
});

test('yuan: --graph-edges traverses duplicate / shared-file / tag / near derived edges', () => {
  const workspace = tmpProject('yuan-graph-derived');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api only work', {
    when: '2026-11-01',
    tags: ['auth'],
    action: ['Changed src/shared.js'],
  });
  addTurn(web.pocketDir, 'web shared work', {
    when: '2026-11-03',
    tags: ['auth'],
    action: ['Changed src/shared.js'],
  });
  addTurn(web.pocketDir, 'web recent one', { when: '2026-11-04' });
  addTurn(web.pocketDir, 'web recent two', { when: '2026-11-05' });
  addTurn(web.pocketDir, 'web recent three', { when: '2026-11-06' });

  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });
  writer.addDecision(web.pocketDir, { title: 'Use JWT', decision: 'JWT for API auth' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });
  writer.addRequirement(web.pocketDir, { text: '支持 token 刷新' });
  writer.updatePreferences(api.pocketDir, { key: 'reviewer', value: 'alice' });
  writer.updatePreferences(web.pocketDir, { key: 'reviewer', value: 'alice' });

  parseJson(runLang(['workspace', 'init', '--name', 'derivedws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  const built = wg.ensureWorkspaceGraph(workspace);
  const derived = wg.deriveWorkspaceEdges(built.graph.nodes, built.graph.edges, {
    groups: wg.GRAPH_EDGE_GROUPS.slice(),
    nearDays: 7,
  });
  assert.deepStrictEqual(derived.stats, {
    duplicateAdr: 1,
    duplicateReq: 1,
    duplicatePref: 1,
    sharedFile: 1,
    sameTag: 1,
    temporalNear: 1,
    total: 6,
    truncated: false,
  }, JSON.stringify(derived.stats));
  const types = new Set(derived.edges.map((edge) => edge.type));
  for (const type of ['duplicate-adr', 'duplicate-req', 'duplicate-pref', 'shared-file', 'same-tag', 'temporal-near']) {
    assert.ok(types.has(type), 'missing derived edge ' + type + ': ' + JSON.stringify([...types]));
  }
  assert.ok(derived.edges.every((edge) => edge.evidence === 'weak' && edge.scope === 'cross'));

  const plain = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'only', '--expand', '2', '--json',
  ], workspace));
  assert.deepStrictEqual(plain.sources.graph.edges, [], '派生边必须显式开启');
  assert.strictEqual(plain.sources.graph.derivedEdges, 0);
  assert.ok(!plain.content.includes('web:file:src/shared.js'), plain.content);
  assert.ok(!plain.content.includes('web:tag:auth'), plain.content);
  assert.ok(!plain.content.includes('web:pref:reviewer'), plain.content);
  assert.ok(!plain.content.includes('web:event:T1 · web shared work'), plain.content);

  const shared = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'only',
    '--expand', '2', '--graph-edges', 'shared-file', '--json',
  ], workspace));
  assert.deepStrictEqual(shared.sources.graph.edges, ['shared-file']);
  assert.ok(shared.sources.graph.derivedEdges >= 1, JSON.stringify(shared.sources.graph));
  assert.ok(shared.content.includes('web:file:src/shared.js'), shared.content);
  assert.ok(shared.content.includes('shared-file'), shared.content);
  assert.ok(!shared.content.includes('web:tag:auth'), shared.content);

  const nearOne = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'only',
    '--expand', '2', '--graph-edges', 'near', '--graph-near-days', '1', '--json',
  ], workspace));
  assert.strictEqual(nearOne.sources.graph.derivedEdges, 0, JSON.stringify(nearOne.sources.graph));
  assert.ok(!nearOne.content.includes('web:event:T1 · web shared work'), nearOne.content);

  const all = parseJson(runLang([
    'context', 'build', '--max-tokens', '50000', '--query', 'only',
    '--expand', '2', '--graph-edges', 'all', '--json',
  ], workspace));
  assert.deepStrictEqual(all.sources.graph.edges, ['duplicate', 'shared-file', 'tag', 'near']);
  assert.ok(all.sources.graph.derivedEdges >= 6, JSON.stringify(all.sources.graph));
  assert.ok(all.content.includes('web:file:src/shared.js'), all.content);
  assert.ok(all.content.includes('web:tag:auth'), all.content);
  assert.ok(all.content.includes('web:pref:reviewer'), all.content);
  assert.ok(all.content.includes('web:event:T1 · web shared work'), all.content);
  assert.ok(all.content.includes('same-tag'), all.content);
  assert.ok(all.content.includes('duplicate-pref'), all.content);
  assert.ok(all.content.includes('temporal-near'), all.content);

  const noExpand = runLang(['context', 'build', '--graph-edges', 'tag', '--json'], workspace);
  assert.strictEqual(noExpand.code, 1);
  assert.match(parseJson(noExpand).error, /requires --expand/);

  const unknown = runLang(['context', 'build', '--expand', '1', '--graph-edges', 'nope', '--json'], workspace);
  assert.strictEqual(unknown.code, 1);
  assert.match(parseJson(unknown).error, /unknown --graph-edges/);

  const bare = runLang(['context', 'build', '--expand', '1', '--graph-edges', '--json'], workspace);
  assert.strictEqual(bare.code, 1);
  assert.match(parseJson(bare).error, /needs a list/);

  const badDays = runLang([
    'context', 'build', '--expand', '1', '--graph-edges', 'near', '--graph-near-days', '0', '--json',
  ], workspace);
  assert.strictEqual(badDays.code, 1);
  assert.match(parseJson(badDays).error, /positive integer/);
});

test('yuan: derived edges cap hub keys to five pockets and flag truncation', () => {
  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  const nodes = [];
  for (let i = 0; i < 7; i++) {
    nodes.push({
      id: 'p' + i + ':tag:auth',
      pocket: 'p' + i,
      type: 'tag',
      rawId: 'tag:auth',
      label: 'auth',
      date: null,
    });
  }
  const derived = wg.deriveWorkspaceEdges(nodes, [], { groups: ['tag'] });
  assert.strictEqual(derived.stats.sameTag, 10, '5 个口袋两两配对 = 10 条');
  assert.strictEqual(derived.stats.truncated, true, '超过 5 个口袋必须标记截断');
  assert.ok(derived.edges.every((edge) => edge.from < edge.to));
});

test('yuan: workspace knowledge builds, applies, searches and surfaces in context/audit', () => {
  const workspace = tmpProject('yuan-knowledge');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api auth', {
    when: '2026-11-01',
    tags: ['auth'],
    action: ['Changed src/auth.js'],
    pitfalls: ['并发刷新会误判重放'],
  });
  addTurn(web.pocketDir, 'web auth', {
    when: '2026-11-02',
    tags: ['auth'],
    action: ['Changed src/auth.js'],
    pitfalls: ['并发刷新会误判重放'],
  });
  writer.addDecision(api.pocketDir, { title: 'Use JWT', decision: 'JWT for auth' });
  writer.addDecision(web.pocketDir, { title: 'Use JWT', decision: 'JWT for auth' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });
  writer.addRequirement(web.pocketDir, { text: '支持 token 刷新' });
  writer.updatePreferences(api.pocketDir, { key: 'reviewer', value: 'alice' });
  writer.updatePreferences(web.pocketDir, { key: 'reviewer', value: 'alice' });

  parseJson(runLang(['workspace', 'init', '--name', 'knowledgews', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const plan = parseJson(runLang(['workspace', 'knowledge', 'build', '--json'], workspace));
  assert.ok(plan.counts.add >= 4, JSON.stringify(plan.counts));
  assert.ok(plan.proposals.every((proposal) => proposal.sources.length >= 2), JSON.stringify(plan.proposals));
  assert.ok(!fs.existsSync(path.join(workspace, 'knowledge')), 'build must not write knowledge/');

  const applied = parseJson(runLang([
    'workspace', 'knowledge', 'apply', '--yes', '--activate', '--json',
  ], workspace));
  assert.ok(applied.added >= 4, JSON.stringify(applied));
  assert.ok(applied.activated >= 2, JSON.stringify(applied));
  assert.ok(fs.existsSync(path.join(workspace, 'knowledge', 'index.md')));

  const listed = parseJson(runLang(['workspace', 'knowledge', 'list', '--json'], workspace));
  assert.strictEqual(listed.total, applied.added, JSON.stringify(listed));
  const first = listed.results[0];
  const viewed = parseJson(runLang(['workspace', 'knowledge', 'view', first.id, '--json'], workspace));
  assert.strictEqual(viewed.note.id, first.id);
  assert.ok(viewed.note.sources.length >= 2, JSON.stringify(viewed.note));

  parseJson(runLang(['workspace', 'index', '--json'], workspace));
  const search = parseJson(runLang(['workspace', 'search', '并发', '--type', 'K', '--json'], workspace));
  assert.strictEqual(search.total, 1, JSON.stringify(search));
  assert.strictEqual(search.results[0].type, 'K');
  assert.strictEqual(search.results[0].pocket, 'kb');

  const context = parseJson(runLang(['context', 'build', '--expand', '2', '--json'], workspace));
  assert.strictEqual(context.sources.knowledge.present, true, JSON.stringify(context.sources));
  assert.ok(context.sources.knowledge.notes >= 1, JSON.stringify(context.sources.knowledge));
  assert.match(context.content, /### Knowledge/);
  assert.match(context.content, /kb:K-0001/);

  const status = parseJson(runLang(['workspace', 'status', '--json'], workspace));
  assert.strictEqual(status.health.knowledge.present, true, JSON.stringify(status.health));
  assert.strictEqual(status.health.knowledge.notes, applied.added);

  const audit = parseJson(runLang(['audit', '--json'], workspace));
  assert.strictEqual(audit.health.knowledge.notes, applied.added, JSON.stringify(audit.health));
  assert.ok(audit.totals.knowledgeNotes >= 1);

  const verified = parseJson(runLang(['workspace', 'knowledge', 'verify', '--json'], workspace));
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));
  assert.strictEqual(verified.missingSources, 0);
});

test('yuan: MCP context accepts expand/asOf and returns graph neighbors', () => {
  const workspace = tmpProject('yuan-mcp-graph');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'mcp graph needle', {
    when: '2026-11-02',
    action: ['Changed src/shared.js', 'depends on web:T1'],
  });
  addTurn(web.pocketDir, 'mcp graph target', {
    when: '2026-11-01',
    action: ['Changed src/shared.js'],
  });
  addTurn(web.pocketDir, 'mcp graph recent one', { when: '2026-11-03' });
  addTurn(web.pocketDir, 'mcp graph recent two', { when: '2026-11-04' });
  addTurn(web.pocketDir, 'mcp graph recent three', { when: '2026-11-05' });

  parseJson(runLang(['workspace', 'init', '--name', 'mcpgraph', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'context_pocket_context',
        arguments: { query: 'needle', maxTokens: 50000, expand: 1, asOf: '2026-11-03' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'context_pocket_context',
        arguments: { query: 'needle', maxTokens: 50000, expand: 2, graphEdges: 'shared-file' },
      },
    },
  ];
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const contextTool = messages[1].result.tools.find((tool) => tool.name === 'context_pocket_context');
  assert.deepStrictEqual(contextTool.inputSchema.properties.expand.enum, [1, 2]);
  assert.strictEqual(contextTool.inputSchema.properties.asOf.type, 'string');
  assert.strictEqual(contextTool.inputSchema.properties.graphEdges.type, 'string');
  assert.strictEqual(contextTool.inputSchema.properties.graphNearDays.type, 'integer');

  const context = JSON.parse(messages[2].result.content[0].text);
  assert.strictEqual(context.sources.graph.enabled, true, JSON.stringify(context.sources));
  assert.strictEqual(context.sources.graph.asOf, '2026-11-03');
  assert.ok(context.content.includes('### Graph'), context.content);
  assert.ok(context.content.includes('web:event:T1'), context.content);
});

test('yuan: MCP workspace knowledge actions list/view/verify and context includes K', () => {
  const workspace = tmpProject('yuan-mcp-knowledge');
  const api = makePocketIn(workspace, 'api');
  const web = makePocketIn(workspace, 'web');
  addTurn(api.pocketDir, 'api auth', {
    when: '2026-11-01',
    tags: ['auth'],
    action: ['Changed src/auth.js'],
    pitfalls: ['并发刷新会误判重放'],
  });
  addTurn(web.pocketDir, 'web auth', {
    when: '2026-11-02',
    tags: ['auth'],
    action: ['Changed src/auth.js'],
    pitfalls: ['并发刷新会误判重放'],
  });
  parseJson(runLang(['workspace', 'init', '--name', 'mcpkb', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], workspace));
  parseJson(runLang(['workspace', 'knowledge', 'apply', '--yes', '--activate', '--json'], workspace));

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'context_pocket_workspace',
        arguments: { action: 'knowledge', knowledgeAction: 'list' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'context_pocket_workspace',
        arguments: { action: 'knowledge', knowledgeAction: 'view', id: 'K-0001' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'context_pocket_workspace',
        arguments: { action: 'knowledge', knowledgeAction: 'verify' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'context_pocket_context',
        arguments: { maxTokens: 50000 },
      },
    },
  ];
  const child = spawnSync(process.execPath, [MCP], {
    cwd: workspace,
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 15000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const workspaceTool = messages[1].result.tools.find((tool) => tool.name === 'context_pocket_workspace');
  assert.ok(workspaceTool.inputSchema.properties.action.enum.includes('knowledge'));
  assert.deepStrictEqual(workspaceTool.inputSchema.properties.knowledgeAction.enum,
    ['build', 'apply', 'list', 'view', 'verify']);

  const listed = JSON.parse(messages[2].result.content[0].text);
  assert.strictEqual(listed.total, 1, JSON.stringify(listed));
  const viewed = JSON.parse(messages[3].result.content[0].text);
  assert.strictEqual(viewed.note.id, 'K-0001');
  const verified = JSON.parse(messages[4].result.content[0].text);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));
  const context = JSON.parse(messages[5].result.content[0].text);
  assert.strictEqual(context.sources.knowledge.present, true, JSON.stringify(context.sources));
  assert.match(context.content, /### Knowledge/);
});


test('yuan: dual run on node-graph/v5 explains every difference', () => {
  const dualrun = require(path.join(ROOT, 'scripts', 'dualrun-workspace'));
  const fixture = dualrun.makeFixture();
  let result;
  try {
    result = dualrun.report(fixture);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }

  assert.strictEqual(result.graphSchema, 'node-graph/v5');
  // 收编的判据不是「计数接近」，是「每一条差异都有解释」。
  assert.deepStrictEqual(result.alignment.unexplainedNodes, [],
    '有无法解释的节点差异：' + JSON.stringify(result.alignment.unexplainedNodes));
  assert.deepStrictEqual(result.edges.unexplained, [],
    '有无法解释的边差异：' + JSON.stringify(result.edges.unexplained));
  assert.deepStrictEqual(result.canonicalization.nodeFailures, [],
    '候选节点过不了 v4 字段表：' + JSON.stringify(result.canonicalization.nodeFailures));
  assert.deepStrictEqual(result.canonicalization.edgeFailures, [],
    '候选边过不了 v4 字段表：' + JSON.stringify(result.canonicalization.edgeFailures));

  // 规范层必须与「每口袋独立投影」逐条相同：多一个少一个都算漂移。
  assert.strictEqual(result.alignment.candidateOnly, 0,
    '规范层缺了候选侧的节点：' + JSON.stringify(result.alignment.candidateOnlyTypes));
  assert.strictEqual(result.alignment.matched, result.candidate.nodes,
    '对齐数必须等于每口袋投影的节点数：' + result.alignment.matched + ' vs ' + result.candidate.nodes);

  // 注记层必须真的被夹具覆盖，否则「无差异」只是「没测到」。
  assert.ok(result.alignment.annotationOnly >= 6,
    '注记层节点太少，夹具没覆盖 tag / pref / K：' + result.alignment.annotationOnly);
  for (const type of ['duplicate-adr', 'duplicate-req', 'duplicate-pref',
    'shared-file', 'same-tag', 'temporal-near']) {
    assert.ok(result.edges.derived.byType[type] > 0, '派生边缺组：' + type);
  }
  assert.ok(result.fixture.knowledgeNotes > 0, '夹具必须带知识笔记，K 节点与知识边才被测到');

  // correction 是最后补上的类型：没有它，「SCHEMA_NODE_TYPES 里每个类型都有夹具」
  // 就是一句没验过的话。更正块在 v4 里是 Event + corrects 边，不是独立类型。
  assert.ok(result.candidate.nodeTypes.Event >= 9,
    '更正块必须造出一个 Event：' + JSON.stringify(result.candidate.nodeTypes));
  assert.ok((result.edges.mapped.corrects || 0) >= 1,
    '更正块必须带 corrects 边：' + JSON.stringify(result.edges.mapped));
});

test('yuan: graph seeds and as-of resolve against the id shape of the graph in hand', () => {
  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));

  // 两张同构但 id 形态不同的图：legacy 与 v4。种子必须跟着图走，不能自己拼 id。
  const legacyGraph = { nodes: [
    { id: 'api:T1', pocket: 'api', type: 'T', rawId: 'T1' },
    { id: 'api:adr:ADR-1', pocket: 'api', type: 'ADR', rawId: 'adr:ADR-1' },
    { id: 'api:req:R1', pocket: 'api', type: 'R', rawId: 'req:R1' },
    { id: 'kb:K-0001', pocket: 'kb', type: 'K', rawId: 'K-0001' },
  ] };
  const v4Graph = { nodes: [
    { id: 'api:event:T1', pocket: 'api', type: 'Event', legacyId: 'T1' },
    { id: 'api:event:adr:ADR-1', pocket: 'api', type: 'Event', legacyId: 'adr:ADR-1' },
    { id: 'api:event:req:R1', pocket: 'api', type: 'Event', legacyId: 'req:R1' },
    { id: 'kb:K-0001', pocket: 'kb', type: 'K', rawId: 'K-0001' },
  ] };

  const rows = [
    { pocket: 'api', id: 'T1', type: 'T' },
    { pocket: 'api', id: 'ADR-1', type: 'ADR' },
    { pocket: 'api', id: 'R1', type: 'R' },
    { pocket: 'api', id: 'K-0001', type: 'K' },
  ];
  assert.deepStrictEqual(wg.seedIdsFromSearch(rows, legacyGraph),
    ['api:T1', 'api:adr:ADR-1', 'api:req:R1', 'kb:K-0001']);
  assert.deepStrictEqual(wg.seedIdsFromSearch(rows, v4Graph),
    ['api:event:T1', 'api:event:adr:ADR-1', 'api:event:req:R1', 'kb:K-0001'],
    'v4 图上的种子必须落在 event: 节点上，否则 --expand 会静默变空');

  const status = { pockets: [{
    ok: true, name: 'api',
    recent: [{ id: 1 }], openRequirementTexts: [{ id: 1 }], adrTitles: [{ id: 1 }],
  }] };
  assert.deepStrictEqual(wg.seedIdsFromStatus(status, legacyGraph),
    ['api:T1', 'api:req:R1', 'api:adr:ADR-1']);
  assert.deepStrictEqual(wg.seedIdsFromStatus(status, v4Graph),
    ['api:event:T1', 'api:event:req:R1', 'api:event:adr:ADR-1']);

  // 图里没有的节点：退回 legacy 形态（查不到等于空，绝不会错指到别的节点）。
  assert.deepStrictEqual(wg.seedIdsFromSearch([{ pocket: 'web', id: 'T9', type: 'T' }], v4Graph),
    ['web:T9']);

  // 知识来源：输入的两种形态都认，输出跟着正在构建的那张图。
  assert.strictEqual(wg.knowledgeSourceNodeId('api:T5'), 'api:T5');
  assert.strictEqual(wg.knowledgeSourceNodeId('api:event:T5'), 'api:T5');
  assert.strictEqual(wg.knowledgeSourceNodeId('api:T5', 'v4'), 'api:event:T5');
  assert.strictEqual(wg.knowledgeSourceNodeId('api:event:T5', 'v4'), 'api:event:T5');
  assert.strictEqual(wg.knowledgeSourceNodeId('api:ADR-2', 'v4'), 'api:event:adr:ADR-2');
  assert.strictEqual(wg.knowledgeSourceNodeId('api:file:src/a.js', 'v4'), 'api:file:src/a.js');
  assert.strictEqual(wg.knowledgeSourceNodeId('nonsense'), null);
});

test('yuan: --as-of accepts both legacy and v4 turn ids', () => {
  const workspace = tmpProject('yuan-asof-shapes');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'asof turn', { when: '2026-11-02' });
  parseJson(runLang(['workspace', 'init', '--name', 'asofws', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  assert.strictEqual(wg.resolveAsOfDate(workspace, 'api:T1'), '2026-11-02');
  assert.strictEqual(wg.resolveAsOfDate(workspace, 'api:event:T1'), '2026-11-02',
    '收编后 id 变成 api:event:T1，--as-of 不能因此失效');
  assert.strictEqual(wg.resolveAsOfDate(workspace, '2026-11-02'), '2026-11-02');
  assert.throws(() => wg.resolveAsOfDate(workspace, 'api:T99'), /not found/);
  assert.throws(() => wg.resolveAsOfDate(workspace, 'nope'), /--as-of must be/);
});

test('yuan: the workspace graph is a v5 projection and no longer derives the legacy vocabulary', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lang', 'lib', 'workspace-graph.js'), 'utf8');
  // 收编的唯一硬判据：这两条 require 必须消失。用源码级锁，而不是「我记得删了」。
  assert.ok(!/require\(['"]\.\/workspace['"]\)[^\n]*parsePocketAll/.test(source)
    && !/parsePocketAll/.test(source), 'workspace-graph.js 仍在用 parsePocketAll');
  assert.ok(!/deriveLinks/.test(source), 'workspace-graph.js 仍在用 deriveLinks');
  // legacy 限定函数与 legacy 词汇表也必须一起消失，否则只是把 require 藏起来了。
  assert.ok(!/function qualifyNode\b/.test(source), 'qualifyNode 未删除');
  assert.ok(!/function qualifyEdge\b/.test(source), 'qualifyEdge 未删除');
  assert.ok(!/function buildPreferenceNodes\b/.test(source), 'buildPreferenceNodes 未删除');
  assert.ok(!/const NODE_TYPE = \{/.test(source), 'legacy NODE_TYPE 映射表未删除');
  // 规范层必须来自 v5 投影，不是自己再派生一套。
  assert.match(source, /createSnapshot\(/, '规范层必须走 createSnapshot().nodeGraph');
  assert.match(source, /expandByDate/, '遍历必须复用 graph-core 的 expandByDate');

  const nodeGraph = fs.readFileSync(path.join(ROOT, 'lang', 'lib', 'node-graph.js'), 'utf8');
  // 两张图不许各自实现遍历：这两个文件里都不该出现 BFS 循环。
  for (const [name, text] of [['workspace-graph.js', source], ['node-graph.js', nodeGraph]]) {
    assert.ok(!/\bqueue\.push\(/.test(text), name + ' 里有自己的 BFS 队列');
    assert.ok(!/visited\.has\(/.test(text), name + ' 里有自己的访问集合');
  }
});

test('yuan: every mapping row in GRAPH-SCHEMAS has a witness in the built graph', () => {
  const workspace = tmpProject('yuan-mapping-rows');
  const api = makePocketIn(workspace, 'api');
  addTurn(api.pocketDir, 'mapping seed', {
    when: '2026-11-01', tags: ['arch'], action: ['Changed src/a.js'],
  });
  writer.addDecision(api.pocketDir, { title: '用倒排索引', decision: '倒排索引优先' });
  writer.addRequirement(api.pocketDir, { text: '支持 token 刷新' });
  writer.updatePreferences(api.pocketDir, { key: 'language', value: '中文' });
  writer.updateIndexPrefCount(api.pocketDir);
  parseJson(runLang(['workspace', 'init', '--name', 'mapping', '--json'], workspace));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], workspace));

  const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
  const graph = wg.ensureWorkspaceGraph(workspace).graph;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const canonical = graph.nodes.filter((node) => node.layer === 'canonical');

  // 规范层：T / ADR / R → Event，file → File，另加 Evidence。
  const turn = byId.get('api:event:T1');
  assert.ok(turn, 'T 必须映射成 api:event:T1');
  assert.strictEqual(turn.type, 'Event');
  assert.strictEqual(turn.legacyId, 'T1');
  assert.strictEqual(turn.date, '2026-11-01', 'Event 的可读日期来自 WHEN');

  const adr = byId.get('api:event:adr:ADR-1');
  assert.ok(adr, 'ADR 必须映射成 api:event:adr:ADR-1');
  assert.strictEqual(adr.type, 'Event');
  assert.strictEqual(adr.legacyId, 'adr:ADR-1');
  assert.strictEqual(adr.legacyType, 'decision');

  const req = byId.get('api:event:req:R1');
  assert.ok(req, '需求必须映射成 api:event:req:R1');
  assert.strictEqual(req.legacyType, 'requirement');

  const file = byId.get('api:file:src/a.js');
  assert.ok(file, 'file 必须映射成同形 id');
  assert.strictEqual(file.type, 'File');
  assert.strictEqual(file.legacyId, 'file:src/a.js');

  const evidence = canonical.filter((node) => node.type === 'Evidence');
  assert.ok(evidence.length > 0, '每个源文档必须有 Evidence 节点');

  // Claim：内容哈希 id，靠 provenance.node 回到来源 Event。
  const claim = canonical.find((node) => node.type === 'Claim' && node.provenance
    && node.provenance.node === 'adr:ADR-1');
  assert.ok(claim, 'ADR 必须产出一条 Claim');
  assert.strictEqual(claim.legacyId, null, 'Claim 没有 legacyId（id 是内容哈希）');

  // 边：modifies → affects；Event → Claim 是 supports。
  assert.ok(graph.edges.some((edge) => edge.type === 'affects'
    && edge.from === 'api:event:T1' && edge.to === 'api:file:src/a.js'), 'modifies 必须改名为 affects');
  assert.ok(graph.edges.some((edge) => edge.type === 'supports'
    && edge.from === 'api:event:adr:ADR-1' && edge.to === claim.id), 'Event → Claim 必须是 supports');

  // 注记层：tag / pref 存在但不在规范层；K 由工作区知识库产生（此夹具没有）。
  const tag = byId.get('api:tag:arch');
  assert.ok(tag, 'tag 节点必须存在（检索要用）');
  assert.strictEqual(tag.layer, 'annotation');
  const pref = byId.get('api:pref:language');
  assert.ok(pref, 'pref 节点必须存在');
  assert.strictEqual(pref.layer, 'annotation');
  assert.strictEqual(pref.prefValue, '中文');
  assert.ok(graph.edges.some((edge) => edge.type === 'updated-in'
    && edge.from === 'api:pref:language' && edge.to === 'api:event:T1'),
  'pref 的 updated-in 必须指向 v4 形态的 Event');

  // 「不产生该类节点」：规范层里一个注记类型都不许有。
  const allowed = new Set(['Event', 'Claim', 'Evidence', 'File']);
  for (const node of canonical) {
    assert.ok(allowed.has(node.type), '规范层出现注记类型：' + node.type + ' (' + node.id + ')');
  }
});
