'use strict';

/**
 * ContextPocket 4.0-yuan-wb — WorkBuddy 插件包（WB1–WB4）测试套件
 *
 * 覆盖：
 *   WB1 六件套、plugin.json 版本与 edition:yuan、独立 package.json 4.0-yuan-wb-v1、
 *       Yuan `edition.json` integrations 标记、scripts/cp.js 只转发 Yuan（不回退 Quan/Xi）、
 *       通过 cp.js mcp 握手 Yuan MCP（55 工具，只暴露 context_pocket_pocket_* 与 Yuan 原生工具）、
 *       插件 npm pack --dry-run 基线、release yuan-wb 自包含 zip 离线解包验证；
 *   WB2 dispatch 的 SUBAGENT_EDITION_MISMATCH、yuan-only-tools caveat、agent inbox
 *       接 CLI / Quan MCP / Yuan MCP / context_pocket_pocket_* 与四种一致性视图（未合并对
 *       committed 不可见，合并后消息可见但不写 log.md / 快照 / 图）；
 *       import --from workbuddy 单向、幂等、带 source: workbuddy-memory，拒绝 ~/.workbuddy-ai/memory
 *       与 <uid>_memory.md，从不写回 .workbuddy-ai/memory；
 *   WB3 PreToolUse 真相守卫协议（deny + exit 2，非保护路径放行，脏 JSON fail-closed）、
 *       UserPromptExpansion 失败降级与摘要注入、council-minutes/v1 校验（proposalOnly / 禁浮点 /
 *       参与人一致 / digest）、merge 后进 proposed ChangeSet 而不写真相、不改 M0 冻结 OP_KINDS /
 *       PLAN_ACTIONS；密钥目录始终在仓库/cwd 外。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { assert, test, makePocket, tmpProject, ROOT } = require('./harness');

const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const journal = require(path.join(ROOT, 'shared', 'agent-journal'));
const councilLib = require(path.join(ROOT, 'shared', 'council-minutes'));
const conflictNode = require(path.join(ROOT, 'shared', 'conflict-node'));
const { createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));

const PLUGIN_DIR = path.join(ROOT, 'integrations', 'workbuddy');
const CP_SCRIPT = path.join(PLUGIN_DIR, 'scripts', 'cp.js');
const QUAN_CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const QUAN_MCP = path.join(ROOT, 'mcp-server.js');
const YUAN_MCP = path.join(ROOT, 'lang', 'mcp-server-yuan.js');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function run(cmdArgs, options = {}) {
  return spawnSync(process.execPath, cmdArgs, {
    cwd: options.cwd || ROOT,
    env: Object.assign({}, process.env, options.env || {}),
    input: options.input,
    encoding: 'utf8',
    timeout: options.timeout || 60000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
}

function runCli(cliPath, args, cwd, env) {
  return run([cliPath].concat(args), { cwd: cwd || ROOT, env });
}

function parseLastJson(stdout) {
  const text = String(stdout || '').trim();
  try { return JSON.parse(text); } catch (e) { /* fall through */ }
  const lines = text.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch (e) { /* next */ }
  }
  throw new Error('no JSON in output: ' + text.slice(0, 400));
}

function mcpSession(serverScript, cwd, requests, extraEnv, scriptArgs = []) {
  const frames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
  ].concat(requests.map((r, i) => ({
    jsonrpc: '2.0', id: 100 + i, method: 'tools/call',
    params: { name: r.name, arguments: r.arguments || {} },
  })));
  frames.push({ jsonrpc: '2.0', id: 999, method: 'tools/list', params: {} });
  const result = run([serverScript].concat(scriptArgs), {
    cwd,
    input: frames.map((f) => JSON.stringify(f)).join('\n') + '\n',
    env: extraEnv,
    timeout: 60000,
  });
  assert.strictEqual(result.status, 0, 'MCP exited ' + result.status + ': ' + result.stderr);
  const lines = result.stdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const byId = new Map(lines.map((m) => [m.id, m]));
  return {
    serverInfo: byId.get(1).result.serverInfo,
    tools: byId.get(999).result.tools,
    call(i) {
      const msg = byId.get(100 + i);
      if (!msg || !msg.result) throw new Error('missing MCP response for ' + i);
      const payload = msg.result.structuredContent || (() => {
        try { return JSON.parse(msg.result.content[0].text); } catch (e) { return msg.result.content[0].text; }
      })();
      return { isError: !!msg.result.isError, payload, text: msg.result.content[0].text };
    },
  };
}

function makeWorkspacePocket(tag) {
  const wsRoot = tmpProject(tag + '-ws');
  const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
  const projectDir = path.join(wsRoot, 'packages', 'api');
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });
  const { pocketDir } = bootstrap(projectDir);
  const { initWorkspace, addPocket } = require(path.join(ROOT, 'lang', 'lib', 'workspace'));
  initWorkspace(wsRoot, { name: tag });
  addPocket(wsRoot, 'api', 'packages/api');
  const keysDir = tmpProject(tag + '-keys');
  return { wsRoot, projectDir, pocketDir, keysDir };
}

function sha256OfFile(file) {
  return require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function unzipInto(zipFile, destDir) {
  const buf = fs.readFileSync(zipFile);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, 'zip EOCD not found');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    assert.strictEqual(buf.readUInt32LE(off), 0x02014b50, 'central directory header');
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    const lnLen = buf.readUInt16LE(lho + 26);
    const leLen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnLen + leLen;
    const target = path.join(destDir, name);
    assert.ok(target.startsWith(path.resolve(destDir) + path.sep) || target === path.resolve(destDir), 'zip path traversal: ' + name);
    if (name.endsWith('/')) fs.mkdirSync(target, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const data = buf.slice(start, start + csize);
      fs.writeFileSync(target, method === 0 ? data : zlib.inflateRawSync(data));
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
}

function collectFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push.apply(out, collectFiles(full));
    else out.push(full);
  }
  return out;
}

// ── WB1 插件包与 Yuan 接入 ─────────────────────────────────────────────────

