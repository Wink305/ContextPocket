'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function runGit(args, cwd) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Unable to inspect Git working tree: ${result.error.message}`);
  return result;
}

function parseStatusFiles(stdout) {
  const files = new Set();
  const records = stdout.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const status = record.slice(0, 2);
    const file = record.slice(3).replace(/\\/g, '/');
    if (file && !/^(?:ContextPocket|\.contextpocket)(?:\/|$)/i.test(file)) files.add(file);

    if (/[RC]/.test(status) && records[i + 1]) {
      const previous = records[++i].replace(/\\/g, '/');
      if (previous && !/^(?:ContextPocket|\.contextpocket)(?:\/|$)/i.test(previous)) files.add(previous);
    }
  }
  return [...files].sort();
}

/**
 * 向上找 `.git`（目录或 worktree 的 gitfile）。找不到就不必 spawn git。
 * 只用于读路径的快速否定；真正的仓库判定仍以 git 命令为准。
 */
function hasGitMarker(projectDir) {
  let current = projectDir;
  for (;;) {
    try {
      if (fs.existsSync(path.join(current, '.git'))) return true;
    } catch (error) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * 只回答"缓存是否还新鲜"所需的 Git 半边：一次 `git status`，不取 branch/diffStat。
 * 打开一个新的 git 进程在 Windows 上约 80ms，读缓存不能付五次。
 */
function inspectWorkingTreeLight(projectDir) {
  const empty = {
    status: 'not_git_repository',
    head: null,
    files: [],
    changedFilesHash: hashFileList([]),
  };
  if (!hasGitMarker(projectDir)) return empty;
  const result = runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], projectDir);
  if (result.status !== 0) return empty;
  const files = parseStatusFiles(result.stdout);
  return {
    status: 'available',
    head: null,
    files: files,
    changedFilesHash: hashFileList(files),
  };
}

function listChangedFiles(projectDir) {
  const probe = runGit(['rev-parse', '--is-inside-work-tree'], projectDir);
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') {
    return { status: 'not_git_repository', files: [] };
  }

  const result = runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], projectDir);
  if (result.status !== 0) {
    throw new Error(`Git working-tree inspection failed: ${(result.stderr || '').trim() || `exit ${result.status}`}`);
  }
  return { status: 'available', files: parseStatusFiles(result.stdout) };
}

function listDiffFiles(projectDir, baseRef) {
  if (typeof baseRef !== 'string' || !baseRef.trim() || baseRef.startsWith('-') || !/^[A-Za-z0-9._\/~^-]+$/.test(baseRef)) {
    throw new Error('Git diff base must be a non-empty branch, tag, or commit name');
  }
  const probe = runGit(['rev-parse', '--is-inside-work-tree'], projectDir);
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') {
    return { status: 'not_git_repository', files: [] };
  }
  const result = runGit(['diff', '--name-only', '-z', `${baseRef}...HEAD`, '--'], projectDir);
  if (result.status !== 0) {
    throw new Error(`Git diff inspection failed: ${(result.stderr || '').trim() || `exit ${result.status}`}`);
  }
  const files = [...new Set(result.stdout.split('\0')
    .map((file) => file.replace(/\\/g, '/'))
    .filter((file) => file && !/^(?:ContextPocket|\.contextpocket)(?:\/|$)/i.test(file)))].sort();
  return { status: 'available', baseRef, files };
}

/**
 * 一份变更文件清单的稳定摘要。
 *
 * 排序后按 NUL 连接再哈希：同一批文件无论 Git 的枚举顺序如何都得到同一个值。
 * 空清单也给出确定值（"0" 的哈希），而不是 null —— 回执里 null 与空值含义不同，
 * 少一个字段就少一次可比对的机会。
 */
function hashFileList(files) {
  const list = [...new Set((files || []).filter((file) => typeof file === 'string' && file))]
    .sort();
  const digest = crypto.createHash('sha256').update(list.join('\u0000'), 'utf8').digest('hex');
  return 'sha256:' + digest;
}

/**
 * 一次采集完整的 Git 工作树状态（3.6 快照的 Git 半边）。
 *
 * 为什么不是让 pack / review / preflight 各自调 listChangedFiles：三个入口
 * 各查一次 Git，就会在同一个请求里看到三个"当前状态"，回执无法回答
 * "这份上下文验证的是哪一版工作树"。这里只跑一次，结果随快照传递。
 *
 * 非 Git 仓库不是错误：status 记为 not_git_repository，其余字段为 null，
 * 快照仍然可计算（Markdown 哈希不依赖 Git）。
 *
 * @param {string} projectDir 项目根目录
 * @returns {{status: string, head: string|null, branch: string|null, dirty: boolean,
 *   files: string[], changedFilesHash: string, diffStat: string|null}}
 */
function inspectWorkingTree(projectDir) {
  const empty = {
    status: 'not_git_repository',
    head: null,
    branch: null,
    dirty: false,
    files: [],
    changedFilesHash: hashFileList([]),
    diffStat: null,
  };
  const probe = runGit(['rev-parse', '--is-inside-work-tree'], projectDir);
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') return empty;

  const changed = listChangedFiles(projectDir);
  if (changed.status !== 'available') return empty;

  // HEAD 在空仓库（尚无提交）里不存在：rev-parse 失败不是错误，记 null。
  const headResult = runGit(['rev-parse', 'HEAD'], projectDir);
  const head = headResult.status === 0 ? headResult.stdout.trim() || null : null;
  const branchResult = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], projectDir);
  const branch = branchResult.status === 0 ? branchResult.stdout.trim() || null : null;

  // `diff --shortstat HEAD` 同时覆盖已暂存与未暂存；未跟踪文件不计入，
  // 但它们已经出现在 files 里，摘要仍然会随新增文件变化。
  const statResult = runGit(['diff', '--shortstat', 'HEAD'], projectDir);
  const diffStat = statResult.status === 0
    ? (statResult.stdout || '').trim() || null
    : null;

  return {
    status: 'available',
    head,
    branch,
    dirty: changed.files.length > 0,
    files: changed.files,
    changedFilesHash: hashFileList(changed.files),
    diffStat,
  };
}

module.exports = { listChangedFiles, listDiffFiles, inspectWorkingTree, inspectWorkingTreeLight, hashFileList };
