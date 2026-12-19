'use strict';

/**
 * 契约黄金样本校验（3.9 M0）
 *
 * `docs/contracts/` 里的四份契约是 M1–M4 的地基。地基如果只是散文，实现一定会各自解读；
 * 所以每份契约都配一组黄金样本，这里用**显式白名单**校验：
 *
 *   - valid 必须零错误；
 *   - invalid 必须命中它声明的那条错误码。
 *
 * 白名单是重点：Capsule 只允许六个区块，关系只有七种类型，锚点只有七个字段。
 * 「多一个字段也能过」等于没有契约——将来谁都往里塞自由文本，来源就断了。
 *
 * 这些校验器只服务 fixture，不进生产路径：3.9 的实现要自己校验，不 require 本文件。
 */

const fs = require('fs');
const path = require('path');
const { assert, test } = require('./harness');

const DIR = path.join(__dirname, 'fixtures', 'contracts');
const load = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));

const HASH = /^sha256:[0-9a-f]{64}$/;
const BLOCK = /^T\d+(-fix)?$/;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function unknownFields(doc, allowed) {
  return Object.keys(doc).filter((key) => allowed.indexOf(key) === -1);
}

// ── source-anchor/v1 ────────────────────────────────────────────────────────

const ANCHOR_FIELDS = ['pocket', 'file', 'block', 'eventId', 'span', 'sourceHash', 'excerptHash'];

function validateAnchor(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'anchor must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, ANCHOR_FIELDS)) add('UNKNOWN_FIELD', 'unknown anchor field: ' + key);

  if (typeof doc.pocket !== 'string' || !doc.pocket) add('MISSING_FIELD', 'pocket is required');
  if (typeof doc.file !== 'string' || !doc.file) {
    add('MISSING_FIELD', 'file is required');
  } else if (doc.file.indexOf('\\') !== -1 || doc.file.startsWith('/') || doc.file.split('/').indexOf('..') !== -1) {
    add('FILE_PATH', 'file must be a pocket-relative posix path without "..": ' + doc.file);
  }
  if (typeof doc.sourceHash !== 'string') add('MISSING_FIELD', 'sourceHash is required');
  else if (!HASH.test(doc.sourceHash)) add('HASH_FORMAT', 'sourceHash must be sha256:<64 hex>');
  if (doc.excerptHash !== undefined && !HASH.test(String(doc.excerptHash))) {
    add('HASH_FORMAT', 'excerptHash must be sha256:<64 hex>');
  }
  if (doc.block !== undefined && !BLOCK.test(String(doc.block))) {
    add('BLOCK_FORMAT', 'block must look like T42 or T42-fix');
  }
  if (doc.eventId !== undefined && (typeof doc.eventId !== 'string' || !doc.eventId)) {
    add('EVENT_ID_FORMAT', 'eventId must be a non-empty string');
  }
  if (doc.span !== undefined) {
    if (!isPlainObject(doc.span)) {
      add('SPAN_TYPE', 'span must be an object');
    } else {
      const { utf8Start, utf8End } = doc.span;
      const isIndex = (v) => Number.isInteger(v) && v >= 0;
      if (!isIndex(utf8Start) || !isIndex(utf8End)) add('SPAN_TYPE', 'span offsets must be non-negative integers');
      else if (utf8Start > utf8End) add('SPAN_RANGE', 'span start must not exceed end');
    }
  }
  return errors;
}

// ── context-capsule/v1 ──────────────────────────────────────────────────────

const CAPSULE_BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps', 'omissions'];
const CAPSULE_FIELDS = ['schema', 'snapshot', 'query', 'budget', 'complete', 'planCounters'].concat(CAPSULE_BLOCKS);
const ANCHORED_BLOCKS = ['hardConstraints', 'directEvidence', 'decisions', 'gaps', 'conflicts'];

function validateCapsule(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'capsule must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, CAPSULE_FIELDS)) add('UNKNOWN_BLOCK', 'unknown capsule block: ' + key);

  if (!Array.isArray(doc.hardConstraints) || doc.hardConstraints.length === 0) {
    add('MISSING_HARD_CONSTRAINT', 'a capsule without hard constraints is not a capsule');
  }
  for (const block of ANCHORED_BLOCKS) {
    const items = doc[block];
    if (items === undefined) continue;
    if (!Array.isArray(items)) {
      add('BLOCK_TYPE', block + ' must be an array');
      continue;
    }
    items.forEach((item, index) => {
      if (!isPlainObject(item) || !isPlainObject(item.anchor)) {
        add('MISSING_ANCHOR', block + '[' + index + '] has no anchor — unsourced text cannot be cited');
      }
    });
  }
  if (doc.complete === true && Array.isArray(doc.omissions) && doc.omissions.length > 0) {
    add('COMPLETE_WITH_OMISSIONS', 'complete=true cannot coexist with omissions');
  }
  return errors;
}

