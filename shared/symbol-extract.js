'use strict';

/**
 * symbol-extract/v1：行扫描 + 正则 + 轻量括号/缩进状态机的 Symbol 抽取器。
 *
 * 规范件：PLAN-4.0 §4.3。不做 AST/LSP、不做调用图、不做类型推断。
 * 强度恒 weak；边只产 affects（File → Symbol）与 depends-on（Symbol → Symbol，仅 import）。
 * 本模块可在 provider worker 内运行：除 crypto 外零依赖，绝不 require fs/memory-snapshot。
 */

const crypto = require('crypto');

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return 'null';
}
function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
function digestText(text) {
  return 'sha256:' + sha256Hex(text);
}

/** 规则表（不含版本号）：改规则即改 ruleHash，仅升 provider 版本号不改 ruleHash。 */
const RULES = Object.freeze({
  extractor: 'symbol-extract/v1',
  languages: {
    javascript: {
      extensions: ['.js', '.mjs', '.cjs'],
      patterns: {
        function: '^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        class: '^(?:export\\s+(?:default\\s+)?)?(?:abstract\\s+)?class\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        const: '^(?:export\\s+)?const\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        let: '^(?:export\\s+)?let\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        var: '^(?:export\\s+)?var\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
      },
    },
    typescript: {
      extensions: ['.ts', '.tsx', '.mts', '.cts'],
      patterns: {
        function: '^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?function\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        class: '^(?:export\\s+(?:default\\s+)?)?(?:abstract\\s+)?class\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        const: '^(?:export\\s+)?const\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        let: '^(?:export\\s+)?let\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        var: '^(?:export\\s+)?var\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        type: '^(?:export\\s+)?type\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        interface: '^(?:export\\s+)?interface\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
        enum: '^(?:export\\s+)?(?:const\\s+)?enum\\s+([A-Za-z_$][A-Za-z0-9_$]*)',
      },
    },
    python: {
      extensions: ['.py'],
      patterns: {
        function: '^(?:async\\s+)?def\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(',
        class: '^class\\s+([A-Za-z_][A-Za-z0-9_]*)',
      },
    },
    go: {
      extensions: ['.go'],
      patterns: {
        function: '^func\\s+(?:\\([^)]*\\)\\s*)?([A-Za-z_][A-Za-z0-9_]*)\\s*\\(',
        type: '^type\\s+([A-Za-z_][A-Za-z0-9_]*)\\s+',
      },
    },
  },
  edges: { contains: 'affects', imports: 'depends-on' },
  strength: 'weak',
  defaultStatus: 'declared',
  dedupeSuffix: '~<n>',
});

const COMPILED_PATTERNS = Object.create(null);
for (const lang of Object.keys(RULES.languages)) {
  COMPILED_PATTERNS[lang] = Object.keys(RULES.languages[lang].patterns).map((kind) => ({
    kind,
    re: new RegExp(RULES.languages[lang].patterns[kind]),
  }));
}

function ruleHash() {
  return digestText(canonicalJson(RULES));
}

function languageForPath(relPath) {
  const dot = relPath.lastIndexOf('.');
  if (dot === -1) return null;
  const ext = relPath.slice(dot).toLowerCase();
  for (const lang of Object.keys(RULES.languages)) {
    if (RULES.languages[lang].extensions.indexOf(ext) !== -1) return lang;
  }
  return null;
}

/** 去掉注释与字符串字面量内容，返回每行可用于数花括号的代码骨架。 */
function codeSkeleton(lines, lang) {
  const out = [];
  let blockComment = false;
  let template = false;
  for (const line of lines) {
    let buf = '';
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      const next = line[i + 1];
      if (blockComment) {
        if (ch === '*' && next === '/') { blockComment = false; i += 2; } else i++;
        continue;
      }
      if (template) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === '`') template = false;
        i++;
        continue;
      }
      if (lang === 'python') {
        if (ch === '#') break;
        if (ch === "'" || ch === '"') {
          i++;
          while (i < line.length) {
            if (line[i] === '\\') { i += 2; continue; }
            if (line[i] === ch) { i++; break; }
            i++;
          }
          continue;
        }
        buf += ch; i++;
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') { blockComment = true; i += 2; continue; }
      if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch;
        let closed = false;
        i++;
        while (i < line.length) {
          if (line[i] === '\\') { i += 2; continue; }
          if (line[i] === q) { closed = true; i++; break; }
          i++;
        }
        if (q === '`' && !closed) template = true;
        continue;
      }
      buf += ch;
      i++;
    }
    out.push(buf);
  }
  return out;
}

