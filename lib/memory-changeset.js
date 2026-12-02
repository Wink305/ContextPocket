'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { normalizeText, withPocketLock, writeAtomic } = require('./io');
const { verify } = require('./validator');
const { compileMemoryIR } = require('./memory-ir');

const CHANGESET_SCHEMA = 'memory-changeset/1';
const EDITABLE_FILES = new Set([
  'code-map.md',
  'decisions.md',
  'knowledge.md',
  'preferences.md',
  'readme.md',
  'requirements.md',
  'state.md',
]);

function digest(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sourcePath(pocketDir, file) {
  if (typeof file !== 'string' || path.basename(file) !== file || !EDITABLE_FILES.has(file)) {
    throw new Error(`ChangeSet cannot edit ${String(file)}; only living memory documents are editable`);
  }
  const resolved = path.resolve(pocketDir, file);
  if (!resolved.startsWith(path.resolve(pocketDir) + path.sep)) {
    throw new Error(`ChangeSet path escapes the Pocket: ${file}`);
  }
  return resolved;
}

function readSource(pocketDir, file) {
  const target = sourcePath(pocketDir, file);
  let content;
  try {
    content = normalizeText(fs.readFileSync(target, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`ChangeSet source does not exist: ${file}`);
    throw error;
  }
  return content;
}

function validateShape(changeSet) {
  if (!changeSet || changeSet.schema !== CHANGESET_SCHEMA) {
    throw new Error(`ChangeSet schema must be ${CHANGESET_SCHEMA}`);
  }
  if (!Array.isArray(changeSet.changes) || changeSet.changes.length === 0) {
    throw new Error('ChangeSet must contain at least one change');
  }
  const ids = new Set();
  for (const change of changeSet.changes) {
    if (!change || typeof change.id !== 'string' || !change.id.trim()) {
      throw new Error('Every ChangeSet change needs a non-empty id');
    }
    if (ids.has(change.id)) throw new Error(`Duplicate ChangeSet change id: ${change.id}`);
    ids.add(change.id);
    if (typeof change.before !== 'string' || !change.before ||
        typeof change.after !== 'string' || change.before === change.after) {
      throw new Error(`Change ${change.id} needs distinct, non-empty before and after text`);
    }
    sourcePath('', change.file);
    if (typeof change.rationale !== 'string' || !change.rationale.trim()) {
      throw new Error(`Change ${change.id} needs a rationale`);
    }
    if (!Array.isArray(change.evidence) || change.evidence.length === 0 ||
        change.evidence.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new Error(`Change ${change.id} needs at least one evidence reference`);
    }
  }
  if (!changeSet.base || typeof changeSet.base !== 'object' || Array.isArray(changeSet.base)) {
    throw new Error('ChangeSet needs per-file base SHA-256 hashes');
  }
  for (const file of new Set(changeSet.changes.map((change) => change.file))) {
    if (!/^[a-f0-9]{64}$/.test(changeSet.base[file] || '')) {
      throw new Error(`ChangeSet is missing a valid base hash for ${file}`);
    }
  }
}

function validateEvidence(pocketDir, changeSet) {
  const nodes = new Set(compileMemoryIR(pocketDir).nodes.map((node) => node.id));
  const nodeFor = (reference) => {
    const match = /^(?:log(?:-archive)?\.md#(T\d+)|decisions\.md#(ADR-\d+)|requirements\.md#(R\d+)|knowledge\.md#(K\d+))$/i.exec(reference);
    if (!match) return null;
    if (match[1]) return match[1].toUpperCase();
    if (match[2]) return 'adr:' + match[2].toUpperCase();
    if (match[3]) return 'req:' + match[3].toUpperCase();
    return 'k:' + match[4].toUpperCase();
  };
  for (const change of changeSet.changes) {
    for (const evidence of change.evidence) {
      const node = nodeFor(evidence);
      if (!node || !nodes.has(node)) {
        throw new Error(`${change.id} cites a missing or unsupported evidence source: ${evidence}`);
      }
    }
  }
}

function prepareChangeSet(pocketDir, changes, options = {}) {
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error('At least one proposed change is required');
  }
  const base = {};
  for (const change of changes) {
    if (!change || typeof change.file !== 'string') throw new Error('Every proposed change needs a file');
    if (!Object.prototype.hasOwnProperty.call(base, change.file)) {
      base[change.file] = digest(readSource(pocketDir, change.file));
    }
  }
  const normalized = {
    schema: CHANGESET_SCHEMA,
    id: options.id || `cs-${crypto.randomBytes(8).toString('hex')}`,
    createdAt: options.createdAt || new Date().toISOString(),
    base,
    changes: changes.map((change, index) => Object.assign({
      id: `change-${index + 1}`,
      evidence: [],
    }, change)),
  };
  validateShape(normalized);
  validateEvidence(pocketDir, normalized);
  return normalized;
}

function buildPlan(pocketDir, changeSet) {
  validateShape(changeSet);
  validateEvidence(pocketDir, changeSet);
  const contents = new Map();
  const problems = [];
  for (const file of new Set(changeSet.changes.map((change) => change.file))) {
    const current = readSource(pocketDir, file);
    contents.set(file, current);
    if (digest(current) !== changeSet.base[file]) {
      problems.push({ file, reason: 'stale_base', message: `${file} changed after this ChangeSet was prepared.` });
    }
  }

  const planned = new Map(contents);
  const statuses = [];
  for (const change of changeSet.changes) {
    const current = planned.get(change.file);
    if (problems.some((problem) => problem.file === change.file)) {
      statuses.push({ id: change.id, file: change.file, status: 'blocked', reason: 'stale_base' });
      continue;
    }
    const occurrences = current.split(change.before).length - 1;
    if (occurrences !== 1) {
      const reason = occurrences === 0 ? 'before_text_missing' : 'before_text_ambiguous';
      problems.push({ file: change.file, changeId: change.id, reason, message: `${change.id}: expected before text once, found ${occurrences}.` });
      statuses.push({ id: change.id, file: change.file, status: 'blocked', reason });
      continue;
    }
    planned.set(change.file, current.replace(change.before, change.after));
    statuses.push({ id: change.id, file: change.file, status: 'ready' });
  }
  return { planned, contents, statuses, problems };
}

function previewChangeSet(pocketDir, changeSet) {
  const plan = buildPlan(pocketDir, changeSet);
  return {
    schema: CHANGESET_SCHEMA,
    id: changeSet.id || null,
    ready: plan.problems.length === 0,
    statuses: plan.statuses,
    problems: plan.problems,
    changes: changeSet.changes.map((change) => ({
      id: change.id,
      file: change.file,
      rationale: change.rationale,
      evidence: change.evidence,
      before: change.before,
      after: change.after,
    })),
  };
}

function errorKey(item) {
  return [item.category, item.message].join('\0');
}

function readLedger(filePath) {
  let content = '';
  try {
    content = normalizeText(fs.readFileSync(filePath, 'utf8')) || '';
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const lines = content.split('\n').filter(Boolean);
  let previousHash = '';
  for (let index = 0; index < lines.length; index++) {
    let entry;
    try {
      entry = JSON.parse(lines[index]);
    } catch (error) {
      throw new Error(`Memory review ledger is invalid at line ${index + 1}`);
    }
    const storedHash = entry.hash;
    delete entry.hash;
    if (entry.sequence !== index + 1 || entry.previousHash !== previousHash ||
        typeof storedHash !== 'string' || digest(JSON.stringify(entry)) !== storedHash) {
      throw new Error(`Memory review ledger integrity check failed at line ${index + 1}`);
    }
    previousHash = storedHash;
  }
  return { content, sequence: lines.length, previousHash, exists: fs.existsSync(filePath) };
}

function applyChangeSet(pocketDir, changeSet, approvedIds) {
  if (!Array.isArray(approvedIds) || approvedIds.length === 0) {
    throw new Error('Applying a ChangeSet requires explicit approved change ids');
  }
  const selected = new Set(approvedIds);
  if (selected.size !== approvedIds.length) throw new Error('Approved change ids must be unique');
  const known = new Set((changeSet.changes || []).map((change) => change.id));
  for (const id of selected) {
    if (!known.has(id)) throw new Error(`Unknown approved change id: ${id}`);
  }

  return withPocketLock(pocketDir, () => {
    const plan = buildPlan(pocketDir, changeSet);
    if (plan.problems.length > 0) {
      throw new Error(`ChangeSet is blocked: ${plan.problems.map((problem) => problem.message).join(' ')}`);
    }
    const chosen = changeSet.changes.filter((change) => selected.has(change.id));
    if (chosen.length !== selected.size) throw new Error('Not every approved change is available');

    const nextContents = new Map();
    for (const change of chosen) {
      const current = nextContents.has(change.file) ? nextContents.get(change.file) : plan.contents.get(change.file);
      const occurrences = current.split(change.before).length - 1;
      if (occurrences !== 1) throw new Error(`${change.id}: before text is missing or ambiguous after applying prior changes`);
      nextContents.set(change.file, current.replace(change.before, change.after));
    }

    const beforeErrors = new Set(verify(pocketDir).results
      .filter((item) => item.severity === 'error')
      .map(errorKey));
    const ledgerFile = path.join(pocketDir, 'review-ledger.jsonl');
    const ledger = readLedger(ledgerFile);
    const ledgerSnapshot = ledger.exists ? ledger.content : null;
    const ledgerEntry = {
      schema: 'memory-review-ledger/1',
      sequence: ledger.sequence + 1,
      previousHash: ledger.previousHash,
      at: new Date().toISOString(),
      changeSetId: changeSet.id || null,
      approvedIds: chosen.map((change) => change.id),
      files: [...nextContents].map(([file, content]) => ({
        file,
        beforeSha256: digest(plan.contents.get(file)),
        afterSha256: digest(content),
        changeIds: chosen.filter((change) => change.file === file).map((change) => change.id),
        evidence: [...new Set(chosen.filter((change) => change.file === file)
          .flatMap((change) => change.evidence))],
      })),
    };
    const ledgerHash = digest(JSON.stringify(ledgerEntry));
    const ledgerContent = ledger.content
      + JSON.stringify(Object.assign({}, ledgerEntry, { hash: ledgerHash })) + '\n';
    const written = [];
    try {
      for (const [file, content] of nextContents) {
        const target = sourcePath(pocketDir, file);
        written.push({ target, content: plan.contents.get(file) });
        writeAtomic(target, content, { force: false });
      }
      const newErrors = verify(pocketDir).results
        .filter((item) => item.severity === 'error' && !beforeErrors.has(errorKey(item)));
      if (newErrors.length > 0) {
        throw new Error(`ChangeSet failed Pocket verification: ${newErrors.map((item) => item.message).join('; ')}`);
      }
      written.push({ target: ledgerFile, content: ledgerSnapshot });
      writeAtomic(ledgerFile, ledgerContent, { force: false });
    } catch (error) {
      const rollbackErrors = [];
      for (const entry of written.reverse()) {
        try {
          if (entry.content === null) {
            if (fs.existsSync(entry.target)) fs.unlinkSync(entry.target);
          } else {
            writeAtomic(entry.target, entry.content, { force: false });
          }
        } catch (rollbackError) {
          rollbackErrors.push(`${entry.target}: ${rollbackError.message}`);
        }
      }
      if (rollbackErrors.length > 0) {
        throw new Error(`${error.message} (rollback failed: ${rollbackErrors.join('; ')})`);
      }
      throw error;
    }

    return {
      ok: true,
      changeSetId: changeSet.id || null,
      appliedIds: chosen.map((change) => change.id),
      pendingIds: changeSet.changes.filter((change) => !selected.has(change.id)).map((change) => change.id),
      files: [...nextContents.keys()],
      ledgerHash,
    };
  });
}

module.exports = {
  CHANGESET_SCHEMA,
  prepareChangeSet,
  previewChangeSet,
  applyChangeSet,
};
