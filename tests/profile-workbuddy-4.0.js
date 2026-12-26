#!/usr/bin/env node
'use strict';

/**
 * ContextPocket 4.0-yuan-wb — WB4 WorkBuddy 宿主 dogfood（手工基准，不进 npm test）
 *
 * 全程只经过插件薄包装 integrations/workbuddy/scripts/cp.js（Yuan-only），
 * 复现 WorkBuddy 宿主内「主 Agent + ≥3 个 Yuan 子 Agent」的真实协作面：
 *   bootstrap/workspace → .workbuddy-ai/memory 单向导入 → 帧编译 →
 *   Hook（UserPromptExpansion / PreToolUse）与 MCP 55 工具握手 →
 *   dispatch ×3（子 Agent 必须 Yuan，非 Yuan 拒绝）→ 三个真实任务并行
 *   （A 调研插件边界 / B 跑插件测试套件 / C 提文档改进提案）→
 *   口袋留言 msg:to:<agentId> + council-minutes/v1 会商提案 →
 *   主 Agent 审批 merge → inbox/真相/宿主记忆零改动核验 → 幂等与审计导出。
 *
 * 用法：
 *   node tests/profile-workbuddy-4.0.js [--json] [--keep]
 *   node tests/profile-workbuddy-4.0.js --prepare <dir>              # 主 Agent 准备口袋与 caps
 *   node tests/profile-workbuddy-4.0.js --subagent <A|B|C> <dir>     # 子 Agent 各自通过 cp.js 执行真实任务
 *   node tests/profile-workbuddy-4.0.js --finalize <dir>             # 主 Agent 审批合并与核验
 *
 * 只写临时目录（work / keys / home）；不写仓库、不写 ~/.workbuddy-ai/memory。
 * 诚实边界：子 Agent 由 WorkBuddy 宿主 Agent 工具派生，绑定 Yuan cap 与 cp.js/Yuan CLI
 * 工具面；不接独立 Yuan 模型，不证明协作质量或任务成功率提升。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CP = path.join(ROOT, 'integrations', 'workbuddy', 'scripts', 'cp.js');
const JSON_OUT = process.argv.includes('--json');
const KEEP = process.argv.includes('--keep');

const A = 'ag_a1a1a1a1a1a1';
const B = 'ag_b2b2b2b2b2b2';
const C = 'ag_c3c3c3c3c3c3';

const scopes = {
  A: { write: { eventTypes: ['assert-note', 'annotate'], claims: [], files: ['integrations/workbuddy/README.md'] } },
  B: { write: { eventTypes: ['assert-note', 'annotate'], claims: [], files: ['tests/workbuddy-plugin.js'] } },
  C: { write: { eventTypes: ['assert-note', 'annotate'], claims: [], files: ['integrations/workbuddy/SKILL.md'] } },
};

const metrics = {
  environment: {
    date: new Date().toISOString(),
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    node: process.version,
    cpu: (os.cpus()[0] || {}).model || 'unknown',
    memGB: Math.round((os.totalmem() / (1024 * 1024 * 1024)) * 10) / 10,
  },
  subagents: 3,
  steps: [],
  frames: [],
  slices: [],
  merges: [],
  rejections: [],
  exports: [],
  verify: [],
  approvals: 0,
  messages: 0,
  councilEvents: 0,
  failures: [],
};

function round(n) { return Math.round(n * 100) / 100; }
function msSince(start) { return round(Number(process.hrtime.bigint() - start) / 1e6); }
function must(cond, label, detail) {
  if (!cond) {
    const suffix = detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
    throw new Error('WB4 dogfood expectation failed: ' + label + suffix);
  }
}
function step(name, ms, note) { metrics.steps.push({ name, ms, note: note || null }); }
function sha256OfFile(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function parseLastJson(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { /* fall through */ }
  const lines = raw.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch (e) { /* next */ }
  }
  return null;
}
function cp(args, cwd, env, input) {
  const start = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [CP].concat(args), {
    cwd, env, input, encoding: 'utf8', timeout: 120000,
    maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', ms: msSince(start), json: parseLastJson(res.stdout) };
}
function recordRejection(label, res) {
  const code = res.json && (res.json.code || res.json.error) || null;
  metrics.rejections.push({ label, status: res.status, code, ms: res.ms });
  must(res.status === 1 && res.json && res.json.ok === false, 'expected rejection: ' + label, res.stdout + res.stderr);
  return code;
}
function statePath(dir) { return path.join(dir, 'state.json'); }
function loadState(dir) {
  must(fs.existsSync(statePath(dir)), 'state.json missing; run --prepare first', dir);
  return JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
}
function saveState(dir, state) {
  fs.writeFileSync(statePath(dir), JSON.stringify(state, null, 2) + '\n', 'utf8');
}

// ── prepare：主 Agent 准备真实工作区、宿主记忆与 3 个 Yuan caps ───────────────

function prepare(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wsRoot = path.join(dir, 'ws');
  const keysDir = path.join(dir, 'keys');
  const home = path.join(dir, 'home');
  const projectDir = path.join(wsRoot, 'packages', 'api');
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });
  fs.mkdirSync(keysDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const env = Object.assign({}, process.env, {
    CONTEXTPOCKET_HOME: home,
    CONTEXTPOCKET_KEYS_DIR: keysDir,
    HOME: home,
    USERPROFILE: home,
  });

  const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
  const { pocketDir } = bootstrap(projectDir);
  const { initWorkspace, addPocket } = require(path.join(ROOT, 'lang', 'lib', 'workspace'));
  initWorkspace(wsRoot, { name: 'wb4-dogfood' });
  addPocket(wsRoot, 'api', 'packages/api');

  // 宿主项目日记（模拟 WorkBuddy 的 .workbuddy-ai/memory/YYYY-MM-DD.md）
  const memDir = path.join(projectDir, '.workbuddy-ai', 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  const memFile = path.join(memDir, '2026-12-25.md');
  fs.writeFileSync(memFile, [
    '# 2026-12-25 工作日志', '',
    '## 插件包收尾', '- WB4 宿主 dogfood 通过 cp.js 走 Yuan-only 工具面', '',
    '## 明日计划', '- 检查 hook 失败降级与离线验证', '',
  ].join('\n'), 'utf8');
  const memHash = sha256OfFile(memFile);
  const memMtime = fs.statSync(memFile).mtimeMs;

  // 主 Agent 经插件包装单向导入宿主日记
  const dryImport = cp(['pocket', 'api', 'import', '--from', 'workbuddy', '--dry-run', '--json'], wsRoot, env);
  must(dryImport.status === 0 && dryImport.json && dryImport.json.ok, 'import dry-run ok', dryImport.stdout + dryImport.stderr);
  step('pocket api import --from workbuddy --dry-run', dryImport.ms, dryImport.json.plannedTurns + ' planned turns');
  const realImport = cp(['pocket', 'api', 'import', '--from', 'workbuddy', '--json'], wsRoot, env);
  must(realImport.status === 0 && realImport.json && realImport.json.imported >= 2, 'import ok', realImport.stdout + realImport.stderr);
  step('pocket api import --from workbuddy', realImport.ms, realImport.json.imported + ' imported');
  must(sha256OfFile(memFile) === memHash && fs.statSync(memFile).mtimeMs === memMtime, 'source memory untouched by import');

  // 主 Agent 写基线 T-block + 编译帧
  const turn = cp(['pocket', 'api', 'log', 'append',
    '--gist', 'WB4 WorkBuddy host dogfood baseline',
    '--user', 'Validate Yuan-only plugin wrapper and multi-agent merge in WorkBuddy host',
    '--action', 'integrations/workbuddy: cp.js Yuan-only + hook guard + inbox/council',
    '--tags', 'workbuddy,4.0-yuan-wb', '--author', 'wb4-main-agent', '--json'], wsRoot, env);
  must(turn.status === 0 && turn.json && turn.json.ok !== false, 'baseline log append ok', turn.stdout + turn.stderr);
  step('pocket api log append (baseline)', turn.ms);

  const packed = cp(['pocket', 'api', 'pack', 'WorkBuddy plugin dogfood', '--compile', '--save', '--json'], wsRoot, env);
  must(packed.status === 0 && packed.json && packed.json.ok && packed.json.saved, 'pack --compile --save ok', packed.stdout + packed.stderr);
  const frameBytes = fs.statSync(packed.json.saved).size;
  metrics.frames.push({ label: 'pocket api pack --compile --save', ms: packed.ms, bytes: frameBytes,
    pages: packed.json.frame && Array.isArray(packed.json.frame.pages) ? packed.json.frame.pages.length : 0, verdict: packed.json.verdict });
  step('pocket api pack --compile --save', packed.ms, frameBytes + ' B');

  // Hook：UserPromptExpansion 与 PreToolUse
  const hookCtx = cp(['hook', 'user-prompt-expansion'], projectDir, env, JSON.stringify({ cwd: projectDir }));
  must(hookCtx.status === 0 && hookCtx.json && hookCtx.json.hookSpecificOutput.additionalContext.includes('ContextPocket preflight'),
    'UserPromptExpansion injects preflight', hookCtx.stdout + hookCtx.stderr);
  step('hook user-prompt-expansion', hookCtx.ms, hookCtx.json.hookSpecificOutput.hookEventName);
  const guardDeny = cp(['hook', 'guard-truth-write'], projectDir, env, JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(pocketDir, 'log.md') } }));
  must(guardDeny.status === 2 && guardDeny.json && guardDeny.json.hookSpecificOutput.permissionDecision === 'deny', 'PreToolUse denies truth write', guardDeny.stdout);
  const guardAllow = cp(['hook', 'guard-truth-write'], projectDir, env, JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(projectDir, 'src', 'note.md') } }));
  must(guardAllow.status === 0 && guardAllow.stdout === '', 'PreToolUse allows non-truth path', guardAllow.stdout);
  step('hook guard-truth-write (deny + allow)', guardDeny.ms + guardAllow.ms, 'exit 2 / exit 0');

  // MCP stdio 握手（cp.js mcp → Yuan 55 工具）
  const mcpFrames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ];
  const mcpStart = process.hrtime.bigint();
  const mcpRes = spawnSync(process.execPath, [CP, 'mcp'], {
    cwd: wsRoot, env, input: mcpFrames.map((f) => JSON.stringify(f)).join('\n') + '\n',
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  const mcpMs = msSince(mcpStart);
  must(mcpRes.status === 0, 'cp.js mcp handshake ok', mcpRes.stderr);
  const mcpLines = mcpRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const initMsg = mcpLines.find((m) => m.id === 1);
  const listMsg = mcpLines.find((m) => m.id === 2);
  must(listMsg && listMsg.result && listMsg.result.tools.length === 55, 'Yuan MCP exposes 55 tools');
  step('cp.js mcp tools/list', mcpMs, '55 tools / ' + (initMsg && initMsg.result && initMsg.result.serverInfo ? initMsg.result.serverInfo.name : 'yuan'));

  // dispatch ×3（带 scope，cp.js 默认注入 --subagent-edition yuan）
  const agents = {};
  for (const id of [A, B, C]) {
    const role = id === A ? 'researcher' : id === B ? 'tester' : 'reviewer';
    const d = cp(['agent', 'dispatch', '--agent', id, '--role', role,
      '--scope', JSON.stringify(scopes[id === A ? 'A' : id === B ? 'B' : 'C']),
      '--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', keysDir, '--json'], wsRoot, env);
    must(d.status === 0 && d.json && d.json.ok && d.json.subagentEdition === 'yuan', 'dispatch ' + id + ' ok', d.stdout + d.stderr);
    step('agent dispatch ' + id + ' (yuan)', d.ms, d.json.capId);
    agents[id] = { id, role, capId: d.json.capId, taskId: d.json.taskId, leaseId: d.json.leaseId,
      baseSnapshotId: d.json.lease && d.json.lease.baseSnapshotId };
  }
  const badDispatch = cp(['agent', 'dispatch', '--agent', 'ag_' + 'f'.repeat(12),
    '--subagent-edition', 'quan', '--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', keysDir, '--json'], wsRoot, env);
  recordRejection('dispatch non-Yuan subagent (quan)', badDispatch);
  must(badDispatch.json.code === 'SUBAGENT_EDITION_MISMATCH', 'SUBAGENT_EDITION_MISMATCH');

  const baseline = {
    logBytes: fs.statSync(path.join(pocketDir, 'log.md')).size,
    decisionsHash: sha256OfFile(path.join(pocketDir, 'decisions.md')),
    tCount: (fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8').match(/^## T\d+/gm) || []).length,
    frameBytes, frameMs: packed.ms, importMs: realImport.ms,
  };
  const state = { dir, wsRoot, keysDir, home, projectDir, pocketDir, env, agents, baseline,
    memory: { file: memFile, hash: memHash, mtimeMs: memMtime }, metrics };
  saveState(dir, state);
  return state;
}

// ── subagent：单个 Yuan 子 Agent 的真实任务（A 调研 / B 测试 / C 文档）────────

function runSubagent(state, role) {
  const { wsRoot, keysDir, env, agents } = state;
  const id = role === 'A' ? A : role === 'B' ? B : C;
  const agent = agents[id];
  must(agent, 'dispatch cap missing for ' + role);
  const common = ['--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', keysDir, '--json'];
  const res = { role, agentId: id, capId: agent.capId, steps: [], task: null };

  // 1. 读取最小权限帧切片
  const ctx = cp(['agent', 'context', '--agent', id].concat(common), wsRoot, env);
  must(ctx.status === 0 && ctx.json && ctx.json.ok, 'agent context ' + role, ctx.stdout + ctx.stderr);
  const slice = { role, ms: ctx.ms, bytes: ctx.json.budget.used, pages: ctx.json.pages.length };
  res.steps.push({ name: 'agent context ' + role, ms: ctx.ms, note: slice.bytes + ' B / ' + slice.pages + ' pages' });

  // 2. 真实任务内容
  let noteText;
  let noteTarget;
  let resultSummary;
  let resultDoc;
  if (role === 'A') {
    const readme = fs.readFileSync(path.join(ROOT, 'integrations', 'workbuddy', 'README.md'), 'utf8');
    const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'integrations', 'workbuddy', 'hooks', 'hooks.json'), 'utf8'));
    const hookEvents = Object.keys(hooks.hooks).sort().join('/');
    must(readme.includes('Refusing to fall back') || readme.includes('绝不回退'), 'README states Yuan-only boundary');
    noteText = '调研结论：cp.js 绝不回退 Quan/Xi；Hook 覆盖 ' + hookEvents + '；密钥目录在 home 下';
    noteTarget = 'note:wb-plugin-boundary';
    resultSummary = 'Audited plugin README and hooks.json; confirmed Yuan-only fallback and hook matrix';
  } else if (role === 'B') {
    const start = process.hrtime.bigint();
    const testEnv = Object.assign({}, env);
    delete testEnv.CONTEXTPOCKET_KEYS_DIR; // 测试锁定默认密钥目录为 ~/.contextpocket/keys
    const testRun = spawnSync(process.execPath, ['tests/run.js', 'workbuddy-plugin'], {
      cwd: ROOT, env: testEnv, encoding: 'utf8', timeout: 180000, windowsHide: true,
    });
    const testMs = msSince(start);
    must(testRun.status === 0 && /ALL TESTS PASS/.test(testRun.stdout), 'workbuddy-plugin suite passes', testRun.stdout.slice(-600) + testRun.stderr);
    const passed = /(\d+) passed · 0 failed/.exec(testRun.stdout);
    noteText = '测试结论：node tests/run.js workbuddy-plugin ' + (passed ? passed[1] + ' passed / 0 failed' : 'ALL TESTS PASS') + '（含 Hook 与离线发布包）';
    noteTarget = 'note:wb-plugin-tests';
    resultSummary = 'Ran WB1-WB4 plugin test suite in real host workspace; all cases passed';
    res.steps.push({ name: 'real task: node tests/run.js workbuddy-plugin', ms: testMs, note: passed ? passed[1] + ' passed' : 'PASS' });
    // 越界拒绝：B 的 cap 不含 assert-claim
    const outScope = cp(['agent', 'append', '--agent', id, '--kind', 'assert-claim', '--target', 'claim:wb-plugin-boundary',
      '--value', JSON.stringify({ text: 'out of scope', strength: 'inferred' })].concat(common), wsRoot, env);
    const code = recordRejection('B out-of-scope assert-claim', outScope);
    must(code === 'SCOPE_VIOLATION', 'SCOPE_VIOLATION from out-of-scope claim', outScope.json);
    res.rejections = metrics.rejections.slice();
  } else {
    const skill = fs.readFileSync(path.join(ROOT, 'integrations', 'workbuddy', 'SKILL.md'), 'utf8');
    must(skill.includes('消息不是事实') && skill.includes('会议不是记忆'), 'SKILL.md states boundaries');
    noteText = '文档提案：在 SKILL.md 速查里补充 agent council 的 digest 与 merge 后 proposed ChangeSet 审计说明';
    noteTarget = 'note:wb-doc-proposal';
    resultSummary = 'Reviewed SKILL.md; proposed doc note on council minutes digest and proposed ChangeSet audit';
  }
  res.task = { noteTarget, noteText, resultSummary };

  const note = cp(['agent', 'append', '--agent', id, '--kind', 'assert-note', '--target', noteTarget,
    '--value', noteText].concat(common), wsRoot, env);
  must(note.status === 0 && note.json && note.json.ok, 'agent append note ' + role, note.stdout + note.stderr);
  res.steps.push({ name: 'agent append note ' + role, ms: note.ms });

  // 3. 留言（A → B）与会商纪要提案（C）
  if (role === 'A') {
    const msg = cp(['agent', 'append', '--agent', id, '--kind', 'assert-note', '--target', 'msg:to:' + B,
      '--value', 'v2 灰度建议：先读 Hook 矩阵再放量子 Agent'].concat(common), wsRoot, env);
    must(msg.status === 0 && msg.json && msg.json.ok, 'A pocket message to B', msg.stdout + msg.stderr);
    res.steps.push({ name: 'agent append msg:to:B', ms: msg.ms });
    res.message = true;
  }
  if (role === 'C') {
    const cm = {
      schema: 'council-minutes/v1',
      councilId: 'council_4d0c0de00001',
      topic: 'WorkBuddy 插件包发布前的真相边界',
      participants: [A, B, C],
      statements: [
        { agentId: A, text: 'cp.js 绝不回退 Quan/Xi' },
        { agentId: B, text: 'WB1-WB4 测试全绿' },
        { agentId: C, text: '会商纪要仅作提案，不写 log.md' },
      ],
      conclusions: ['保持消息不是事实、会议不是记忆；按 4.0-yuan-wb 发布'],
      createdAt: '2026-12-25T21:00:00.000Z',
    };
    const council = cp(['agent', 'council', '--agent', id, '--council-minutes', JSON.stringify(cm)].concat(common), wsRoot, env);
    must(council.status === 0 && council.json && council.json.ok && council.json.councilDigest, 'C council proposal', council.stdout + council.stderr);
    res.councilDigest = council.json.councilDigest;
    res.steps.push({ name: 'agent council (council-minutes/v1)', ms: council.ms });
  }

  // 4. agent result
  resultDoc = {
    schema: 'agent-result/v1',
    resultId: 'res_' + ({ A: 'a1a1a1a1a1a1a1a1', B: 'b2b2b2b2b2b2b2b2', C: 'c3c3c3c3c3c3c3c3' }[role]),
    taskId: agent.taskId,
    agentId: id,
    capId: agent.capId,
    baseSnapshotId: agent.baseSnapshotId,
    status: 'completed',
    summary: resultSummary,
    claims: [],
    artifacts: [],
    proposedChanges: [],
    testsRun: [],
    blockedBy: [],
    createdAt: new Date().toISOString(),
  };
  const resultFile = path.join(state.dir, 'result-' + role + '.json');
  fs.writeFileSync(resultFile, JSON.stringify(resultDoc, null, 2) + '\n', 'utf8');
  const result = cp(['agent', 'result', '--agent', id, '--file', resultFile].concat(common), wsRoot, env);
  must(result.status === 0 && result.json && result.json.ok, 'agent result ' + role, result.stdout + result.stderr);
  res.steps.push({ name: 'agent result ' + role, ms: result.ms });
  res.slice = slice;
  fs.writeFileSync(path.join(state.dir, 'subagent-' + role + '.json'), JSON.stringify(res, null, 2) + '\n', 'utf8');
  return res;
}

