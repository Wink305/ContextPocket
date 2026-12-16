'use strict';

/**
 * 3.9 M4 · workspace-retrieval/v1（Yuan 工作区路由与显式关系扇出）
 *
 * 锁住六件事：
 *   - 每个 perPocket 的业务载荷与 Quan 同名命名查询逐字一致（不另写查询执行器）；
 *   - 路由：前缀消歧、未限定别名歧义必须报 AMBIGUOUS_NODE 并带候选，不自动选；
 *   - 只有 confirmed + explicit 跨口袋关系扇出；弱候选 / 失效关系只标注不扩展；
 *   - workspace-retrieval/v1 身份绑定口袋 graphRoot / sourceSnapshotHash / 注记 / 账本；
 *   - 分口袋预算、总 omissions（含 scope:'workspace'）与 gaps 如实上报；
 *   - 同一快照同一查询字节稳定，CLI 与 MCP 同口径。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { assert, test, tmpProject, ROOT } = require('./harness');

const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const { canonicalJson, sha256Text } = require(path.join(ROOT, 'lang', 'lib', 'relation-ledger'));
const CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const MCP = path.join(ROOT, 'lang', 'mcp-server-yuan.js');

const PAYLOAD_FIELDS = ['nodes', 'edges', 'complete', 'truncated', 'reason', 'covered', 'omissions', 'plan', 'stats', 'budget'];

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

function query(args, root) {
  return parseJson(runLang(['workspace', 'query', ...args, '--json'], root));
}

function queryFail(args, root) {
  const result = runLang(['workspace', 'query', ...args, '--json'], root);
  assert.strictEqual(result.code, 1, 'expected failure but got: ' + result.stdout);
  return parseJson(result);
}

function rel(args, root) {
  return parseJson(runLang(['workspace', 'relations', ...args, '--json'], root));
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
      ...calls.map((call, index) => ({ jsonrpc: '2.0', id: index + 2, method: 'tools/call', params: call })),
    ].map((row) => JSON.stringify(row)).join('\n') + '\n',
    encoding: 'utf-8',
    timeout: 20000,
  });
  assert.strictEqual(child.status, 0, child.stderr);
  return child.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    .filter((message) => message.id >= 2)
    .map((message) => JSON.parse(message.result.content[0].text));
}

test('workspace query: per-pocket payload equals Quan graph <query> for all five cross-pocket queries', () => {
  const { root } = makeWorkspace('ws-parity');
  const cases = [
    { name: 'deps-of', wsArg: 'api:event:T1', quanArg: 'event:T1' },
    { name: 'evidence-for', wsArg: 'api:event:T1', quanArg: 'event:T1' },
    { name: 'claims-by-file', wsArg: 'api:src/a.ts', quanArg: 'src/a.ts' },
    { name: 'conflicts', wsArg: null, quanArg: null },
    { name: 'active-at', wsArg: '2026-11-02', quanArg: '2026-11-02' },
  ];

  for (const item of cases) {
    const wsArgs = ['workspace', 'query', item.name].concat(item.wsArg ? [item.wsArg] : []).concat(['--json']);
    const ws = parseJson(runLang(wsArgs, root));
    assert.strictEqual(ws.schema, 'workspace-retrieval/v1', item.name + ': schema');
    assert.strictEqual(ws.ok, true, item.name + ': ok');
    assert.strictEqual(ws.query, item.name);
    assert.match(ws.workspace, /^ws_[0-9a-f]{16}$/);

    // identity binds the sorted pockets, annotation digest and ledger version
    assert.strictEqual(ws.retrieval.schema, 'workspace-retrieval/v1');
    assert.match(ws.retrieval.id, /^sha256:[0-9a-f]{64}$/);
    assert.deepStrictEqual(ws.retrieval.pockets.map((pocket) => pocket.name), ['api', 'web']);
    for (const pocket of ws.retrieval.pockets) {
      assert.match(pocket.id, /^pkt_[0-9a-f]{16}$/);
      assert.match(pocket.graphRoot, /^sha256:[0-9a-f]{64}$/);
      assert.match(pocket.sourceSnapshotHash, /^sha256:[0-9a-f]{64}$/);
      assert.strictEqual(pocket.retrieval, 'graph-retrieval/v1');
    }
    assert.match(ws.retrieval.annotationDigest, /^sha256:[0-9a-f]{64}$/);
    assert.match(ws.retrieval.ledgerVersion, /^sha256:[0-9a-f]{64}$/);
    const identityBody = Object.assign({}, ws.retrieval);
    delete identityBody.id;
    assert.strictEqual(ws.retrieval.id, sha256Text(canonicalJson(identityBody)), 'retrieval.id must hash the identity body');

    const pocketNames = item.name === 'conflicts' || item.name === 'active-at'
      ? ['api', 'web']
      : ['api'];
    assert.deepStrictEqual(ws.perPocket.map((row) => row.pocket), pocketNames);

    for (const pocketName of pocketNames) {
      const row = ws.perPocket.find((entry) => entry.pocket === pocketName);
      const quanArgs = ['pocket', pocketName, 'graph', item.name].concat(item.quanArg ? [item.quanArg] : []).concat(['--json']);
      const quan = parseJson(runLang(quanArgs, root));
      for (const field of PAYLOAD_FIELDS) {
        assert.deepStrictEqual(row[field], quan[field],
          item.name + '/' + pocketName + ': perPocket.' + field + ' differs from Quan');
      }
      assert.match(row.trustDomain, /^td:pkt_[0-9a-f]{16}$/);
    }

    const trustByPocket = new Map(ws.retrieval.pockets.map((pocket) => [pocket.name, 'td:' + pocket.id]));
    for (const node of ws.nodes) {
      assert.ok(node.pocket, 'every node carries its pocket');
      assert.strictEqual(node.workspaceNodeKey, node.pocket + ':' + node.id);
      assert.strictEqual(node.trustDomain, trustByPocket.get(node.pocket));
    }
    for (const edge of ws.edges) {
      assert.ok(edge.pocket, 'every edge carries its pocket');
      assert.strictEqual(edge.trustDomain, trustByPocket.get(edge.pocket));
    }
    assert.strictEqual(ws.complete, true, item.name + ': complete');
    assert.strictEqual(ws.truncated, false, item.name + ': truncated');
  }
});

test('workspace query: routing, ambiguity and single-pocket-only queries', () => {
  const { root } = makeWorkspace('ws-route');

  const ambiguous = queryFail(['deps-of', 'event:T1'], root);
  assert.strictEqual(ambiguous.ok, false);
  assert.strictEqual(ambiguous.action, 'query');
  assert.strictEqual(ambiguous.code, 'AMBIGUOUS_NODE');
  assert.deepStrictEqual(ambiguous.candidates.map((candidate) => candidate.pocket), ['api', 'web']);
  for (const candidate of ambiguous.candidates) {
    assert.strictEqual(candidate.id, 'event:T1');
    assert.match(candidate.trustDomain, /^td:pkt_[0-9a-f]{16}$/);
  }

  const narrowed = query(['deps-of', 'event:T1', '--pockets', 'api'], root);
  assert.deepStrictEqual(narrowed.perPocket.map((row) => row.pocket), ['api']);
  assert.ok(narrowed.nodes.length > 0);

  const notSelected = queryFail(['deps-of', 'api:event:T1', '--pockets', 'web'], root);
  assert.strictEqual(notSelected.code, 'POCKET_NOT_SELECTED');

  const missingNode = queryFail(['deps-of', 'api:event:T99'], root);
  assert.strictEqual(missingNode.code, 'MISSING_NODE');
  const missingAlias = queryFail(['deps-of', 'event:T99'], root);
  assert.strictEqual(missingAlias.code, 'MISSING_NODE');

  const ambiguousFile = queryFail(['claims-by-file', 'src/a.ts'], root);
  assert.strictEqual(ambiguousFile.code, 'AMBIGUOUS_NODE');
  assert.deepStrictEqual(ambiguousFile.candidates.map((candidate) => candidate.pocket), ['api', 'web']);
  assert.strictEqual(ambiguousFile.candidates[0].path, 'src/a.ts');
  const fileQuery = query(['claims-by-file', 'api:src/a.ts'], root);
  assert.deepStrictEqual(fileQuery.perPocket.map((row) => row.pocket), ['api']);

  const missingFile = queryFail(['claims-by-file', 'api:src/nope.ts'], root);
  assert.strictEqual(missingFile.code, 'MISSING_NODE');

  const noAsOf = queryFail(['active-at'], root);
  assert.strictEqual(noAsOf.code, 'INVALID_QUERY');
  const active = query(['active-at', '2026-11-02'], root);
  assert.deepStrictEqual(active.perPocket.map((row) => row.pocket), ['api', 'web']);
  assert.ok(active.nodes.length >= 2, 'active-at should return claims from both pockets');

  for (const args of [['orphans'], ['tests-for-claim', 'api:event:T1'], ['path', 'api:event:T1', 'api:event:T2']]) {
    const unsupported = queryFail(args, root);
    assert.strictEqual(unsupported.code, 'UNSUPPORTED_QUERY', args[0] + ' must stay single-pocket');
  }
  const unknown = queryFail(['no-such-query'], root);
  assert.strictEqual(unknown.code, 'INVALID_QUERY');
  const unknownPocket = queryFail(['deps-of', 'api:event:T1', '--pockets', 'nope'], root);
  assert.strictEqual(unknownPocket.code, 'UNKNOWN_POCKET');
});

test('workspace query: explicit confirmed relations fan out; weak and inactive are only listed', () => {
  const { root } = makeWorkspace('ws-fanout');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);
  rel(['add', '--from', 'api:event:T2', '--to', 'web:event:T2', '--type', 'depends-on',
    '--basis', 'lexical', '--apply', '--approve'], root);
  rel(['add', '--from', 'api:event:T3', '--to', 'web:event:T3', '--type', 'depends-on', '--apply', '--approve'], root);
  rel(['retract', 'REL-3', '--apply', '--approve'], root);
  rel(['add', '--from', 'api:file:src/a.ts', '--to', 'web:file:src/a.ts', '--type', 'depends-on',
    '--basis', 'structural', '--apply', '--approve'], root);

  const expanded = query(['deps-of', 'api:event:T1'], root);
  assert.deepStrictEqual(expanded.pockets, ['api', 'web']);
  assert.deepStrictEqual(expanded.crossPocket.expanded, [{
    relationId: 'REL-1',
    type: 'depends-on',
    basis: 'explicit',
    pinPolicy: 'existence',
    from: 'api:event:T1',
    to: 'web:event:T1',
  }]);
  assert.deepStrictEqual(expanded.crossPocket.skippedWeak, []);
  // REL-3 starts at api:event:T3, which is itself part of the deps-of result set: it is listed, never expanded
  assert.deepStrictEqual(expanded.crossPocket.skippedInactive.map((item) => [item.relationId, item.status]),
    [['REL-3', 'retracted']]);
  assert.ok(expanded.nodes.some((node) => node.workspaceNodeKey === 'web:event:T1'));
  assert.ok(expanded.nodes.some((node) => node.workspaceNodeKey === 'api:event:T1'));
  const crossEdge = expanded.edges.find((edge) => edge.relationId === 'REL-1');
  assert.ok(crossEdge, 'fan-out edge must carry its relationId');
  assert.strictEqual(crossEdge.fromWorkspaceKey, 'api:event:T1');
  assert.strictEqual(crossEdge.toWorkspaceKey, 'web:event:T1');
  assert.strictEqual(crossEdge.from, 'api:event:T1');
  assert.strictEqual(crossEdge.to, 'web:event:T1');
  assert.strictEqual(crossEdge.type, 'depends-on');
  assert.strictEqual(crossEdge.source, 'relation-source/v1');
  assert.strictEqual(crossEdge.basis, 'explicit');
  assert.strictEqual(crossEdge.evidenceStrength, 'strong');
  assert.strictEqual(crossEdge.pinPolicy, 'existence');
  assert.strictEqual(crossEdge.pocket, 'api');
  assert.match(crossEdge.trustDomain, /^td:pkt_[0-9a-f]{16}$/);
  const webRow = expanded.perPocket.find((row) => row.pocket === 'web');
  assert.ok(webRow && webRow.fanout === true, 'fan-out target pocket gets its own perPocket row');
  assert.strictEqual(webRow.ok, true);
  assert.strictEqual(expanded.complete, true);
  assert.strictEqual(expanded.truncated, false);
  assert.deepStrictEqual(expanded.gaps, []);

  const weak = query(['deps-of', 'api:event:T2'], root);
  assert.deepStrictEqual(weak.crossPocket.expanded, []);
  assert.deepStrictEqual(weak.crossPocket.skippedWeak.map((item) => [item.relationId, item.reason]),
    [['REL-2', 'weak-basis']]);
  assert.ok(!weak.nodes.some((node) => node.workspaceNodeKey === 'web:event:T2'),
    'weak relations must never expand into another pocket');

  const inactive = query(['deps-of', 'api:event:T3'], root);
  assert.deepStrictEqual(inactive.crossPocket.expanded, []);
  assert.deepStrictEqual(inactive.crossPocket.skippedInactive.map((item) => [item.relationId, item.status]),
    [['REL-3', 'retracted']]);
  assert.ok(!inactive.nodes.some((node) => node.workspaceNodeKey === 'web:event:T3'),
    'inactive relations must never expand into another pocket');

  const structural = query(['deps-of', 'api:file:src/a.ts'], root);
  assert.deepStrictEqual(structural.crossPocket.expanded, []);
  assert.ok(!structural.crossPocket.skippedWeak.some((item) => item.relationId === 'REL-4'));
  assert.ok(!structural.nodes.some((node) => node.pocket === 'web'),
    'structural relations are not explicit cross-pocket fan-out');
});

test('workspace-retrieval/v1 identity changes with pocket snapshot, ledger and annotations', () => {
  const { root, api } = makeWorkspace('ws-identity');
  const first = query(['deps-of', 'api:event:T1'], root);
  const second = query(['deps-of', 'api:event:T1'], root);
  assert.deepStrictEqual(second, first, 'same snapshot, same query, same budget must be byte-stable');

  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);
  const afterRelation = query(['deps-of', 'api:event:T1'], root);
  assert.notStrictEqual(afterRelation.retrieval.ledgerVersion, first.retrieval.ledgerVersion);
  assert.notStrictEqual(afterRelation.retrieval.id, first.retrieval.id);
  const firstApi = first.retrieval.pockets.find((pocket) => pocket.name === 'api');
  const afterApi = afterRelation.retrieval.pockets.find((pocket) => pocket.name === 'api');
  assert.strictEqual(afterApi.graphRoot, firstApi.graphRoot, 'pocket graph did not change');
  assert.strictEqual(afterApi.sourceSnapshotHash, firstApi.sourceSnapshotHash);

  // a new turn changes the pocket snapshot and graph root
  const logFile = path.join(api.pocketDir, 'log.md');
  fs.appendFileSync(logFile, [
    '',
    '--- SESSION: 2026-11-04 ---', '',
    '## T4 · 新轮次 · [测试]',
    '--- WHEN: 2026-11-04 ---', '',
    '### User', '- 用户原话：继续',
    '### Action', '- 修改 src/a.ts — 继续', '',
  ].join('\n'));
  const afterTurn = query(['deps-of', 'api:event:T1'], root);
  const turnApi = afterTurn.retrieval.pockets.find((pocket) => pocket.name === 'api');
  assert.notStrictEqual(turnApi.sourceSnapshotHash, afterApi.sourceSnapshotHash);
  assert.notStrictEqual(turnApi.graphRoot, afterApi.graphRoot);
  assert.notStrictEqual(afterTurn.retrieval.id, afterRelation.retrieval.id);

  // annotations change annotationDigest (cache detection only), never evidence semantics
  const knowledgeDir = path.join(root, 'knowledge');
  fs.mkdirSync(knowledgeDir, { recursive: true });
  fs.writeFileSync(path.join(knowledgeDir, 'index.md'), '# Knowledge\n\n- note\n');
  const afterKnowledge = query(['deps-of', 'api:event:T1'], root);
  assert.notStrictEqual(afterKnowledge.retrieval.annotationDigest, afterTurn.retrieval.annotationDigest);
  assert.notStrictEqual(afterKnowledge.retrieval.id, afterTurn.retrieval.id);
  assert.strictEqual(afterKnowledge.retrieval.ledgerVersion, afterTurn.retrieval.ledgerVersion);
  assert.strictEqual(afterKnowledge.nodes.some((node) => node.type === 'Knowledge'), false,
    'annotations must not be upgraded into assertions');
});

test('workspace query: per-pocket budgets, workspace limit omissions and gaps', () => {
  const { root, web } = makeWorkspace('ws-budget');

  // endpoint exists on disk but has no graph node in the target pocket -> routing gap
  fs.writeFileSync(path.join(web.projectDir, 'src', 'only-disk.js'), '// not referenced by the pocket\n');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:file:src/only-disk.js', '--type', 'depends-on',
    '--apply', '--approve'], root);

  const gapQuery = query(['deps-of', 'api:event:T1'], root);
  assert.deepStrictEqual(gapQuery.crossPocket.expanded, []);
  assert.deepStrictEqual(gapQuery.gaps, [{ pocket: 'web', reason: 'relation-endpoint-missing', relationId: 'REL-1' }]);
  assert.strictEqual(gapQuery.complete, false, 'a gap means the result is not complete');
  assert.strictEqual(gapQuery.truncated, false);

  // per-pocket budget truncation flows into perPocket.omissions and total omissions
  const truncated = query(['deps-of', 'api:event:T1', '--max-nodes', '1'], root);
  assert.strictEqual(truncated.budget.maxNodes, 1);
  assert.strictEqual(truncated.perPocket[0].budget.maxNodes, 1);
  assert.strictEqual(truncated.perPocket[0].truncated, true);
  assert.strictEqual(truncated.truncated, true);
  assert.strictEqual(truncated.complete, false);
  assert.strictEqual(truncated.reason, 'maxNodes');
  assert.ok(truncated.omissions.some((item) => item.pocket === 'api' && item.reason === 'maxNodes'));

  const edgesBudget = query(['deps-of', 'api:event:T1', '--max-edges', '2', '--max-depth', '1'], root);
  assert.strictEqual(edgesBudget.budget.maxEdges, 2);
  assert.strictEqual(edgesBudget.budget.maxDepth, 1);
  assert.strictEqual(edgesBudget.perPocket[0].budget.maxEdges, 2);

  // workspace-level merge truncation is reported with scope: 'workspace'
  const limited = query(['active-at', '2026-11-03', '--limit', '1'], root);
  assert.strictEqual(limited.perPocket.length, 2);
  for (const row of limited.perPocket) {
    assert.strictEqual(row.truncated, false);
    assert.strictEqual(row.nodes.length, 1);
  }
  assert.strictEqual(limited.nodes.length, 1);
  assert.strictEqual(limited.truncated, true);
  assert.strictEqual(limited.complete, false);
  assert.strictEqual(limited.reason, 'limit');
  assert.ok(limited.omissions.some((item) => item.scope === 'workspace' && item.reason === 'limit' && item.count === 1));

  // an unavailable pocket is reported in gaps and omissions instead of failing the whole query
  fs.rmSync(path.join(web.projectDir, 'ContextPocket'), { recursive: true, force: true });
  const missingPocket = query(['conflicts'], root);
  assert.strictEqual(missingPocket.ok, true);
  const webRow = missingPocket.perPocket.find((row) => row.pocket === 'web');
  assert.strictEqual(webRow.ok, false);
  assert.strictEqual(webRow.reason, 'pocket-unavailable');
  assert.ok(missingPocket.gaps.some((gap) => gap.pocket === 'web' && gap.reason === 'pocket-unavailable'));
  assert.ok(missingPocket.omissions.some((item) => item.pocket === 'web' && item.reason === 'pocket-unavailable'));
  assert.strictEqual(missingPocket.complete, false);
});

test('workspace query and relations: MCP matches the CLI and returns structured errors', () => {
  const { root } = makeWorkspace('ws-mcp');
  rel(['add', '--from', 'api:event:T1', '--to', 'web:event:T1', '--type', 'depends-on', '--apply', '--approve'], root);

  const cliQuery = query(['deps-of', 'api:event:T1'], root);
  const results = mcpSession(root, [
    { name: 'context_pocket_workspace', arguments: { action: 'query', query: 'deps-of', node: 'api:event:T1' } },
    { name: 'context_pocket_workspace', arguments: { action: 'query', query: 'deps-of', node: 'event:T1' } },
    { name: 'context_pocket_workspace', arguments: { action: 'query', query: 'orphans' } },
    { name: 'context_pocket_workspace', arguments: { action: 'query', query: 'active-at', asOf: '2026-11-02' } },
    { name: 'context_pocket_workspace', arguments: { action: 'query', query: 'active-at', asOf: '2026-11-02', limit: 1 } },
    { name: 'context_pocket_workspace', arguments: { action: 'relations', relationsAction: 'list' } },
  ]);

  assert.deepStrictEqual(results[0], cliQuery, 'MCP query result must equal the CLI --json result');
  assert.deepStrictEqual(results[0].crossPocket.expanded.map((item) => item.relationId), ['REL-1']);
  assert.ok(results[0].nodes.some((node) => node.workspaceNodeKey === 'web:event:T1'));

  assert.strictEqual(results[1].ok, false);
  assert.strictEqual(results[1].action, 'query');
  assert.strictEqual(results[1].query, 'deps-of');
  assert.strictEqual(results[1].code, 'AMBIGUOUS_NODE');
  assert.deepStrictEqual(results[1].candidates.map((candidate) => candidate.pocket), ['api', 'web']);

  assert.strictEqual(results[2].ok, false);
  assert.strictEqual(results[2].code, 'UNSUPPORTED_QUERY');

  const cliActive = query(['active-at', '2026-11-02'], root);
  assert.deepStrictEqual(results[3], cliActive);
  assert.ok(results[4].omissions.some((item) => item.scope === 'workspace' && item.reason === 'limit'));

  const cliRelations = rel(['list'], root);
  assert.strictEqual(results[5].ledgerVersion, cliRelations.ledgerVersion);
  assert.strictEqual(results[5].entries.length, 1);
  assert.strictEqual(results[5].entries[0].status, 'confirmed');
});
