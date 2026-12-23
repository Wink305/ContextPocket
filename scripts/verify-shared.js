#!/usr/bin/env node
'use strict';

/**
 * Shared 真值门禁（4.0 M4）：
 *   1. shared/manifest.json 与 lib/、lang/lib/ 副本完全一致（sync-core + sync-yuan-quan 校验）；
 *   2. 相对基准 diff 中若 lib/<x>.js 或 lang/lib/<x>.js 被改动，但 manifest 内的 shared/<x>.js
 *      未同步改动（即直接手改副本绕过 shared 真值），则失败；
 *   3. 依赖边界：manifest 内文件只能 require Node 内置模块或 manifest 内其他相对模块。
 *
 * 用法：node scripts/verify-shared.js [baseRef]
 *   baseRef 默认 HEAD（覆盖已暂存+未暂存的本地改动，以及相对 baseRef 已提交的改动）。
 */

const fs = require('fs');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const errors = [];

function runNodeScript(relScript) {
  try {
    execFileSync(process.execPath, [path.join(ROOT, relScript)], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' });
  } catch (e) {
    errors.push(relScript + ' check failed: ' + ((e && (e.stderr || e.message)) || 'unknown error').toString().trim().slice(0, 400));
  }
}

function gitLines(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean);
  } catch (e) {
    return null;
  }
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'manifest.json'), 'utf8'));
const manifestSet = new Set(manifest.files);

// 1. 同步校验
runNodeScript('scripts/sync-core.js');
runNodeScript('scripts/sync-yuan-quan.js');

// 2. 副本直接改动漂移门禁
const baseRef = process.argv[2] || process.env.CP_VERIFY_SHARED_BASE || 'HEAD';
const diffSets = [];
const trackedBase = gitLines(['diff', '--name-only', baseRef, '--']);
if (trackedBase !== null) diffSets.push(trackedBase);
const unstaged = gitLines(['diff', '--name-only', '--']);
if (unstaged !== null) diffSets.push(unstaged);
const staged = gitLines(['diff', '--cached', '--name-only', '--']);
if (staged !== null) diffSets.push(staged);

if (diffSets.length > 0) {
  const changed = new Set([].concat(...diffSets));
  for (const rel of Array.from(changed).sort()) {
    const m = /^(?:lang\/)?lib\/([^/]+\.js)$/.exec(rel);
    if (!m) continue;
    const canonical = 'shared/' + m[1];
    if (!manifestSet.has(m[1])) continue;
    if (!changed.has(canonical)) {
      errors.push(rel + ' modified without changing its source of truth ' + canonical);
    }
  }
}

// 3. 依赖边界（不变量 13）
const builtins = new Set(Module.builtinModules.map((m) => m.replace(/^node:/, '')));
for (const file of manifest.files) {
  const text = fs.readFileSync(path.join(ROOT, 'shared', file), 'utf8');
  if (text.indexOf('contracts-40') !== -1) errors.push('shared/' + file + ' must not depend on fixture validator tests/contracts-40.js');
  const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const spec = match[1];
    if (spec.startsWith('.')) {
      const resolvedAbs = path.resolve(path.join(ROOT, 'shared'), spec);
      const relToShared = path.relative(path.join(ROOT, 'shared'), resolvedAbs).split(path.sep).join('/');
      const normalized = relToShared.endsWith('.js') ? relToShared : relToShared + '.js';
      if (relToShared.startsWith('..') || path.isAbsolute(relToShared)) {
        errors.push('shared/' + file + ' requires outside shared/: ' + spec);
      } else if (!manifestSet.has(normalized)) {
        errors.push('shared/' + file + ' requires non-manifest module: ' + spec + ' -> ' + normalized);
      }
    } else {
      const bare = spec.replace(/^node:/, '').split('/')[0];
      if (!builtins.has(bare)) errors.push('shared/' + file + ' requires non-builtin module: ' + spec);
    }
  }
}

if (errors.length) {
  for (const err of errors) process.stderr.write('verify-shared FAIL: ' + err + '\n');
  process.exit(1);
}
process.stdout.write('verify-shared ok: ' + manifest.files.length + ' shared modules byte-synced, diff clean, dependency boundary clean\n');
