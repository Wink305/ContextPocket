'use strict';

/**
 * ContextPocket yuan — 3.9 M4 · 工作区显式关系源（`knowledge/relations.md`）
 *
 * 真相源是人可读、可审查的 Markdown：每个 `## REL-<n>` 块里一个 json 围栏，
 * 内容是单条 `relation-source/v1` 文档（10 字段白名单由 `file-relations.js`
 * 的 `validateRelation` 校验）。
 *
 * 三条边界：
 *   - 只读命令绝不创建 `knowledge/relations.md`；只有显式批准的写入才创建；
 *   - 解析 / 渲染确定性：同一份关系集合渲染出同一字节，顺序按 REL 编号数值升序；
 *   - 历史不物理抹除：被取代 / 撤回的关系块保留，只改 status。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { validateRelation, RELATION_SCHEMA, RELATION_FIELDS } = require('./file-relations');

const RELATIONS_FILE = 'knowledge/relations.md';
const RELATIONS_DIR = 'knowledge';
const RELATION_HEADER = '# Relations · relation-source/v1';
const RELATION_ID_RE = /^REL-\d+$/;

function relationError(code, message, detail) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  error.detail = detail || null;
  return error;
}

function sha256Text(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function relationsDir(root) {
  return path.join(root, RELATIONS_DIR);
}

function relationsPath(root) {
  return path.join(root, RELATIONS_FILE);
}

function normalizeNewlines(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n');
}

function endpointOf(value) {
  const source = value && typeof value === 'object' ? value : {};
  return { pocket: source.pocket, kind: source.kind, id: source.id };
}

/** 固定字段顺序的规范文档；写盘与摘要都用它，避免键序造成字节漂移。 */
function canonicalRelationDoc(doc) {
  const source = doc && typeof doc === 'object' ? doc : {};
  return {
    schema: RELATION_SCHEMA,
    from: endpointOf(source.from),
    to: endpointOf(source.to),
    type: source.type,
    basis: source.basis,
    status: source.status,
    evidence: Array.isArray(source.evidence) ? source.evidence : [],
    approvedBy: source.approvedBy === undefined ? null : source.approvedBy,
    validFrom: source.validFrom === undefined ? null : source.validFrom,
    supersedes: source.supersedes === undefined ? null : source.supersedes,
  };
}

function relationDigest(doc) {
  return sha256Text(JSON.stringify(canonicalRelationDoc(doc)));
}

function relationKey(doc) {
  const c = canonicalRelationDoc(doc);
  return [c.from.pocket, c.from.kind, c.from.id, c.type, c.basis, c.to.pocket, c.to.kind, c.to.id].join('\u0000');
}

function numericId(id) {
  const match = /^REL-(\d+)$/.exec(String(id || ''));
  return match ? parseInt(match[1], 10) : 0;
}

function nextRelationId(relations) {
  let max = 0;
  for (const entry of relations || []) {
    const n = typeof entry === 'string' ? numericId(entry) : numericId(entry.id);
    if (n > max) max = n;
  }
  return 'REL-' + (max + 1);
}

// ============================================================
// 解析
// ============================================================

