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
  const changedFiles = [...new Set((options.changedFiles || [])
    .filter((file) => typeof file === 'string' && file.trim())
    .map((file) => file.replace(/\\/g, '/')))];
  const review = reviewMemory(pocketDir, { changedFiles });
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