test('WB1 six-piece plugin metadata declares version 4.0-yuan-wb-v1 and edition yuan while core stays 4.0-v1', () => {
  const pluginJson = readJson(path.join(PLUGIN_DIR, '.codebuddy-plugin', 'plugin.json'));
  const pluginPkg = readJson(path.join(PLUGIN_DIR, 'package.json'));
  assert.strictEqual(pluginJson.version, '4.0-yuan-wb-v1');
  assert.strictEqual(pluginJson.edition, 'yuan');
  assert.strictEqual(pluginJson.workbuddy.edition, 'yuan');
  assert.strictEqual(pluginPkg.version, '4.0-yuan-wb-v1');
  assert.strictEqual(pluginPkg.edition, 'yuan');
  for (const key of ['name', 'version', 'description', 'author', 'category']) assert.ok(pluginJson[key], 'plugin.json ' + key);
  for (const rel of ['.codebuddy-plugin/plugin.json', '.mcp.json', 'SKILL.md', 'hooks/hooks.json', 'scripts/cp.js', 'README.md']) {
    assert.ok(fs.existsSync(path.join(PLUGIN_DIR, rel)), 'missing six-piece file ' + rel);
  }
  assert.ok(fs.existsSync(path.join(PLUGIN_DIR, 'CHANGELOG.md')), 'independent CHANGELOG exists');

  // 核心三包版本不被插件版本污染
  for (const rel of ['package.json', 'lite/package.json', 'lang/package.json']) {
    assert.strictEqual(readJson(path.join(ROOT, rel)).version, '4.0-v1');
  }
  for (const rel of ['edition.json', 'lite/edition.json', 'lang/edition.json']) {
    assert.strictEqual(readJson(path.join(ROOT, rel)).family, '4.0-v1');
  }
  const yuanEdition = readJson(path.join(ROOT, 'lang', 'edition.json'));
  assert.strictEqual(yuanEdition.integrations.workbuddy.version, '4.0-yuan-wb-v1');
  assert.strictEqual(yuanEdition.integrations.workbuddy.edition, 'yuan');
  assert.strictEqual(yuanEdition.integrations.workbuddy.asset, 'ContextPocket-4.0-yuan-wb-v1.zip');
  assert.strictEqual(yuanEdition.commands, 15);
  assert.strictEqual(yuanEdition.tools, 55);

  // 密钥目录默认值在 home 下，不在仓库/cwd
  const actor = require(path.join(ROOT, 'shared', 'actor'));
  const defaultKeyDir = actor.keysDir ? actor.keysDir() : path.join(os.homedir(), '.contextpocket', 'keys');
  assert.strictEqual(path.resolve(defaultKeyDir), path.resolve(os.homedir(), '.contextpocket', 'keys'));
});

test('WB1 SKILL.md and hooks.json declare main-agent routes, three subagent tasks and Yuan-only boundaries', () => {
  const skill = fs.readFileSync(path.join(PLUGIN_DIR, 'SKILL.md'), 'utf8');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(skill);
  assert.ok(fm, 'SKILL.md frontmatter');
  for (const key of ['name:', 'version: 4.0-yuan-wb-v1', 'description:']) assert.ok(fm[1].includes(key), key);
  for (const route of ['preflight', 'pack', 'session checkpoint', 'agent dispatch', 'agent inbox', 'agent merge', 'proof export', 'proof verify']) {
    assert.ok(skill.includes(route), 'SKILL route missing ' + route);
  }
  for (const three of ['agent context', 'agent append', 'agent result']) assert.ok(skill.includes(three), 'subagent three tasks: ' + three);
  for (const boundary of ['msg:to:', 'council-minutes/v1', 'import --from workbuddy', 'SUBAGENT_EDITION_MISMATCH', '消息不是事实', '会议不是记忆', '~/.workbuddy-ai/memory']) {
    assert.ok(skill.includes(boundary), 'boundary missing ' + boundary);
  }

  const hooks = readJson(path.join(PLUGIN_DIR, 'hooks', 'hooks.json')).hooks;
  assert.deepStrictEqual(Object.keys(hooks).sort(), ['PreToolUse', 'UserPromptExpansion']);
  for (const event of Object.keys(hooks)) {
    for (const group of hooks[event]) {
      assert.ok(Array.isArray(group.hooks) && group.hooks.length > 0);
      for (const hook of group.hooks) {
        assert.strictEqual(hook.type, 'command');
        assert.ok(hook.command.includes('${CODEBUDDY_PLUGIN_ROOT}'), 'command uses plugin root variable');
        assert.ok(hook.command.includes('scripts/cp.js'));
        assert.ok(Number.isInteger(hook.timeout) && hook.timeout > 0);
      }
    }
  }
  assert.ok(hooks.PreToolUse[0].matcher.includes('Write'));
});

test('WB1 plugin npm pack --dry-run baseline is locked at 8 files / 12.7 kB', () => {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const out = spawnSync(npmBin, ['pack', '--dry-run', '--loglevel=notice', '--json'], {
    cwd: PLUGIN_DIR, encoding: 'utf8', shell: process.platform === 'win32', timeout: 60000,
  });
  assert.strictEqual(out.status, 0, out.stderr);
  const info = JSON.parse(out.stdout)[0];
  assert.strictEqual(info.name, 'context-pocket-yuan-wb');
  assert.strictEqual(info.version, '4.0-yuan-wb-v1');
  // 实测基线（2026-12-26，4.0-yuan-wb-v1 版本号与文档同步后）：8 文件（含 .codebuddy-plugin/plugin.json、
  // .mcp.json、hooks/hooks.json、package.json、scripts/cp.js、SKILL/README/CHANGELOG），12.7 kB（13,013 B）。
  // 容差 ±0.2 kB 防四舍五入抖动。
  assert.strictEqual(info.entryCount, 8, 'plugin pack file count drifted');
  const sizeKb = +(info.size / 1024).toFixed(1);
  assert.ok(Math.abs(sizeKb - 12.7) <= 0.2, 'plugin pack size drifted: ' + sizeKb + ' kB');
});