// ── relation-source/v1 ──────────────────────────────────────────────────────

const RELATION_FIELDS = ['schema', 'from', 'to', 'type', 'basis', 'status', 'evidence', 'approvedBy', 'validFrom', 'supersedes'];
const RELATION_TYPES = ['documents', 'tests', 'configures', 'generated-from', 'depends-on', 'affects', 'owns'];
const RELATION_BASES = ['explicit', 'structural', 'lexical', 'semantic'];
const RELATION_STATUS = ['proposed', 'confirmed', 'stale', 'retracted'];
const STABLE_KINDS = ['event', 'file', 'claim', 'evidence'];
const WEAK_BASES = ['lexical', 'semantic'];

function validateRelation(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'relation must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, RELATION_FIELDS)) add('UNKNOWN_FIELD', 'unknown relation field: ' + key);

  for (const side of ['from', 'to']) {
    const endpoint = doc[side];
    if (!isPlainObject(endpoint)) {
      add('MISSING_ENDPOINT', 'relation needs both endpoints, missing: ' + side);
      continue;
    }
    if (STABLE_KINDS.indexOf(endpoint.kind) === -1) {
      add('UNSTABLE_ENDPOINT', side + '.kind must be one of ' + STABLE_KINDS.join('/') + ', got ' + endpoint.kind);
    }
    if (typeof endpoint.pocket !== 'string' || !endpoint.pocket) add('MISSING_ENDPOINT', side + '.pocket is required');
    if (typeof endpoint.id !== 'string' || !endpoint.id) add('MISSING_ENDPOINT', side + '.id is required');
  }
  if (RELATION_TYPES.indexOf(doc.type) === -1) add('UNKNOWN_RELATION_TYPE', 'unknown relation type: ' + doc.type);
  if (RELATION_BASES.indexOf(doc.basis) === -1) add('UNKNOWN_BASIS', 'unknown basis: ' + doc.basis);
  if (RELATION_STATUS.indexOf(doc.status) === -1) add('UNKNOWN_STATUS', 'unknown status: ' + doc.status);
  if (WEAK_BASES.indexOf(doc.basis) !== -1 && doc.status !== 'proposed') {
    add('BASIS_TOO_WEAK', doc.basis + ' evidence can only ever be proposed, never ' + doc.status);
  }
  return errors;
}

// ── distill-candidate/v1 ────────────────────────────────────────────────────

const CANDIDATE_FIELDS = ['schema', 'kind', 'title', 'summary', 'sources', 'supports', 'refutes',
  'files', 'validity', 'supersedes', 'conflicts', 'proposedStatus', 'baseMemoryDigest'];
