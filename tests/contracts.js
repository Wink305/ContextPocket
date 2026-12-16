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

// ── 用例 ────────────────────────────────────────────────────────────────────

const CONTRACTS = [
  { name: 'source-anchor', file: 'source-anchor.samples.json', validate: validateAnchor },
  { name: 'context-capsule', file: 'capsule.samples.json', validate: validateCapsule },
  { name: 'relation-source', file: 'relation.samples.json', validate: validateRelation },
  { name: 'distill-candidate', file: 'distill-candidate.samples.json', validate: validateDistillCandidate },
  { name: 'workspace-retrieval', file: 'workspace-retrieval.samples.json', validate: validateWorkspaceRetrieval },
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
