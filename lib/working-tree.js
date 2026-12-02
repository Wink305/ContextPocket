'use strict';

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

function listChangedFiles(projectDir) {
  const probe = runGit(['rev-parse', '--is-inside-work-tree'], projectDir);
  if (probe.status !== 0 || probe.stdout.trim() !== 'true') {
    return { status: 'not_git_repository', files: [] };
  }

  const result = runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], projectDir);
  if (result.status !== 0) {
    throw new Error(`Git working-tree inspection failed: ${(result.stderr || '').trim() || `exit ${result.status}`}`);
  }

  const files = new Set();
  const records = result.stdout.split('\0');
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

  return { status: 'available', files: [...files].sort() };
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

module.exports = { listChangedFiles, listDiffFiles };