const CANDIDATE_KINDS = ['decision', 'how-to', 'pitfall', 'reference', 'concept'];
const CANDIDATE_STATUSES = ['draft', 'active'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateDistillCandidate(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'candidate must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, CANDIDATE_FIELDS)) add('UNKNOWN_FIELD', 'unknown candidate field: ' + key);
  if (doc.schema !== 'distill-candidate/v1') add('SCHEMA_MISMATCH', 'schema must be distill-candidate/v1');
  if (CANDIDATE_KINDS.indexOf(doc.kind) === -1) add('UNKNOWN_KIND', 'unknown candidate kind: ' + doc.kind);
  if (CANDIDATE_STATUSES.indexOf(doc.proposedStatus) === -1) {
    add('UNKNOWN_STATUS', 'proposedStatus must be draft or active, got ' + doc.proposedStatus);
  }
  for (const field of ['title', 'summary']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  if (typeof doc.baseMemoryDigest !== 'string') add('MISSING_FIELD', 'baseMemoryDigest is required');
  else if (!HASH.test(doc.baseMemoryDigest)) add('INVALID_DIGEST', 'baseMemoryDigest must be sha256:<64 hex>');

  if (!Array.isArray(doc.sources)) {
    add('FIELD_TYPE', 'sources must be an array');
  } else {
    doc.sources.forEach((anchor, index) => {
      const anchorErrors = validateAnchor(anchor);
      if (anchorErrors.length > 0) {
        add('INVALID_SOURCE', 'sources[' + index + '] is not a valid source-anchor/v1: '
          + anchorErrors.map((e) => e.code).join(', '));
      }
    });
    if (doc.sources.length === 0 && doc.proposedStatus === 'active') {
      add('ACTIVE_WITHOUT_SOURCE', 'a candidate without valid sources can only be draft');
    }
  }

  for (const field of ['supports', 'refutes', 'files', 'supersedes', 'conflicts']) {
    if (doc[field] === undefined) continue;
    if (!Array.isArray(doc[field]) || doc[field].some((item) => typeof item !== 'string')) {
      add('FIELD_TYPE', field + ' must be an array of strings');
    }
  }
  if (Array.isArray(doc.files)) {
    for (const file of doc.files) {
      if (typeof file !== 'string' || file.indexOf('\\') !== -1 || file.startsWith('/') || file.split('/').indexOf('..') !== -1) {
        add('INVALID_FILE_PATH', 'files must be repo-relative posix paths without "..": ' + file);
      }
    }
  }
  if (doc.validity !== undefined) {
    if (!isPlainObject(doc.validity)) {
      add('INVALID_VALIDITY', 'validity must be an object');
    } else {
      const { from, to } = doc.validity;
      const okDate = (v) => v === null || v === undefined || DATE_RE.test(String(v));
      if (!okDate(from) || !okDate(to)) add('INVALID_VALIDITY', 'validity dates must be YYYY-MM-DD or null');
      else if (typeof from === 'string' && typeof to === 'string' && from > to) {
        add('INVALID_VALIDITY', 'validity.from must not be later than validity.to');
      }
    }
  }
  return errors;
}

// ── workspace-retrieval/v1 ──────────────────────────────────────────────────

const WORKSPACE_RETRIEVAL_FIELDS = [
  'schema', 'ok', 'action', 'query', 'workspace', 'retrieval', 'pockets', 'nodes', 'edges',
  'perPocket', 'crossPocket', 'complete', 'truncated', 'reason', 'omissions', 'gaps', 'budget',
];

function validateWorkspaceRetrieval(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'workspace retrieval must be an object');
    return errors;
  }
  for (const key of unknownFields(doc, WORKSPACE_RETRIEVAL_FIELDS)) add('UNKNOWN_FIELD', 'unknown field: ' + key);
  if (doc.schema !== 'workspace-retrieval/v1') add('SCHEMA_MISMATCH', 'schema must be workspace-retrieval/v1');

  const retrieval = doc.retrieval;
  if (!isPlainObject(retrieval)) {
    add('MISSING_FIELD', 'retrieval identity is required');
  } else {
    if (retrieval.schema !== 'workspace-retrieval/v1') add('SCHEMA_MISMATCH', 'retrieval.schema must be workspace-retrieval/v1');
    if (!HASH.test(String(retrieval.id || ''))) add('INVALID_DIGEST', 'retrieval.id must be sha256:<64 hex>');
    if (!Array.isArray(retrieval.pockets)) add('FIELD_TYPE', 'retrieval.pockets must be an array');
    else {
      for (const pocket of retrieval.pockets) {
        if (!isPlainObject(pocket) || !pocket.name || !pocket.id) {
          add('MISSING_FIELD', 'retrieval pocket needs name and id');
          continue;
        }
        if (!HASH.test(String(pocket.graphRoot || ''))) add('INVALID_DIGEST', 'pocket graphRoot must be sha256:<64 hex>');
        if (!HASH.test(String(pocket.sourceSnapshotHash || ''))) add('INVALID_DIGEST', 'pocket sourceSnapshotHash must be sha256:<64 hex>');
        if (pocket.retrieval !== 'graph-retrieval/v1') add('SCHEMA_MISMATCH', 'pocket retrieval must be graph-retrieval/v1');
      }
    }
    if (!HASH.test(String(retrieval.annotationDigest || ''))) add('INVALID_DIGEST', 'annotationDigest must be sha256:<64 hex>');
    if (!(retrieval.ledgerVersion === 'missing' || HASH.test(String(retrieval.ledgerVersion || '')))) {
      add('INVALID_DIGEST', 'ledgerVersion must be sha256:<64 hex> or missing');
    }
  }

  if (!Array.isArray(doc.nodes)) add('FIELD_TYPE', 'nodes must be an array');
  else {
    for (const node of doc.nodes) {
      if (!isPlainObject(node) || !node.id) { add('MISSING_FIELD', 'node needs id'); continue; }
      if (!node.pocket || !node.trustDomain) add('MISSING_FIELD', 'every node needs pocket and trustDomain');
      if (node.workspaceNodeKey !== node.pocket + ':' + node.id) {
        add('NODE_KEY_MISMATCH', 'workspaceNodeKey must be pocket:id');
      }
    }
  }
  if (!Array.isArray(doc.edges)) add('FIELD_TYPE', 'edges must be an array');
  if (!Array.isArray(doc.perPocket)) add('FIELD_TYPE', 'perPocket must be an array');
  else {
    for (const row of doc.perPocket) {
      if (!isPlainObject(row) || !row.pocket || !row.trustDomain) {
        add('MISSING_FIELD', 'perPocket row needs pocket and trustDomain');
        continue;
      }
      if (!Array.isArray(row.nodes) || !Array.isArray(row.edges) || !Array.isArray(row.omissions)) {
        add('FIELD_TYPE', 'perPocket row needs nodes/edges/omissions arrays');
      }
    }
  }

  const cross = doc.crossPocket;
  if (!isPlainObject(cross)) {
    add('MISSING_FIELD', 'crossPocket is required');
  } else {
    for (const key of ['expanded', 'skippedWeak', 'skippedInactive']) {
      if (!Array.isArray(cross[key])) add('FIELD_TYPE', 'crossPocket.' + key + ' must be an array');
    }
    for (const item of cross.expanded || []) {
      if (!isPlainObject(item)) { add('FIELD_TYPE', 'expanded entry must be an object'); continue; }
      if (item.basis !== 'explicit') add('WEAK_EXPANSION', 'only explicit confirmed relations may expand, got ' + item.basis);
      if (!item.relationId || !item.type || !item.pinPolicy) add('MISSING_FIELD', 'expanded entry needs relationId/type/pinPolicy');
    }
  }

  if (!Array.isArray(doc.omissions)) add('FIELD_TYPE', 'omissions must be an array');
  else {
    for (const item of doc.omissions) {
      if (!isPlainObject(item) || !item.reason) add('OMISSION_WITHOUT_REASON', 'every omission needs a reason');
    }
  }
  if (doc.truncated === true && Array.isArray(doc.omissions) && doc.omissions.length === 0) {
    add('TRUNCATION_WITHOUT_OMISSION', 'truncated=true requires at least one omission');
  }
  return errors;
}