// ── finalize：主 Agent 审批合并与全量核验 ────────────────────────────────────

function finalize(state) {
  const { wsRoot, keysDir, env, pocketDir, baseline, memory, agents } = state;
  const common = ['--workspace-dir', wsRoot, '--pocket', 'api', '--keys-dir', keysDir, '--json'];
  const logFile = path.join(pocketDir, 'log.md');
  const indexFile = path.join(pocketDir, 'index.md');
  const logBefore = fs.readFileSync(logFile, 'utf8');
  const indexBefore = fs.readFileSync(indexFile, 'utf8');
  const tBefore = (logBefore.match(/^## T\d+/gm) || []).length;
  const decisionsBefore = sha256OfFile(path.join(pocketDir, 'decisions.md'));
  const { createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
  const conflictNode = require(path.join(ROOT, 'shared', 'conflict-node'));
  const snapshotBefore = createSnapshot(pocketDir, { withNodeGraph: false }).snapshotId;
  const conflictsBefore = conflictNode.listConflictNodes(pocketDir).length;

  // 合并前：留言与会商在 committed 下不可见
  const preInbox = cp(['agent', 'inbox', '--agent', B, '--consistency', 'committed'].concat(common), wsRoot, env);
  must(preInbox.status === 0 && preInbox.json && preInbox.json.ok && preInbox.json.messages.length === 0,
    'unmerged message hidden in committed', preInbox.stdout);
  const ownInbox = cp(['agent', 'inbox', '--agent', A, '--consistency', 'own-writes'].concat(common), wsRoot, env);
  must(ownInbox.status === 0 && ownInbox.json && ownInbox.json.sent.length >= 1, 'own-writes exposes sender sent', ownInbox.stdout);

  // 主 Agent 预览 → 审批合并
  const preview = cp(['agent', 'merge'].concat(common), wsRoot, env);
  must(preview.status === 0 && preview.json && preview.json.ok && preview.json.applied === false, 'merge preview ok', preview.stdout + preview.stderr);
  step('agent merge preview', preview.ms, JSON.stringify(preview.json.preview));
  const merge = cp(['agent', 'merge', '--apply', '--approve', '--checkpoint'].concat(common), wsRoot, env);
  must(merge.status === 0 && merge.json && merge.json.ok && merge.json.applied === true, 'merge apply ok', merge.stdout + merge.stderr);
  metrics.approvals += 1;
  must(merge.json.checkpoint && merge.json.checkpoint.signature, 'merge checkpoint signed', merge.json.checkpoint);
  metrics.merges.push({ label: 'WB4 host merge (apply+approve+checkpoint)', ms: merge.ms,
    appliedEvents: (merge.json.appliedEvents || []).length,
    changesets: (merge.json.changesets || []).length,
    conflicts: (merge.json.materializedConflicts || []).length,
    conservation: merge.json.plan && merge.json.plan.conservation,
    checkpointSeq: merge.json.checkpoint.seq, signed: true });
  step('agent merge apply + approve + checkpoint', merge.ms, (merge.json.appliedEvents || []).length + ' events');

  // 真相不变（全部子 Agent 产出中，留言与会商不得写 log.md / decisions.md / snapshot / 冲突图）
  const logAfter = fs.readFileSync(logFile, 'utf8');
  must(!logAfter.includes('v2 灰度建议'), 'message text must never enter log.md');
  must(!logAfter.includes('WorkBuddy 插件包发布前的真相边界'), 'council topic must never enter log.md');
  must(!logAfter.includes('msg:to:'), 'msg: target must never enter log.md');
  must(sha256OfFile(path.join(pocketDir, 'decisions.md')) === decisionsBefore, 'decisions.md unchanged');
  // 3 个普通 assert-note + 3 个 agent result 摘要各落 1 个合法 T-block；留言/会商不产生 T-block
  const tAfter = (logAfter.match(/^## T\d+/gm) || []).length;
  must(tAfter - tBefore === 6, 'only the 6 ordinary note/result events append T-blocks', { tBefore, tAfter });
  // 把真相页恢复为合并前字节后，快照摘要必须与合并前完全一致（证明留言/会商对快照零影响）
  const probeRoot = path.join(state.dir, 'probe');
  const probePocket = path.join(probeRoot, 'ContextPocket');
  fs.rmSync(probeRoot, { recursive: true, force: true });
  fs.cpSync(pocketDir, probePocket, { recursive: true });
  fs.writeFileSync(path.join(probePocket, 'log.md'), logBefore);
  fs.writeFileSync(path.join(probePocket, 'index.md'), indexBefore);
  must(createSnapshot(probePocket, { withNodeGraph: false }).snapshotId === snapshotBefore, 'snapshot digest unchanged when truth restored');
  must(conflictNode.listConflictNodes(pocketDir).length === conflictsBefore, 'no conflict node created');

  // 合并后：留言可见、审计清单记录 proposalOnly
  const afterInbox = cp(['agent', 'inbox', '--agent', B, '--consistency', 'committed'].concat(common), wsRoot, env);
  must(afterInbox.status === 0 && afterInbox.json && afterInbox.json.ok, 'inbox after merge ok', afterInbox.stdout);
  must(afterInbox.json.messages.length === 1 && afterInbox.json.messages[0].merged === true, 'message visible after merge', afterInbox.json.messages);
  metrics.messages = afterInbox.json.messages.length;
  const stateDoc = require(path.join(ROOT, 'shared', 'agent-merge')).readMergeState(pocketDir);
  const msgChanges = stateDoc.changesets.filter((c) => c.message === true);
  const councilChanges = stateDoc.changesets.filter((c) => c.councilMinutesId === 'council_4d0c0de00001');
  must(msgChanges.length === 1 && msgChanges[0].proposalOnly === true, 'message recorded as proposed ChangeSet');
  must(councilChanges.length === 1 && councilChanges[0].proposalOnly === true, 'council recorded as proposed ChangeSet');
  metrics.councilEvents = councilChanges.length;

  // 幂等二次合并
  const again = cp(['agent', 'merge', '--apply', '--approve'].concat(common), wsRoot, env);
  must(again.status === 0 && again.json && again.json.ok && again.json.plan.conservation.input === 0, 'idempotent second merge', again.stdout);

  // 宿主记忆零改动
  must(sha256OfFile(memory.file) === memory.hash && fs.statSync(memory.file).mtimeMs === memory.mtimeMs,
    'host .workbuddy-ai/memory untouched', memory.file);

  // 审计导出与干净目录离线验证
  const bundlePath = path.join(state.dir, 'ledger-bundle.json');
  const exported = cp(['agent', 'audit', '--export', bundlePath].concat(common), wsRoot, env);
  must(exported.status === 0 && exported.json && exported.json.ok && exported.json.signed, 'audit --export ok', exported.stdout + exported.stderr);
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  metrics.exports.push({ ms: exported.ms, bytes: fs.statSync(bundlePath).size, signed: exported.json.signed, trust: exported.json.trust, counts: exported.json.counts });
  step('agent audit --export', exported.ms, fs.statSync(bundlePath).size + ' B');

  const cleanDir = path.join(state.dir, 'clean-verify');
  fs.mkdirSync(cleanDir, { recursive: true });
  fs.copyFileSync(bundlePath, path.join(cleanDir, 'bundle.json'));
  fs.writeFileSync(path.join(cleanDir, 'checkpoint.json'), JSON.stringify(merge.json.checkpoint, null, 2) + '\n');
  const verified = cp(['pocket', 'api', 'agent', 'audit', '--verify', path.join(cleanDir, 'bundle.json'),
    '--offline', '--key', bundle.signature.publicKey,
    '--checkpoint', path.join(cleanDir, 'checkpoint.json'), '--workspace-dir', wsRoot, '--json'], cleanDir, env);
  must(verified.status === 0 && verified.json && verified.json.ok && verified.json.trust === 'pinned',
    'offline pinned verify ok', verified.stdout + verified.stderr);
  metrics.verify.push({ ms: verified.ms, status: verified.status, trust: verified.json.trust });
  step('agent audit --verify --offline --key --checkpoint', verified.ms, 'trust=pinned');

  metrics.summary = {
    frameBytes: baseline.frameBytes,
    frameMs: baseline.frameMs,
    importMs: baseline.importMs,
    messages: metrics.messages,
    councilEvents: metrics.councilEvents,
    approvals: metrics.approvals,
    rejections: metrics.rejections.length,
    mergeMs: merge.ms,
    hostMemoryUntouched: true,
    truthUnchanged: true,
    conflicts: 0,
  };
  return metrics;
}

// ── CLI 入口 ─────────────────────────────────────────────────────────────────

async function main() {
  const argv = process.argv.slice(2);
  const idx = (flag) => argv.indexOf(flag);
  const prep = idx('--prepare');
  const sub = idx('--subagent');
  const fin = idx('--finalize');

  if (prep >= 0) {
    const state = prepare(path.resolve(argv[prep + 1]));
    if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: true, wsRoot: state.wsRoot, pocketDir: state.pocketDir, keysDir: state.keysDir, agents: state.agents }, null, 2) + '\n');
    else process.stdout.write('WB4 prepare ok: ' + state.wsRoot + '\n');
    return;
  }
  if (sub >= 0) {
    const state = loadState(path.resolve(argv[sub + 2]));
    const res = runSubagent(state, String(argv[sub + 1] || '').toUpperCase());
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }
  if (fin >= 0) {
    const state = loadState(path.resolve(argv[fin + 1]));
    const out = finalize(state);
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  // 一键复现：prepare → 3 个 Yuan 子 Agent 并行真实任务 → finalize
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-wb4-dogfood-'));
  const state = prepare(dir);
  const started = process.hrtime.bigint();
  const results = await Promise.all(['A', 'B', 'C'].map((role) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, '--subagent', role, dir], {
      cwd: ROOT, env: state.env, windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => {
      if (code !== 0) reject(new Error('subagent ' + role + ' failed (' + code + '): ' + stderr + stdout.slice(-600)));
      else resolve(JSON.parse(stdout));
    });
  })));
  step('3 parallel Yuan subagent tasks', msSince(started), results.map((r) => r.role + ':' + r.slice.bytes + 'B').join(', '));
  for (const r of results) {
    metrics.slices.push(r.slice);
    for (const s of r.steps) step(s.name, s.ms, s.note || null);
    if (r.message) metrics.messages += 1;
    if (r.councilDigest) metrics.councilEvents += 1;
    for (const rej of (r.rejections || [])) {
      if (!metrics.rejections.some((x) => x.label === rej.label)) metrics.rejections.push(rej);
    }
  }
  finalize(state);
  if (!KEEP) fs.rmSync(dir, { recursive: true, force: true });
  else process.stdout.write('WB4 dogfood kept at: ' + dir + '\n');
  process.stdout.write((JSON_OUT ? JSON.stringify(metrics, null, 2) : [
    'WB4 WorkBuddy host dogfood PASS',
    '  frame: ' + metrics.summary.frameBytes + ' B / ' + metrics.summary.frameMs + ' ms',
    '  merge: ' + metrics.summary.mergeMs + ' ms · approvals=' + metrics.summary.approvals +
      ' · messages=' + metrics.summary.messages + ' · council=' + metrics.summary.councilEvents +
      ' · rejections=' + metrics.summary.rejections,
    '  host .workbuddy-ai/memory untouched · truth unchanged · conflicts=0',
  ].join('\n')) + '\n');
}

main().catch((error) => {
  process.stderr.write((error && error.stack) || String(error) + '\n');
  process.exit(1);
});