test('WB1 cp.js resolves only Yuan and refuses Quan fallback or bad explicit overrides', () => {
  const resolved = run([CP_SCRIPT, 'resolve-yuan']);
  assert.strictEqual(resolved.status, 0, resolved.stderr);
  const info = JSON.parse(resolved.stdout);
  assert.strictEqual(info.ok, true);
  assert.strictEqual(info.cli, path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js'));
  assert.strictEqual(info.mcp, path.join(ROOT, 'lang', 'mcp-server-yuan.js'));

  const version = run([CP_SCRIPT, 'version', '--json']);
  assert.strictEqual(version.status, 0, version.stderr);
  const vJson = JSON.parse(version.stdout.trim());
  assert.strictEqual(vJson.version, '4.0-v1');
  assert.strictEqual(vJson.edition, 'yuan');

  // 把 cp.js 单独复制到孤立目录（既无 runtime/lang 也无 ../../lang），必须拒绝回退 Quan
  const iso = tmpProject('wb-iso-plugin');
  fs.mkdirSync(path.join(iso, 'scripts'));
  fs.copyFileSync(CP_SCRIPT, path.join(iso, 'scripts', 'cp.js'));
  const cliFail = run([path.join(iso, 'scripts', 'cp.js'), 'version', '--json'], { cwd: iso });
  assert.notStrictEqual(cliFail.status, 0, 'isolated wrapper must not silently run Quan');
  assert.ok(/Refusing to fall back to Quan\/Xi/i.test(cliFail.stderr), cliFail.stderr);

  // mcp 模式失败时 stdout 保持干净（不能污染 JSON-RPC 通道）
  const mcpFail = run([path.join(iso, 'scripts', 'cp.js'), 'mcp'], { cwd: iso });
  assert.strictEqual(mcpFail.status, 1);
  assert.strictEqual(mcpFail.stdout, '');

  // 显式 env 覆盖指向不存在的路径 → fail-closed，即使仓库 ../../lang 存在也不回退
  const badOverride = run([CP_SCRIPT, 'version', '--json'], { env: { CONTEXT_POCKET_YUAN_CLI: path.join(iso, 'no-such-yuan.js') } });
  assert.strictEqual(badOverride.status, 1);

  // 仓库中没有私钥文件
  for (const file of collectFiles(PLUGIN_DIR)) {
    assert.ok(!/\.key$|\.pem$/.test(file), 'private key inside plugin dir: ' + file);
  }
});

test('WB1 plugin MCP via cp.js exposes Yuan 55 tools (pocket_* + Yuan native) and inbox/council schema', () => {
  const { wsRoot } = makeWorkspacePocket('wb1-mcp');
  const mcpJson = readJson(path.join(PLUGIN_DIR, '.mcp.json'));
  assert.deepStrictEqual(Object.keys(mcpJson.mcpServers), ['context-pocket-yuan']);
  assert.strictEqual(mcpJson.mcpServers['context-pocket-yuan'].args[1], 'mcp');

  const sess = mcpSession(CP_SCRIPT, wsRoot, [], { CONTEXT_POCKET_PLUGIN_TEST: '1' }, ['mcp']);
  assert.strictEqual(sess.tools.length, 55, 'Yuan MCP must expose 55 tools');
  const names = sess.tools.map((t) => t.name);
  for (const expected of ['context_pocket_agent', 'context_pocket_pocket_agent', 'context_pocket_pocket_pack', 'context_pocket_pocket_import', 'context_pocket_workspace']) {
    assert.ok(names.includes(expected), 'missing Yuan tool ' + expected);
  }
  const unprefixedNonYuan = names.filter((n) => n.indexOf('context_pocket_pocket_') !== 0 && [
    'context_pocket_log', 'context_pocket_bootstrap', 'context_pocket_import', 'context_pocket_proof', 'context_pocket_intent',
  ].includes(n));
  assert.deepStrictEqual(unprefixedNonYuan, [], 'Quan-only unprefixed tools must not be exposed as pocket tools');
  const agentTool = sess.tools.find((t) => t.name === 'context_pocket_agent');
  assert.ok(agentTool.inputSchema.properties.action.enum.includes('inbox'));
  assert.ok(agentTool.inputSchema.properties.action.enum.includes('council'));
  assert.ok(agentTool.inputSchema.properties.consistency);
  assert.ok(agentTool.inputSchema.properties.subagentEdition);
});

// ── WB2 强制 Yuan、单向导入与口袋留言 ─────────────────────────────────────

test('WB2 dispatch enforces Yuan edition on library, CLI, env and plugin wrapper (SUBAGENT_EDITION_MISMATCH)', () => {
  const { projectDir, pocketDir } = makePocket('wb2-edition');
  const keysDir = tmpProject('wb2-edition-keys');
  const capsDir = path.join(pocketDir, '.contextpocket', 'caps');
  const capsBefore = fs.existsSync(capsDir) ? fs.readdirSync(capsDir).length : 0;

  for (const bad of ['quan', 'xi', 'hai', 'Yuan']) {
    const res = agentMerge.dispatch(pocketDir, { agentId: 'ag_' + 'a'.repeat(12), subagentEdition: bad, keysDir });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, 'SUBAGENT_EDITION_MISMATCH');
  }
  const capsAfterBad = fs.existsSync(capsDir) ? fs.readdirSync(capsDir).length : 0;
  assert.strictEqual(capsAfterBad, capsBefore, 'rejected dispatch must not write caps');

  const ok = agentMerge.dispatch(pocketDir, { agentId: 'ag_' + 'b'.repeat(12), subagentEdition: 'yuan', keysDir });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.subagentEdition, 'yuan');
  assert.ok(ok.cap.caveats.some((c) => c.type === 'yuan-only-tools'), 'yuan caveat present');

  // 库 API 默认不传 edition 保持 4.0 核心兼容
  const coreCompat = agentMerge.dispatch(pocketDir, { agentId: 'ag_' + 'c'.repeat(12), keysDir });
  assert.strictEqual(coreCompat.ok, true);
  assert.strictEqual(coreCompat.subagentEdition, undefined);

  // CLI 直连
  const cliBad = runCli(QUAN_CLI, ['agent', 'dispatch', '--subagent-edition', 'quan', '--dir', projectDir, '--keys-dir', keysDir, '--json'], projectDir);
  assert.strictEqual(cliBad.status, 1);
  assert.strictEqual(parseLastJson(cliBad.stdout).code, 'SUBAGENT_EDITION_MISMATCH');

  // 环境变量触发（子 Agent 终端环境）
  const envBad = runCli(QUAN_CLI, ['agent', 'dispatch', '--dir', projectDir, '--keys-dir', keysDir, '--json'], projectDir, { CONTEXT_POCKET_SUBAGENT_EDITION: 'xi' });
  assert.strictEqual(envBad.status, 1);
  assert.strictEqual(parseLastJson(envBad.stdout).code, 'SUBAGENT_EDITION_MISMATCH');

  // 插件薄包装在 Yuan 工作区默认注入 --subagent-edition yuan，但不覆盖显式传错的 edition
  const { wsRoot, keysDir: wsKeys } = makeWorkspacePocket('wb2-wrap');
  const wrapOk = run([CP_SCRIPT, 'agent', 'dispatch', '--agent', 'ag_' + '1'.repeat(12), '--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', wsKeys, '--json'], { cwd: wsRoot });
  assert.strictEqual(wrapOk.status, 0, wrapOk.stdout + wrapOk.stderr);
  assert.strictEqual(parseLastJson(wrapOk.stdout).subagentEdition, 'yuan');

  const wrapBad = run([CP_SCRIPT, 'agent', 'dispatch', '--agent', 'ag_' + '2'.repeat(12), '--subagent-edition', 'xi', '--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', wsKeys, '--json'], { cwd: wsRoot });
  assert.strictEqual(wrapBad.status, 1);
  assert.strictEqual(parseLastJson(wrapBad.stdout).code, 'SUBAGENT_EDITION_MISMATCH');
});