// ── memory-lifecycle/v1（3.10）──────────────────────────────────────────────

const LIFECYCLE_FIELDS = ['schema', 'asOf', 'snapshotId', 'graphRoot', 'baseline', 'summary', 'items', 'missingSources', 'readOnly'];
const LIFECYCLE_ITEM_FIELDS = ['id', 'kind', 'label', 'status', 'confidence', 'disputed', 'validTo', 'evidenceStrength', 'proposedStatus', 'drift', 'noteId'];
const DRIFT_CODES = ['time-expired', 'explicitly-superseded', 'source-changed', 'source-missing', 'relation-stale', 'conflict-unresolved', 'capsule-evidence-revoked'];

function validateLifecycle(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'lifecycle view must be an object'); return errors; }
  for (const key of unknownFields(doc, LIFECYCLE_FIELDS)) add('UNKNOWN_FIELD', 'unknown lifecycle field: ' + key);
  if (doc.schema !== 'memory-lifecycle/v1') add('SCHEMA', 'schema must be memory-lifecycle/v1');
  if (doc.readOnly !== true) add('READ_ONLY_VIOLATION', 'lifecycle view is a read-only derivation; readOnly must be true');
  if (!Number.isInteger(doc.asOf)) add('MISSING_FIELD', 'asOf must be an epoch day integer');
  if (!isPlainObject(doc.summary)) add('MISSING_FIELD', 'summary is required');
  if (!Array.isArray(doc.items)) { add('FIELD_TYPE', 'items must be an array'); return errors; }
  doc.items.forEach((item, index) => {
    if (!isPlainObject(item)) { add('FIELD_TYPE', 'items[' + index + '] must be an object'); return; }
    for (const key of unknownFields(item, LIFECYCLE_ITEM_FIELDS)) add('UNKNOWN_FIELD', 'items[' + index + '] unknown field: ' + key);
    for (const field of ['id', 'kind', 'status']) {
      if (typeof item[field] !== 'string' || !item[field]) add('MISSING_FIELD', 'items[' + index + '].' + field + ' is required');
    }
    if (!Array.isArray(item.drift)) { add('FIELD_TYPE', 'items[' + index + '].drift must be an array'); return; }
    for (const entry of item.drift) {
      const code = typeof entry === 'string' ? entry : (entry && typeof entry.code === 'string' ? entry.code : null);
      if (!code || DRIFT_CODES.indexOf(code) === -1) add('UNKNOWN_DRIFT_CODE', 'items[' + index + '] unknown drift code: ' + JSON.stringify(entry));
    }
  });
  return errors;
}

// ── belief/v1（3.10）─────────────────────────────────────────────────────────

const BELIEF_FIELDS = ['schema', 'derived', 'derivedBy', 'readOnly', 'rounds', 'converged', 'capped', 'perRound', 'maxIndependent', 'counts', 'claims'];