function parseRelationSource(text) {
  const lines = normalizeNewlines(text).split('\n');
  const relations = [];
  const errors = [];
  const seen = new Set();
  let current = null;
  let headerLines = 0;

  const flush = () => {
    if (!current) return;
    if (!current.sawFence) {
      errors.push({ id: current.id, line: current.line, code: 'MISSING_JSON_BLOCK', message: current.id + ' needs one ```json fenced block' });
      current = null;
      return;
    }
    if (!current.fenceClosed) {
      errors.push({ id: current.id, line: current.line, code: 'UNCLOSED_JSON_BLOCK', message: current.id + ' json block is not closed' });
      current = null;
      return;
    }
    let doc;
    try {
      doc = JSON.parse(current.lines.join('\n'));
    } catch (e) {
      errors.push({ id: current.id, line: current.line, code: 'INVALID_JSON', message: current.id + ' json block: ' + e.message });
      current = null;
      return;
    }
    const docErrors = validateRelation(doc);
    if (docErrors.length > 0) {
      for (const item of docErrors) {
        errors.push({ id: current.id, line: current.line, code: item.code, message: current.id + ': ' + item.message });
      }
      current = null;
      return;
    }
    if (seen.has(current.id)) {
      errors.push({ id: current.id, line: current.line, code: 'DUPLICATE_ID', message: 'duplicate relation id: ' + current.id });
      current = null;
      return;
    }
    seen.add(current.id);
    relations.push({ id: current.id, doc: canonicalRelationDoc(doc) });
    current = null;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const heading = /^##\s+(REL-\d+)\s*$/.exec(line);
    if (heading) {
      flush();
      current = {
        id: heading[1],
        line: index + 1,
        lines: [],
        sawFence: false,
        fenceClosed: false,
        state: 'before',
      };
      continue;
    }
    if (!current) {
      if (line.trim() === '') continue;
      headerLines += 1;
      if (headerLines === 1 && line.trim() === RELATION_HEADER) continue;
      if (line.trim().startsWith('#')) continue;
      errors.push({ line: index + 1, code: 'UNEXPECTED_CONTENT', message: 'content outside a REL block: ' + line.trim() });
      continue;
    }
    if (current.state === 'before') {
      if (line.trim() === '') continue;
      if (/^```json\s*$/.test(line.trim())) {
        current.sawFence = true;
        current.state = 'fence';
        continue;
      }
      errors.push({ id: current.id, line: index + 1, code: 'BLOCK_SHAPE', message: current.id + ' expects a ```json fence after the heading' });
      current.state = 'broken';
      continue;
    }
    if (current.state === 'fence') {
      if (/^```\s*$/.test(line.trim())) {
        current.fenceClosed = true;
        current.state = 'after';
        continue;
      }
      current.lines.push(line);
      continue;
    }
    if (current.state === 'after') {
      if (line.trim() === '') continue;
      errors.push({ id: current.id, line: index + 1, code: 'BLOCK_SHAPE', message: current.id + ' has content after its json block' });
      continue;
    }
  }
  flush();

  // supersedes 必须指向本文件里存在的块（retracted 旧块也算存在）。
  for (const entry of relations) {
    const target = entry.doc.supersedes;
    if (target === null || target === undefined) continue;
    if (!RELATION_ID_RE.test(String(target)) || !seen.has(String(target))) {
      errors.push({ id: entry.id, code: 'UNKNOWN_SUPERSEDES', message: entry.id + ' supersedes unknown relation: ' + String(target) });
    }
  }

  relations.sort((a, b) => numericId(a.id) - numericId(b.id));
  return { relations, errors };
}

function readRelationSource(root) {
  const file = relationsPath(root);
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { present: false, path: file, digest: 'missing', relations: [], errors: [] };
    }
    throw error;
  }
  const parsed = parseRelationSource(bytes.toString('utf8'));
  return {
    present: true,
    path: file,
    digest: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'),
    relations: parsed.relations,
    errors: parsed.errors,
  };
}

// ============================================================
// 渲染 / 写入
// ============================================================

function renderRelationSource(relations) {
  const sorted = (relations || []).slice().sort((a, b) => numericId(a.id) - numericId(b.id));
  const blocks = [RELATION_HEADER];
  for (const entry of sorted) {
    const id = typeof entry === 'string' ? entry : entry.id;
    const doc = canonicalRelationDoc(typeof entry === 'string' ? null : entry.doc);
    blocks.push('');
    blocks.push('## ' + id);
    blocks.push('```json');
    blocks.push(JSON.stringify(doc, null, 2));
    blocks.push('```');
  }
  return blocks.join('\n') + '\n';
}

/** 只应由显式批准的写入调用；这是唯一创建 knowledge/ 与 relations.md 的地方。 */
function writeRelationSource(root, relations) {
  const file = relationsPath(root);
  const text = renderRelationSource(relations);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (ignored) { /* best effort */ }
    fs.writeFileSync(file, text, 'utf8');
  }
  return { file, text, digest: sha256Text(text) };
}

function findRelation(relations, id) {
  return (relations || []).find((entry) => entry.id === id) || null;
}

module.exports = {
  RELATIONS_FILE,
  RELATIONS_DIR,
  RELATION_HEADER,
  RELATION_ID_RE,
  RELATION_FIELDS,
  relationError,
  sha256Text,
  relationsDir,
  relationsPath,
  canonicalRelationDoc,
  relationDigest,
  relationKey,
  numericId,
  nextRelationId,
  parseRelationSource,
  readRelationSource,
  renderRelationSource,
  writeRelationSource,
  findRelation,
};