test('WB2 Yuan MCP context_pocket_agent supports inbox/council and rejects non-Yuan subagent edition', () => {
  const { wsRoot, keysDir } = makeWorkspacePocket('wb2-yuan-mcp');
  const a = 'ag_' + 'a'.repeat(12);
  const b = 'ag_' + 'b'.repeat(12);
  const sess = mcpSession(YUAN_MCP, wsRoot, [
    { name: 'context_pocket_agent', arguments: { action: 'dispatch', agentId: a, subagentEdition: 'yuan', pocket: 'api', keysDir } },
    { name: 'context_pocket_agent', arguments: { action: 'dispatch', agentId: b, pocket: 'api', subagentEdition: 'xi', keysDir } },
  ]);
  assert.strictEqual(sess.call(0).isError, false, sess.call(0).text);
  const capA = sess.call(0).payload.capId;
  assert.strictEqual(sess.call(1).payload.code, 'SUBAGENT_EDITION_MISMATCH');

  const sess2 = mcpSession(YUAN_MCP, wsRoot, [
    { name: 'context_pocket_agent', arguments: { action: 'append', agentId: a, capId: capA, kind: 'assert-note', target: 'msg:to:' + b, value: 'from yuan mcp', keysDir } },
    { name: 'context_pocket_pocket_agent', arguments: { pocket: 'api', positionals: ['inbox'], options: { agentId: b, consistency: 'committed' } } },
    { name: 'context_pocket_pocket_agent', arguments: { pocket: 'api', positionals: ['inbox'], options: { agentId: b, consistency: 'nonsense' } } },
  ]);
  assert.strictEqual(sess2.call(0).isError, false, sess2.call(0).text);
  assert.strictEqual(sess2.call(1).isError, false, sess2.call(1).text);
  assert.deepStrictEqual(sess2.call(1).payload.messages, [], 'unmerged message hidden in committed via context_pocket_pocket_agent');
  assert.strictEqual(sess2.call(2).isError, true, 'invalid consistency rejected via context_pocket_pocket_agent');
});

