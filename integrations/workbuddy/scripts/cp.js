#!/usr/bin/env node
'use strict';

/**
 * ContextPocket 4.0-yuan-wb — WorkBuddy plugin thin wrapper.
 *
 * Hard rules:
 *  - Forwards ONLY to Yuan (`lang/bin/context-pocket-yuan.js` and
 *    `lang/mcp-server-yuan.js`), or the bundled `runtime/lang/...` copy inside a
 *    release zip. Never falls back to Quan (`bin/context-pocket.js`) or Xi.
 *  - `mcp` mode uses stdio inherit and never writes to stdout before spawning.
 *  - Hook scripts never write files, never touch keys, and never touch WorkBuddy memory.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN_ROOT = path.resolve(__dirname, '..');

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function resolveYuan(kind) {
  const isCli = kind === 'cli';
  const envKey = isCli ? 'CONTEXT_POCKET_YUAN_CLI' : 'CONTEXT_POCKET_YUAN_MCP';
  const explicit = process.env[envKey];
  const bundledRel = isCli
    ? ['runtime', 'lang', 'bin', 'context-pocket-yuan.js']
    : ['runtime', 'lang', 'mcp-server-yuan.js'];
  const repoRel = isCli
    ? ['lang', 'bin', 'context-pocket-yuan.js']
    : ['lang', 'mcp-server-yuan.js'];

  if (explicit) {
    const resolved = path.resolve(explicit);
    // 显式覆盖路径若不存在直接返回 null（fail-closed），不悄悄落到其它版本。
    return fs.existsSync(resolved) && fs.statSync(resolved).isFile() ? resolved : null;
  }
  return firstExisting([
    path.join.apply(path, [PLUGIN_ROOT].concat(bundledRel)),
    path.resolve.apply(path, [PLUGIN_ROOT, '..', '..'].concat(repoRel)),
  ]);
}

function childEnv(extra) {
  return Object.assign({}, process.env, {
    CONTEXT_POCKET_SUBAGENT_EDITION: process.env.CONTEXT_POCKET_SUBAGENT_EDITION || 'yuan',
  }, extra || {});
}

function runChild(script, args, options = {}) {
  const result = spawnSync(process.execPath, [script].concat(args), {
    stdio: options.stdio || 'inherit',
    encoding: options.encoding,
    input: options.input,
    timeout: options.timeout,
    maxBuffer: options.maxBuffer || 16 * 1024 * 1024,
    cwd: options.cwd || process.cwd(),
    env: childEnv(options.env),
    windowsHide: true,
  });
  return result;
}

function runYuanCli(args, options = {}) {
  const cli = resolveYuan('cli');
  if (!cli) {
    const message = 'ContextPocket Yuan runtime not found (looked for bundled runtime/lang and repository ../../lang; set CONTEXT_POCKET_YUAN_CLI). Refusing to fall back to Quan/Xi.';
    if (options.capture) return { ok: false, status: 127, stdout: '', stderr: message };
    process.stderr.write(message + '\n');
    process.exit(1);
  }
  return runChild(cli, args, options);
}

function readStdin(maxWaitMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    const chunks = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(finish, maxWaitMs || 2000);
    process.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

function isProtectedTruthPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === '.contextpocket') return true;
    if (segments[i] !== 'contextpocket') continue;
    const rest = segments.slice(i + 1);
    if (rest.length === 1 && rest[0].endsWith('.md')) return true;
    if (rest.length >= 2 && rest[0] === 'inbox' && rest[1] === 'agents') return true;
    if (rest.length >= 2 && rest[0] === '.contextpocket') return true;
  }
  return false;
}

function denyHook(reason) {
  const payload = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
  process.stderr.write(reason + '\n');
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(2);
}

async function guardTruthWrite() {
  const raw = (await readStdin(3000)).trim();
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (e) {
      denyHook('[ContextPocket guard-truth-write] malformed PreToolUse JSON payload (fail-closed).');
      return;
    }
  }
  const toolName = String(payload.tool_name || payload.toolName || payload.name || '');
  if (toolName && !/write|edit|multiedit|replace_in_file|write_to_file|notebookedit/i.test(toolName)) {
    process.exit(0);
  }
  let input = payload.tool_input || payload.toolInput || payload.arguments || payload.args || {};
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch (e) { input = { path: input }; }
  }
  const filePath = input.file_path || input.filePath || input.path || input.file
    || payload.file_path || payload.filePath || '';
  if (!isProtectedTruthPath(filePath)) {
    process.exit(0);
  }
  denyHook(
    '[ContextPocket guard-truth-write] Denied direct ' + (toolName || 'file-tool') +
    ' on pocket truth/shard/internal path "' + filePath + '". ' +
    'Sub-agents must use Yuan agent context / append / result (and agent inbox); the main agent uses context-pocket-yuan CLI and approved merges.'
  );
}

function findPocketProject(startDir) {
  let dir = path.resolve(startDir || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(dir, 'ContextPocket', 'log.md'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function preflightHook() {
  const raw = (await readStdin(1500)).trim();
  let cwd = process.cwd();
  if (raw) {
    try {
      const payload = JSON.parse(raw);
      if (payload && typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd;
    } catch (e) { /* degrade to process.cwd() */ }
  }
  const projectDir = findPocketProject(cwd);
  // 未验证宿主事件或环境不满足时失败降级：不阻断提示词、不注入伪造上下文。
  if (!projectDir) process.exit(0);
  // Yuan 顶层 CLI 只有 15 个命令，preflight 属于口袋级命令：
  // 使用 Yuan 包内自带 bin/ 中的口袋运行时 quan-pocket.js（与 Yuan 委派链路同源，不是根目录 Quan bin/context-pocket.js）。
  const yuanCli = resolveYuan('cli');
  if (!yuanCli) process.exit(0);
  const pocketRuntime = path.join(path.dirname(yuanCli), 'quan-pocket.js');
  if (!fs.existsSync(pocketRuntime)) process.exit(0);
  const result = runChild(pocketRuntime, ['preflight', '--json', '--dir', projectDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (!result || result.status !== 0 || !result.stdout) process.exit(0);
  let summary = '';
  try {
    const doc = JSON.parse(result.stdout.trim());
    const verdict = doc.verdict || (doc.contract && doc.contract.verdict) || (doc.ok ? 'OK' : 'UNKNOWN');
    const codes = Array.isArray(doc.reasonCodes) ? doc.reasonCodes.join(',')
      : (doc.contract && Array.isArray(doc.contract.reasonCodes) ? doc.contract.reasonCodes.join(',') : '');
    summary = '[ContextPocket preflight] verdict=' + String(verdict).slice(0, 40) +
      (codes ? ' reasonCodes=' + codes.slice(0, 200) : '') +
      ' (local project memory reference; memory proposals are not facts).';
  } catch (e) {
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptExpansion',
      additionalContext: summary,
    },
    suppressOutput: true,
  }) + '\n');
  process.exit(0);
}

