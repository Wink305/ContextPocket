'use strict';

/**
 * 3.9 M4 · 工作区显式关系源、稳定端点、Pin Policy 与派生账本
 *
 * 这一套锁住六件事：
 *   - 只读命令绝不创建 knowledge/relations.md；写入必须 --apply 且 --approve；
 *   - 关系源是固定 relation-source/v1 块，渲染确定性，supersedes 保留历史；
 *   - 稳定 workspace / pocket ID 在 init/add 分配，移动路径不改 ID，旧清单确定性派生；
 *   - Pin Policy 由类型推导（existence / declaration / snapshot），漂移只报 stale；
 *   - 禁止 stale → confirmed 自动转换：confirm 被拒，只能显式 rebind 产生新块；
 *   - 账本可删重建；删关系源时关系事实消失并给出 RELATION_SOURCE_MISSING 警告。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');

const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const {
  parseRelationSource,
  renderRelationSource,
  relationsPath,
} = require(path.join(ROOT, 'lang', 'lib', 'relation-source'));
const {
  readRelationLedger,
  ledgerPath,
  PIN_POLICY_BY_TYPE,
} = require(path.join(ROOT, 'lang', 'lib', 'relation-ledger'));
const CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const MCP = path.join(ROOT, 'lang', 'mcp-server-yuan.js');

function runLang(args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

function parseJson(result) {
  const lines = String(result.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  assert.strictEqual(lines.length, 1, '--json 只应输出一行：\n' + result.stdout + result.stderr);
  return JSON.parse(lines[0]);
}

function rel(args, root) {
  return parseJson(runLang(['workspace', 'relations', ...args, '--json'], root));
}

function relFail(args, root) {
  const result = runLang(['workspace', 'relations', ...args, '--json'], root);
  assert.strictEqual(result.code, 1, 'expected failure but got: ' + result.stdout);
  return parseJson(result);
}

/** 在工作区内建一个带 T1..T3 / ADR-1..2 / code-map 的链接口袋。 */
function writeLinkedPocket(root, name) {
  const projectDir = path.join(root, name);
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n');
  fs.writeFileSync(path.join(projectDir, 'src', 'a.ts'), 'export const a = 1; // ' + name + '\n');
  const result = bootstrap(projectDir, {});
  const pocketDir = result.pocketDir;
  fs.writeFileSync(path.join(pocketDir, 'log.md'), [
    '# ContextPocket · LOG', '',
    '--- SESSION: 2026-11-01 ---', '',
    '## T1 · 初版索引 · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 用户原话：先做初版',
    '### Action', '- 新增 src/a.ts — 建倒排索引',
    '### Decisions & Constraints', '- 用倒排索引', '',
    '--- SESSION: 2026-11-02 ---', '',
    '## T2 · 修正窗口边界 · [correction]',
    '--- WHEN: 2026-11-02 ---', '',
    '### User', '- 用户原话：边界不对',
    '### Action', '- Corrects T1: 窗口应为闭区间', '- 修改 src/a.ts — 修边界', '',
    '--- SESSION: 2026-11-03 ---', '',
    '## T3 · 重构索引 · [测试]',
    '--- WHEN: 2026-11-03 ---', '',
    '### User', '- 用户原话：重构一下',
    '### Action', '- 修改 src/a.ts — 重构',
    '### Uncertain', '- 要不要一起改 src/b.ts', '',
  ].join('\n'));
  fs.writeFileSync(path.join(pocketDir, 'decisions.md'), [
    '# Decisions · T3', '',
    '## ADR-1 · 用倒排索引 · T1',
    '- Context: 检索需求',
    '- Options: 倒排 / 向量',
    '- Decision: 倒排，零依赖',
    '- Consequences: 多跳暂时答不了',
    '- Supersedes: none', '',
    '## ADR-2 · 改成混合检索 · T3',
    '- Context: 需要多跳',
    '- Options: 图 / 社区摘要',
    '- Decision: 图扩展保留倒排',
    '- Consequences: 复杂度上升',
    '- Supersedes: ADR-1', '',
  ].join('\n'));
  fs.writeFileSync(path.join(pocketDir, 'code-map.md'), [
    '# Code Map · T3 · 2026-11-03', '',
    '## Structure',
    '```',
    'src/',
    '├── a.ts     → 倒排索引',
    '│              T3: 重构',
    '```', '',
  ].join('\n'));
  return { projectDir, pocketDir };
}

