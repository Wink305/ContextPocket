'use strict';

/**
 * M0 spike ⑥：WorkBuddy 插件骨架与 MCP 工具可见性。
 *
 * 验证：插件包结构（plugin.json / .mcp.json / SKILL.md / hooks）可解析且字段齐全；
 * 现行 MCP server 的 tools/list 可见 39 个工具（37 个既有工具 + M1 frame + M2 session；
 * M3 agent / M5 proof 仍未接线）；CLI help 计数与之一致。真实 WorkBuddy 宿主加载与 Hook 事件全集
 * 未在本机验证，报告里如实标注。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SKELETON = path.join(__dirname, 'fixtures', 'workbuddy');
const MCP = path.join(ROOT, 'mcp-server.js');
const CLI = path.join(ROOT, 'bin', 'context-pocket.js');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function mcpTools(projectDir, env) {
  const result = spawnSync(process.execPath, [MCP], {
    cwd: projectDir,
    env,
    input: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 15000,
  });
  if (result.error) throw result.error;
  assert.strictEqual(result.status, 0, 'MCP exited ' + result.status + ': ' + result.stderr);
  const responses = result.stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  assert.strictEqual(responses.length, 2, 'expected initialize + tools/list responses');
  return responses[1].result.tools.map((tool) => tool.name);
}

function cliSurface(projectDir, env) {
  const result = spawnSync(process.execPath, [CLI, 'help', '--json'], {
    cwd: projectDir, env, encoding: 'utf8', timeout: 15000,
  });
  if (result.error) throw result.error;
  assert.strictEqual(result.status, 0, 'CLI help failed: ' + result.stderr);
  const help = JSON.parse(result.stdout);
  const commands = help.groups.reduce((sum, group) => sum + group.commands.length, 0);
  return { groups: help.groups.length, commands };
}

function run() {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike06-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike06-home-'));
  const env = Object.assign({}, process.env, { CONTEXTPOCKET_HOME: home });
  try {
    const pluginJson = readJson(path.join(SKELETON, '.codebuddy-plugin', 'plugin.json'));
    for (const key of ['name', 'version', 'description', 'author', 'category']) {
      assert.ok(pluginJson[key], 'plugin.json missing ' + key);
    }
    assert.strictEqual(pluginJson.name, 'context-pocket');

    const mcpJson = readJson(path.join(SKELETON, '.mcp.json'));
    const server = mcpJson.mcpServers && mcpJson.mcpServers['context-pocket'];
    assert.ok(server, '.mcp.json must define mcpServers.context-pocket');
    assert.strictEqual(server.command, 'node');
    assert.ok(server.args.some((arg) => arg.indexOf('${CODEBUDDY_PLUGIN_ROOT}') !== -1), 'must use plugin root variable');
    assert.ok(server.args.some((arg) => arg.endsWith('mcp-server.js')), 'must point at mcp-server.js');

    const skill = fs.readFileSync(path.join(SKELETON, 'SKILL.md'), 'utf8');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill);
    assert.ok(frontmatter, 'SKILL.md must have frontmatter');
    for (const key of ['name:', 'version:', 'description:']) {
      assert.ok(frontmatter[1].indexOf(key) !== -1, 'SKILL.md frontmatter missing ' + key);
    }
    for (const route of ['preflight', 'pack --compile', 'session checkpoint', 'agent dispatch', 'agent merge', 'proof export', 'proof verify']) {
      assert.ok(skill.indexOf(route) !== -1, 'SKILL.md must route ' + route);
    }

    const hooks = readJson(path.join(SKELETON, 'hooks', 'hooks.json'));
    assert.ok(hooks.hooks && typeof hooks.hooks === 'object', 'hooks.json needs hooks object');
    const events = Object.keys(hooks.hooks);
    const knownEvents = ['UserPromptExpansion', 'PreToolUse'];
    for (const event of events) {
      assert.ok(knownEvents.indexOf(event) !== -1, 'unverified hook event in skeleton: ' + event);
      for (const group of hooks.hooks[event]) {
        assert.ok(Array.isArray(group.hooks) && group.hooks.length > 0, event + ' needs hook commands');
        for (const hook of group.hooks) {
          assert.strictEqual(hook.type, 'command');
          assert.ok(typeof hook.command === 'string' && hook.command.indexOf('${CODEBUDDY_PLUGIN_ROOT}') !== -1);
          assert.ok(Number.isInteger(hook.timeout) && hook.timeout > 0);
        }
      }
    }
    assert.ok(fs.existsSync(path.join(SKELETON, 'scripts', 'cp.js')), 'scripts/cp.js missing');

    const tools = mcpTools(projectDir, env);
    const surface = cliSurface(projectDir, env);
    assert.strictEqual(tools.length, 39, 'MCP tool surface must be 37 + frame + session after M2, got ' + tools.length);
    assert.strictEqual(surface.commands, 39, 'CLI command surface must be 37 + frame + session after M2, got ' + surface.commands);
    assert.strictEqual(surface.groups, 6);
    for (const name of ['context_pocket_pack', 'context_pocket_handoff', 'context_pocket_graph', 'context_pocket_intent', 'context_pocket_review']) {
      assert.ok(tools.indexOf(name) !== -1, 'missing MCP tool ' + name);
    }
    assert.strictEqual(tools.indexOf('context_pocket_agent'), -1, 'context_pocket_agent is M3, not M2');
    assert.strictEqual(tools.indexOf('context_pocket_proof'), -1, 'context_pocket_proof is M5, not M1');
    assert.ok(tools.indexOf('context_pocket_frame') !== -1, 'M1 adds context_pocket_frame');
    assert.ok(tools.indexOf('context_pocket_session') !== -1, 'M2 adds context_pocket_session');

    return {
      name: '06-workbuddy-plugin',
      ok: true,
      skeleton: {
        plugin: pluginJson.name + '@' + pluginJson.version,
        mcpServer: 'context-pocket',
        skillRoutes: 7,
        hookEvents: events,
      },
      mcpSurface: { tools: tools.length, newToolsPresent: false },
      cliSurface: surface,
      unverified: [
        'real WorkBuddy host plugin installation',
        'full hook event catalog beyond UserPromptExpansion/PreToolUse',
      ],
    };
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { run };

if (require.main === module) {
  console.log(JSON.stringify(run(), null, 2));
}
