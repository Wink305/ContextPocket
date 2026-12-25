'use strict';

/**
 * ContextPocket 4.0 M6 — 多智能体协作 dogfood（手工基准，不进 npm test）
 *
 * 用真实 CLI 进程 + MCP stdio 走一遍 4.0 协作面：
 *   bootstrap → log append → pack --compile --save → session checkpoint/resume →
 *   dispatch ×3（CLI ×2 + MCP ×1）→ agent context ×3 → 子智能体 append/result
 *   （含一对并发 claim）→ 越界拒绝 ×N → merge 预览/应用 → 并行 merge 竞争 →
 *   conflict 列表/无审批尝试/裁决 → audit → audit --export →
 *   干净目录 --offline --verify（钉住公钥/不钉/钉检查点）→ cap revoke → audit 复查。
 *
 * 用法：node tests/profile-agent-4.0.js [--json] [--keep]
 * 只写临时目录（project / keys / home / clean）；不写仓库、不写 ~/.contextpocket。
 *
 * 诚实边界（写进 docs/BENCH-4.0.md）：
 *   - 未接真实模型：子智能体的"思考"由脚本按固定剧本生成；验证的是协议、账本、
 *     边界与耗时，不是模型协作质量；
 *   - CLI `agent append` 默认带全前沿因果上下文（后写者因果在后写者之后），
 *     因此并发冲突对由脚本以库 API 显式 ctx 写入（模拟隔离运行时的基线切片），
 *     与 CLI/MCP 走同一校验与落盘路径；
 *   - 未在 WorkBuddy 宿主验证（插件包属 4.0-yuan-wb）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const MCP = path.join(ROOT, 'mcp-server.js');
const agentMerge = require(path.join(ROOT, 'shared', 'agent-merge'));
const actorLib = require(path.join(ROOT, 'shared', 'actor'));
const ledgerBundle = require(path.join(ROOT, 'shared', 'ledger-bundle'));

const JSON_OUT = process.argv.includes('--json');
const KEEP = process.argv.includes('--keep');

const A = 'ag_a1a1a1a1a1a1';
const B = 'ag_b2b2b2b2b2b2';
const C = 'ag_c3c3c3c3c3c3';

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
  steps: [],
  frames: [],
  slices: [],
  merges: [],
  conflicts: [],
  rejections: [],
  approvals: 0,
  exports: [],
  verify: [],
  failures: [],
};

function round(n) {
  return Math.round(n * 100) / 100;
}

function msSince(start) {
  return round(Number(process.hrtime.bigint() - start) / 1e6);
}

function must(cond, label, detail) {
  if (!cond) {
    const suffix = detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
    throw new Error('dogfood expectation failed: ' + label + suffix);
  }
}

function step(name, ms, note) {
  metrics.steps.push({ name, ms, note: note || null });
}

function parseJsonOutput(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { /* fall through */ }
  const lines = raw.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch (e) { /* keep looking */ }
  }
  return null;
}

function runCli(args, cwd, env) {
  const start = process.hrtime.bigint();
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', timeout: 60000 });
  const ms = msSince(start);
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', json: parseJsonOutput(res.stdout), ms, args };
}

function runCliAsync(args, cwd, env) {
  return new Promise((resolve, reject) => {
    const start = process.hrtime.bigint();
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stdout, stderr, json: parseJsonOutput(stdout), ms: msSince(start), args });
    });
  });
}

function startMcp(cwd, env) {
  const child = spawn(process.execPath, [MCP], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const messages = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch (e) { continue; }
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (messages.length >= waiters[i].want) { const w = waiters.splice(i, 1)[0]; w.resolve(); }
      }
    }
  });
  return {
    child, messages,
    send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); },
    waitFor(count, timeoutMs = 30000) {
      if (messages.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for MCP message ' + count)), timeoutMs);
        waiters.push({ want: count, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    },
  };
}

async function mcpCall(cwd, env, name, args) {
  const start = process.hrtime.bigint();
  const srv = startMcp(cwd, env);
  srv.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'profile-agent-4.0', version: '0' } } });
  srv.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
  try {
    await srv.waitFor(2);
    const res = srv.messages.find((m) => m.id === 2);
    if (!res) throw new Error('MCP 没有回包：' + name);
    return { result: res.result, structured: res.result && res.result.structuredContent, isError: !!(res.result && res.result.isError), ms: msSince(start) };
  } finally {
    srv.child.kill();
  }
}