function makeWorkspace(tag) {
  const root = tmpProject(tag);
  const api = writeLinkedPocket(root, 'api');
  const web = writeLinkedPocket(root, 'web');
  parseJson(runLang(['workspace', 'init', '--name', tag, '--json'], root));
  parseJson(runLang(['workspace', 'add', 'api', api.projectDir, '--json'], root));
  parseJson(runLang(['workspace', 'add', 'web', web.projectDir, '--json'], root));
  return { root, api, web };
}

function mcpSession(root, calls) {
  const child = spawnSync(process.execPath, [MCP], {
    cwd: root,
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      ...calls.map((call, index) => ({ jsonrpc: '2.0', id: index + 3, method: 'tools/call', params: call })),
    ].map((row) => JSON.stringify(row)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 20000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  const messages = child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const tools = messages.find((message) => message.id === 2).result.tools;
  const results = messages.filter((message) => message.id >= 3)
    .map((message) => JSON.parse(message.result.content[0].text));
  return { tools, results };
}

test('relations: read-only commands never create knowledge/relations.md', () => {
  const { root } = makeWorkspace('rel-readonly');
  const knowledgeDir = path.join(root, 'knowledge');
  assert.strictEqual(fs.existsSync(knowledgeDir), false);

  const list = rel(['list'], root);
  assert.strictEqual(list.ok, true);
  assert.strictEqual(list.sourcePresent, false);
  assert.strictEqual(list.sourceDigest, 'missing');
  assert.deepStrictEqual(list.entries, []);
  assert.strictEqual(list.counts.total, 0);

  const verify = rel(['verify'], root);
  assert.strictEqual(verify.ok, true);
  assert.strictEqual(verify.sourcePresent, false);
  assert.strictEqual(verify.ledger.present, false);
  assert.strictEqual(verify.ledger.reason, 'LEDGER_MISSING');

  const ledger = rel(['ledger'], root);
  assert.strictEqual(ledger.written, false);
  assert.strictEqual(fs.existsSync(ledgerPath(root)), false, 'ledger without --apply must not write the cache');

  const preview = rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on'], root);
  assert.strictEqual(preview.applied, false);
  assert.strictEqual(preview.approved, false);
  assert.strictEqual(preview.preview.willCreate, true);
  assert.strictEqual(preview.preview.beforeDigest, 'missing');
  assert.match(preview.preview.markdown, /^# Relations · relation-source\/v1\n\n## REL-1\n```json\n/);
  assert.strictEqual(preview.preview.afterDigest,
    'sha256:' + crypto.createHash('sha256').update(preview.preview.markdown, 'utf8').digest('hex'));

  const denied = relFail(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply'], root);
  assert.strictEqual(denied.code, 'APPROVAL_REQUIRED');

  const query = parseJson(runLang(['workspace', 'query', 'deps-of', 'api:event:T1', '--json'], root));
  assert.strictEqual(query.ok, true);

  assert.strictEqual(fs.existsSync(knowledgeDir), false, 'read-only commands must never create knowledge/');
});

test('relations: approved writes keep fixed relation-source/v1 blocks and ledger views', () => {
  const { root } = makeWorkspace('rel-source');
  const added = rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on',
    '--valid-from', '2026-12-16', '--approved-by', 'user:test', '--apply', '--approve'], root);
  assert.strictEqual(added.applied, true);
  assert.strictEqual(added.approved, true);
  assert.strictEqual(added.relation.id, 'REL-1');

  const file = relationsPath(root);
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parseRelationSource(text);
  assert.deepStrictEqual(parsed.errors, []);
  assert.strictEqual(parsed.relations.length, 1);
  assert.strictEqual(renderRelationSource(parsed.relations), text, 'render must reproduce the file byte for byte');
  assert.strictEqual(added.sourceDigest,
    'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));

  const doc = parsed.relations[0].doc;
  assert.deepStrictEqual(Object.keys(doc),
    ['schema', 'from', 'to', 'type', 'basis', 'status', 'evidence', 'approvedBy', 'validFrom', 'supersedes']);
  assert.deepStrictEqual(doc.from, { pocket: 'api', kind: 'event', id: 'event:T1' });
  assert.deepStrictEqual(doc.to, { pocket: 'web', kind: 'event', id: 'event:T1' });
  assert.strictEqual(doc.schema, 'relation-source/v1');
  assert.strictEqual(doc.basis, 'explicit');
  assert.strictEqual(doc.status, 'confirmed');
  assert.strictEqual(doc.validFrom, '2026-12-16');
  assert.strictEqual(doc.supersedes, null);

  const second = rel(['add', '--from', 'api:file:src/a.ts', '--to', 'web:file:src/a.ts', '--type', 'affects',
    '--apply', '--approve'], root);
  assert.strictEqual(second.relation.id, 'REL-2');
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /## REL-1[\s\S]*## REL-2/);
  assert.strictEqual(renderRelationSource(parseRelationSource(after).relations), after);

  const duplicate = relFail(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on',
    '--apply', '--approve'], root);
  assert.strictEqual(duplicate.code, 'DUPLICATE_RELATION');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), after, 'rejected writes must not change the source');

  const pin = relFail(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'depends-on',
    '--pin-policy', 'content'], root);
  assert.strictEqual(pin.code, 'PIN_POLICY_FIXED');

  const missing = relFail(['add', '--from', 'api:event:T99', '--to', 'web:event:T1', '--type', 'depends-on'], root);
  assert.strictEqual(missing.code, 'ENDPOINT_NOT_FOUND');
  assert.match(missing.error, /api:event:T99/);

  const badEvidence = relFail(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'tests',
    '--evidence', 'api:missing.md#T1'], root);
  assert.strictEqual(badEvidence.code, 'INVALID_EVIDENCE');

  const list = rel(['list'], root);
  const byId = new Map(list.entries.map((entry) => [entry.id, entry]));
  assert.strictEqual(byId.get('REL-1').pinPolicy, PIN_POLICY_BY_TYPE['depends-on']);
  assert.strictEqual(byId.get('REL-1').pinPolicy, 'existence');
  assert.strictEqual(byId.get('REL-1').evidenceStrength, 'strong');
  assert.strictEqual(byId.get('REL-1').confirmedBy, 'user:test');
  assert.strictEqual(byId.get('REL-2').pinPolicy, 'snapshot');
  assert.strictEqual(byId.get('REL-2').confirmedBy, 'user:cli');
});