function jsBraceEnd(codeLines, startIdx) {
  let depth = 0;
  let sawBrace = false;
  for (let j = startIdx; j < codeLines.length; j++) {
    const row = codeLines[j];
    for (let k = 0; k < row.length; k++) {
      if (row[k] === '{') { depth++; sawBrace = true; }
      else if (row[k] === '}') depth--;
    }
    if (!sawBrace && j === startIdx) return { endLine: startIdx + 1, closed: true };
    if (sawBrace && depth <= 0) return { endLine: j + 1, closed: true };
  }
  return { endLine: codeLines.length, closed: false };
}

function pyIndentEnd(lines, startIdx) {
  let end = startIdx + 1;
  for (let j = startIdx + 1; j < lines.length; j++) {
    const text = lines[j];
    if (text.trim() === '' || /^\s*#/.test(text)) continue;
    const indent = text.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;
    if (indent <= 0) break;
    end = j + 1;
  }
  return { endLine: end, closed: true };
}

function parseNamedList(inner, sep) {
  const out = [];
  for (const rawPart of inner.split(sep)) {
    const part = rawPart.trim();
    if (!part) continue;
    const asMatch = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/) || part.match(/^([A-Za-z_][\w]*)\s*:\s*([A-Za-z_][\w]*)$/);
    if (asMatch) out.push({ imported: asMatch[1], local: asMatch[2] });
    else {
      const clean = part.replace(/^type\s+/, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(clean)) out.push({ imported: clean, local: clean });
    }
  }
  return out;
}

function parseJsImports(lines) {
  const imports = [];
  const text = lines.join('\n');
  const push = (spec, clause) => {
    const rec = { spec, names: [], defaultImport: null, nsImport: null };
    const c = clause.trim();
    if (!c) { imports.push(rec); return; }
    const ns = c.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) rec.nsImport = ns[1];
    const braceStart = c.indexOf('{');
    const braceEnd = c.lastIndexOf('}');
    if (braceStart !== -1 && braceEnd > braceStart) {
      rec.names = rec.names.concat(parseNamedList(c.slice(braceStart + 1, braceEnd), ','));
    }
    const head = (braceStart !== -1 ? c.slice(0, braceStart) : c.split('*')[0]).replace(/,$/, '').trim();
    if (/^[A-Za-z_$][\w$]*$/.test(head) && head !== 'type') rec.defaultImport = head;
    imports.push(rec);
  };
  const importFromRe = /^\s*import\s+(?:type\s+)?([^'";]*?)\s+from\s+['"]([^'"]+)['"]/gm;
  let m;
  while ((m = importFromRe.exec(text)) !== null) push(m[2], m[1]);
  const sideEffectRe = /^\s*import\s*['"]([^'"]+)['"]/gm;
  while ((m = sideEffectRe.exec(text)) !== null) push(m[1], '');
  const requireRe = /(?:const|let|var)\s+([^=\n]+?)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = requireRe.exec(text)) !== null) {
    const clause = m[1].trim();
    if (clause[0] === '{') {
      const inner = clause.replace(/[{}]/g, '');
      imports.push({ spec: m[2], names: parseNamedList(inner, ','), defaultImport: null, nsImport: null });
    } else imports.push({ spec: m[2], names: [], defaultImport: clause, nsImport: null });
  }
  return imports;
}

function parsePyImports(lines) {
  const imports = [];
  for (const line of lines) {
    let m = line.match(/^import\s+(.+)$/);
    if (m) {
      for (const part of m[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/);
        const spec = bits[0].trim();
        if (!spec) continue;
        const local = bits[1] ? bits[1].trim() : spec.split('.').pop();
        imports.push({ spec, names: [{ imported: spec.split('.').pop(), local }], defaultImport: null, nsImport: null });
      }
      continue;
    }
    m = line.match(/^from\s+(\.+[^\s]*)\s+import\s+(.+)$/);
    if (m) {
      const inner = m[2].replace(/[()]/g, '');
      imports.push({ spec: m[1], names: parseNamedList(inner, ','), defaultImport: null, nsImport: null });
    }
  }
  return imports;
}

