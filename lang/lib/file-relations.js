'use strict';

/**
 * ContextPocket — 3.9 M3 · 文件关系（`relation-source/v1`）
 *
 * 实现 `docs/contracts/relation.v1.md` 的校验与单口袋确定性派生：
 *
 *   - 七种关系类型是封闭集合；`basis` 回答「凭什么这么说」；
 *   - 只有 `explicit` / `structural` 能成为 `confirmed`；
 *     `lexical` / `semantic` 永远只能 `proposed`（`BASIS_TOO_WEAK`）；
 *   - `tests` 只声明「这是测试针对什么」，**不等于通过**；
 *     `depends-on` 只表示静态引用，不推出业务因果；
 *   - 关系文档走 10 字段白名单（`relation-source/v1`）；`evidenceStrength` /
 *     `pinPolicy` / `confirmedBy` 是 M4 账本视图，不混进源文档。
 *
 * 派生是纯只读：不写文件、不碰缓存、不依赖墙钟时间；同一份口袋每次得到
 * 同一顺序、同一字节的结果。`documents` / `configures` / `generated-from` /
 * `owns` 需要显式声明源（M4），这里不伪造派生规则。
 *
 * 边界：零运行时依赖；不反向 require `lib/`。
 */

const fs = require('fs');
const path = require('path');
const { createSnapshot } = require('./memory-snapshot');
const { parseLogAll } = require('./parser');
const { parseKnowledgeText } = require('./knowledge-core');
const { extractFilesFromBlock } = require('./files');
const { createAnchorFactory, validateAnchor } = require('./context-capsule');
const { getProjectRoot } = require('./core');

const RELATION_SCHEMA = 'relation-source/v1';
const RELATION_TYPES = ['documents', 'tests', 'configures', 'generated-from', 'depends-on', 'affects', 'owns'];
const RELATION_BASES = ['explicit', 'structural', 'lexical', 'semantic'];
const RELATION_STATUSES = ['proposed', 'confirmed', 'stale', 'retracted'];
const STABLE_KINDS = ['event', 'file', 'claim', 'evidence'];
const WEAK_BASES = ['lexical', 'semantic'];
const RELATION_FIELDS = ['schema', 'from', 'to', 'type', 'basis', 'status', 'evidence', 'approvedBy', 'validFrom', 'supersedes'];