test('relations: weak bases stay proposed, confirm/retract gates follow the lifecycle', () => {
  const { root } = makeWorkspace('rel-lifecycle');
  const weak = rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on',
    '--basis', 'lexical', '--apply', '--approve'], root);
  assert.strictEqual(weak.relation.doc.status, 'proposed');
  assert.strictEqual(weak.relation.doc.approvedBy, null);
  const weakConfirm = relFail(['confirm', 'REL-1', '--apply', '--approve'], root);
  assert.strictEqual(weakConfirm.code, 'BASIS_TOO_WEAK');

  const proposed = rel(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'documents',
    '--status', 'proposed', '--apply', '--approve'], root);
  assert.strictEqual(proposed.relation.doc.status, 'proposed');
  assert.strictEqual(proposed.relation.doc.approvedBy, null);

  const preview = rel(['confirm', 'REL-2'], root);
  assert.strictEqual(preview.applied, false);
  assert.strictEqual(preview.preview.relation.doc.status, 'confirmed');
  assert.strictEqual(fs.existsSync(relationsPath(root)), true);
  const sourceBefore = fs.readFileSync(relationsPath(root), 'utf8');
  const noApprove = relFail(['confirm', 'REL-2', '--apply'], root);
  assert.strictEqual(noApprove.code, 'APPROVAL_REQUIRED');
  assert.strictEqual(fs.readFileSync(relationsPath(root), 'utf8'), sourceBefore);

  const confirmed = rel(['confirm', 'REL-2', '--apply', '--approve'], root);
  assert.strictEqual(confirmed.applied, true);
  assert.strictEqual(confirmed.relation.doc.status, 'confirmed');
  assert.strictEqual(confirmed.relation.doc.approvedBy, 'user:cli');
  assert.strictEqual(relFail(['confirm', 'REL-2', '--apply', '--approve'], root).code, 'ALREADY_CONFIRMED');

  const retractPreview = rel(['retract', 'REL-2'], root);
  assert.strictEqual(retractPreview.applied, false);
  assert.strictEqual(retractPreview.preview.relation.doc.status, 'retracted');
  const retracted = rel(['retract', 'REL-2', '--apply', '--approve'], root);
  assert.strictEqual(retracted.relation.doc.status, 'retracted');
  assert.strictEqual(relFail(['confirm', 'REL-2', '--apply', '--approve'], root).code, 'RETRACTED_TERMINAL');
  assert.strictEqual(relFail(['retract', 'REL-2', '--apply', '--approve'], root).code, 'ALREADY_RETRACTED');
  assert.strictEqual(relFail(['confirm', 'REL-99', '--apply', '--approve'], root).code, 'RELATION_NOT_FOUND');

  // retracted blocks stay in the file as history
  const parsed = parseRelationSource(fs.readFileSync(relationsPath(root), 'utf8'));
  assert.strictEqual(parsed.relations.length, 2);
  assert.strictEqual(parsed.relations[1].doc.status, 'retracted');
});