function writeProject(projectDir) {
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
    name: 'dogfood-token-service',
    version: '1.0.0',
    private: true,
    scripts: { test: 'node test/token.test.js' },
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(projectDir, 'README.md'), [
    '# dogfood-token-service',
    '',
    'A tiny token service used only as a dogfood fixture for ContextPocket 4.0 multi-agent collaboration.',
    '',
    '- Access tokens live 15 minutes.',
    '- Refresh tokens rotate on every use; reuse of a rotated token revokes the session.',
    '- API requests retry once on 401 after refreshing the token.',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(projectDir, 'src', 'token.js'), [
    "'use strict';",
    '',
    'function issueToken(userId, now = Date.now()) {',
    "  return { userId, kind: 'access', expiresAt: now + 15 * 60 * 1000 };",
    '}',
    '',
    'function refreshToken(handle) {',
    "  return { handle, rotated: true, expiresAt: Date.now() + 7 * 24 * 3600 * 1000 };",
    '}',
    '',
    'module.exports = { issueToken, refreshToken };',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(projectDir, 'src', 'session.js'), [
    "'use strict';",
    '',
    'const sessions = new Map();',
    '',
    'function saveSession(sessionId, refreshHandle) {',
    '  sessions.set(sessionId, { refreshHandle, reused: false });',
    '  return sessions.get(sessionId);',
    '}',
    '',
    'module.exports = { saveSession, sessions };',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(projectDir, 'src', 'api.js'), [
    "'use strict';",
    '',
    'async function requestWithRefresh(call, refresh) {',
    '  const first = await call();',
    '  if (first && first.status === 401) {',
    '    await refresh();',
    '    return call();',
    '  }',
    '  return first;',
    '}',
    '',
    'module.exports = { requestWithRefresh };',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(projectDir, 'test', 'token.test.js'), [
    "'use strict';",
    "const assert = require('assert');",
    "const { issueToken, refreshToken } = require('../src/token');",
    '',
    'const token = issueToken(\'u1\');',
    "assert.strictEqual(token.kind, 'access');",
    "assert.strictEqual(refreshToken('h1').rotated, true);",
    "console.log('token.test.js ok');",
    '',
  ].join('\n'));
}

function git(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000 });
}

function makeContributor(pocketDir, keysDir) {
  const id = 'human_' + crypto.randomBytes(4).toString('hex');
  const key = actorLib.loadOrCreateKey(id, { keysDir });
  const actor = actorLib.createActor({
    actorId: id,
    kind: 'human',
    displayName: 'Dogfood Contributor',
    roles: ['contributor'],
    trustDomain: 'td:local',
  }, { privateKey: key.privateKey });
  const dir = path.join(pocketDir, '.contextpocket', 'actors');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(actor, null, 2) + '\n');
  return actor;
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-dogfood-4.0-'));
  const projectDir = path.join(tempRoot, 'project');
  const keysDir = path.join(tempRoot, 'keys');
  const homeDir = path.join(tempRoot, 'home');
  const cleanDir = path.join(tempRoot, 'clean');
  for (const dir of [projectDir, keysDir, homeDir, cleanDir]) fs.mkdirSync(dir, { recursive: true });
  const env = Object.assign({}, process.env, {
    CONTEXTPOCKET_HOME: homeDir,
    CONTEXTPOCKET_KEYS_DIR: keysDir,
  });
  writeProject(projectDir);
  const gitInit = git(projectDir, ['init', '-q']);
  if (gitInit.status === 0) {
    git(projectDir, ['config', 'user.email', 'dogfood@example.invalid']);
    git(projectDir, ['config', 'user.name', 'dogfood']);
    git(projectDir, ['add', '-A']);
    git(projectDir, ['commit', '-q', '-m', 'dogfood fixture']);
  }
  metrics.environment.git = gitInit.status === 0 ? 'ok' : 'unavailable';

  try {
    // ── 1. bootstrap + 主 Agent 记忆 ────────────────────────────────────────
    const boot = runCli(['bootstrap', '--no-hub', '--json'], projectDir, env);
    must(boot.status === 0 && boot.json && boot.json.ok, 'bootstrap ok', boot.stdout + boot.stderr);
    step('bootstrap', boot.ms);
    const pocketDir = path.join(projectDir, 'ContextPocket');

    const turn = runCli([
      'log', 'append',
      '--gist', 'Token refresh rotates refresh tokens on every use',
      '--user', 'Add refresh token rotation to the token service',
      '--action', 'edit src/token.js — refreshToken marks handle rotated and extends expiry',
      '--tags', 'auth,token',
      '--author', 'dogfood-lead',
      '--json',
    ], projectDir, env);
    must(turn.status === 0 && turn.json && turn.json.ok !== false, 'log append ok', turn.stdout + turn.stderr);
    step('log append', turn.ms);

    // ── 2. 主 Agent 编译帧 + 会话连续性 ────────────────────────────────────
    const compiled = runCli(['pack', 'refresh token rotation', '--compile', '--save', '--json'], projectDir, env);
    must(compiled.status === 0 && compiled.json && compiled.json.ok, 'pack --compile --save ok', compiled.stdout + compiled.stderr);
    must(compiled.json.saved && fs.existsSync(compiled.json.saved), 'frame artifact saved on disk', compiled.json.saved);
    const frameBytes = fs.statSync(compiled.json.saved).size;
    metrics.frames.push({
      label: 'pack --compile --save',
      ms: compiled.ms,
      bytes: frameBytes,
      pages: Array.isArray(compiled.json.frame && compiled.json.frame.pages) ? compiled.json.frame.pages.length : 0,
      verdict: compiled.json.verdict,
    });
    step('pack --compile --save', compiled.ms, frameBytes + ' B');

    const checkpoint = runCli(['session', 'checkpoint', '--goal', 'Implement refresh token rotation', '--record', '--json'], projectDir, env);
    must(checkpoint.status === 0 && checkpoint.json && checkpoint.json.ok, 'session checkpoint --record ok', checkpoint.stdout + checkpoint.stderr);
    must(checkpoint.json.taskId, 'session checkpoint returns taskId', checkpoint.json);
    metrics.frames.push({
      label: 'session checkpoint --record',
      ms: checkpoint.ms,
      bytes: Buffer.byteLength(JSON.stringify(checkpoint.json), 'utf8'),
      pages: null,
      verdict: checkpoint.json.recorded ? 'recorded' : 'read-only',
    });
    step('session checkpoint --record', checkpoint.ms);

    const resumed = runCli(['session', 'resume', '--from', checkpoint.json.taskId, '--record', '--json'], projectDir, env);
    must(resumed.status === 0 && resumed.json && resumed.json.ok, 'session resume --record ok', resumed.stdout + resumed.stderr);
    metrics.frames.push({
      label: 'session resume --record',
      ms: resumed.ms,
      bytes: Buffer.byteLength(JSON.stringify(resumed.json), 'utf8'),
      pages: Array.isArray(resumed.json.frame && resumed.json.frame.pages) ? resumed.json.frame.pages.length : 0,
      verdict: resumed.json.verdict || (resumed.json.recorded ? 'recorded' : null),
    });
    step('session resume --record', resumed.ms);

    // ── 3. dispatch 三个子智能体（CLI ×2 + MCP ×1）────────────────────────
    const scopeA = { write: { claims: ['claim:token-refresh'], eventTypes: ['assert-note', 'assert-claim'], files: ['src/token.js'] } };
    const scopeB = { write: { claims: ['claim:token-refresh'], eventTypes: ['assert-note', 'assert-claim'], files: ['src/session.js'] } };
    const scopeC = { write: { claims: ['claim:api-timeout'], eventTypes: ['assert-note', 'assert-claim'], files: ['src/api.js'] } };

    const dA = runCli(['agent', 'dispatch', '--agent', A, '--role', 'implementer', '--scope', JSON.stringify(scopeA), '--keys-dir', keysDir, '--json'], projectDir, env);
    must(dA.status === 0 && dA.json && dA.json.ok, 'dispatch A via CLI', dA.stdout + dA.stderr);
    step('agent dispatch A (CLI)', dA.ms);

    const dB = runCli(['agent', 'dispatch', '--agent', B, '--role', 'implementer', '--scope', JSON.stringify(scopeB), '--keys-dir', keysDir, '--json'], projectDir, env);
    must(dB.status === 0 && dB.json && dB.json.ok, 'dispatch B via CLI', dB.stdout + dB.stderr);
    step('agent dispatch B (CLI)', dB.ms);

    const dC = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'dispatch', agentId: C, role: 'implementer', scope: scopeC, keysDir });
    must(dC.isError === false && dC.structured && dC.structured.ok, 'dispatch C via MCP', dC.result);
    step('agent dispatch C (MCP)', dC.ms);

    const caps = { A: dA.json.capId, B: dB.json.capId, C: dC.structured.capId };

    // ── 4. 子智能体读取上下文切片 ─────────────────────────────────────────
    const ctxA = runCli(['agent', 'context', '--agent', A, '--keys-dir', keysDir, '--json'], projectDir, env);
    must(ctxA.status === 0 && ctxA.json && ctxA.json.ok, 'context A ok', ctxA.stdout + ctxA.stderr);
    metrics.slices.push({ agent: 'A', via: 'cli', ms: ctxA.ms, bytes: ctxA.json.budget.used, pages: ctxA.json.pages.length });
    step('agent context A (CLI)', ctxA.ms, ctxA.json.budget.used + ' B');

    const ctxB = runCli(['agent', 'context', '--agent', B, '--keys-dir', keysDir, '--json'], projectDir, env);
    must(ctxB.status === 0 && ctxB.json && ctxB.json.ok, 'context B ok', ctxB.stdout + ctxB.stderr);
    metrics.slices.push({ agent: 'B', via: 'cli', ms: ctxB.ms, bytes: ctxB.json.budget.used, pages: ctxB.json.pages.length });
    step('agent context B (CLI)', ctxB.ms, ctxB.json.budget.used + ' B');

    const ctxC = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'context', agentId: C, keysDir });
    must(ctxC.isError === false && ctxC.structured && ctxC.structured.ok, 'context C via MCP', ctxC.result);
    metrics.slices.push({ agent: 'C', via: 'mcp', ms: ctxC.ms, bytes: ctxC.structured.budget.used, pages: ctxC.structured.pages.length });
    step('agent context C (MCP)', ctxC.ms, ctxC.structured.budget.used + ' B');

    // ── 5. 子智能体写入（提案；未合并不可见）──────────────────────────────
    const aClaim = runCli([
      'agent', 'append', '--agent', A, '--kind', 'assert-claim', '--target', 'claim:token-refresh',
      '--value', JSON.stringify({ text: 'refresh tokens rotate on every use', strength: 'inferred' }),
      '--files', 'src/token.js', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    must(aClaim.status === 0 && aClaim.json && aClaim.json.ok, 'A append claim via CLI', aClaim.stdout + aClaim.stderr);
    step('agent append A claim (CLI)', aClaim.ms);

    const aNote = runCli([
      'agent', 'append', '--agent', A, '--kind', 'assert-note', '--target', 'note:token',
      '--value', 'access tokens live 15 minutes', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    must(aNote.status === 0 && aNote.json && aNote.json.ok, 'A append note via CLI', aNote.stdout + aNote.stderr);
    step('agent append A note (CLI)', aNote.ms);

    // 并发对：B 的写入模拟"隔离运行时只看到自己的基线"（ctx 只含自己 seq 0）。
    const bStart = process.hrtime.bigint();
    const bClaim = agentMerge.append(pocketDir, {
      capId: caps.B,
      kind: 'assert-claim',
      target: 'claim:token-refresh',
      value: { text: 'refresh tokens are long-lived and reused', strength: 'inferred' },
      files: ['src/session.js'],
      ctx: { [B]: 0 },
      keysDir,
    });
    const bClaimMs = msSince(bStart);
    must(bClaim.ok === true, 'B concurrent claim append (explicit ctx)', bClaim);
    step('agent append B claim (explicit ctx)', bClaimMs);

    const bNote = runCli([
      'agent', 'append', '--agent', B, '--kind', 'assert-note', '--target', 'note:session',
      '--value', 'session store keeps the refresh handle', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    must(bNote.status === 0 && bNote.json && bNote.json.ok, 'B append note via CLI', bNote.stdout + bNote.stderr);
    step('agent append B note (CLI)', bNote.ms);

    const cNote = await mcpCall(projectDir, env, 'context_pocket_agent', {
      action: 'append', agentId: C, kind: 'assert-note', target: 'note:api', value: '401 triggers one refresh retry', keysDir,
    });
    must(cNote.isError === false && cNote.structured && cNote.structured.ok, 'C append note via MCP', cNote.result);
    step('agent append C note (MCP)', cNote.ms);

    const cResultDoc = {
      schema: 'agent-result/v1',
      resultId: 'res_0123456789abcdef',
      taskId: dC.structured.taskId,
      agentId: C,
      capId: caps.C,
      baseSnapshotId: dC.structured.lease.baseSnapshotId,
      status: 'completed',
      summary: 'API timeout wired to token refresh',
      claims: [{ id: 'api-timeout', text: 'API requests retry once on 401 after refreshing the token', anchors: [], strength: 'inferred' }],
      artifacts: [],
      proposedChanges: [],
      testsRun: [],
      blockedBy: [],
      createdAt: new Date().toISOString(),
    };
    const cResult = await mcpCall(projectDir, env, 'context_pocket_agent', { action: 'result', agentId: C, result: cResultDoc, keysDir });
    must(cResult.isError === false && cResult.structured && cResult.structured.ok, 'C result via MCP', cResult.result);
    step('agent result C (MCP)', cResult.ms, (cResult.structured.events || []).length + ' events');

    // ── 6. 越界拒绝（逐条记录错误码，不写真相）─────────────────────────────
    function recordRejection(label, res) {
      const code = res.json && (res.json.code || res.json.error) || null;
      metrics.rejections.push({ label, status: res.status, code, ms: res.ms });
      must(res.status === 1 && res.json && res.json.ok === false, 'rejection expected: ' + label, res.stdout + res.stderr);
      return code;
    }

    recordRejection('A claim outside scope (claim:api-timeout)', runCli([
      'agent', 'append', '--agent', A, '--kind', 'assert-claim', '--target', 'claim:api-timeout',
      '--value', JSON.stringify({ text: 'out of scope', strength: 'inferred' }), '--keys-dir', keysDir, '--json',
    ], projectDir, env));
    recordRejection('A event type outside scope (propose-knowledge)', runCli([
      'agent', 'append', '--agent', A, '--kind', 'propose-knowledge', '--target', 'knowledge.md',
      '--value', JSON.stringify({ baseSnapshotId: dA.json.lease.baseSnapshotId, summary: 'out of scope' }), '--keys-dir', keysDir, '--json',
    ], projectDir, env));
    recordRejection('A file outside write scope (src/session.js)', runCli([
      'agent', 'append', '--agent', A, '--kind', 'assert-note', '--target', 'note:x',
      '--value', 'x', '--files', 'src/session.js', '--keys-dir', keysDir, '--json',
    ], projectDir, env));
    recordRejection('dispatch bad agent id', runCli([
      'agent', 'dispatch', '--agent', 'bad-id', '--role', 'implementer', '--keys-dir', keysDir, '--json',
    ], projectDir, env));

    // ── 7. 合并：预览 → 贡献者越权被拒 → 应用 ──────────────────────────────
    const preview = runCli(['agent', 'merge', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(preview.status === 0 && preview.json && preview.json.ok && preview.json.applied === false, 'merge preview ok', preview.stdout + preview.stderr);
    step('agent merge preview', preview.ms, JSON.stringify(preview.json.preview));
    must(preview.json.preview.conflicts >= 1, 'preview reports at least one conflict', preview.json.preview);

    const contributor = makeContributor(pocketDir, keysDir);
    const deniedMerge = runCli([
      'agent', 'merge', '--apply', '--approve', '--checkpoint', '--actor', contributor.actorId, '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    const deniedCode = recordRejection('contributor merge (ROLE_REQUIRED)', deniedMerge);
    must(deniedCode === 'ROLE_REQUIRED', 'contributor merge rejected with ROLE_REQUIRED', deniedMerge.json);

    const merge1 = runCli(['agent', 'merge', '--apply', '--approve', '--checkpoint', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(merge1.status === 0 && merge1.json && merge1.json.ok && merge1.json.applied === true, 'merge apply ok', merge1.stdout + merge1.stderr);
    metrics.approvals += 1;
    must(merge1.json.checkpoint && merge1.json.checkpoint.signature, 'merge checkpoint signed by default', merge1.json.checkpoint);
    must(merge1.json.materializedConflicts && merge1.json.materializedConflicts.length >= 1, 'conflict materialized', merge1.json.materializedConflicts);
    metrics.merges.push({
      label: 'merge #1 (apply+approve+checkpoint)',
      ms: merge1.ms,
      ok: true,
      applied: true,
      appliedEvents: (merge1.json.appliedEvents || []).length,
      conflicts: merge1.json.materializedConflicts.length,
      changesets: (merge1.json.changesets || []).length,
      checkpointSeq: merge1.json.checkpoint && merge1.json.checkpoint.seq,
      signed: true,
    });
    step('agent merge apply #1', merge1.ms, merge1.json.materializedConflicts.length + ' conflict(s)');
    for (const c of merge1.json.materializedConflicts) metrics.conflicts.push({ id: c.conflictId || c.id, kind: c.kind || null, status: 'open' });
    let latestCheckpoint = merge1.json.checkpoint;

    // ── 8. 并行 merge 竞争：同一批新事件，两个真实 CLI 进程同时提交 ─────────
    const aNote2 = runCli([
      'agent', 'append', '--agent', A, '--kind', 'assert-note', '--target', 'note:token',
      '--value', 'rotation invalidates the previous refresh handle', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    must(aNote2.status === 0 && aNote2.json && aNote2.json.ok, 'A second note via CLI', aNote2.stdout + aNote2.stderr);

    const raceArgs = ['agent', 'merge', '--apply', '--approve', '--checkpoint', '--keys-dir', keysDir, '--json'];
    const race = await Promise.all([
      runCliAsync(raceArgs, projectDir, env),
      runCliAsync(raceArgs, projectDir, env),
    ]);
    const raceSummary = race.map((r, i) => ({
      proc: i + 1,
      status: r.status,
      ms: r.ms,
      ok: !!(r.json && r.json.ok),
      applied: !!(r.json && r.json.applied),
      idempotent: !!(r.json && r.json.idempotent),
      appliedEvents: r.json && Array.isArray(r.json.appliedEvents) ? r.json.appliedEvents.length : null,
      code: r.json && r.json.code || null,
    }));
    must(raceSummary.every((r) => r.status === 0 && r.ok && r.applied), 'parallel merge: both exit 0 and applied', raceSummary);
    must(raceSummary.filter((r) => r.appliedEvents > 0).length === 1, 'parallel merge: exactly one process applies the new event', raceSummary);
    metrics.merges.push({
      label: 'merge #2/#3 (parallel race)',
      ms: round(Math.max(...raceSummary.map((r) => r.ms))),
      ok: true,
      applied: true,
      race: raceSummary,
    });
    for (const r of race) {
      if (r.json && r.json.checkpoint && r.json.checkpoint.signature) latestCheckpoint = r.json.checkpoint;
    }

    // ── 9. 冲突列表、无审批尝试、裁决 ───────────────────────────────────────
    const list = runCli(['agent', 'conflicts', '--all', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(list.status === 0 && list.json && list.json.ok, 'conflicts list ok', list.stdout + list.stderr);
    step('agent conflicts --all', list.ms, list.json.total + ' total / ' + list.json.open + ' open');
    const openConflicts = list.json.conflicts.filter((c) => c.status === 'open');
    must(openConflicts.length >= 1, 'open conflict present', list.json);
    const conflictId = openConflicts[0].conflictId || openConflicts[0].id;

    const noApprove = runCli(['agent', 'conflicts', '--resolve', conflictId, '--resolution', 'choose-a', '--keys-dir', keysDir, '--json'], projectDir, env);
    const noApproveCode = recordRejection('resolve conflict without --approve (APPROVAL_REQUIRED)', noApprove);
    must(noApproveCode === 'APPROVAL_REQUIRED', 'resolve requires approval', noApprove.json);

    const resolved = runCli(['agent', 'conflicts', '--resolve', conflictId, '--resolution', 'choose-a', '--approve', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(resolved.status === 0 && resolved.json && resolved.json.ok, 'conflict resolve ok', resolved.stdout + resolved.stderr);
    metrics.approvals += 1;
    metrics.conflicts.push({ id: conflictId, resolution: 'choose-a', ms: resolved.ms, status: resolved.json.conflict && resolved.json.conflict.status });
    step('agent conflicts --resolve choose-a --approve', resolved.ms);

    // ── 10. audit、导出、离线验证 ───────────────────────────────────────────
    const audit1 = runCli(['agent', 'audit', '--strict', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(audit1.status === 0 && audit1.json && audit1.json.ok, 'audit --strict ok', audit1.stdout + audit1.stderr);
    must(audit1.json.hubReady && audit1.json.hubReady.ready === true, 'hub-ready after dogfood', audit1.json.hubReady);
    step('agent audit --strict', audit1.ms, 'hubReady=' + audit1.json.hubReady.ready);

    const bundlePath = path.join(tempRoot, 'ledger-bundle.json');
    const exported = runCli(['agent', 'audit', '--export', bundlePath, '--keys-dir', keysDir, '--json'], projectDir, env);
    must(exported.status === 0 && exported.json && exported.json.ok && exported.json.signed === true, 'audit --export ok', exported.stdout + exported.stderr);
    must(fs.existsSync(bundlePath), 'bundle file written', bundlePath);
    const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const pub = bundle.signature.publicKey;
    metrics.exports.push({
      ms: exported.ms,
      bytes: fs.statSync(bundlePath).size,
      signed: exported.json.signed,
      trust: exported.json.trust,
      counts: exported.json.counts,
    });
    step('agent audit --export', exported.ms, JSON.stringify(exported.json.counts));

    fs.copyFileSync(bundlePath, path.join(cleanDir, 'bundle.json'));
    fs.writeFileSync(path.join(cleanDir, 'checkpoint.json'), JSON.stringify(latestCheckpoint, null, 2) + '\n');

    const verifyPinned = runCli([
      'agent', 'audit', '--verify', 'bundle.json', '--offline', '--key', pub, '--checkpoint', 'checkpoint.json', '--json',
    ], cleanDir, env);
    must(verifyPinned.status === 0 && verifyPinned.json && verifyPinned.json.ok === true, 'offline verify pinned ok', verifyPinned.stdout + verifyPinned.stderr);
    must(verifyPinned.json.trust === 'pinned', 'pinned trust level', verifyPinned.json);
    must(verifyPinned.json.checkpoint && verifyPinned.json.checkpoint.matched >= 1, 'pinned checkpoint matched', verifyPinned.json.checkpoint);
    metrics.verify.push({ label: 'pinned key + checkpoint', status: verifyPinned.status, ms: verifyPinned.ms, trust: verifyPinned.json.trust, checkpoint: verifyPinned.json.checkpoint, ok: verifyPinned.json.ok });
    step('agent audit --verify (pinned + checkpoint, clean dir)', verifyPinned.ms);

    const verifySelf = runCli(['agent', 'audit', '--verify', 'bundle.json', '--offline', '--json'], cleanDir, env);
    must(verifySelf.status === 2 && verifySelf.json && verifySelf.json.ok === true && verifySelf.json.trust === 'self-signed', 'offline verify without pin exits 2', verifySelf.stdout + verifySelf.stderr);
    metrics.verify.push({ label: 'self-signed (no pin)', status: verifySelf.status, ms: verifySelf.ms, trust: verifySelf.json.trust, ok: verifySelf.json.ok });
    step('agent audit --verify (no pin → exit 2)', verifySelf.ms);

    // ── 11. 撤销能力 + 撤销后写入被拒 + 复查 ────────────────────────────────
    const revoked = runCli([
      'agent', 'cap', 'revoke', '--cap-id', caps.B, '--reason', 'work complete', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    must(revoked.status === 0 && revoked.json && revoked.json.ok, 'cap revoke ok', revoked.stdout + revoked.stderr);
    must(revoked.json.revocation && revoked.json.revocation.signature, 'revocation signed by default', revoked.json.revocation);
    step('agent cap revoke B', revoked.ms);

    const afterRevoke = runCli([
      'agent', 'append', '--agent', B, '--kind', 'assert-note', '--target', 'note:after',
      '--value', 'should be rejected', '--keys-dir', keysDir, '--json',
    ], projectDir, env);
    const revokeCode = recordRejection('revoked cap append', afterRevoke);
    must(/REVOK/.test(String(revokeCode)), 'revoked cap rejected with a revoke code', revokeCode);

    // strict 模式按设计把 minEpoch < ledger.epoch 的其他未撤销 cap 判为 REVOCATION_STALE（tests/agent-cap.js 锁定）；
    // 普通 audit 把撤销/过期视为正常生命周期，应 ok=true 且 hubReady.ready=true。
    const strictAfterRevoke = runCli(['agent', 'audit', '--strict', '--keys-dir', keysDir, '--json'], projectDir, env);
    const staleCodes = strictAfterRevoke.json && Array.isArray(strictAfterRevoke.json.issues)
      ? strictAfterRevoke.json.issues.map((i) => i.code) : [];
    must(strictAfterRevoke.status === 1 && strictAfterRevoke.json && strictAfterRevoke.json.ok === false
      && staleCodes.length > 0 && staleCodes.every((c) => c === 'REVOCATION_STALE'),
      'strict audit after revoke reports REVOCATION_STALE', strictAfterRevoke.stdout + strictAfterRevoke.stderr);

    const audit2 = runCli(['agent', 'audit', '--keys-dir', keysDir, '--json'], projectDir, env);
    must(audit2.status === 0 && audit2.json && audit2.json.ok, 'final audit ok', audit2.stdout + audit2.stderr);
    must(audit2.json.hubReady && audit2.json.hubReady.ready === true, 'hub-ready after revoke', audit2.json.hubReady);
    metrics.finalAudit = {
      ms: audit2.ms,
      ok: audit2.json.ok,
      hubReady: audit2.json.hubReady,
      summary: audit2.json.summary,
      strictAfterRevoke: { status: strictAfterRevoke.status, ok: strictAfterRevoke.json.ok, issueCodes: staleCodes },
    };
    step('agent audit (final; strict epoch check recorded)', audit2.ms);

    metrics.finalExport = ledgerBundle.exportLedgerBundle(pocketDir, { keysDir });
    metrics.ok = metrics.failures.length === 0;
    metrics.tempRoot = KEEP ? tempRoot : null;
  } finally {
    if (!KEEP) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ }
    }
  }

  return metrics;
}

if (require.main === module) {
  main().then((result) => {
    if (JSON_OUT) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else {
      const env = result.environment;
      console.log('');
      console.log('  ContextPocket 4.0 M6 multi-agent dogfood — ' + env.date);
      console.log('  ' + env.platform + ' ' + env.release + ' / ' + env.arch + ' / Node ' + env.node + ' / ' + env.cpu + ' / ' + env.memGB + ' GB');
      console.log('');
      console.log('  Steps:');
      for (const s of result.steps) {
        console.log('    ' + String(s.ms).padStart(8) + ' ms  ' + s.name + (s.note ? '  [' + s.note + ']' : ''));
      }
      console.log('');
      console.log('  Frames:');
      for (const f of result.frames) {
        console.log('    ' + String(f.ms).padStart(8) + ' ms  ' + f.label + '  bytes=' + f.bytes + ' pages=' + f.pages + ' verdict=' + f.verdict);
      }
      console.log('  Slices:');
      for (const s of result.slices) {
        console.log('    ' + String(s.ms).padStart(8) + ' ms  agent ' + s.agent + ' (' + s.via + ')  bytes=' + s.bytes + ' pages=' + s.pages);
      }
      console.log('  Merges:');
      for (const m of result.merges) {
        console.log('    ' + String(m.ms).padStart(8) + ' ms  ' + m.label + (m.race ? '  race=' + JSON.stringify(m.race.map((r) => ({ p: r.proc, ms: r.ms, appliedEvents: r.appliedEvents, idempotent: r.idempotent }))) : ''));
      }
      console.log('  Conflicts: ' + result.conflicts.length + '  Approvals: ' + result.approvals + '  Rejections: ' + result.rejections.length);
      for (const r of result.rejections) console.log('    rejected: ' + r.label + ' → ' + r.code + ' (' + r.ms + ' ms)');
      console.log('  Export: ' + JSON.stringify(result.exports));
      console.log('  Verify: ' + JSON.stringify(result.verify.map((v) => ({ label: v.label, status: v.status, trust: v.trust, ms: v.ms }))));
      console.log('  Final audit: hubReady=' + result.finalAudit.hubReady.ready + ' summary=' + JSON.stringify(result.finalAudit.summary));
      console.log('');
    }
    process.exit(result.ok ? 0 : 1);
  }).catch((error) => {
    if (JSON_OUT) process.stdout.write(JSON.stringify({ ok: false, error: error.message, stack: error.stack }, null, 2) + '\n');
    console.error(error && error.stack || String(error));
    process.exit(1);
  });
}

module.exports = { main };
