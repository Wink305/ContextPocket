#!/usr/bin/env node
'use strict';

/**
 * 行尾契约检查：`node tests/verify-eol.js`（`npm run verify-eol`）
 *
 * 放在 `tests/` 而不是 `scripts/`：`scripts/` 整目录在 npm files 白名单里，一个维护者
 * 自用的检查不该占用户的包体积（实测进包约 +2.1 kB 压缩后）。`tests/` 不进 tarball，
 * 先例是 `npm run smoke-live` → `tests/smoke-live.js`。
 *
 * `.gitattributes` 声明 `* text=auto eol=lf`，注释写明「ContextPocket reads and writes
 * Markdown with LF only」。这条规则一直是口头约定：git 只规范化索引，不改写磁盘文件，
 * 所以一个被编辑器整体存成 CRLF 的工作树**看起来是干净的**（`git status` 无输出），
 * 但 `npm pack` 打包的是磁盘字节，体积会凭空涨几 kB。
 *
 * 3.9 M0 实测：同一份内容，LF 树 610.7 kB / CRLF 树 612.3 kB，而 `lite/tests/metrics.js`
 * 的 1% 容差只给了 6.06 kB 的余量 —— 行尾噪声把体积锁顶红，报错信息却指向「包膨胀」，
 * 是个会误导人的失败。所以把它拆成一条独立检查：行尾问题在这里以行尾的名义报出来。
 *
 * 用法：
 *   node tests/verify-eol.js          检查，有 CRLF 就退出 1
 *   node tests/verify-eol.js --list   额外打印每个文件的 CRLF 行数
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const TEXT_EXT = new Set(['.js', '.json', '.md', '.yml', '.yaml', '.sh', '.txt', '.css', '.html', '.svg']);
const MAX_BYTES = 16 * 1024 * 1024;
const listMode = process.argv.includes('--list');

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.name.charAt(0) === '.') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (TEXT_EXT.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

/** package.json 的 files 白名单：命中即进 tarball，CRLF 会直接污染体积锁。 */
function packedMatcher() {
  let entries = [];
  try {
    entries = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).files || [];
  } catch (e) {
    entries = [];
  }
  const exact = [];
  const prefixes = [];
  const globs = [];
  for (const raw of entries) {
    const entry = String(raw).replace(/\\/g, '/');
    if (entry.indexOf('*') !== -1) globs.push(new RegExp('^' + entry.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'));
    else if (entry.endsWith('/')) prefixes.push(entry);
    else exact.push(entry);
  }
  // README / CHANGELOG / LICENSE 这类 basename 会被 npm 自动纳入。
  const autoBasenames = /^(README|CHANGELOG|LICENSE|SECURITY)(\..*)?$/i;
  return function isPacked(relPath) {
    if (autoBasenames.test(path.basename(relPath))) return true;
    if (exact.indexOf(relPath) !== -1) return true;
    for (const prefix of prefixes) if (relPath.startsWith(prefix)) return true;
    for (const glob of globs) if (glob.test(relPath)) return true;
    return false;
  };
}

const isPacked = packedMatcher();
const files = walk(ROOT, []);
const offenders = [];

for (const full of files) {
  const relPath = path.relative(ROOT, full).replace(/\\/g, '/');
  let buffer;
  try {
    const stat = fs.statSync(full);
    if (stat.size > MAX_BYTES) continue;
    buffer = fs.readFileSync(full);
  } catch (e) {
    continue;
  }
  let crlf = 0;
  let bareCr = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 13) continue;
    if (i + 1 < buffer.length && buffer[i + 1] === 10) crlf++;
    else bareCr++;
  }
  if (crlf || bareCr) offenders.push({ relPath, crlf, bareCr, packed: isPacked(relPath) });
}

if (offenders.length === 0) {
  console.log('PASS  行尾契约：' + files.length + ' 个文本文件全部为 LF');
  process.exit(0);
}

const packedOnes = offenders.filter((o) => o.packed);
console.log('FAIL  行尾契约：' + offenders.length + ' / ' + files.length + ' 个文本文件不是 LF');
for (const o of offenders) {
  const detail = (o.crlf ? o.crlf + ' 行 CRLF' : '') + (o.bareCr ? (o.crlf ? '，' : '') + o.bareCr + ' 个孤立 CR' : '');
  if (listMode || o.packed) console.log('  ' + (o.packed ? '[打包] ' : '       ') + o.relPath + '  ' + detail);
}
if (!listMode) {
  const hidden = offenders.length - packedOnes.length;
  if (hidden > 0) console.log('  （另有 ' + hidden + ' 个不进包的文件同样不是 LF，加 --list 查看）');
}
console.log('');
console.log('  .gitattributes 要求 `* text=auto eol=lf`。git 只规范化索引，不改写磁盘，');
console.log('  所以 `git status` 会显示干净，而 `npm pack` 打包的仍是 CRLF 字节。');
console.log('  修复：把上面这些文件以 LF 重新保存（不要用会改写行尾的编辑器默认设置）。');
if (packedOnes.length > 0) {
  console.log('  其中 ' + packedOnes.length + ' 个在 npm files 白名单里，会直接推高包体积。');
}
process.exit(1);