test('relations: stable workspace/pocket ids survive path moves and legacy manifests derive deterministically', () => {
  const { root } = makeWorkspace('rel-stable');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);

  const manifestFile = path.join(root, 'contextpocket.workspace.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.match(manifest.workspaceId, /^ws_[0-9a-f]{16}$/);
  const apiEntry = manifest.pockets.find((pocket) => pocket.name === 'api');
  const webEntry = manifest.pockets.find((pocket) => pocket.name === 'web');
  assert.match(apiEntry.id, /^pkt_[0-9a-f]{16}$/);
  assert.match(webEntry.id, /^pkt_[0-9a-f]{16}$/);
  assert.notStrictEqual(apiEntry.id, webEntry.id);

  const before = rel(['list'], root).entries[0];
  assert.strictEqual(before.stableEndpoints.from.workspace, manifest.workspaceId);
  assert.strictEqual(before.stableEndpoints.from.pocket, apiEntry.id);
  assert.strictEqual(before.stableEndpoints.from.trustDomain, 'td:' + apiEntry.id);
  assert.strictEqual(before.stableEndpoints.from.nodeId, 'event:T1');
  assert.strictEqual(before.stableEndpoints.from.legacyId, 'T1');
  assert.strictEqual(before.stableEndpoints.to.pocket, webEntry.id);
  assert.match(before.stableEndpoints.from.contentHash, /^sha256:[0-9a-f]{64}$/);

  // moving a pocket directory only changes the path attribute, never the stable id
  fs.renameSync(path.join(root, 'api'), path.join(root, 'api-moved'));
  apiEntry.path = 'api-moved/ContextPocket';
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  const afterMove = rel(['list'], root).entries[0];
  assert.strictEqual(afterMove.status, 'confirmed');
  assert.strictEqual(afterMove.stableEndpoints.from.pocket, apiEntry.id);
  assert.strictEqual(afterMove.stableEndpoints.from.trustDomain, 'td:' + apiEntry.id);

  // a legacy manifest without ids derives the same ids every time
  const legacy = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  delete legacy.workspaceId;
  for (const entry of legacy.pockets) delete entry.id;
  fs.writeFileSync(manifestFile, JSON.stringify(legacy, null, 2) + '\n');
  const derived = rel(['list'], root);
  assert.match(derived.workspace, /^ws_[0-9a-f]{16}$/);
  const derivedPocket = derived.entries[0].stableEndpoints.from.pocket;
  assert.match(derivedPocket, /^pkt_[0-9a-f]{16}$/);
  assert.strictEqual(rel(['list'], root).entries[0].stableEndpoints.from.pocket, derivedPocket,
    'legacy derivation must be deterministic');

  // the next manifest write solidifies the derived ids
  const thirdDir = path.join(root, 'third');
  fs.mkdirSync(thirdDir, { recursive: true });
  bootstrap(thirdDir, {});
  parseJson(runLang(['workspace', 'add', 'third', thirdDir, '--json'], root));
  const solidified = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.strictEqual(solidified.workspaceId, derived.workspace);
  assert.strictEqual(solidified.pockets.find((pocket) => pocket.name === 'api').id, derivedPocket);
  assert.match(solidified.pockets.find((pocket) => pocket.name === 'third').id, /^pkt_[0-9a-f]{16}$/);

  // the same directory / id registered twice is reported, never silently merged
  const duplicated = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const dupWeb = duplicated.pockets.find((pocket) => pocket.name === 'web');
  dupWeb.id = duplicated.pockets.find((pocket) => pocket.name === 'api').id;
  dupWeb.path = duplicated.pockets.find((pocket) => pocket.name === 'api').path;
  fs.writeFileSync(manifestFile, JSON.stringify(duplicated, null, 2) + '\n');
  const verify = runLang(['workspace', 'verify', '--deep', '--json'], root);
  assert.strictEqual(verify.code, 1);
  const payload = parseJson(verify);
  assert.strictEqual(payload.ok, false);
  assert.ok(payload.checks.duplicateIds.includes(dupWeb.id), 'duplicate ids must be reported');
  assert.ok(payload.checks.duplicatePaths.length >= 1, 'duplicate paths must be reported');
  assert.ok(payload.errors.some((line) => /duplicate pocket ids/.test(line)));
});