function validateBelief(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'belief view must be an object'); return errors; }
  for (const key of unknownFields(doc, BELIEF_FIELDS)) add('UNKNOWN_FIELD', 'unknown belief field: ' + key);
  if (doc.schema !== 'belief/v1') add('SCHEMA', 'schema must be belief/v1');
  if (doc.derived !== true || doc.derivedBy !== 'belief/v1') add('DERIVED', 'derived must be true and derivedBy must be belief/v1');
  if (doc.readOnly !== true) add('READ_ONLY_VIOLATION', 'belief view is read-only; readOnly must be true');
  if (typeof doc.rounds !== 'number' || typeof doc.converged !== 'boolean' || typeof doc.capped !== 'boolean') {
    add('CERTIFICATE', 'rounds / converged / capped must be present');
  }
  if (!Array.isArray(doc.perRound)) add('PER_ROUND', 'perRound must be an array');
  if (!Array.isArray(doc.claims)) { add('CLAIMS', 'claims must be an array'); return errors; }
  doc.claims.forEach((claim) => {
    if (!isPlainObject(claim) || claim.derived !== true || claim.derivedBy !== 'belief/v1') {
      add('CLAIM_DERIVED', 'every claim result must carry derived:true / derivedBy:belief/v1');
      return;
    }
    if (!Array.isArray(claim.trace)) add('TRACE', (claim.id || '?') + ': trace must be an array');
    if (typeof claim.independentSupportCount !== 'number') add('INDEPENDENT', (claim.id || '?') + ': independentSupportCount must be a number');
  });
  return errors;
}

// ── scenario-overlay/v1（3.10）──────────────────────────────────────────────

const OVERLAY_FIELDS = ['schema', 'id', 'hypothetical', 'mutations', 'conflicts'];
const OVERLAY_OPERATORS = ['addNode', 'removeNode', 'addEdge', 'removeEdge', 'setField', 'retractClaim'];
const OVERLAY_SETTABLE = ['status', 'evidenceStrength', 'validTo', 'scope'];

function validateScenarioOverlay(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'overlay must be an object'); return errors; }
  for (const key of unknownFields(doc, OVERLAY_FIELDS)) add('UNKNOWN_FIELD', 'unknown overlay field: ' + key);
  if (doc.schema !== 'scenario-overlay/v1') add('SCHEMA', 'schema must be scenario-overlay/v1');
  if (!Array.isArray(doc.mutations)) { add('MISSING_FIELD', 'mutations must be an array'); return errors; }
  doc.mutations.forEach((mutation, index) => {
    const where = 'mutations[' + index + ']';
    if (!isPlainObject(mutation)) { add('NOT_OBJECT', where + ' must be an object'); return; }
    const op = mutation.op;
    if (OVERLAY_OPERATORS.indexOf(op) === -1) { add('UNKNOWN_OPERATOR', where + ': unknown operator ' + JSON.stringify(op)); return; }
    const need = (field) => {
      if (typeof mutation[field] !== 'string' || !mutation[field].trim()) { add('MISSING_FIELD', where + ': ' + field + ' is required'); return false; }
      return true;
    };
    if (op === 'addNode') {
      if (!isPlainObject(mutation.node) || typeof mutation.node.id !== 'string' || !mutation.node.id.trim() ||
          typeof mutation.node.type !== 'string' || !mutation.node.type.trim()) {
        add('MISSING_FIELD', where + ': node.id and node.type are required');
      }
    } else if (op === 'removeNode' || op === 'retractClaim') {
      need('id');
    } else if (op === 'addEdge') {
      if (!isPlainObject(mutation.edge) || ['from', 'to', 'type'].some((field) => typeof mutation.edge[field] !== 'string' || !mutation.edge[field].trim())) {
        add('MISSING_FIELD', where + ': edge.from / edge.to / edge.type are required');
      }
    } else if (op === 'removeEdge') {
      need('from'); need('to');
    } else if (op === 'setField') {
      need('id');
      if (typeof mutation.field !== 'string' || OVERLAY_SETTABLE.indexOf(mutation.field) === -1) {
        add('FIELD_NOT_ALLOWED', where + ': field ' + JSON.stringify(mutation.field) + ' is not settable');
      } else if (!('value' in mutation)) {
        add('MISSING_FIELD', where + ': value is required');
      }
    }
  });
  return errors;
}

// ── capsule-diff/v1（3.10）──────────────────────────────────────────────────

const CAPSULE_DIFF_FIELDS = ['schema', 'task', 'base', 'candidate', 'added', 'removed', 'changed',
  'constraintChanges', 'coverageDelta', 'costDelta', 'gapDelta', 'causedBy', 'unexplained', 'partial'];