test('WB2 pocket inbox: msg:to notes/annotate respect four consistency modes and never write truth on merge', () => {
  const { projectDir, pocketDir } = makePocket('wb2-inbox');
  const keysDir = tmpProject('wb2-inbox-keys');
  const A = 'ag_' + '1a1a1a1a1a1a';
  const B = 'ag_' + '2b2b2b2b2b2b';
  const dA = agentMerge.dispatch(pocketDir, { agentId: A, subagentEdition: 'yuan', keysDir, scope: { write: { eventTypes: ['assert-note', 'annotate'] } } });
  const dB = agentMerge.dispatch(pocketDir, { agentId: B, subagentEdition: 'yuan', keysDir });
  assert.strictEqual(dA.ok, true);

  const m1 = agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-note', target: 'msg:to:' + B, value: '接口改为 v2', keysDir });
  const m2 = agentMerge.append(pocketDir, { capId: dA.capId, kind: 'annotate', target: 'msg:to:' + B, value: { annotationId: 'msg-2', text: '别忘跑回归' }, keysDir });
  const other = agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-note', target: 'note:private', value: '普通工作笔记', keysDir });
  assert.ok(m1.ok && m2.ok && other.ok);

  // scope eventTypes 越界验证：A 的 cap 不含 assert-claim
  const outScope = agentMerge.append(pocketDir, { capId: dA.capId, kind: 'assert-claim', target: 'claim:x', value: { text: 'x', strength: 'inferred' }, keysDir });
  assert.strictEqual(outScope.ok, false);
  assert.strictEqual(outScope.code, 'SCOPE_VIOLATION');

  // 未合并：committed 看不到；own-writes 发送方在 sent 里看到自己的两条留言，接收方 messages 仍为空
  const bCommitted = agentMerge.inbox(pocketDir, { agentId: B, consistency: 'committed' });
  assert.strictEqual(bCommitted.messages.length, 0);
  assert.strictEqual(bCommitted.events.length, 0, 'unmerged events hidden from committed');

  const bOwn = agentMerge.inbox(pocketDir, { agentId: B, consistency: 'own-writes' });
  assert.strictEqual(bOwn.messages.length, 0, 'own-writes must not expose another writer unmerged messages');
  const aOwn = agentMerge.inbox(pocketDir, { agentId: A, consistency: 'own-writes' });
  assert.strictEqual(aOwn.sent.length, 2);
  assert.strictEqual(aOwn.events.length, 3);

  for (const mode of ['committed', 'own-writes', 'causal', 'bounded-stale']) {
    const v = agentMerge.inbox(pocketDir, { agentId: B, consistency: mode, k: 1 });
    assert.strictEqual(v.ok, true, mode);
    assert.strictEqual(v.consistency, mode);
    if (mode === 'bounded-stale') assert.ok(v.stale && typeof v.stale.k === 'number');
  }

  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const knowledgeBefore = fs.readFileSync(path.join(pocketDir, 'decisions.md'), 'utf8');
  const snapshotBefore = createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId;
  const conflictsBefore = conflictNode.listConflictNodes(pocketDir).length;

  // 预览：两条 msg 与普通 note 共 3 条 changeset 或 applied（msg 进 changeset）
  const merged = agentMerge.merge(pocketDir, { apply: true, approve: true, checkpoint: true, keysDir });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.plan.conservation.input, merged.plan.conservation.applied + merged.plan.conservation.changesets + merged.plan.conservation.conflicts + merged.plan.conservation.rejects + merged.plan.conservation.pending);

  // 留言不写真相：只有普通 assert-note 产生 1 个 T-block，留言文本绝不进 log.md
  const logAfter = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  assert.strictEqual((logAfter.match(/^## T\d+/gm) || []).length, (logBefore.match(/^## T\d+/gm) || []).length + 1);
  assert.ok(!logAfter.includes('接口改为 v2'), 'merged message text must never enter log.md');
  assert.ok(!logAfter.includes('别忘跑回归'), 'merged annotate message must never enter log.md');
  assert.ok(!logAfter.includes('msg:to:'), 'msg: target must never enter log.md');
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'decisions.md'), 'utf8'), knowledgeBefore);
  // 本用例含 1 条普通 assert-note，它会合法地产生 1 个 T-block 并推进快照；
  // 留言对快照零影响由 WB3 会商用例（全为 proposalOnly 事件）做字节级锁定。
  assert.notStrictEqual(createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId, snapshotBefore);
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, conflictsBefore);

  const mergeState = agentMerge.readMergeState(pocketDir);
  const msgChangesets = mergeState.changesets.filter((c) => c.message === true);
  assert.strictEqual(msgChangesets.length, 2, 'two message audit changesets recorded');
  assert.ok(msgChangesets.every((c) => c.proposalOnly === true && c.status === 'proposed'));

  // 合并后 B 在 committed 下收到 2 条留言；普通 note 不会出现在 messages 里
  const cliInbox = runCli(QUAN_CLI, ['agent', 'inbox', '--agent', B, '--consistency', 'committed', '--dir', projectDir, '--json'], projectDir);
  assert.strictEqual(cliInbox.status, 0, cliInbox.stdout + cliInbox.stderr);
  const parsed = parseLastJson(cliInbox.stdout);
  assert.strictEqual(parsed.messages.length, 2);
  assert.ok(parsed.messages.every((msg) => msg.from === A && msg.to === B && msg.merged === true));
  assert.ok(parsed.events.length >= 2);

  // Quan MCP action=inbox
  const qMcp = mcpSession(QUAN_MCP, projectDir, [
    { name: 'context_pocket_agent', arguments: { action: 'inbox', agentId: B, consistency: 'committed', keysDir } },
  ]);
  assert.strictEqual(qMcp.call(0).isError, false, qMcp.call(0).text);
  assert.strictEqual(qMcp.call(0).payload.messages.length, 2);

  // 幂等：再次 merge 输入 0
  const again = agentMerge.merge(pocketDir, { apply: true, approve: true, keysDir });
  assert.strictEqual(again.plan.conservation.input, 0);
});