test('relations: pin policy detects drift per type and never auto-confirms stale', () => {
  const { root, api } = makeWorkspace('rel-pin');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);
  rel(['add', '--from', 'api:file:src/a.ts', '--to', 'web:file:src/a.ts', '--type', 'affects', '--apply', '--approve'], root);
  rel(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'tests',
    '--evidence', 'api:log.md#T1', '--apply', '--approve'], root);

  const ledger = rel(['ledger', '--apply'], root);
  assert.strictEqual(ledger.written, true);
  assert.strictEqual(fs.existsSync(ledgerPath(root)), true);
  assert.deepStrictEqual(ledger.ledger.entries.map((entry) => entry.status), ['confirmed', 'confirmed', 'confirmed']);
  assert.deepStrictEqual(ledger.ledger.entries.map((entry) => entry.pinPolicy),
    ['existence', 'snapshot', 'declaration']);
  assert.strictEqual(ledger.verification.fresh, true);

  const cache = readRelationLedger(root);
  assert.strictEqual(cache.schema, 'relation-ledger/v1');
  assert.strictEqual(cache.workspace, ledger.ledger.workspace);
  assert.strictEqual(cache.ledgerVersion, ledger.ledger.ledgerVersion);
  assert.strictEqual(cache.sourceDigest, ledger.ledger.sourceDigest);
  assert.match(cache.annotationDigest, /^sha256:[0-9a-f]{64}$/);
  assert.match(cache.ledgerVersion, /^sha256:[0-9a-f]{64}$/);

  // existence policy: ordinary content edits never stale; snapshot policy: content drift stales
  fs.writeFileSync(path.join(api.projectDir, 'src', 'a.ts'), 'export const a = 2;\n');
  let entries = rel(['list'], root).entries;
  let byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.strictEqual(byId.get('REL-1').status, 'confirmed');
  assert.strictEqual(byId.get('REL-2').status, 'stale');
  assert.strictEqual(byId.get('REL-2').staleReason, 'SNAPSHOT_CHANGED');

  // reading again must not auto-recover stale -> confirmed
  entries = rel(['list'], root).entries;
  byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.strictEqual(byId.get('REL-2').status, 'stale');
  assert.strictEqual(byId.get('REL-2').sourceStatus, 'confirmed');

  // declaration policy: evidence anchor hash drift stales
  fs.appendFileSync(path.join(api.pocketDir, 'log.md'), '\n<!-- edited -->\n');
  entries = rel(['list'], root).entries;
  byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.strictEqual(byId.get('REL-3').status, 'stale');
  assert.strictEqual(byId.get('REL-3').staleReason, 'DECLARATION_CHANGED');

  // stale cannot be confirmed; non-stale cannot be rebound
  assert.strictEqual(relFail(['confirm', 'REL-2', '--apply', '--approve'], root).code, 'STALE_REQUIRES_REBIND');
  const notStale = relFail(['rebind', 'REL-1', '--from', 'api:event:T1', '--to', 'web:event:T1',
    '--apply', '--approve'], root);
  assert.strictEqual(notStale.code, 'NOT_STALE');
  const missingArgs = relFail(['rebind', 'REL-2', '--apply', '--approve'], root);
  assert.strictEqual(missingArgs.code, 'MISSING_ARGUMENT');

  const preview = rel(['rebind', 'REL-2', '--from', 'api:file:src/a.ts', '--to', 'web:file:src/a.ts'], root);
  assert.strictEqual(preview.applied, false);
  assert.strictEqual(preview.preview.supersedes, 'REL-2');
  assert.strictEqual(preview.preview.relation.id, 'REL-4');

  const rebound = rel(['rebind', 'REL-2', '--from', 'api:file:src/a.ts', '--to', 'web:file:src/a.ts',
    '--apply', '--approve'], root);
  assert.strictEqual(rebound.applied, true);
  assert.strictEqual(rebound.relation.id, 'REL-4');
  assert.strictEqual(rebound.relation.doc.supersedes, 'REL-2');
  assert.strictEqual(rebound.relation.doc.status, 'confirmed');
  assert.strictEqual(rebound.relation.doc.approvedBy, 'user:cli');

  entries = rel(['list'], root).entries;
  byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.strictEqual(byId.get('REL-2').status, 'retracted');
  assert.strictEqual(byId.get('REL-2').relation.status, 'retracted');
  assert.strictEqual(byId.get('REL-4').status, 'confirmed');
  assert.strictEqual(byId.get('REL-4').supersedes, 'REL-2');

  const verify = rel(['verify'], root);
  assert.strictEqual(verify.ok, true);
  assert.ok(verify.warnings.some((warning) => warning.code === 'RELATION_STALE' && warning.id === 'REL-3'));
});