function validateCapsuleDiff(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'capsule diff must be an object'); return errors; }
  for (const key of unknownFields(doc, CAPSULE_DIFF_FIELDS)) add('UNKNOWN_FIELD', 'unknown capsule-diff field: ' + key);
  if (doc.schema !== 'capsule-diff/v1') add('SCHEMA', 'schema must be capsule-diff/v1');
  for (const field of ['added', 'removed', 'changed', 'causedBy', 'unexplained']) {
    if (!Array.isArray(doc[field])) add(field === 'unexplained' ? 'MISSING_FIELD' : 'FIELD_TYPE', field + ' must be an array');
  }
  if (typeof doc.partial !== 'boolean') add('BAD_FIELD_VALUE', 'partial must be a boolean');
  const constraints = doc.constraintChanges;
  if (!isPlainObject(constraints)) {
    add('MISSING_FIELD', 'constraintChanges is required');
  } else {
    for (const key of ['added', 'removed', 'changed']) {
      if (!Array.isArray(constraints[key])) add('FIELD_TYPE', 'constraintChanges.' + key + ' must be an array');
    }
    if (!Number.isInteger(constraints.hidden) || constraints.hidden < 0) {
      add('FIELD_TYPE', 'constraintChanges.hidden must be a non-negative integer count');
    } else if (Array.isArray(constraints.removed) && constraints.hidden !== constraints.removed.length) {
      add('HIDDEN_CONSTRAINT_UNLISTED', 'constraintChanges.hidden must equal the number of removed hard constraints');
    }
  }
  if (doc.partial === true && isPlainObject(doc.coverageDelta) && doc.coverageDelta.complete &&
      doc.coverageDelta.complete.before === true && doc.coverageDelta.complete.after === true) {
    add('PARTIAL_MISMATCH', 'partial=true requires at least one incomplete side');
  }
  return errors;
}

// ── task-outcome/v1（3.10）──────────────────────────────────────────────────

const OUTCOME_FIELDS = ['schema', 'capsuleId', 'snapshotId', 'task', 'changedFiles', 'tests', 'usedSources',
  'missingEvidence', 'corrections', 'relationsSupported', 'relationsDenied', 'staleSources', 'userConfirmed', 'observedBy'];
const OUTCOME_KINDS = ['user-report', 'ci-artifact', 'tool-observed'];

function validateTaskOutcome(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'outcome must be an object'); return errors; }
  for (const key of unknownFields(doc, OUTCOME_FIELDS)) add('UNKNOWN_FIELD', 'unknown task-outcome field: ' + key);
  if (doc.schema !== 'task-outcome/v1') add('SCHEMA', 'schema must be task-outcome/v1');
  for (const field of ['capsuleId', 'snapshotId', 'task']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  for (const field of ['changedFiles', 'usedSources', 'missingEvidence', 'corrections',
    'relationsSupported', 'relationsDenied', 'staleSources']) {
    if (doc[field] !== undefined && !Array.isArray(doc[field])) add('BAD_FIELD_VALUE', field + ' must be an array');
  }
  (Array.isArray(doc.tests) ? doc.tests : []).forEach((item, index) => {
    const where = 'tests[' + index + ']';
    if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id.trim()) { add('MISSING_FIELD', where + '.id is required'); return; }
    if (OUTCOME_KINDS.indexOf(item.sourceKind) === -1) { add('SOURCE_KIND', where + '.sourceKind invalid'); return; }
    if (item.sourceKind === 'tool-observed') {
      const approved = doc.observedBy === 'context-packet' || (typeof item.approvedBy === 'string' && item.approvedBy.trim());
      if (!approved || typeof item.evidence !== 'string' || !item.evidence.trim()) {
        add('OBSERVATION_UNVERIFIED', where + ': tool-observed requires explicit observation and evidence');
      }
    }
    if (item.sourceKind === 'ci-artifact' && (typeof item.evidence !== 'string' || !item.evidence.trim())) {
      add('MISSING_FIELD', where + ': ci-artifact requires evidence');
    }
  });
  return errors;
}

// ── maintenance-proposal/v1（3.10）──────────────────────────────────────────

const PROPOSAL_FIELDS = ['id', 'approvalId', 'schema', 'baseSnapshotId', 'capsuleId', 'task', 'affectedFiles', 'sources', 'actions'];
const PROPOSAL_ACTIONS = ['distill', 'add-relation', 'mark-stale', 'mark-conflict', 'supersede', 'adjust-capsule-policy', 'keep-open'];

