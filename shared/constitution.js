'use strict';

/**
 * ContextPocket — Project Constitution（3.7）
 *
 * 把"绝对不能违反"的项目约束从散文变成**声明式数据**：
 *
 *   absolute.md 的 🔒 条目   →  人写的红线（仍然是真值，本模块只引用它）
 *   constitution.md 的规则块 →  可机器求值的断言（本模块编译并求值）
 *
 * 为什么不用脚本：红线一旦能执行代码，它就不再是"可审计的声明"，
 * 而是又一个需要信任的黑盒。这里只做三件事 —— 读 JSON、看快照、比事实，
 * 不做 eval、不 new Function、不执行 Markdown 里的任何命令。
 *
 * 求值只有三种结果：
 *   satisfied  事实成立
 *   violated   事实不成立（block 级即视为治理失败）
 *   unknown    证据不足 —— 不猜。猜出来的"通过"比失败更危险。
 *
 * 边界：
 *   - 只读：不写任何 Markdown、不刷新缓存；
 *   - 规则是数据，不是代码：算子集合写死在本文件，未列出的算子一律 unknown；
 *   - 规则文件的解析失败不会被吞掉，会以 errors 原样上报。
 */

const fs = require('fs');
const path = require('path');

const CONSTITUTION_FILE = 'constitution.md';
const CONSTITUTION_SCHEMA = 'constitution/v1';
const REPORT_SCHEMA = 'constitution-report/1';
const BLOCK_MARKER = 'contextpocket-constitution/v1';

const SEVERITIES = ['block', 'warn'];
const SCOPES = ['project', 'pocket'];

/** 规则块：`<!-- contextpocket-constitution/v1 {json} -->` */
const BLOCK_RE = /<!--\s*contextpocket-constitution\/v1\s*\n([\s\S]*?)\n-->/;