test('relations: missing endpoints and persisted stale status force rebind', () => {
  const { root, web } = makeWorkspace('rel-endpoint');
  const target = path.join(web.projectDir, 'src', 'b.ts');
  fs.writeFileSync(target, 'export const b = 1;\n');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:file:src/b.ts', '--type', 'documents',
    '--apply', '--approve'], root);

  fs.unlinkSync(target);
  let entry = rel(['list'], root).entries[0];
  assert.strictEqual(entry.status, 'stale');
  assert.strictEqual(entry.staleReason, 'ENDPOINT_MISSING');
  assert.strictEqual(relFail(['confirm', 'REL-1', '--apply', '--approve'], root).code, 'STALE_REQUIRES_REBIND');

  // restore the endpoint and persist stale in the source: ledger keeps stale until rebind
  fs.writeFileSync(target, 'export const b = 2;\n');
  const sourceFile = relationsPath(root);
  const source = fs.readFileSync(sourceFile, 'utf8').replace('"status": "confirmed"', '"status": "stale"');
  fs.writeFileSync(sourceFile, source);
  entry = rel(['list'], root).entries[0];
  assert.strictEqual(entry.status, 'stale');
  assert.strictEqual(entry.sourceStatus, 'stale');
  assert.strictEqual(relFail(['confirm', 'REL-1', '--apply', '--approve'], root).code, 'STALE_REQUIRES_REBIND');

  const rebound = rel(['rebind', 'REL-1', '--from', 'api:event:T1', '--to', 'web:file:src/b.ts',
    '--apply', '--approve'], root);
  assert.strictEqual(rebound.relation.id, 'REL-2');
  assert.strictEqual(rebound.relation.doc.supersedes, 'REL-1');
  assert.strictEqual(rel(['list'], root).entries.find((item) => item.id === 'REL-2').status, 'confirmed');

  assert.strictEqual(relFail(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'documents',
    '--supersedes', 'REL-1'], root).code, 'SUPERSEDES_RETRACTED');
  assert.strictEqual(relFail(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'documents',
    '--supersedes', 'REL-99'], root).code, 'UNKNOWN_SUPERSEDES');

  // explicit add --supersedes retires the old block in the same write
  const replaced = rel(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'documents',
    '--supersedes', 'REL-2', '--apply', '--approve'], root);
  assert.strictEqual(replaced.relation.id, 'REL-3');
  assert.strictEqual(replaced.relation.doc.supersedes, 'REL-2');
  const entries = rel(['list'], root).entries;
  assert.strictEqual(entries.find((item) => item.id === 'REL-2').status, 'retracted');
  assert.strictEqual(entries.find((item) => item.id === 'REL-3').status, 'confirmed');
});