function validateMaintenanceProposal(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'proposal must be an object'); return errors; }
  for (const key of unknownFields(doc, PROPOSAL_FIELDS)) add('UNKNOWN_FIELD', 'unknown proposal field: ' + key);
  if (doc.schema !== 'maintenance-proposal/v1') add('SCHEMA', 'schema must be maintenance-proposal/v1');
  for (const field of ['id', 'approvalId', 'baseSnapshotId', 'capsuleId', 'task']) {
    if (typeof doc[field] !== 'string' || !doc[field].trim()) add('MISSING_FIELD', field + ' is required');
  }
  if (!Array.isArray(doc.affectedFiles)) add('FIELD_TYPE', 'affectedFiles must be an array');
  if (!Array.isArray(doc.sources)) add('FIELD_TYPE', 'sources must be an array');
  if (!Array.isArray(doc.actions) || doc.actions.length === 0) { add('ACTIONS', 'actions must be a non-empty array'); return errors; }
  doc.actions.forEach((action) => {
    if (!isPlainObject(action) || PROPOSAL_ACTIONS.indexOf(action.action) === -1) {
      add('ACTION', 'unknown maintenance action: ' + (action && action.action));
      return;
    }
    if (typeof action.target !== 'string' || !action.target) add('TARGET', 'every action needs a target');
    if (typeof action.reason !== 'string' || !action.reason) add('REASON', 'every action needs a reason');
  });
  return errors;
}

// ── invariant-check/v1（3.10）──────────────────────────────────────────────

const INVARIANT_CHECK_FIELDS = ['ok', 'schema', 'maxDepth', 'maxNodes', 'domainSize', 'totalNodes', 'partial', 'covered', 'satisfied', 'violated', 'results', 'readOnly'];

function validateInvariantCheck(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'invariant check result must be an object'); return errors; }
  for (const key of unknownFields(doc, INVARIANT_CHECK_FIELDS)) add('UNKNOWN_FIELD', 'unknown invariant-check field: ' + key);
  if (doc.schema !== 'invariant-check/v1') add('SCHEMA', 'schema must be invariant-check/v1');
  if (doc.readOnly !== true) add('READ_ONLY_VIOLATION', 'invariant check is read-only; readOnly must be true');
  if (typeof doc.satisfied !== 'boolean') add('FIELD_TYPE', 'satisfied must be a boolean');
  if (typeof doc.partial !== 'boolean') add('FIELD_TYPE', 'partial must be a boolean');
  if (!Array.isArray(doc.violated)) { add('FIELD_TYPE', 'violated must be an array'); return errors; }
  if (!Array.isArray(doc.results)) { add('FIELD_TYPE', 'results must be an array'); return errors; }
  const expected = doc.results.filter((item) => item && item.holds === false).map((item) => item.id).sort();
  const actual = doc.violated.slice().sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    add('VIOLATION_MISMATCH', 'violated must equal the ids of results whose holds is false');
  }
  if (doc.satisfied === true && actual.length > 0) add('VIOLATION_MISMATCH', 'satisfied=true cannot carry violated ids');
  for (const item of doc.results) {
    if (!isPlainObject(item) || typeof item.id !== 'string') { add('MISSING_FIELD', 'every result needs id'); continue; }
    if (item.holds !== true && item.holds !== false && item.holds !== null) add('FIELD_TYPE', item.id + ': holds must be boolean or null');
    if (item.core !== undefined) {
      if (!isPlainObject(item.core) || !Array.isArray(item.core.nodes) || !Array.isArray(item.core.edges)) {
        add('FIELD_TYPE', item.id + ': core must carry nodes/edges arrays');
      }
    }
  }
  return errors;
}

// ── why-not/v1（3.10）──────────────────────────────────────────────────────

const WHY_NOT_FIELDS = ['ok', 'schema', 'claim', 'targetVerdict', 'currentVerdict', 'readOnly', 'flipped',
  'minimalRemoval', 'afterVerdict', 'attempts', 'reason', 'blockedBy', 'note'];

function validateWhyNot(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isPlainObject(doc)) { add('NOT_OBJECT', 'why-not answer must be an object'); return errors; }
  for (const key of unknownFields(doc, WHY_NOT_FIELDS)) add('UNKNOWN_FIELD', 'unknown why-not field: ' + key);
  if (doc.schema !== 'why-not/v1') add('SCHEMA', 'schema must be why-not/v1');
  if (doc.readOnly !== true) add('READ_ONLY_VIOLATION', 'why-not is an analysis; readOnly must be true');
  if (!isPlainObject(doc.claim) || !doc.claim.id) add('MISSING_FIELD', 'claim.id is required');
  if (typeof doc.targetVerdict !== 'string' || !doc.targetVerdict) add('MISSING_FIELD', 'targetVerdict is required');
  if (typeof doc.currentVerdict !== 'string' || !doc.currentVerdict) add('MISSING_FIELD', 'currentVerdict is required');
  if (typeof doc.flipped !== 'boolean') add('FIELD_TYPE', 'flipped must be a boolean');
  const removal = doc.minimalRemoval;
  if (!isPlainObject(removal) || !Array.isArray(removal.nodes) || !Array.isArray(removal.edges)) {
    add('FIELD_TYPE', 'minimalRemoval needs nodes/edges arrays');
  } else if (doc.flipped === true && removal.nodes.length === 0 && removal.edges.length === 0) {
    add('FLIPPED_WITHOUT_REMOVAL', 'flipped=true requires a non-empty minimal removal set');
  }
  return errors;
}