/** 每种关系允许的 basis（低于最低依据即拒绝，例如 owns 只接受 explicit）。 */
const TYPE_MIN_BASIS = {
  documents: ['explicit', 'structural'],
  tests: ['explicit', 'structural'],
  configures: ['explicit', 'structural'],
  'generated-from': ['explicit', 'structural'],
  'depends-on': ['explicit', 'structural'],
  affects: ['explicit', 'structural'],
  owns: ['explicit'],
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_EXTENSIONS = ['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx'];
const RESOLVE_EXTENSIONS = ['', '.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.json'];
const MAX_SCAN_BYTES = 256 * 1024;

function relationError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStrings(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

function normFile(value) {
  return String(value === undefined || value === null ? '' : value).trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function validFilePath(value) {
  return typeof value === 'string' && value.length > 0 && value.indexOf('\\') === -1 &&
    value.indexOf(':') === -1 && !value.startsWith('/') && value.split('/').indexOf('..') === -1;
}

// ============================================================
// 校验（与 docs/contracts/relation.v1.md 对齐）
// ============================================================

function validateRelation(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (!isPlainObject(doc)) {
    add('NOT_OBJECT', 'relation must be an object');
    return errors;
  }
  for (const key of Object.keys(doc)) {
    if (RELATION_FIELDS.indexOf(key) === -1) add('UNKNOWN_FIELD', 'unknown relation field: ' + key);
  }
  if (doc.schema !== RELATION_SCHEMA) add('SCHEMA_MISMATCH', 'schema must be ' + RELATION_SCHEMA);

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

  const typeOk = RELATION_TYPES.indexOf(doc.type) !== -1;
  if (!typeOk) add('UNKNOWN_RELATION_TYPE', 'unknown relation type: ' + doc.type);
  const basisOk = RELATION_BASES.indexOf(doc.basis) !== -1;
  if (!basisOk) add('UNKNOWN_BASIS', 'unknown basis: ' + doc.basis);
  if (RELATION_STATUSES.indexOf(doc.status) === -1) add('UNKNOWN_STATUS', 'unknown status: ' + doc.status);
  if (basisOk && WEAK_BASES.indexOf(doc.basis) !== -1 && doc.status !== 'proposed') {
    add('BASIS_TOO_WEAK', doc.basis + ' evidence can only ever be proposed, never ' + doc.status);
  }
  if (typeOk && basisOk && doc.status !== 'proposed' && TYPE_MIN_BASIS[doc.type].indexOf(doc.basis) === -1) {
    add('BASIS_BELOW_MINIMUM', doc.type + ' requires one of ' + TYPE_MIN_BASIS[doc.type].join('/') + ', got ' + doc.basis);
  }

  if (doc.evidence !== undefined) {
    if (!Array.isArray(doc.evidence)) {
      add('FIELD_TYPE', 'evidence must be an array');
    } else {
      doc.evidence.forEach((item, index) => {
        if (!isPlainObject(item) || !isPlainObject(item.anchor)) {
          add('INVALID_EVIDENCE', 'evidence[' + index + '] needs an anchor');
          return;
        }
        const anchorErrors = validateAnchor(item.anchor);
        if (anchorErrors.length > 0) {
          add('INVALID_EVIDENCE', 'evidence[' + index + '].anchor invalid: ' + anchorErrors.map((e) => e.code).join(', '));
        }
      });
    }
  }
  if (doc.validFrom !== undefined && doc.validFrom !== null && !DATE_RE.test(String(doc.validFrom))) {
    add('INVALID_DATE', 'validFrom must be YYYY-MM-DD or null');
  }
  if (doc.approvedBy !== undefined && doc.approvedBy !== null && typeof doc.approvedBy !== 'string') {
    add('FIELD_TYPE', 'approvedBy must be a string or null');
  }
  if (doc.supersedes !== undefined && doc.supersedes !== null && typeof doc.supersedes !== 'string') {
    add('FIELD_TYPE', 'supersedes must be a string or null');
  }
  return errors;
}

// ============================================================
// 派生辅助
// ============================================================

function blockDate(block) {
  if (!block || !block.when) return null;
  const date = block.when.date || block.when.from || null;
  return typeof date === 'string' && DATE_RE.test(date) ? date : null;
}

function fileEndpoint(pocket, file) {
  return { pocket, kind: 'file', id: 'file:' + normFile(file) };
}

function relationDoc(from, to, type, basis, status, evidence, validFrom) {
  return {
    schema: RELATION_SCHEMA,
    from,
    to,
    type,
    basis,
    status,
    evidence: evidence || [],
    approvedBy: null,
    validFrom: validFrom || null,
    supersedes: null,
  };
}

/** 已知文件：Action / 弱引用 / test 附件 / knowledge.md 的 file: 来源。 */
function knownFilesOf(parsed, pocketDir) {
  const files = new Set();
  const add = (value) => {
    const file = normFile(value);
    if (file.indexOf(':') !== -1) return; // parser 的弱引用会把 `test:tests/x.js` 切成 `t:tests/x.js`，不能当路径
    if (validFilePath(file)) files.add(file);
  };
  for (const block of parsed.blocks || []) {
    for (const file of extractFilesFromBlock(block) || []) add(file);
    for (const mention of block.mentions || []) add(mention.path);
    for (const item of (block.sections && block.sections.Attachments) || []) {
      const match = /^test:(.+)$/i.exec(String(item).trim());
      if (match) add(match[1].trim());
    }
  }
  let knowledgeText = '';
  try {
    knowledgeText = fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf-8');
  } catch (error) {
    knowledgeText = '';
  }
  if (knowledgeText) {
    for (const note of parseKnowledgeText(knowledgeText).notes || []) {
      for (const source of note.sources || []) {
        if (/^file:/i.test(source)) add(source.replace(/^file:/i, ''));
      }
    }
  }
  return [...files].sort(compareStrings);
}

function looksLikeTestFile(file) {
  const normalized = normFile(file).toLowerCase();
  const dir = path.posix.dirname(normalized);
  const base = path.posix.basename(normalized);
  if (/(^|\/)(tests?|__tests__|specs?)\//.test(dir + '/')) return true;
  if (/\.(test|spec)\.[a-z0-9]+$/.test(base)) return true;
  if (/^test_.+\.py$/.test(base) || /_test\.(js|ts|py)$/.test(base)) return true;
  return false;
}

function sourceStemOf(file) {
  const base = path.posix.basename(normFile(file));
  return base.replace(/\.[^.]+$/, '');
}

function testStemOf(file) {
  const base = path.posix.basename(normFile(file));
  return base
    .replace(/\.(test|spec)(?=\.[^.]+$)/, '')
    .replace(/^test_/, '')
    .replace(/_test(?=\.[^.]+$)/, '')
    .replace(/\.[^.]+$/, '');
}

function extractImportSpecifiers(text) {
  const specs = new Set();
  const patterns = [
    /(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /(?:^|\n)\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*export\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) specs.add(match[1]);
  }
  return [...specs].sort(compareStrings);
}

function resolveRelativeImport(projectDir, fromFile, spec) {
  if (typeof spec !== 'string' || !spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  if (base.startsWith('..') || path.posix.isAbsolute(base)) return null;
  const candidates = [];
  const hasExt = path.posix.extname(base) !== '';
  if (hasExt) candidates.push(base);
  for (const ext of RESOLVE_EXTENSIONS) {
    if (ext === '' && hasExt) continue;
    candidates.push(base + ext);
  }
  if (!hasExt) {
    for (const ext of RESOLVE_EXTENSIONS) {
      if (ext === '') continue;
      candidates.push(base + '/index' + ext);
    }
  }
  for (const candidate of candidates) {
    if (candidate.startsWith('..')) continue;
    const absolute = path.join(projectDir, candidate);
    try {
      if (fs.statSync(absolute).isFile()) return candidate;
    } catch (error) {
      // 不存在就继续试下一个候选
    }
  }
  return null;
}

function compareRelations(a, b) {
  return compareStrings(a.type, b.type)
    || compareStrings(a.basis, b.basis)
    || compareStrings(a.status, b.status)
    || compareStrings(a.from.id, b.from.id)
    || compareStrings(a.to.id, b.to.id)
    || compareStrings(JSON.stringify(a), JSON.stringify(b));
}

function normalizeFilterValue(value, allowed, label) {
  if (value === undefined || value === null) return null;
  const values = (Array.isArray(value) ? value : [value]).map((item) => String(item).trim()).filter(Boolean);
  for (const item of values) {
    if (allowed.indexOf(item) === -1) {
      throw relationError('INVALID_RELATION_FILTER', 'unknown ' + label + ' filter: ' + item + ' (expected one of ' + allowed.join('/') + ')');
    }
  }
  return values.length ? new Set(values) : null;
}

function countsOf(relations) {
  const byType = {};
  const byBasis = {};
  const byStatus = {};
  for (const relation of relations) {
    byType[relation.type] = (byType[relation.type] || 0) + 1;
    byBasis[relation.basis] = (byBasis[relation.basis] || 0) + 1;
    byStatus[relation.status] = (byStatus[relation.status] || 0) + 1;
  }
  return { total: relations.length, byType, byBasis, byStatus };
}

// ============================================================
// 派生
// ============================================================

/**
 * 从单口袋确定性派生文件级关系。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用快照
 * @param {string} [options.projectDir] 仓库根（默认从 pocketDir 推导）
 * @param {string|string[]} [options.type] 过滤关系类型
 * @param {string|string[]} [options.status] 过滤状态
 * @param {string|string[]} [options.basis] 过滤 basis
 * @returns {{schema:string, relations:Array, counts:object}}
 */
function deriveFileRelations(pocketDir, options = {}) {
  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const anchorFor = createAnchorFactory(pocketDir, snapshot);
  const pocket = path.basename(path.resolve(pocketDir));
  const parsed = parseLogAll(pocketDir);
  const relations = new Map();

  const add = (doc) => {
    const errors = validateRelation(doc);
    if (errors.length > 0) {
      throw relationError('INVALID_RELATION', 'derived relation failed validation: ' + errors.map((e) => e.code + ' (' + e.message + ')').join('; '));
    }
    const key = [doc.type, doc.basis, doc.status, doc.from.kind, doc.from.id, doc.to.kind, doc.to.id].join('\u0000');
    if (!relations.has(key)) relations.set(key, doc);
  };

  // 1. affects：T-block Action 里明确记录的文件（structural / confirmed）
  for (const block of parsed.blocks || []) {
    if (block.implausibleId || !block.eventId) continue;
    const evidenceAnchor = anchorFor((block.source || 'log.md') + '#T' + block.id);
    const evidence = evidenceAnchor ? [{ anchor: evidenceAnchor }] : [];
    const date = blockDate(block);
    const from = { pocket, kind: 'event', id: block.eventId };
    const seen = new Set();
    for (const raw of extractFilesFromBlock(block) || []) {
      const file = normFile(raw);
      if (!validFilePath(file) || seen.has(file)) continue;
      seen.add(file);
      add(relationDoc(from, fileEndpoint(pocket, file), 'affects', 'structural', 'confirmed', evidence, date));
    }
  }

  // 2. tests：显式 test:<path> 附件声明（structural / confirmed；声明不等于通过）
  const confirmedTestPairs = new Set();
  for (const block of parsed.blocks || []) {
    if (block.implausibleId) continue;
    const attachments = (block.sections && block.sections.Attachments) || [];
    const testPaths = [];
    for (const item of attachments) {
      const match = /^test:(.+)$/i.exec(String(item).trim());
      if (match && validFilePath(normFile(match[1]))) testPaths.push(normFile(match[1]));
    }
    if (testPaths.length === 0) continue;
    const evidenceAnchor = anchorFor((block.source || 'log.md') + '#T' + block.id);
    const evidence = evidenceAnchor ? [{ anchor: evidenceAnchor }] : [];
    const date = blockDate(block);
    for (const testPath of testPaths) {
      for (const raw of extractFilesFromBlock(block) || []) {
        const file = normFile(raw);
        if (!validFilePath(file) || file === testPath) continue;
        confirmedTestPairs.add(testPath + '\u0000' + file);
        add(relationDoc(fileEndpoint(pocket, testPath), fileEndpoint(pocket, file), 'tests', 'structural', 'confirmed', evidence, date));
      }
    }
  }

  // 3. 候选关系：测试文件与实现文件同名（lexical / proposed，永不自动确认）
  const files = knownFilesOf(parsed, pocketDir);
  const testFiles = files.filter((file) => looksLikeTestFile(file));
  const sourceFiles = files.filter((file) => !looksLikeTestFile(file));
  for (const testFile of testFiles) {
    const stem = testStemOf(testFile);
    if (!stem) continue;
    for (const sourceFile of sourceFiles) {
      if (sourceStemOf(sourceFile) !== stem) continue;
      if (confirmedTestPairs.has(testFile + '\u0000' + sourceFile)) continue;
      add(relationDoc(fileEndpoint(pocket, testFile), fileEndpoint(pocket, sourceFile), 'tests', 'lexical', 'proposed', [], null));
    }
  }

  // 4. depends-on：已知源文件里的相对 require / import 静态引用（structural / confirmed）
  const scanned = new Set();
  for (const file of files) {
    if (scanned.has(file) || !SOURCE_EXTENSIONS.includes(path.posix.extname(file).toLowerCase())) continue;
    scanned.add(file);
    let text = null;
    try {
      const absolute = path.join(projectDir, file);
      const stat = fs.statSync(absolute);
      if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;
      text = fs.readFileSync(absolute, 'utf-8');
    } catch (error) {
      text = null;
    }
    if (!text) continue;
    for (const spec of extractImportSpecifiers(text)) {
      const target = resolveRelativeImport(projectDir, file, spec);
      if (!target || target === file) continue;
      add(relationDoc(fileEndpoint(pocket, file), fileEndpoint(pocket, target), 'depends-on', 'structural', 'confirmed', [], null));
    }
  }

  const typeFilter = normalizeFilterValue(options.type, RELATION_TYPES, 'type');
  const statusFilter = normalizeFilterValue(options.status, RELATION_STATUSES, 'status');
  const basisFilter = normalizeFilterValue(options.basis, RELATION_BASES, 'basis');
  const list = [...relations.values()]
    .filter((relation) => !typeFilter || typeFilter.has(relation.type))
    .filter((relation) => !statusFilter || statusFilter.has(relation.status))
    .filter((relation) => !basisFilter || basisFilter.has(relation.basis))
    .sort(compareRelations);

  return {
    schema: RELATION_SCHEMA,
    relations: list,
    counts: countsOf(list),
  };
}

module.exports = {
  RELATION_SCHEMA,
  RELATION_TYPES,
  RELATION_BASES,
  RELATION_STATUSES,
  STABLE_KINDS,
  WEAK_BASES,
  RELATION_FIELDS,
  TYPE_MIN_BASIS,
  relationError,
  validateRelation,
  deriveFileRelations,
  extractImportSpecifiers,
  resolveRelativeImport,
};