test('relations: the ledger is a deletable projection and a missing source warns', () => {
  const { root } = makeWorkspace('rel-ledger');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);
  const written = rel(['ledger', '--apply'], root);
  assert.strictEqual(written.written, true);
  assert.strictEqual(written.verification.fresh, true);
  assert.strictEqual(rel(['verify'], root).ledger.fresh, true);

  // deleting the derived ledger loses no relation
  fs.unlinkSync(ledgerPath(root));
  const afterDelete = rel(['list'], root);
  assert.strictEqual(afterDelete.entries.length, 1);
  assert.strictEqual(afterDelete.entries[0].status, 'confirmed');
  const verifyMissing = rel(['verify'], root);
  assert.strictEqual(verifyMissing.ok, true);
  assert.strictEqual(verifyMissing.ledger.present, false);
  assert.strictEqual(verifyMissing.ledger.reason, 'LEDGER_MISSING');

  // rebuilding then changing the source makes the cache stale
  rel(['ledger', '--apply'], root);
  rel(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'documents', '--apply', '--approve'], root);
  const staleCache = rel(['verify'], root);
  assert.ok(staleCache.warnings.some((warning) => warning.code === 'LEDGER_STALE'));
  const refreshed = rel(['ledger', '--apply'], root);
  assert.strictEqual(refreshed.verification.fresh, true);
  assert.strictEqual(refreshed.ledger.entries.length, 2);

  // deleting the source deletes the facts and warns loudly while the cache remains
  fs.unlinkSync(relationsPath(root));
  const gone = rel(['list'], root);
  assert.strictEqual(gone.sourcePresent, false);
  assert.strictEqual(gone.sourceDigest, 'missing');
  assert.strictEqual(gone.entries.length, 0);
  assert.ok(gone.warnings.some((warning) => warning.code === 'RELATION_SOURCE_MISSING'));
  const verifyGone = rel(['verify'], root);
  assert.strictEqual(verifyGone.ok, true);
  assert.ok(verifyGone.warnings.some((warning) => warning.code === 'RELATION_SOURCE_MISSING'));
});

test('relations: MCP action=relations mirrors the CLI gates and schema', () => {
  const { root } = makeWorkspace('rel-mcp');
  const first = mcpSession(root, [
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'list' } },
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'add',
      from: 'api:event:T1', to: 'web:event:T1', relationType: 'depends-on' } },
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'add',
      from: 'api:event:T1', to: 'web:event:T1', relationType: 'depends-on', apply: true } },
  ]);

  const workspaceTool = first.tools.find((tool) => tool.name === 'context_pocket_workspace');
  assert.ok(workspaceTool.inputSchema.properties.action.enum.includes('relations'));
  assert.ok(workspaceTool.inputSchema.properties.action.enum.includes('query'));
  assert.deepStrictEqual(workspaceTool.inputSchema.properties.relationsAction.enum,
    ['list', 'ledger', 'verify', 'add', 'confirm', 'retract', 'rebind']);
  assert.deepStrictEqual(workspaceTool.inputSchema.properties.pinPolicy.enum,
    ['content', 'existence', 'declaration', 'snapshot']);
  assert.strictEqual(workspaceTool.inputSchema.properties.relationType.enum.length, 7);

  assert.strictEqual(first.results[0].ok, true);
  assert.strictEqual(first.results[0].sourcePresent, false);
  assert.strictEqual(first.results[1].ok, true);
  assert.strictEqual(first.results[1].applied, false);
  assert.strictEqual(first.results[1].preview.willCreate, true);
  assert.strictEqual(first.results[2].ok, false);
  assert.strictEqual(first.results[2].code, 'APPROVAL_REQUIRED');
  assert.strictEqual(fs.existsSync(relationsPath(root)), false,
    'MCP preview / apply-without-approve must not create the source');

  const second = mcpSession(root, [
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'add',
      from: 'api:event:T1', to: 'web:event:T1', relationType: 'depends-on', apply: true, approve: true } },
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'ledger', apply: true } },
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'verify' } },
  ]);
  assert.strictEqual(second.results[0].ok, true);
  assert.strictEqual(second.results[0].applied, true);
  assert.strictEqual(second.results[0].relation.id, 'REL-1');
  assert.strictEqual(second.results[1].written, true);
  assert.strictEqual(second.results[2].ok, true);
  assert.strictEqual(second.results[2].entries, 1);
  assert.strictEqual(second.results[2].ledger.fresh, true);

  const cliList = rel(['list'], root);
  assert.strictEqual(cliList.ledgerVersion, second.results[2].ledgerVersion);
  assert.strictEqual(cliList.entries.length, 1);
  assert.strictEqual(cliList.entries[0].pinPolicy, 'existence');
});
