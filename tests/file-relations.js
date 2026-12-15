'use strict';

/**
 * 3.9 M3 · 文件关系（relation-source/v1）
 *
 * 锁三件事：
 *   1. 契约：7 类型 / 4 basis / 4 状态 / 10 字段白名单；lexical 与 semantic
 *      永远只能 proposed（BASIS_TOO_WEAK），owns 只接受 explicit；
 *   2. 派生：affects / tests / depends-on 纯只读、确定性、可校验；
 *      声明的 test:<path> 只说明「这是测试针对什么」，不等于通过；
 *      同名测试/实现对只是 lexical 候选，永不自动 confirmed；
 *   3. 入口：CLI `graph relations` 与 MCP `context_pocket_graph action=relations`
 *      共用同一份派生，过滤口径一致，非法过滤稳定报 INVALID_RELATION_FILTER。
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { assert, test, makePocket, writePocketFile, ROOT } = require('./harness');

const {
  RELATION_FIELDS,
  validateRelation,
  deriveFileRelations,
} = require(path.join(ROOT, 'lib', 'file-relations'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const SERVER = path.join(ROOT, 'mcp-server.js');

function relationDoc(overrides) {
  return Object.assign({
    schema: 'relation-source/v1',
    from: { pocket: 'ContextPocket', kind: 'file', id: 'file:src/a.js' },
    to: { pocket: 'ContextPocket', kind: 'file', id: 'file:tests/a.test.js' },
    type: 'tests',
    basis: 'structural',
    status: 'confirmed',
    evidence: [],
    approvedBy: null,
    validFrom: '2026-11-01',
    supersedes: null,
  }, overrides);
}

function makeRelationsPocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'index.js'), "const util = require('./util');\nmodule.exports = util;\n", 'utf8');
  fs.writeFileSync(path.join(projectDir, 'src', 'util.js'), "module.exports = function util() { return 1; };\n", 'utf8');
  fs.writeFileSync(path.join(projectDir, 'tests', 'index.test.js'), "const index = require('../src/index');\nmodule.exports = index;\n", 'utf8');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '--- SESSION: 2026-11-01 ---', '',
    '## T1 · 建入口 · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 用户原话：建入口',
    '### Action', '- 新增 src/index.js — 建入口',
    '### Attachments', '- test:tests/index.test.js', '',
    '--- SESSION: 2026-11-02 ---', '',
    '## T2 · 写工具 · [架构]',
    '--- WHEN: 2026-11-02 ---', '',
    '### User', '- 用户原话：写工具',
    '### Action', '- 新增 src/util.js — 写工具', '- 新增 tests/util.test.js — 写测试', '',
  ].join('\n'));
  return { projectDir, pocketDir };
}

function listFiles(dir, base) {
  const root = base || dir;
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, root));
    else out.push(path.relative(root, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI].concat(args), { cwd: ROOT, encoding: 'utf8' });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status === undefined ? 1 : error.status, stdout: String(error.stdout || '') };
  }
}

function mcpCall(projectDir, name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], { cwd: projectDir, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    let result = null;
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }
        if (msg.id === 2 && msg.result) {
          result = msg.result;
          child.kill();
          resolve({ isError: !!result.isError, text: result.content && result.content[0] ? result.content[0].text : '' });
          return;
        }
      }
    });
    child.on('error', reject);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tests', version: '0' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    setTimeout(() => { child.kill(); reject(new Error('mcp timeout: ' + name)); }, 20000);
  });
}

test('relations: weak basis can only be proposed and owns requires explicit', () => {
  assert.deepStrictEqual(validateRelation(relationDoc({})), []);
  assert.deepStrictEqual(validateRelation(relationDoc({ basis: 'lexical', status: 'proposed' })), []);
  assert.deepStrictEqual(validateRelation(relationDoc({ basis: 'semantic', status: 'proposed' })), []);

  for (const basis of ['lexical', 'semantic']) {
    for (const status of ['confirmed', 'stale', 'retracted']) {
      const codes = validateRelation(relationDoc({ basis, status })).map((e) => e.code);
      assert.ok(codes.includes('BASIS_TOO_WEAK'), basis + '/' + status + ' must be rejected as too weak');
    }
  }

  assert.ok(validateRelation(relationDoc({ type: 'owns', basis: 'structural', status: 'confirmed' }))
    .some((e) => e.code === 'BASIS_BELOW_MINIMUM'));
  assert.deepStrictEqual(validateRelation(relationDoc({ type: 'owns', basis: 'explicit', status: 'confirmed' })), []);
  // proposed 只是候选，最低依据在尝试落为 confirmed/stale/retracted 时才拦
  assert.deepStrictEqual(validateRelation(relationDoc({ type: 'owns', basis: 'structural', status: 'proposed' })), []);
});

test('relations: relation-source/v1 is a closed 10-field whitelist with stable endpoints', () => {
  const base = relationDoc({});
  assert.deepStrictEqual(Object.keys(base).sort(), RELATION_FIELDS.slice().sort());
  assert.strictEqual(RELATION_FIELDS.length, 10);

  const codeOf = (overrides) => validateRelation(relationDoc(overrides)).map((e) => e.code);
  assert.ok(codeOf({ evidenceStrength: 'strong' }).includes('UNKNOWN_FIELD'), 'ledger-only fields must not enter relation-source/v1');
  assert.ok(codeOf({ schema: 'relation/v0' }).includes('SCHEMA_MISMATCH'));
  assert.ok(codeOf({ type: 'verifies' }).includes('UNKNOWN_RELATION_TYPE'));
  assert.ok(codeOf({ basis: 'guess' }).includes('UNKNOWN_BASIS'));
  assert.ok(codeOf({ status: 'verified' }).includes('UNKNOWN_STATUS'));
  assert.ok(codeOf({ from: { pocket: 'p', kind: 'hypothesis', id: 'h:1' } }).includes('UNSTABLE_ENDPOINT'));
  assert.ok(codeOf({ to: null }).includes('MISSING_ENDPOINT'));
  assert.ok(codeOf({ evidence: [{ anchor: { file: 'log.md' } }] }).includes('INVALID_EVIDENCE'));
  assert.ok(codeOf({ validFrom: '2026/11/01' }).includes('INVALID_DATE'));
  assert.ok(codeOf({ approvedBy: 7 }).includes('FIELD_TYPE'));
  assert.ok(codeOf({ supersedes: 7 }).includes('FIELD_TYPE'));
  assert.ok(validateRelation(null).some((e) => e.code === 'NOT_OBJECT'));
});

test('relations: deriveFileRelations derives affects / tests / depends-on deterministically without writing', () => {
  const { projectDir, pocketDir } = makeRelationsPocket('relations-derive');
  const before = listFiles(pocketDir);

  const first = deriveFileRelations(pocketDir);
  const second = deriveFileRelations(pocketDir);
  assert.deepStrictEqual(first, second, 'derivation must be deterministic');
  assert.deepStrictEqual(listFiles(pocketDir), before, 'derivation must not write into the pocket');

  assert.strictEqual(first.schema, 'relation-source/v1');
  assert.strictEqual(first.counts.total, 7);
  assert.deepStrictEqual(first.counts.byType, { affects: 3, 'depends-on': 2, tests: 2 });
  assert.deepStrictEqual(first.counts.byBasis, { structural: 6, lexical: 1 });
  assert.deepStrictEqual(first.counts.byStatus, { confirmed: 6, proposed: 1 });
  for (const relation of first.relations) {
    assert.deepStrictEqual(validateRelation(relation), [], 'derived relation must satisfy the contract');
  }

  const affects = first.relations.filter((r) => r.type === 'affects');
  assert.strictEqual(affects.length, 3);
  assert.ok(affects.every((r) => r.from.kind === 'event' && r.basis === 'structural' && r.status === 'confirmed'));
  assert.ok(affects.some((r) => r.to.id === 'file:src/index.js' && r.validFrom === '2026-11-01'));
  assert.ok(affects.some((r) => r.to.id === 'file:tests/util.test.js' && r.validFrom === '2026-11-02'));

  // 显式 test:<path> 声明 + 同轮 Action 文件 → structural/confirmed；声明不等于通过
  const declared = first.relations.find((r) => r.type === 'tests' && r.basis === 'structural');
  assert.ok(declared);
  assert.strictEqual(declared.from.id, 'file:tests/index.test.js');
  assert.strictEqual(declared.to.id, 'file:src/index.js');
  assert.strictEqual(declared.status, 'confirmed');
  assert.strictEqual(declared.evidence.length, 1);
  assert.strictEqual(declared.evidence[0].anchor.file, 'log.md');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(declared, 'passed'), false);

  // 同名测试/实现对只能是 lexical 候选，且已 confirmed 的同一对不再出 lexical 重复
  const lexical = first.relations.filter((r) => r.basis === 'lexical');
  assert.strictEqual(lexical.length, 1);
  assert.strictEqual(lexical[0].type, 'tests');
  assert.strictEqual(lexical[0].from.id, 'file:tests/util.test.js');
  assert.strictEqual(lexical[0].to.id, 'file:src/util.js');
  assert.strictEqual(lexical[0].status, 'proposed');
  assert.deepStrictEqual(lexical[0].evidence, []);
  assert.strictEqual(first.relations.filter((r) => r.type === 'tests' && r.to.id === 'file:src/index.js').length, 1);

  // 已知源文件里的相对 require → depends-on（structural/confirmed）
  const depends = first.relations.filter((r) => r.type === 'depends-on');
  assert.strictEqual(depends.length, 2);
  assert.ok(depends.every((r) => r.basis === 'structural' && r.status === 'confirmed'));
  assert.ok(depends.some((r) => r.from.id === 'file:src/index.js' && r.to.id === 'file:src/util.js'));
  assert.ok(depends.some((r) => r.from.id === 'file:tests/index.test.js' && r.to.id === 'file:src/index.js'));

  // 过滤只缩小结果集，不改派生真值
  const onlyTests = deriveFileRelations(pocketDir, { type: 'tests' });
  assert.strictEqual(onlyTests.counts.total, 2);
  assert.ok(onlyTests.relations.every((r) => r.type === 'tests'));
  const weak = deriveFileRelations(pocketDir, { basis: 'lexical', status: 'proposed' });
  assert.strictEqual(weak.counts.total, 1);
  assert.strictEqual(weak.relations[0].basis, 'lexical');
  const affectsOnly = deriveFileRelations(pocketDir, { type: ['affects'], basis: 'structural' });
  assert.strictEqual(affectsOnly.counts.total, 3);
  for (const bad of [{ type: 'nope' }, { status: 'verified' }, { basis: 'guess' }]) {
    assert.throws(() => deriveFileRelations(pocketDir, bad), (error) => error.code === 'INVALID_RELATION_FILTER');
  }
});

test('relations: CLI graph relations and MCP action=relations share one derivation', async () => {
  const { projectDir, pocketDir } = makeRelationsPocket('relations-cli-mcp');
  const direct = deriveFileRelations(pocketDir);

  const cli = runCli(['graph', 'relations', '--json', '--dir', projectDir]);
  assert.strictEqual(cli.status, 0, cli.stdout);
  const cliJson = JSON.parse(cli.stdout.trim());
  assert.strictEqual(cliJson.ok, true);
  assert.strictEqual(cliJson.action, 'relations');
  assert.deepStrictEqual(cliJson.relations, direct.relations);
  assert.deepStrictEqual(cliJson.counts, direct.counts);

  const filtered = JSON.parse(runCli(['graph', 'relations', '--json', '--type', 'tests', '--basis', 'lexical', '--dir', projectDir]).stdout.trim());
  assert.strictEqual(filtered.ok, true);
  assert.strictEqual(filtered.counts.total, 1);
  assert.strictEqual(filtered.relations[0].basis, 'lexical');

  const bad = runCli(['graph', 'relations', '--json', '--basis', 'guess', '--dir', projectDir]);
  assert.strictEqual(bad.status, 1);
  const badJson = JSON.parse(bad.stdout.trim());
  assert.strictEqual(badJson.ok, false);
  assert.strictEqual(badJson.code, 'INVALID_RELATION_FILTER');

  const mcp = await mcpCall(projectDir, 'context_pocket_graph', { action: 'relations' });
  assert.strictEqual(mcp.isError, false);
  const mcpJson = JSON.parse(mcp.text);
  assert.strictEqual(mcpJson.ok, true);
  assert.strictEqual(mcpJson.action, 'relations');
  assert.deepStrictEqual(mcpJson.relations, direct.relations);
  assert.deepStrictEqual(mcpJson.counts, direct.counts);

  const mcpWeak = await mcpCall(projectDir, 'context_pocket_graph', { action: 'relations', relationType: 'tests', relationBasis: 'lexical' });
  assert.strictEqual(mcpWeak.isError, false);
  const mcpWeakJson = JSON.parse(mcpWeak.text);
  assert.strictEqual(mcpWeakJson.counts.total, 1);
  assert.strictEqual(mcpWeakJson.relations[0].status, 'proposed');

  const mcpBad = await mcpCall(projectDir, 'context_pocket_graph', { action: 'relations', relationBasis: 'guess' });
  assert.strictEqual(mcpBad.isError, true);
  const mcpBadJson = JSON.parse(mcpBad.text);
  assert.strictEqual(mcpBadJson.ok, false);
  assert.strictEqual(mcpBadJson.code, 'INVALID_RELATION_FILTER');
});