// ── 用例 ────────────────────────────────────────────────────────────────────

const CONTRACTS = [
  { name: 'source-anchor', file: 'source-anchor.samples.json', validate: validateAnchor },
  { name: 'context-capsule', file: 'capsule.samples.json', validate: validateCapsule },
  { name: 'relation-source', file: 'relation.samples.json', validate: validateRelation },
  { name: 'distill-candidate', file: 'distill-candidate.samples.json', validate: validateDistillCandidate },
  { name: 'workspace-retrieval', file: 'workspace-retrieval.samples.json', validate: validateWorkspaceRetrieval },
  { name: 'memory-lifecycle', file: 'memory-lifecycle.samples.json', validate: validateLifecycle },
  { name: 'belief', file: 'belief.samples.json', validate: validateBelief },
  { name: 'scenario-overlay', file: 'scenario-overlay.samples.json', validate: validateScenarioOverlay },
  { name: 'capsule-diff', file: 'capsule-diff.samples.json', validate: validateCapsuleDiff },
  { name: 'task-outcome', file: 'task-outcome.samples.json', validate: validateTaskOutcome },
  { name: 'maintenance-proposal', file: 'maintenance-proposal.samples.json', validate: validateMaintenanceProposal },
  { name: 'invariant-check', file: 'invariant-check.samples.json', validate: validateInvariantCheck },
  { name: 'why-not', file: 'why-not.samples.json', validate: validateWhyNot },
];

test('contracts: every valid golden sample passes its validator', () => {
  for (const contract of CONTRACTS) {
    const fixture = load(contract.file);
    assert.ok(Array.isArray(fixture.valid) && fixture.valid.length > 0, contract.name + ' has no valid samples');
    for (const sample of fixture.valid) {
      const errors = contract.validate(sample.doc);
      assert.deepStrictEqual(errors, [],
        contract.name + ' / ' + sample.name + ' should be valid but got: '
        + errors.map((e) => e.code + ' (' + e.message + ')').join('; '));
    }
  }
});

test('contracts: every invalid golden sample is rejected with the declared code', () => {
  for (const contract of CONTRACTS) {
    const fixture = load(contract.file);
    assert.ok(Array.isArray(fixture.invalid) && fixture.invalid.length > 0, contract.name + ' has no invalid samples');
    for (const sample of fixture.invalid) {
      const codes = contract.validate(sample.doc).map((e) => e.code);
      assert.ok(codes.indexOf(sample.expect) !== -1,
        contract.name + ' / ' + sample.name + ' expected ' + sample.expect + ', got [' + codes.join(', ') + ']');
    }
  }
});

test('contracts: the anchor whitelist has no escape hatch', () => {
  const base = {
    pocket: 'api',
    file: 'log.md',
    sourceHash: 'sha256:' + 'a'.repeat(64),
  };
  const errors = validateAnchor(Object.assign({}, base, { lineNumber: 7 }));
  assert.deepStrictEqual(errors.map((e) => e.code), ['UNKNOWN_FIELD'],
    'a stray field must be rejected, not ignored — otherwise every consumer invents its own anchor');
});

test('contracts: weak evidence can never reach confirmed, whatever the type', () => {
  for (const basis of ['lexical', 'semantic']) {
    for (const status of ['confirmed', 'stale', 'retracted']) {
      const doc = {
        schema: 'relation-source/v1',
        from: { pocket: 'api', kind: 'event', id: 'evt_a' },
        to: { pocket: 'api', kind: 'event', id: 'evt_b' },
        type: 'documents',
        basis,
        status,
      };
      const codes = validateRelation(doc).map((e) => e.code);
      assert.deepStrictEqual(codes, ['BASIS_TOO_WEAK'],
        basis + ' + ' + status + ' must be refused: similarity is not a fact');
    }
  }
});

// 4.0 M0：21 份新契约与黄金样本（v4.samples.json + proof-packet/vectors.json）
require('./contracts-40');