async function main() {
  const argv = process.argv.slice(2);
  const sub = argv[0];

  if (sub === 'mcp') {
    const mcp = resolveYuan('mcp');
    if (!mcp) {
      process.stderr.write('ContextPocket Yuan MCP runtime not found; refusing to fall back to Quan MCP. Set CONTEXT_POCKET_YUAN_MCP or bundle runtime/lang.\n');
      process.exit(1);
    }
    const result = runChild(mcp, argv.slice(1), { stdio: 'inherit' });
    process.exit(result.status === null ? 1 : result.status);
    return;
  }

  if (sub === 'resolve-yuan' || sub === '--resolve-yuan') {
    const cli = resolveYuan('cli');
    const mcp = resolveYuan('mcp');
    process.stdout.write(JSON.stringify({
      ok: !!(cli && mcp),
      pluginRoot: PLUGIN_ROOT,
      cli,
      mcp,
      edition: 'yuan',
    }, null, 2) + '\n');
    process.exit(cli && mcp ? 0 : 1);
    return;
  }

  if (sub === 'hook') {
    const event = String(argv[1] || '').toLowerCase();
    if (event === 'guard-truth-write' || event === 'pretooluse' || event === 'pre-tool-use') return guardTruthWrite();
    if (event === 'user-prompt-expansion' || event === 'preflight') return preflightHook();
    process.exit(0);
    return;
  }
  if (sub === 'guard-truth-write') return guardTruthWrite();
  if (sub === 'preflight' && argv.includes('--json')) return preflightHook();

  const cliArgs = sub === 'cli' ? argv.slice(1) : argv.slice();
  if (cliArgs[0] === 'agent' && cliArgs[1] === 'dispatch') {
    const hasEditionFlag = cliArgs.some((arg) => arg === '--subagent-edition' || arg.startsWith('--subagent-edition='));
    if (!hasEditionFlag) cliArgs.push('--subagent-edition', 'yuan');
  }
  const result = runYuanCli(cliArgs);
  process.exit(result.status === null ? 1 : result.status);
}

module.exports = {
  PLUGIN_ROOT,
  resolveYuan,
  isProtectedTruthPath,
};

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write('context-pocket-yuan wrapper error: ' + (error && error.message ? error.message : String(error)) + '\n');
    process.exit(1);
  });
}
