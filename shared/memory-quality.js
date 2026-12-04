'use strict';

const { SEVERITY } = require('./constants');
const { verify } = require('./validator');
const { reviewMemory } = require('./memory-ir');

const BLOCKING_CATEGORIES = new Set([
  'implausible-id',
  'tblock-format',
  'reference-integrity',
  'knowledge-format',
  'knowledge-source',
  'knowledge-duplicate',
]);

function checkMemoryQuality(pocketDir, options = {}) {
  const health = verify(pocketDir);
  const blockers = health.results.filter((item) =>
    item.severity === SEVERITY.ERROR && BLOCKING_CATEGORIES.has(item.category)
  );
  // 快照作用域优先于显式 changedFiles：同一请求里 Git 只该被采集一次。
  const snapshotFiles = options.snapshot && options.snapshot.git
    ? options.snapshot.git.changedFiles
    : null;
  const changedFiles = [...new Set((snapshotFiles || options.changedFiles || [])
    .filter((file) => typeof file === 'string' && file.trim())
    .map((file) => file.replace(/\\/g, '/')))];
  const review = reviewMemory(pocketDir, { changedFiles, snapshot: options.snapshot });
  let advisories;
  if (changedFiles.length > 0) {
    const changed = new Set(changedFiles.map((file) => file.toLowerCase()));
    advisories = review.findings.filter((finding) =>
      finding.type === 'possible_conflict' ||
      finding.type === 'changed_code_file_linked_to_memory' ||
      (finding.type === 'related_file_changed_later' && (finding.files || []).some((file) => changed.has(file.toLowerCase())))
    );
  } else {
    advisories = review.findings.filter((finding) =>
      finding.type === 'possible_conflict' || finding.type === 'related_file_changed_later'
    );
  }

  return {
    schema: 'memory-quality/1',
    ok: blockers.length === 0,
    // 质量结论属于哪一份快照：没有这个字段，preflight 里的 quality 与 contract
    // 就无法证明它们看的是同一版记忆。
    snapshotId: options.snapshot ? options.snapshot.snapshotId : null,
    blockers,
    advisories,
    scope: changedFiles.length > 0 ? { type: 'incremental', changedFiles } : { type: 'full' },
    summary: {
      blockers: blockers.length,
      advisories: advisories.length,
      assertions: review.summary.assertions,
    },
  };
}

module.exports = { checkMemoryQuality };