function parseGoImports(lines) {
  const imports = [];
  let inBlock = false;
  for (const line of lines) {
    const t = line.trim();
    if (/^import\s*\(/.test(t)) { inBlock = true; continue; }
    if (inBlock && t === ')') { inBlock = false; continue; }
    const body = inBlock ? t : t.replace(/^import\s+/, '');
    const m = body.match(/^(?:([A-Za-z_.]+)\s+)?"([^"]+)"/);
    if (m) {
      imports.push({ spec: m[2], names: [], defaultImport: m[1] && m[1] !== '_' ? m[1] : null, nsImport: m[1] === '.' ? '*' : null });
    }
  }
  return imports;
}

function collectJsNamedExports(lines) {
  const names = new Set();
  for (const line of lines) {
    const m = line.match(/^export\s*\{([^}]+)\}/);
    if (m) {
      for (const item of m[1].split(',')) {
        const bits = item.trim().split(/\s+as\s+/);
        if (bits[0].trim()) names.add(bits[0].trim());
      }
    }
  }
  return names;
}

function isExportedLine(line, exportedNames, lang, name) {
  if (lang === 'javascript' || lang === 'typescript') return /^export\b/.test(line) || exportedNames.has(name);
  if (lang === 'go') return /^[A-Z]/.test(name);
  return name.charAt(0) !== '_';
}

