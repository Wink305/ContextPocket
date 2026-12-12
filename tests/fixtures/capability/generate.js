'use strict';

/**
 * capability 清单生成器（一次性工具，不在测试套件里跑）。
 *
 * 用法：`node tests/fixtures/capability/generate.js`
 *
 * 3.9 M0 的「导出 Quan capability 清单，建立 Yuan 单口袋对照基线」就落在这个文件上。
 * 它只记录**命令名与工具名**这两层对外契约，不记录 summary / description：
 * 措辞会随文档打磨反复变，名字才是兼容面。
 *
 * 期望值一旦冻结进 capability.json，就只能靠改 fixture 来改；改的人必须说明为什么：
 * 要么是本版确实增删了命令 / 工具（同时更新 edition.json 的 commands / tools 计数），
 * 要么是实现漂了。`tests/capability.js` 负责比对，本生成器只负责抄写。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');

const EDITIONS = [
  { key: 'quan', cli: path.join('bin', 'context-pocket.js'), mcp: 'mcp-server.js' },
  { key: 'xi', cli: path.join('lite', 'bin', 'context-pocket-lite.js'), mcp: path.join('lite', 'mcp-server-lite.js') },
  { key: 'yuan', cli: path.join('lang', 'bin', 'context-pocket-yuan.js'), mcp: path.join('lang', 'mcp-server-yuan.js') },
];

function commandsOf(cliRel) {
  const result = spawnSync(process.execPath, [path.join(ROOT, cliRel), 'help', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(cliRel + ' help --json exited ' + result.status + ': ' + result.stderr);
  const help = JSON.parse(result.stdout);
  const out = [];
  for (const group of help.groups) {
    for (const entry of group.commands) out.push(entry.command);
  }
  return out.sort();
}

function toolsOf(mcpRel) {
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'capability-fixture', version: '1' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    '',
  ].join('\n');
  const result = spawnSync(process.execPath, [path.join(ROOT, mcpRel)], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.error) throw result.error;
  for (const line of String(result.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (e) {
      continue;
    }
    if (message.result && message.result.tools) return message.result.tools.map((tool) => tool.name).sort();
  }
  throw new Error('tools/list produced no tool list for ' + mcpRel + ': ' + result.stderr);
}

const family = JSON.parse(fs.readFileSync(path.join(ROOT, 'edition.json'), 'utf8')).family;
const fixture = {
  family,
  note: '命令名与 MCP 工具名是对外兼容面；summary / description 不计入，措辞变化不该让本文件变红。'
    + 'Yuan 的单口袋能力按 `context_pocket_<x>` → `context_pocket_pocket_<x>` 的命名规则继承 Quan，'
    + '`yuan.workspaceOnly` 是工作区级工具，不属于 Quan 的能力面。',
  editions: {},
};

for (const edition of EDITIONS) {
  fixture.editions[edition.key] = {
    commands: commandsOf(edition.cli),
    tools: toolsOf(edition.mcp),
  };
}

const quanTools = fixture.editions.quan.tools;
const yuanTools = fixture.editions.yuan.tools;
fixture.yuanRule = {
  rule: 'context_pocket_<suffix> → context_pocket_pocket_<suffix>',
  uncovered: quanTools.filter((name) => yuanTools.indexOf(name.replace('context_pocket_', 'context_pocket_pocket_')) === -1),
  workspaceOnly: yuanTools.filter((name) => name.indexOf('context_pocket_pocket_') !== 0),
};

const target = path.join(__dirname, 'capability.json');
fs.writeFileSync(target, JSON.stringify(fixture, null, 2) + '\n', 'utf8');

console.log('wrote ' + target);
for (const key of Object.keys(fixture.editions)) {
  console.log('  ' + key + ': ' + fixture.editions[key].commands.length + ' commands / ' + fixture.editions[key].tools.length + ' tools');
}
console.log('  yuan 未覆盖 Quan 工具: ' + fixture.yuanRule.uncovered.length);
console.log('  yuan 工作区级工具: ' + fixture.yuanRule.workspaceOnly.length);
