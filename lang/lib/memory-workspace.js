'use strict';

const { readManifest, resolvePocket } = require('./workspace');
const { reviewMemory } = require('./memory-ir');
const { checkMemoryQuality } = require('./memory-quality');
const { prepareChangeSet, previewChangeSet, applyChangeSet } = require('./memory-changeset');
const { listDiffFiles } = require('./working-tree');

function selectEntries(manifest, options) {
  if (options.pocket) {
    const entry = manifest.pockets.find((item) => item.name === options.pocket);
    if (!entry) throw new Error(`Unknown workspace pocket: ${options.pocket}`);
    return [entry];
  }
  if (!options.pockets) return manifest.pockets;
  const wanted = new Set(String(options.pockets).split(',').map((name) => name.trim()).filter(Boolean));
  const entries = manifest.pockets.filter((item) => wanted.has(item.name));
  const missing = [...wanted].filter((name) => !manifest.pockets.some((item) => item.name === name));
  if (missing.length > 0) throw new Error(`Unknown workspace pocket(s): ${missing.join(', ')}`);
  return entries;
}

function reviewWorkspace(root, options = {}) {
  const manifest = readManifest(root);
  const entries = selectEntries(manifest, options);
  let changedFiles = null;
  if (options.diffBase) {
    const diff = listDiffFiles(root, options.diffBase);
    if (diff.status !== 'available') throw new Error('--diff-base requires a Git repository');
    changedFiles = diff.files;
  }

  if (options.changeSet && entries.length !== 1) {
    throw new Error('A ChangeSet must target exactly one workspace pocket (set pocket)');
  }
  if (options.apply && (!options.changeSet || !options.changeSet.base)) {
    throw new Error('Applying a ChangeSet requires its prepared base hashes');
  }

  const pockets = entries.map((entry) => {
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) {
      return { name: entry.name, path: entry.path, ok: false, error: 'missing ContextPocket/log.md' };
    }
    let changeSet = options.changeSet || null;
    let changeSetReview = null;
    let applied = null;
    if (changeSet && !changeSet.base) {
      changeSet = prepareChangeSet(resolved.pocketDir, changeSet.changes, {
        id: changeSet.id,
        createdAt: changeSet.createdAt,
      });
    }
    if (changeSet) {
      changeSetReview = previewChangeSet(resolved.pocketDir, changeSet);
      if (options.apply) {
        if (!changeSetReview.ready) throw new Error(`ChangeSet for ${entry.name} is blocked`);
        applied = applyChangeSet(resolved.pocketDir, changeSet, options.approvedIds);
      }
    }
    return {
      name: entry.name,
      path: entry.path,
      ok: true,
      review: reviewMemory(resolved.pocketDir, { changedFiles: changedFiles || [] }),
      quality: options.check
        ? checkMemoryQuality(resolved.pocketDir, { changedFiles: changedFiles || [] })
        : null,
      changeSet: changeSetReview,
      preparedChangeSet: options.changeSet && !options.changeSet.base ? changeSet : null,
      applied,
    };
  });

  const blockers = pockets.flatMap((pocket) => pocket.quality ? pocket.quality.blockers : []);
  return {
    ok: pockets.every((pocket) => pocket.ok) && blockers.length === 0,
    workspace: manifest.name,
    scope: changedFiles ? { type: 'incremental', changedFiles } : { type: 'full' },
    pockets,
    summary: {
      pockets: pockets.length,
      findings: pockets.reduce((total, pocket) => total + (pocket.review ? pocket.review.summary.findings : 0), 0),
      blockers: blockers.length,
    },
  };
}

module.exports = { reviewWorkspace };
