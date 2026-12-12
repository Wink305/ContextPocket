'use strict';

/**
 * capability 兼容面测试
 *
 * 3.9 的硬约束是 `Yuan = Quan 全量能力 + Workspace 能力`（PLAN-3.9 §0）。这条约束在
 * M0 必须先有一条**可复跑的基线**，否则 M4 加完工作区路由就没法证明「没有削减 Quan」。
 *
 * 这里锁三层：
 *   1. 三个版本的命令名 / MCP 工具名与 `fixtures/capability/capability.json` 一致；
 *   2. Yuan 按 `context_pocket_<x>` → `context_pocket_pocket_<x>` 的规则覆盖 Quan 全部工具；
 *   3. `edition.json` 声明的 commands / tools 计数与实测一致。
 *
 * 只比名字，不比 summary：措辞会随文档打磨反复变，名字才是兼容面。
 * 改了命令 / 工具就必须同步改 fixture 与 `edition.json` —— 那是本版真实的对外变更，
 * 不是测试噪音。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { assert, test, ROOT } = require('./harness');

const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'capability', 'capability.json'), 'utf8'));

const EDITIONS = [
  { key: 'quan', manifest: 'edition.json', cli: path.join('bin', 'context-pocket.js'), mcp: 'mcp-server.js' },
  { key: 'xi', manifest: path.join('lite', 'edition.json'), cli: path.join('lite', 'bin', 'context-pocket-lite.js'), mcp: path.join('lite', 'mcp-server-lite.js') },
  { key: 'yuan', manifest: path.join('lang', 'edition.json'), cli: path.join('lang', 'bin', 'context-pocket-yuan.js'), mcp: path.join('lang', 'mcp-server-yuan.js') },
];

let cached = null;

/** 起六个子进程代价不小，整套测试共用一份快照。 */
function snapshot() {
  if (cached) return cached;
  const out = {};
  for (const edition of EDITIONS) {
    const helpResult = spawnSync(process.execPath, [path.join(ROOT, edition.cli), 'help', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.strictEqual(helpResult.status, 0, edition.key + ' help --json exited ' + helpResult.status + ': ' + helpResult.stderr);
    const help = JSON.parse(helpResult.stdout);
    const commands = [];
    for (const group of help.groups) {
      for (const entry of group.commands) commands.push(entry.command);
    }

    const input = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'capability-test', version: '1' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      '',
    ].join('\n');
    const mcpResult = spawnSync(process.execPath, [path.join(ROOT, edition.mcp)], {
      cwd: ROOT,
      input,
      encoding: 'utf8',
      timeout: 30000,
    });
    let tools = null;
    for (const line of String(mcpResult.stdout || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (message.result && message.result.tools) tools = message.result.tools.map((tool) => tool.name);
    }
    assert.ok(tools, edition.key + ' tools/list returned no tool list: ' + mcpResult.stderr);

    out[edition.key] = { commands: commands.sort(), tools: tools.sort() };
  }
  cached = out;
  return cached;
}

test('capability: every edition still exposes exactly the commands and tools in the frozen list', () => {
  const live = snapshot();
  for (const edition of EDITIONS) {
    assert.deepStrictEqual(live[edition.key].commands, FIXTURE.editions[edition.key].commands,
      edition.key + ' command surface drifted from fixtures/capability/capability.json');
    assert.deepStrictEqual(live[edition.key].tools, FIXTURE.editions[edition.key].tools,
      edition.key + ' MCP tool surface drifted from fixtures/capability/capability.json');
  }
});

test('capability: edition.json counts match the measured surface', () => {
  const live = snapshot();
  for (const edition of EDITIONS) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, edition.manifest), 'utf8'));
    assert.strictEqual(live[edition.key].commands.length, manifest.commands,
      edition.key + ' edition.json claims ' + manifest.commands + ' commands, measured ' + live[edition.key].commands.length);
    assert.strictEqual(live[edition.key].tools.length, manifest.tools,
      edition.key + ' edition.json claims ' + manifest.tools + ' tools, measured ' + live[edition.key].tools.length);
  }
});

test('capability: Yuan inherits every Quan tool through the pocket_ naming rule', () => {
  const live = snapshot();
  const quanTools = live.quan.tools;
  const yuanTools = live.yuan.tools;
  const uncovered = quanTools.filter((name) => yuanTools.indexOf(name.replace('context_pocket_', 'context_pocket_pocket_')) === -1);
  assert.deepStrictEqual(uncovered, [], 'Yuan is missing Quan tools: ' + uncovered.join(', '));
  assert.deepStrictEqual(FIXTURE.yuanRule.uncovered, [], 'the frozen list itself records gaps — fix it before trusting this test');

  const workspaceOnly = yuanTools.filter((name) => name.indexOf('context_pocket_pocket_') !== 0);
  assert.deepStrictEqual(workspaceOnly, FIXTURE.yuanRule.workspaceOnly,
    'Yuan workspace-level tools drifted: adding or removing one changes what "Yuan = Quan + workspace" means');
  assert.strictEqual(yuanTools.length, quanTools.length + workspaceOnly.length,
    'Yuan tool count must be exactly Quan tools + workspace-level tools');
});

test('capability: Xi stays a strict subset of the Quan tool vocabulary', () => {
  const live = snapshot();
  const quanTools = live.quan.tools;
  const unknown = live.xi.tools.filter((name) => quanTools.indexOf(name) === -1);
  assert.deepStrictEqual(unknown, [],
    'Xi tools must reuse Quan names, not invent a parallel vocabulary: ' + unknown.join(', '));
  assert.ok(live.xi.tools.length < live.quan.tools.length,
    'Xi must stay smaller than Quan — it is the zero-cache reference edition, not a second Quan');
});