function posixDir(file) {
  const idx = file.lastIndexOf('/');
  return idx === -1 ? '' : file.slice(0, idx);
}
function normalizeRel(baseDir, spec) {
  const parts = (baseDir ? baseDir + '/' : '') + spec;
  const out = [];
  for (const seg of parts.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function resolveTargetFile(fromFile, spec, sources, lang) {
  const isRelative = spec.startsWith('./') || spec.startsWith('../') || (lang === 'python' && spec.startsWith('.'));
  let bases = [];
  if (isRelative) {
    let relSpec = spec;
    if (lang === 'python' && spec.startsWith('.')) {
      const dots = spec.match(/^\.+/)[0].length - 1;
      const rest = spec.slice(spec.match(/^\.+/)[0].length).replace(/\./g, '/');
      const baseDir = posposixUp(posixDir(fromFile), dots);
      bases = [normalizeRel(baseDir, rest)];
    } else {
      bases = [normalizeRel(posixDir(fromFile), spec)];
    }
  } else {
    bases = [spec];
  }
  const exts = lang === 'python' ? ['.py'] : lang === 'go' ? ['.go'] : ['.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs'];
  const candidates = [];
  for (const b of bases) {
    if (!b) continue;
    candidates.push(b);
    for (const ext of exts) candidates.push(b + ext);
    for (const ext of exts) candidates.push(b + '/index' + ext);
    if (lang === 'python') candidates.push(b + '/__init__.py');
  }
  for (const c of candidates) if (Object.prototype.hasOwnProperty.call(sources, c)) return { file: c, relative: isRelative };
  return { relative: isRelative, file: null };
}

function posposixUp(dir, levels) {
  if (levels <= 0 || !dir) return dir;
  const parts = dir.split('/');
  for (let i = 0; i < levels && parts.length > 0; i++) parts.pop();
  return parts.join('/');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function mentionsIdentifier(text, local) {
  return new RegExp('(^|[^A-Za-z0-9_$])' + escapeRegExp(local) + '($|[^A-Za-z0-9_$])').test(text);
}

/**
 * 分片纯派生：只产本分片文件的 Symbol 节点、file→Symbol 的 affects 边、以及跨文件 import 待解析项。
 * 不依赖其他文件内容 → 分片只是集合划分。
 */
function deriveShard(payload) {
  const sources = payload.sources || {};
  const provBase = payload.provenance || {};
  const nodes = [];
  const edges = [];
  const warnings = [];
  const pendingImports = [];
  const exportsByFile = Object.create(null);
  const symbolsByFile = Object.create(null);

  for (const file of Object.keys(sources).sort()) {
    const lang = languageForPath(file);
    if (!lang) continue;
    const text = String(sources[file] && sources[file].text || '');
    const lines = text.split('\n');
    const codeLines = codeSkeleton(lines, lang);
    const sourceHash = (sources[file] && sources[file].sha256) || digestText(text);
    const exportedNames = lang === 'javascript' || lang === 'typescript' ? collectJsNamedExports(lines) : new Set();
    const seenKeys = Object.create(null);
    const fileSymbols = [];
    const fileExports = Object.create(null);
    exportsByFile[file] = fileExports;
    symbolsByFile[file] = fileSymbols;

    for (let i = 0; i < lines.length; i++) {
      const line = codeLines[i];
      for (const pat of COMPILED_PATTERNS[lang]) {
        const m = pat.re.exec(line);
        if (!m) continue;
        const kind = pat.kind;
        const name = m[1];
        const range = lang === 'python' ? pyIndentEnd(lines, i) : jsBraceEnd(codeLines, i);
        if (!range.closed) warnings.push('unclosed-block');
        const dedupeKey = kind + ':' + name;
        seenKeys[dedupeKey] = (seenKeys[dedupeKey] || 0) + 1;
        const suffix = seenKeys[dedupeKey] > 1 ? '~' + seenKeys[dedupeKey] : '';
        const id = 'symbol:' + file + '#' + kind + ':' + name + suffix;
        const exported = isExportedLine(lines[i], exportedNames, lang, name);
        const prov = {
          providerId: provBase.providerId || 'cp.symbols',
          providerVersion: provBase.providerVersion || '1.0.0',
          digest: provBase.digest || '',
          extractor: 'symbol-extract/v1',
          ruleHash: ruleHash(),
          file,
          startLine: i + 1,
          endLine: range.endLine,
          kind,
          sourceHash,
        };
        const node = {
          id,
          type: 'Symbol',
          label: name,
          scope: 'file:' + file,
          status: RULES.defaultStatus,
          evidenceStrength: 'weak',
          contentHash: digestText(canonicalJson({ id, kind, name, startLine: i + 1, endLine: range.endLine, sourceHash })),
          provenance: prov,
        };
        nodes.push(node);
        edges.push({
          from: 'file:' + file,
          to: id,
          type: RULES.edges.contains,
          evidenceStrength: 'weak',
          scope: 'file:' + file,
          provenance: Object.assign({}, prov),
        });
        fileSymbols.push({ id, name, kind, startLine: i + 1, endLine: range.endLine, exported });
        if (exported && !fileExports[name]) fileExports[name] = [];
        if (exported) fileExports[name].push(id);
        break;
      }
    }

    const rawImports = lang === 'python' ? parsePyImports(lines) : lang === 'go' ? parseGoImports(lines) : parseJsImports(lines);
    for (const imp of rawImports) {
      pendingImports.push(Object.assign({ file, lang }, imp));
    }
  }

  return { nodes, edges, warnings, pendingImports, exportsByFile, symbolsByFile };
}

function sortNodes(list) {
  return list.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
function sortEdges(list) {
  return list.slice().sort((a, b) => {
    const ka = a.from + '|' + a.to + '|' + a.type;
    const kb = b.from + '|' + b.to + '|' + b.type;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}
function cmpCode(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 主线程归并：跨分片去重/冲突规则 + 解析 pendingImports 生成跨文件 depends-on。
 * 同 id 同 hash 去重；同 id 异 hash 同 provider 抛 E_PROVIDER_NONDETERMINISTIC；不同 provider 确定性择一并告警。
 */
function mergeShardOutputs(shardOutputs, sources, provenance) {
  const allNodes = [];
  const shardEdges = [];
  const warningSet = new Set();
  const exportsByFile = Object.create(null);
  const symbolsByFile = Object.create(null);
  const pending = [];

  for (const shard of shardOutputs) {
    for (const n of shard.nodes) allNodes.push(n);
    for (const e of shard.edges) shardEdges.push(e);
    for (const w of shard.warnings) warningSet.add(w);
    for (const p of shard.pendingImports) pending.push(p);
    for (const f of Object.keys(shard.exportsByFile || {})) {
      exportsByFile[f] = Object.assign(exportsByFile[f] || {}, shard.exportsByFile[f]);
    }
    for (const f of Object.keys(shard.symbolsByFile || {})) {
      symbolsByFile[f] = (symbolsByFile[f] || []).concat(shard.symbolsByFile[f]);
    }
  }

  const byId = new Map();
  for (const node of allNodes) {
    const prev = byId.get(node.id);
    if (!prev) { byId.set(node.id, node); continue; }
    const prevHash = prev.contentHash || digestText(canonicalJson(prev));
    const nextHash = node.contentHash || digestText(canonicalJson(node));
    if (prevHash === nextHash) continue;
    const prevProv = prev.provenance || {};
    const nextProv = node.provenance || {};
    if ((prevProv.providerId || '') === (nextProv.providerId || '')) {
      const err = new Error('E_PROVIDER_NONDETERMINISTIC: same provider produced conflicting nodes for ' + node.id);
      err.code = 'E_PROVIDER_NONDETERMINISTIC';
      throw err;
    }
    const a = [prev, node].sort((x, y) => cmpCode((x.provenance && x.provenance.digest) || '', (y.provenance && y.provenance.digest) || '')
      || cmpCode(x.contentHash || '', y.contentHash || ''));
    byId.set(node.id, a[0]);
    warningSet.add('provider-node-collision:' + node.id);
  }

  const nodes = sortNodes(Array.from(byId.values()));
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const fileLinesCache = new Map();
  const getLines = (file) => {
    if (!fileLinesCache.has(file)) fileLinesCache.set(file, String(sources[file] ? sources[file].text || '' : '').split('\n'));
    return fileLinesCache.get(file);
  };

  const resolvedEdges = [];
  const sortedPending = pending.slice().sort((a, b) => cmpCode(a.file + '|' + a.spec, b.file + '|' + b.spec));
  for (const imp of sortedPending) {
    const target = resolveTargetFile(imp.file, imp.spec, sources, imp.lang);
    if (!target.file) {
      if (target.relative) warningSet.add('unresolved-import');
      continue;
    }
    const targetIds = new Set();
    const wanted = (imp.names || []).slice();
    if (imp.defaultImport) wanted.push({ imported: imp.defaultImport, local: imp.defaultImport, isDefault: true });
    for (const item of wanted) {
      const exportedMap = exportsByFile[target.file] || {};
      let matches = exportedMap[item.imported] || null;
      if (!matches && item.isDefault && exportedMap.default) matches = exportedMap.default;
      if (!matches && item.isDefault) {
        const exportedIds = [];
        for (const key of Object.keys(exportedMap)) for (const id of exportedMap[key]) exportedIds.push(id);
        if (exportedIds.length === 1) matches = exportedIds;
      }
      if (!matches) {
        matches = (symbolsByFile[target.file] || []).filter((s) => s.name === item.imported).map((s) => s.id);
      }
      for (const id of matches) targetIds.add(id);
    }
    if (imp.nsImport) {
      for (const key of Object.keys(exportsByFile[target.file] || {})) {
        for (const id of exportsByFile[target.file][key]) targetIds.add(id);
      }
    }
    if (targetIds.size === 0 && (imp.names.length > 0 || imp.defaultImport || imp.nsImport)) {
      if (target.relative) warningSet.add('unresolved-import');
      continue;
    }
    const importerSymbols = symbolsByFile[imp.file] || [];
    const importerLines = getLines(imp.file);
    const locals = [];
    for (const item of wanted) locals.push(item.local);
    if (imp.nsImport) locals.push(imp.nsImport);
    for (const sym of importerSymbols) {
      if (nodeMap.size && !nodeMap.has(sym.id)) continue;
      const body = importerLines.slice(sym.startLine - 1, sym.endLine).join('\n');
      const referenced = locals.some((local) => local && mentionsIdentifier(body, local));
      if (!referenced) continue;
      for (const targetId of targetIds) {
        if (targetId !== sym.id) resolvedEdges.push(makeImportEdge(sym.id, targetId, imp.file, provenance));
      }
    }
  }

  const edgeMap = new Map();
  for (const edge of shardEdges.concat(resolvedEdges)) {
    const key = edge.from + '|' + edge.to + '|' + edge.type;
    if (!edgeMap.has(key)) edgeMap.set(key, edge);
  }
  const edges = sortEdges(Array.from(edgeMap.values()));
  const warnings = Array.from(warningSet).sort(cmpCode);
  const shapeDigest = digestText(canonicalJson({
    nodes: nodes.map((n) => n.id + '|' + n.type + '|' + n.label),
    edges: edges.map((e) => e.from + '|' + e.to + '|' + e.type),
  }));
  return { nodes, edges, warnings, shapeDigest };
}

function makeImportEdge(from, to, scopeFile, provenance) {
  return {
    from,
    to,
    type: RULES.edges.imports,
    evidenceStrength: 'weak',
    basis: 'import',
    scope: 'file:' + scopeFile,
    provenance: {
      providerId: provenance.providerId || 'cp.symbols',
      providerVersion: provenance.providerVersion || '1.0.0',
      digest: provenance.digest || '',
      ruleHash: ruleHash(),
    },
  };
}

function extractSymbolGraph(sources, provenance) {
  return mergeShardOutputs([deriveShard({ sources, provenance })], sources, provenance || {});
}

module.exports = {
  RULES,
  ruleHash,
  languageForPath,
  deriveShard,
  mergeShardOutputs,
  extractSymbolGraph,
};