function compareStrings(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function readFileSafe(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (e) {
    return null;
  }
}

/** 规则作用域内的基准目录。显式选择，不靠"找不到就去另一个目录试"。 */
function baseDirFor(rule, ctx) {
  return (rule.scope === 'pocket') ? ctx.pocketDir : ctx.projectDir;
}

/** 点分指针：只支持对象字段，数组与函数一律视为不存在。 */
function readPointer(value, pointer) {
  const keys = String(pointer || '').split('.').filter(Boolean);
  let current = value;
  for (const key of keys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function loadJsonFile(file) {
  const text = readFileSafe(file);
  if (text === null) return { ok: false, reason: 'file-missing' };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, reason: 'invalid-json' };
  }
}

function assertionIds(snapshot) {
  const ir = snapshot && snapshot.ir;
  return new Set(((ir && ir.assertions) || []).map((item) => item.id));
}

function nodeIds(snapshot) {
  const graph = snapshot && snapshot.nodeGraph;
  return new Set(((graph && graph.nodes) || []).map((node) => node.id));
}

/**
 * 算子表。每个算子是纯函数：只读快照与磁盘上的静态文件，返回
 * `{ satisfied, observed, detail? }`；证据不足时抛 `Unverifiable`。
 */
class Unverifiable extends Error {
  constructor(reason, detail) {
    super(reason);
    this.reason = reason;
    this.detail = detail || null;
  }
}

const OPS = {
  /** 仓库/口袋里存在这个文件 */
  'file-exists': (rule, ctx) => {
    const rel = String(rule.assert.path || '');
    if (!rel) throw new Unverifiable('missing-path');
    const full = path.join(baseDirFor(rule, ctx), rel);
    const exists = fs.existsSync(full);
    return { satisfied: exists, observed: exists ? 'present' : 'absent' };
  },

  /** 这个文件必须不存在（例如"不许提交 .env"） */
  'file-absent': (rule, ctx) => {
    const rel = String(rule.assert.path || '');
    if (!rel) throw new Unverifiable('missing-path');
    const full = path.join(baseDirFor(rule, ctx), rel);
    const exists = fs.existsSync(full);
    return { satisfied: !exists, observed: exists ? 'present' : 'absent' };
  },

  /** JSON 文件里这个字段必须不存在（例如"不许有 dependencies"） */
  'json-path-absent': (rule, ctx) => {
    const loaded = loadJsonFile(path.join(baseDirFor(rule, ctx), String(rule.assert.path || '')));
    if (!loaded.ok) throw new Unverifiable(loaded.reason);
    const value = readPointer(loaded.value, rule.assert.pointer);
    const present = value !== undefined;
    return { satisfied: !present, observed: present ? 'present' : 'absent' };
  },

  /** JSON 文件里这个字段必须等于给定值 */
  'json-path-equals': (rule, ctx) => {
    const loaded = loadJsonFile(path.join(baseDirFor(rule, ctx), String(rule.assert.path || '')));
    if (!loaded.ok) throw new Unverifiable(loaded.reason);
    const value = readPointer(loaded.value, rule.assert.pointer);
    if (value === undefined) throw new Unverifiable('pointer-missing');
    const expected = rule.assert.value;
    const same = JSON.stringify(value) === JSON.stringify(expected);
    return { satisfied: same, observed: JSON.stringify(value) };
  },

  /** 快照里必须存在这条 claim（按 memory-ir 的稳定 ID） */
  'claim-present': (rule, ctx) => {
    const id = String(rule.assert.claimId || '');
    if (!id) throw new Unverifiable('missing-claim-id');
    const ids = assertionIds(ctx.snapshot);
    const present = ids.has(id);
    return { satisfied: present, observed: present ? 'present' : 'absent' };
  },

  /** 快照里必须没有这条 claim（例如"旧结论已被删除"） */
  'claim-absent': (rule, ctx) => {
    const id = String(rule.assert.claimId || '');
    if (!id) throw new Unverifiable('missing-claim-id');
    const ids = assertionIds(ctx.snapshot);
    const present = ids.has(id);
    return { satisfied: !present, observed: present ? 'present' : 'absent' };
  },

  /** 节点图里必须没有这条边（例如"不允许 claim 直接更正 ADR"） */
  'edge-absent': (rule, ctx) => {
    const want = rule.assert || {};
    const edges = ((ctx.snapshot.nodeGraph && ctx.snapshot.nodeGraph.edges) || []);
    const hit = edges.filter((edge) =>
      (!want.from || edge.from === want.from) &&
      (!want.to || edge.to === want.to) &&
      (!want.type || edge.type === want.type));
    return { satisfied: hit.length === 0, observed: hit.length + ' matching edge(s)' };
  },

  /** 工作树里不许有匹配这个正则的改动文件 */
  'changed-files-none': (rule, ctx) => {
    const pattern = String(rule.assert.pattern || '');
    if (!pattern) throw new Unverifiable('missing-pattern');
    let regex;
    try {
      regex = new RegExp(pattern);
    } catch (e) {
      throw new Unverifiable('invalid-pattern', e.message);
    }
    const changed = (ctx.snapshot.git && ctx.snapshot.git.changedFiles) || [];
    const hits = changed.filter((file) => regex.test(file)).sort();
    return { satisfied: hits.length === 0, observed: hits.length + ' matching change(s)', detail: hits.slice(0, 20) };
  },
};

function normalizeRule(raw, index) {
  const problems = [];
  const rule = raw && typeof raw === 'object' ? raw : {};
  const id = typeof rule.id === 'string' ? rule.id.trim() : '';
  if (!id) problems.push('missing-id');
  const assert = rule.assert && typeof rule.assert === 'object' ? rule.assert : null;
  if (!assert) problems.push('missing-assert');
  const op = assert ? String(assert.op || '') : '';
  if (assert && !OPS[op]) problems.push('unsupported-op:' + op);
  const severity = SEVERITIES.indexOf(rule.severity) === -1 ? 'block' : rule.severity;
  const scope = SCOPES.indexOf(rule.scope) === -1 ? 'project' : rule.scope;
  const evidence = Array.isArray(rule.evidence)
    ? rule.evidence.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
    : [];
  return {
    index,
    id: id || 'rule:invalid-' + index,
    title: typeof rule.title === 'string' ? rule.title.trim() : '',
    severity,
    scope,
    op,
    assert: assert || {},
    rationale: typeof rule.rationale === 'string' ? rule.rationale.trim() : '',
    evidence,
    problems,
  };
}

/**
 * 读取并编译宪法规则。
 *
 * 文件不存在不是错误：没有宪法就没有规则，报告会明确说 exists=false。
 * 文件存在但格式坏了才是错误 —— 静默跳过会让"我以为有红线"变成空承诺。
 *
 * @param {string} pocketDir
 * @returns {{exists:boolean, path:string, rules:object[], errors:object[], raw:object|null}}
 */
function loadConstitution(pocketDir) {
  const file = path.join(pocketDir, CONSTITUTION_FILE);
  const text = readFileSafe(file);
  if (text === null) return { exists: false, path: CONSTITUTION_FILE, rules: [], errors: [], raw: null };

  const match = BLOCK_RE.exec(text);
  if (!match) {
    return {
      exists: true,
      path: CONSTITUTION_FILE,
      rules: [],
      raw: null,
      errors: [{ code: 'missing-block', message: 'constitution.md has no ' + BLOCK_MARKER + ' block' }],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(match[1]);
  } catch (e) {
    return {
      exists: true,
      path: CONSTITUTION_FILE,
      rules: [],
      raw: null,
      errors: [{ code: 'invalid-json', message: e.message }],
    };
  }

  const errors = [];
  if (!parsed || parsed.schema !== CONSTITUTION_SCHEMA) {
    errors.push({ code: 'invalid-schema', message: 'constitution block schema must be ' + CONSTITUTION_SCHEMA });
  }
  const rawRules = Array.isArray(parsed && parsed.rules) ? parsed.rules : [];
  if (rawRules.length === 0) {
    errors.push({ code: 'no-rules', message: 'constitution block declares no rules' });
  }

  const rules = [];
  const seen = new Set();
  rawRules.forEach((raw, index) => {
    const rule = normalizeRule(raw, index);
    if (seen.has(rule.id)) {
      rule.problems.push('duplicate-id');
      errors.push({ code: 'duplicate-id', ruleId: rule.id, message: 'duplicate rule id: ' + rule.id });
    }
    seen.add(rule.id);
    for (const problem of rule.problems) {
      errors.push({ code: problem, ruleId: rule.id, message: rule.id + ': ' + problem });
    }
    rules.push(rule);
  });

  rules.sort((a, b) => compareStrings(a.id, b.id));
  return { exists: true, path: CONSTITUTION_FILE, rules, errors, raw: parsed };
}

function evaluateRule(rule, ctx) {
  if (rule.problems.length > 0) {
    return {
      id: rule.id,
      title: rule.title,
      severity: rule.severity,
      scope: rule.scope,
      op: rule.op,
      assert: rule.assert,
      status: 'unknown',
      observed: null,
      reason: rule.problems[0],
      rationale: rule.rationale,
      evidence: rule.evidence,
    };
  }
  const fn = OPS[rule.op];
  try {
    const outcome = fn(rule, ctx);
    return {
      id: rule.id,
      title: rule.title,
      severity: rule.severity,
      scope: rule.scope,
      op: rule.op,
      assert: rule.assert,
      status: outcome.satisfied ? 'satisfied' : 'violated',
      observed: outcome.observed === undefined ? null : outcome.observed,
      detail: outcome.detail || null,
      reason: null,
      rationale: rule.rationale,
      evidence: rule.evidence,
    };
  } catch (error) {
    if (error instanceof Unverifiable) {
      return {
        id: rule.id,
        title: rule.title,
        severity: rule.severity,
        scope: rule.scope,
        op: rule.op,
        assert: rule.assert,
        status: 'unknown',
        observed: null,
        reason: error.reason,
        detail: error.detail,
        rationale: rule.rationale,
        evidence: rule.evidence,
      };
    }
    // 算子内部抛的意外错误也算"证据不足"，但要把原文留下来，不能吞。
    return {
      id: rule.id,
      title: rule.title,
      severity: rule.severity,
      scope: rule.scope,
      op: rule.op,
      assert: rule.assert,
      status: 'unknown',
      observed: null,
      reason: 'evaluation-error',
      detail: error && error.message ? error.message : String(error),
      rationale: rule.rationale,
      evidence: rule.evidence,
    };
  }
}

/**
 * 求值整份宪法。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用调用方的快照（同一请求只采集一次）
 * @returns {object} 报告
 */
function checkConstitution(pocketDir, options = {}) {
  const snapshot = options.snapshot || require('./memory-snapshot').createSnapshot(pocketDir);
  const compiled = loadConstitution(pocketDir);
  const ctx = {
    pocketDir,
    projectDir: snapshot.projectDir || options.projectDir || require('./core').getProjectRoot(pocketDir),
    snapshot,
  };

  const rules = compiled.rules.map((rule) => evaluateRule(rule, ctx));
  const counts = {
    rules: rules.length,
    satisfied: rules.filter((rule) => rule.status === 'satisfied').length,
    violated: rules.filter((rule) => rule.status === 'violated').length,
    unknown: rules.filter((rule) => rule.status === 'unknown').length,
    blocking: rules.filter((rule) => rule.status === 'violated' && rule.severity === 'block').length,
  };

  return {
    schema: REPORT_SCHEMA,
    ok: counts.blocking === 0,
    exists: compiled.exists,
    file: compiled.exists ? CONSTITUTION_FILE : null,
    snapshotId: snapshot.snapshotId,
    errors: compiled.errors,
    rules,
    counts,
  };
}

/** 宪法文件模板：只有注释与一条被注释掉的示例，绝不替用户声明红线。 */
function renderTemplate() {
  return [
    '# Constitution · 项目宪法',
    '',
    '> 这里放"绝对不能违反"的约束。每条规则都是**声明式数据**，',
    '> ContextPocket 只做求值，不执行任何代码、不运行 Markdown 里的命令。',
    '>',
    '> 求值结果只有三种：satisfied / violated / unknown。',
    '> 证据不足时是 unknown —— 猜出来的"通过"比失败更危险。',
    '',
    '## 可用算子',
    '',
    '- `file-exists` / `file-absent` — `{"op":"file-exists","path":"package.json"}`',
    '- `json-path-absent` / `json-path-equals` — `{"op":"json-path-absent","path":"package.json","pointer":"dependencies"}`',
    '- `claim-present` / `claim-absent` — `{"op":"claim-present","claimId":"claim:<20 hex>"}`',
    '- `edge-absent` — `{"op":"edge-absent","from":"adr:ADR-2","to":"adr:ADR-1","type":"corrects"}`',
    '- `changed-files-none` — `{"op":"changed-files-none","pattern":"^secrets/"}`',
    '',
    '## 规则',
    '',
    '<!-- contextpocket-constitution/v1',
    '{',
    '  "schema": "constitution/v1",',
    '  "rules": [',
    '    {',
    '      "id": "rule:no-runtime-deps",',
    '      "title": "零新增运行时依赖",',
    '      "severity": "block",',
    '      "scope": "project",',
    '      "assert": { "op": "json-path-absent", "path": "package.json", "pointer": "dependencies" },',
    '      "rationale": "离线优先、零依赖是产品承诺。",',
    '      "evidence": ["absolute.md#T1"]',
    '    }',
    '  ]',
    '}',
    '-->',
    '',
  ].join('\n');
}

/** 只在文件不存在时写模板；已存在就原样保留（不覆盖用户的宪法）。 */
function initConstitution(pocketDir) {
  const file = path.join(pocketDir, CONSTITUTION_FILE);
  if (fs.existsSync(file)) {
    return { ok: true, action: 'kept', path: CONSTITUTION_FILE };
  }
  fs.writeFileSync(file, renderTemplate(), 'utf-8');
  return { ok: true, action: 'created', path: CONSTITUTION_FILE };
}

module.exports = {
  CONSTITUTION_FILE,
  CONSTITUTION_SCHEMA,
  REPORT_SCHEMA,
  OPS,
  loadConstitution,
  checkConstitution,
  initConstitution,
  renderTemplate,
};