test('WB2 import --from workbuddy is one-way, idempotent, tagged source:workbuddy-memory and never touches user memory', () => {
  const { projectDir, pocketDir } = makePocket('wb2-import');
  const memDir = path.join(projectDir, '.workbuddy-ai', 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  const f1 = path.join(memDir, '2026-12-20.md');
  const f2 = path.join(memDir, '2026-12-21.md');
  fs.writeFileSync(f1, [
    '# 2026-12-20 工作日志', '',
    '## 调研结论', '- 缓存命中率提升来自索引预热的方案值得保留', '',
    '## 明日计划', '- 补齐回归测试',
  ].join('\n'), 'utf8');
  fs.writeFileSync(f2, '# 2026-12-21\n\n- 修复了离线验证的信任根钉住边界\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'uid_8888_memory.md'), 'USER GLOBAL MEMORY MUST NEVER BE IMPORTED wbsecret', 'utf8');

  const fakeHome = tmpProject('wb2-fake-home');
  const userMemDir = path.join(fakeHome, '.workbuddy-ai', 'memory');
  fs.mkdirSync(userMemDir, { recursive: true });
  const homeFile = path.join(userMemDir, '12345678_memory.md');
  fs.writeFileSync(homeFile, 'HOME USER MEMORY TOP SECRET homeonlymarker', 'utf8');

  const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome };
  const hash1 = sha256OfFile(f1);
  const mtime1 = fs.statSync(f1).mtimeMs;
  const beforeLog = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const beforeT = (beforeLog.match(/^## T\d+/gm) || []).length;

  // dry-run：零写入
  const dry = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--dry-run', '--dir', projectDir, '--json'], projectDir, homeEnv);
  assert.strictEqual(dry.status, 0, dry.stdout + dry.stderr);
  const dryJson = parseLastJson(dry.stdout);
  assert.strictEqual(dryJson.ok, true);
  assert.strictEqual(dryJson.source, 'workbuddy-memory');
  assert.ok(dryJson.plannedTurns >= 3, JSON.stringify(dryJson));
  assert.deepStrictEqual(dryJson.files, ['2026-12-20.md', '2026-12-21.md'], 'only YYYY-MM-DD.md files are considered');
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), beforeLog);

  // 正式导入
  const real = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--dir', projectDir, '--json'], projectDir, homeEnv);
  assert.strictEqual(real.status, 0, real.stdout + real.stderr);
  const realJson = parseLastJson(real.stdout);
  assert.strictEqual(realJson.source, 'workbuddy-memory');
  assert.ok(realJson.imported >= 3);
  assert.strictEqual(realJson.tStart, beforeT + 1, 'T numbers continue from latest');
  const afterLog = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  assert.ok(afterLog.includes('source: workbuddy-memory'));
  assert.ok(afterLog.includes('[workbuddy-memory]'));
  assert.ok(afterLog.includes('缓存命中率提升来自索引预热'));
  assert.ok(!afterLog.includes('MUST NEVER BE IMPORTED'));
  assert.ok(!afterLog.includes('homeonlymarker'));

  // 源文件完全未改
  assert.strictEqual(sha256OfFile(f1), hash1);
  assert.strictEqual(fs.statSync(f1).mtimeMs, mtime1);
  assert.strictEqual(fs.readFileSync(homeFile, 'utf8').includes('homeonlymarker'), true);

  // 幂等：重跑 0 新增
  const again = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--dir', projectDir, '--json'], projectDir, homeEnv);
  const againJson = parseLastJson(again.stdout);
  assert.strictEqual(againJson.imported, 0);
  assert.ok(againJson.skippedDuplicates >= 3);

  // 显式拒绝 ~/.workbuddy-ai/memory 与 *_memory.md（--dir 与 --file 两条路）
  const badDir = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--memory-dir', userMemDir, '--dir', projectDir, '--json'], projectDir, homeEnv);
  assert.strictEqual(badDir.status, 1);
  assert.strictEqual(parseLastJson(badDir.stdout).code, 'WORKBUDDY_USER_MEMORY_DENIED');

  const badFile = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--file', homeFile, '--dir', projectDir, '--json'], projectDir, homeEnv);
  assert.strictEqual(badFile.status, 1);
  assert.strictEqual(parseLastJson(badFile.stdout).code, 'WORKBUDDY_USER_MEMORY_DENIED');

  const localUserLike = path.join(memDir, 'abcdef12_memory.md');
  fs.writeFileSync(localUserLike, 'LOCAL USER PROFILE MEMORY noimporttoken', 'utf8');
  const badLocalFile = runCli(QUAN_CLI, ['import', '--from', 'workbuddy', '--file', localUserLike, '--dir', projectDir, '--json'], projectDir, homeEnv);
  assert.strictEqual(badLocalFile.status, 1);
  assert.strictEqual(parseLastJson(badLocalFile.stdout).code, 'WORKBUDDY_USER_MEMORY_DENIED');
  assert.ok(!fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8').includes('noimporttoken'));

  // MCP context_pocket_import from=workbuddy（日期过滤只导 2026-12-21，且已被导过则幂等跳过）
  const mcp = mcpSession(QUAN_MCP, projectDir, [
    { name: 'context_pocket_import', arguments: { from: 'workbuddy', date: '2026-12-21', dryRun: true } },
    { name: 'context_pocket_import', arguments: { source: 'workbuddy' } },
  ]);
  assert.strictEqual(mcp.call(0).isError, false, mcp.call(0).text);
  assert.strictEqual(mcp.call(0).payload.source, 'workbuddy-memory');
  assert.deepStrictEqual(mcp.call(0).payload.files, ['2026-12-21.md']);
  assert.strictEqual(mcp.call(1).payload.imported, 0, 'already imported entries skipped via MCP too');

  // 通过插件薄包装（Yuan CLI pocket 委派）也走同一导入实现
  const wsPack = makeWorkspacePocket('wb2-wrap-import');
  const wsMem = path.join(wsPack.projectDir, '.workbuddy-ai', 'memory');
  fs.mkdirSync(wsMem, { recursive: true });
  fs.writeFileSync(path.join(wsMem, '2026-12-22.md'), '## 记录\n- 经 Yuan pocket 委派导入\n');
  const viaWrap = run([CP_SCRIPT, 'pocket', 'api', 'import', '--from', 'workbuddy', '--workspace-dir', wsPack.wsRoot, '--json'], { cwd: wsPack.wsRoot });
  assert.strictEqual(viaWrap.status, 0, viaWrap.stdout + viaWrap.stderr);
  assert.strictEqual(parseLastJson(viaWrap.stdout).source, 'workbuddy-memory');
});

// ── WB3 Hook、会商层与安全边界 ─────────────────────────────────────────────

test('WB3 PreToolUse guard denies direct truth/shard/internal edits with protocol JSON and exit 2', () => {
  const protectedCases = [
    { tool_name: 'Write', tool_input: { file_path: '/tmp/proj/ContextPocket/log.md' } },
    { toolName: 'Edit', toolInput: { filePath: 'C:\\work\\ContextPocket\\knowledge.md' } },
    { tool_name: 'write_to_file', tool_input: { path: '/repo/ContextPocket/decisions.md' } },
    { tool_name: 'MultiEdit', tool_input: { file_path: '/repo/ContextPocket/absolute.md' } },
    { tool_name: 'Write', tool_input: { file_path: '/repo/ContextPocket/inbox/agents/ag_111111111111.md' } },
    { tool_name: 'Write', tool_input: { file_path: '/repo/ContextPocket/.contextpocket/merge-state.json' } },
    { tool_name: 'Write', tool_input: { file_path: '/repo/.contextpocket/merge-ledger.jsonl' } },
    { tool_name: 'replace_in_file', tool_input: { file: 'ContextPocket/log.md' } },
  ];
  for (const payload of protectedCases) {
    const res = run([CP_SCRIPT, 'hook', 'guard-truth-write'], { input: JSON.stringify(payload) });
    assert.strictEqual(res.status, 2, 'expected exit 2 for ' + JSON.stringify(payload) + ', got ' + res.status + ' out=' + res.stdout);
    const out = JSON.parse(res.stdout.trim());
    assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.strictEqual(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.ok(out.hookSpecificOutput.permissionDecisionReason.length > 20);
    assert.ok(res.stderr.length > 10);
  }

  const allowCases = [
    { tool_name: 'Write', tool_input: { file_path: '/repo/src/log.md' } },
    { tool_name: 'Edit', tool_input: { file_path: '/repo/docs/decisions.md' } },
    { tool_name: 'Write', tool_input: { file_path: '/repo/.workbuddy-ai/memory/2026-12-25.md' } },
    { tool_name: 'Read', tool_input: { file_path: '/repo/ContextPocket/log.md' } },
    {},
  ];
  for (const payload of allowCases) {
    const res = run([CP_SCRIPT, 'hook', 'guard-truth-write'], { input: JSON.stringify(payload) });
    assert.strictEqual(res.status, 0, 'should allow ' + JSON.stringify(payload));
    assert.strictEqual(res.stdout, '');
  }

  const malformed = run([CP_SCRIPT, 'guard-truth-write'], { input: '{broken-json' });
  assert.strictEqual(malformed.status, 2, 'malformed JSON fails closed');
  assert.strictEqual(JSON.parse(malformed.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('WB3 UserPromptExpansion hook injects preflight summary on pocket and degrades silently outside pocket', () => {
  const nonPocket = tmpProject('wb-hook-empty');
  const r1 = run([CP_SCRIPT, 'hook', 'user-prompt-expansion'], { cwd: nonPocket, input: JSON.stringify({ cwd: nonPocket }) });
  assert.strictEqual(r1.status, 0);
  assert.strictEqual(r1.stdout, '', 'non-pocket prompt hook stays silent');
  assert.deepStrictEqual(fs.readdirSync(nonPocket), [], 'hook wrote nothing to cwd');

  const { projectDir } = makePocket('wb-hook-pocket');
  const r2 = run([CP_SCRIPT, 'hook', 'user-prompt-expansion'], { cwd: projectDir, input: JSON.stringify({ cwd: projectDir }) });
  assert.strictEqual(r2.status, 0, r2.stderr);
  const out = JSON.parse(r2.stdout.trim());
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'UserPromptExpansion');
  assert.ok(out.hookSpecificOutput.additionalContext.includes('ContextPocket preflight'));
});

test('WB3 council-minutes/v1 validation rules and frozen OP_KINDS compatibility', () => {
  assert.strictEqual(journal.OP_KINDS.length, 20, 'M0 OP_KINDS remains 20 (21 contracts ≠ OP_KINDS)');
  const A = 'ag_' + 'a'.repeat(12);
  const B = 'ag_' + 'b'.repeat(12);
  const baseInput = {
    councilId: 'council_0123456789ab',
    topic: '是否引入 v2 协议',
    participants: [A, B],
    statements: [{ agentId: A, text: '建议灰度' }, { agentId: B, text: '同意但需补测试' }],
    conclusions: ['先灰度 10%'],
    createdAt: '2026-12-25T19:00:00.000Z',
  };
  const made = councilLib.createCouncilMinutes(baseInput);
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  assert.strictEqual(made.minutes.schema, 'council-minutes/v1');
  assert.strictEqual(made.minutes.proposalOnly, true);
  assert.match(made.minutes.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepStrictEqual(councilLib.validateCouncilMinutes(made.minutes), []);

  const invalidCases = [
    [Object.assign({}, made.minutes, { proposalOnly: false }), 'PROPOSAL_ONLY_REQUIRED'],
    [Object.assign({}, made.minutes, { conclusions: [0.5] }), 'FLOAT_FORBIDDEN'],
    [Object.assign({}, made.minutes, { statements: [{ agentId: 'ag_' + 'f'.repeat(12), text: ' outsider' }] }), 'COUNCIL_NON_PARTICIPANT'],
    [Object.assign({}, made.minutes, { extraField: true }), 'UNKNOWN_FIELD'],
    [Object.assign({}, made.minutes, { digest: 'sha256:' + '0'.repeat(64) }), 'COUNCIL_DIGEST_MISMATCH'],
  ];
  for (const [doc, code] of invalidCases) {
    const errors = councilLib.validateCouncilMinutes(doc);
    assert.ok(errors.some((e) => e.code === code), 'expected ' + code + ' got ' + JSON.stringify(errors));
  }

  // annotate 携带 councilMinutes 的 target 必须是 council:<councilId>
  const badOp = {
    schema: 'memory-op/v1', kind: 'annotate', target: 'council:wrong',
    value: { annotationId: made.minutes.councilId, text: made.minutes.topic, councilMinutes: made.minutes },
    evidence: [], anchors: [], files: [],
  };
  assert.ok(journal.validateMemoryOp(badOp).some((e) => e.code === 'BAD_TARGET'));
});

test('WB3 council merge lands only in proposed ChangeSet audit records (no truth, snapshot, graph or conflicts)', () => {
  const { projectDir, pocketDir } = makePocket('wb3-council');
  const keysDir = tmpProject('wb3-council-keys');
  const A = 'ag_' + '3c3c3c3c3c3c';
  const B = 'ag_' + '4d4d4d4d4d4d';
  const dA = agentMerge.dispatch(pocketDir, { agentId: A, subagentEdition: 'yuan', keysDir });
  const cm = councilLib.createCouncilMinutes({
    councilId: 'council_abcdef123456',
    topic: '缓存失效策略会商',
    participants: [A, B],
    statements: [{ agentId: A, text: '按 TTL' }, { agentId: B, text: '按事件失效' }],
    conclusions: ['优先事件失效并保留 TTL 兜底'],
    createdAt: '2026-12-25T19:05:00.000Z',
  });
  assert.strictEqual(cm.ok, true);

  const logBefore = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  const knowledgeBefore = fs.readFileSync(path.join(pocketDir, 'decisions.md'), 'utf8');
  const snapshotBefore = createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId;

  const cliCouncil = runCli(QUAN_CLI, [
    'agent', 'council', '--agent', A, '--cap-id', dA.capId,
    '--council-minutes', JSON.stringify(cm.minutes),
    '--dir', projectDir, '--keys-dir', keysDir, '--json',
  ], projectDir);
  assert.strictEqual(cliCouncil.status, 0, cliCouncil.stdout + cliCouncil.stderr);
  const cJson = parseLastJson(cliCouncil.stdout);
  assert.strictEqual(cJson.ok, true);
  assert.strictEqual(cJson.councilDigest, cm.minutes.digest);

  // 无效会商（非参与者发言）通过 CLI 拒绝且不写事件
  const badCm = runCli(QUAN_CLI, [
    'agent', 'council', '--agent', A, '--cap-id', dA.capId,
    '--council-minutes', JSON.stringify(Object.assign({}, cm.minutes, {
      digest: undefined,
      councilId: 'council_111111111111',
      statements: [{ agentId: 'ag_' + 'e'.repeat(12), text: ' outsider' }],
    })),
    '--dir', projectDir, '--keys-dir', keysDir, '--json',
  ], projectDir);
  assert.strictEqual(badCm.status, 1);
  assert.strictEqual(parseLastJson(badCm.stdout).code, 'COUNCIL_NON_PARTICIPANT');

  // 未合并不见
  const preInbox = agentMerge.inbox(pocketDir, { consistency: 'committed' });
  assert.strictEqual(preInbox.events.length, 0);

  // 预览与合并
  const preview = runCli(QUAN_CLI, ['agent', 'merge', '--dir', projectDir, '--keys-dir', keysDir, '--json'], projectDir);
  assert.strictEqual(preview.status, 0);
  const previewJson = parseLastJson(preview.stdout);
  assert.strictEqual(previewJson.preview.changesets, 1);
  assert.strictEqual(previewJson.preview.applied, 0);

  const mergeApply = runCli(QUAN_CLI, ['agent', 'merge', '--apply', '--approve', '--checkpoint', '--dir', projectDir, '--keys-dir', keysDir, '--json'], projectDir);
  assert.strictEqual(mergeApply.status, 0, mergeApply.stdout + mergeApply.stderr);
  const mergeApplyJson = parseLastJson(mergeApply.stdout);
  assert.ok(mergeApplyJson.checkpoint.signature, 'merge checkpoint signed');

  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8'), logBefore);
  assert.strictEqual(fs.readFileSync(path.join(pocketDir, 'decisions.md'), 'utf8'), knowledgeBefore);
  assert.strictEqual(createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId, snapshotBefore);
  assert.strictEqual(conflictNode.listConflictNodes(pocketDir).length, 0);

  const state = agentMerge.readMergeState(pocketDir);
  const councilChanges = state.changesets.filter((c) => c.councilMinutesId === cm.minutes.councilId);
  assert.strictEqual(councilChanges.length, 1);
  assert.strictEqual(councilChanges[0].proposalOnly, true);
  assert.strictEqual(councilChanges[0].councilDigest, cm.minutes.digest);
  assert.strictEqual(councilChanges[0].status, 'proposed');

  // 计划契约仍符合 M0 冻结验证器
  const contracts = require('./contracts-40');
  assert.deepStrictEqual(contracts.validateMergePlan(mergeApplyJson.plan), []);
});

// ── WB4 发布包结构与自包含离线验证 ─────────────────────────────────────────

test('WB4 release yuan-wb builds self-contained ContextPocket-4.0-yuan-wb-v1.zip that runs bundled Yuan MCP offline', () => {
  const outDir = tmpProject('wb4-release-out');
  const res = run([path.join(ROOT, 'scripts', 'release.js'), 'yuan-wb', '--skip-checks', '--allow-dirty', '--out', outDir], { timeout: 120000 });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);

  const zipPath = path.join(outDir, 'ContextPocket-4.0-yuan-wb-v1.zip');
  const notesPath = path.join(outDir, 'ContextPocket-4.0-yuan-wb-v1-notes.md');
  assert.ok(fs.existsSync(zipPath), 'asset zip named ContextPocket-4.0-yuan-wb-v1.zip exists');
  assert.ok(fs.existsSync(notesPath), 'release notes generated');
  assert.ok(fs.readFileSync(notesPath, 'utf8').includes('4.0-yuan-wb-v1'));

  const unzipRoot = path.join(outDir, 'unzipped');
  unzipInto(zipPath, unzipRoot);
  const pluginRoot = path.join(unzipRoot, 'ContextPocket-4.0-yuan-wb-v1');
  assert.ok(fs.existsSync(path.join(pluginRoot, '.codebuddy-plugin', 'plugin.json')));
  assert.ok(fs.existsSync(path.join(pluginRoot, 'runtime', 'lang', 'mcp-server-yuan.js')));
  assert.ok(fs.existsSync(path.join(pluginRoot, 'runtime', 'lang', 'bin', 'context-pocket-yuan.js')));
  assert.ok(!fs.existsSync(path.join(pluginRoot, 'runtime', 'lang', 'mcp-server.js')), 'Quan root MCP not bundled into Yuan runtime');

  // 从完全无关的 cwd 调用解压后插件的 cp.js：resolve-yuan 指向内置 runtime/lang
  const unrelatedCwd = tmpProject('wb4-unrelated-cwd');
  const r = run([path.join(pluginRoot, 'scripts', 'cp.js'), 'resolve-yuan'], { cwd: unrelatedCwd });
  assert.strictEqual(r.status, 0);
  const info = JSON.parse(r.stdout);
  assert.ok(info.cli.startsWith(path.join(pluginRoot, 'runtime', 'lang') + path.sep), info.cli);
  assert.ok(info.mcp.startsWith(path.join(pluginRoot, 'runtime', 'lang') + path.sep), info.mcp);

  // 用解压包里的 cp.js mcp（即 .mcp.json 的调用方式）握手内置 Yuan MCP
  const mcp = mcpSession(path.join(pluginRoot, 'scripts', 'cp.js'), unrelatedCwd, [], undefined, ['mcp']);
  assert.strictEqual(mcp.serverInfo.name, 'context-pocket-yuan');
  assert.strictEqual(mcp.tools.length, 55);
});
