'use strict';

/**
 * 3.10 集成面：CLI / MCP / Yuan 接线
 *
 * 锁死：
 *   - graph belief / drift / dedupe / check / why-not 走同一套只读 shared 模块；
 *   - scenario --mutate 在基线快照 + Overlay 图上编译 Capsule 并输出 capsule-diff/v1，不写盘；
 *   - memory-diagnostics --outcome 只生成 task-feedback + maintenance-proposal（--propose 才转 ChangeSet 预览物）；
 *   - MCP context_pocket_graph / context_pocket_scenario / context_pocket_memory_diagnostics 与 CLI 行为一致；
 *   - Yuan audit --drift/--conflicts 与 scenario --workspace 分域派生，跨口袋不传播。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { assert, test, makePocket, makeLinkedPocket, tmpProject, ROOT } = require('./harness');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const MCP = path.join(ROOT, 'mcp-server.js');
const YUAN_CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const YUAN_MCP = path.join(ROOT, 'lang', 'mcp-server-yuan.js');

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [CLI].concat(args), { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseJson(result) {
  const line = String(result.stdout || '').trim().split('\n').pop();
  return JSON.parse(line);
}

function callMcp(cwd, name, args, server = MCP) {
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tests', version: '0' } } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }),
  ].join('\n') + '\n';
  const result = spawnSync(process.execPath, [server], { cwd, encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
  const lines = String(result.stdout || '').trim().split('\n').filter(Boolean);
  const reply = lines.map((line) => { try { return JSON.parse(line); } catch (e) { return null; } }).filter((m) => m && m.id === 2)[0];
  assert.ok(reply, 'MCP must answer tools/call id=2; stderr=' + String(result.stderr || '').slice(0, 400));
  assert.ok(reply.result && Array.isArray(reply.result.content), 'tools/call must return content: ' + JSON.stringify(reply).slice(0, 400));
  return { payload: JSON.parse(reply.result.content[0].text), isError: reply.result.isError === true };
}

function addRedLine(pocketDir) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(file, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖\n', 'utf8');
}

function markdownHashes(pocketDir) {
  const out = {};
  for (const file of fs.readdirSync(pocketDir).sort()) {
    if (!file.endsWith('.md')) continue;
    out[file] = crypto.createHash('sha256').update(fs.readFileSync(path.join(pocketDir, file))).digest('hex');
  }
  return out;
}

test('3.10 cli: graph belief/drift/dedupe/check/why-not are read-only and share the shared modules', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli310-graph');
  const before = markdownHashes(pocketDir);

  const belief = parseJson(runCli(['graph', 'belief', '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(belief.ok, true);
  assert.strictEqual(belief.action, 'belief');
  assert.strictEqual(belief.schema, 'belief/v1');
  assert.strictEqual(belief.readOnly, true);
  assert.ok(Array.isArray(belief.claims) && belief.claims.length > 0);

  const drift = parseJson(runCli(['graph', 'drift', '--json', '--as-of', '2026-12-19', '--dir', projectDir], projectDir));
  assert.strictEqual(drift.ok, true);
  assert.strictEqual(drift.schema, 'memory-lifecycle/v1');
  assert.strictEqual(drift.readOnly, true);
  assert.ok(drift.summary && typeof drift.summary.total === 'number');

  const dedupe = parseJson(runCli(['graph', 'dedupe', '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(dedupe.ok, true);
  assert.strictEqual(dedupe.schema, 'graph-dedupe/v1');
  assert.strictEqual(dedupe.readOnly, true);
  assert.ok(Array.isArray(dedupe.proposals));

  const check = runCli(['graph', 'check', '--json', '--core', '--dir', projectDir], projectDir);
  assert.strictEqual(check.code, 0, check.stderr);
  const checkDoc = parseJson(check);
  assert.strictEqual(checkDoc.schema, 'invariant-check/v1');
  assert.strictEqual(checkDoc.ok, true);
  assert.strictEqual(checkDoc.readOnly, true);
  assert.deepStrictEqual(checkDoc.violated, []);

  const claim = belief.claims[0];
  const whyNot = parseJson(runCli(['graph', 'why-not', claim.id, 'disputed', '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(whyNot.ok, true);
  assert.strictEqual(whyNot.schema, 'why-not/v1');
  assert.strictEqual(whyNot.claim.id, claim.id);
  assert.strictEqual(whyNot.readOnly, true);

  const missing = runCli(['graph', 'why-not', 'claim:does-not-exist', 'supported', '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(missing.code, 1);
  assert.strictEqual(parseJson(missing).ok, false);

  // 自定义不变量文件损坏 → 稳定错误码
  const badFile = path.join(projectDir, 'bad-invariants.json');
  fs.writeFileSync(badFile, '{ not json', 'utf8');
  const bad = runCli(['graph', 'check', '--json', '--file', badFile, '--dir', projectDir], projectDir);
  assert.strictEqual(bad.code, 1);
  assert.strictEqual(parseJson(bad).code, 'INVALID_INVARIANTS_FILE');

  assert.deepStrictEqual(markdownHashes(pocketDir), before, '3.10 graph queries must never touch Markdown');
});

test('3.10 cli: scenario --mutate compiles base + overlay capsules and reports capsule-diff without writes', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli310-overlay');
  addRedLine(pocketDir);
  const before = markdownHashes(pocketDir);

  const snapshot = require(path.join(ROOT, 'lib', 'memory-snapshot')).createSnapshot(pocketDir);
  const decision = snapshot.ir.assertions.find((a) => a.kind === 'decision' && a.text === '图扩展保留倒排');
  assert.ok(decision, 'fixture decision assertion must exist');
  const overlayFile = path.join(projectDir, 'overlay.json');
  fs.writeFileSync(overlayFile, JSON.stringify({ id: 'o-retract', mutations: [{ op: 'retractClaim', id: decision.id }] }), 'utf8');

  const result = runCli(['scenario', '--task', '倒排索引', '--mutate', overlayFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(result.code, 0, result.stderr);
  const doc = parseJson(result);
  assert.strictEqual(doc.ok, true);
  assert.strictEqual(doc.schema, 'scenario-overlay-result/v1');
  assert.strictEqual(doc.hypothetical, true);
  assert.strictEqual(doc.readOnly, true);
  assert.strictEqual(doc.branches.length, 1);
  const branch = doc.branches[0];
  assert.strictEqual(branch.id, 'o-retract');
  assert.strictEqual(branch.diff.schema, 'capsule-diff/v1');
  assert.ok(branch.diff.removed.some((item) => item.block === 'decisions'), 'retracted decision must be reported as removed');
  assert.strictEqual(branch.diff.constraintChanges.hidden, 0);
  assert.ok(branch.diff.causedBy.some((entry) => entry.op === 'retractClaim' && entry.target === decision.id));
  assert.ok(branch.beliefDelta && Array.isArray(branch.beliefDelta.changes));

  // 无效算子：稳定错误码、退出码 1
  const badFile = path.join(projectDir, 'bad-overlay.json');
  fs.writeFileSync(badFile, JSON.stringify({ id: 'bad', mutations: [{ op: 'mutateEverything' }] }), 'utf8');
  const bad = runCli(['scenario', '--task', '倒排索引', '--mutate', badFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(bad.code, 1);
  assert.strictEqual(parseJson(bad).code, 'UNKNOWN_OPERATOR');

  // 缺少 --task
  const noTask = runCli(['scenario', '--mutate', overlayFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(noTask.code, 1);
  assert.strictEqual(parseJson(noTask).code, 'USAGE');

  assert.deepStrictEqual(markdownHashes(pocketDir), before, 'overlay mode must not write Markdown');
});

test('3.10 cli: memory-diagnostics --outcome produces feedback + proposal only, never writes memory', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli310-outcome');
  addRedLine(pocketDir);

  const capsuleFile = path.join(projectDir, 'capsule.json');
  const packed = runCli(['pack', '倒排索引', '--capsule', '--out', capsuleFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(packed.code, 0, packed.stderr);
  const capsule = JSON.parse(fs.readFileSync(capsuleFile, 'utf8'));
  const before = markdownHashes(pocketDir);

  const outcome = {
    schema: 'task-outcome/v1',
    capsuleId: capsule.snapshot.sourceSnapshotHash,
    snapshotId: capsule.snapshot.sourceSnapshotHash,
    task: '倒排索引',
    changedFiles: ['src/a.ts'],
    tests: [{ id: 'unit', reportedExit: 1, sourceKind: 'user-report' }],
    usedSources: ['图扩展保留倒排'],
    missingEvidence: ['为什么多跳会慢'],
    corrections: ['倒排需要前缀过滤'],
    relationsSupported: ['api:claim:one ↔ web:claim:two'],
    relationsDenied: ['api:claim:three ↔ web:claim:four'],
    staleSources: ['k2'],
    userConfirmed: true,
  };
  const outcomeFile = path.join(projectDir, 'outcome.json');
  fs.writeFileSync(outcomeFile, JSON.stringify(outcome), 'utf8');

  const run = runCli(['memory-diagnostics', '--outcome', outcomeFile, '--capsule-file', capsuleFile, '--propose', '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(run.code, 0, run.stderr);
  const doc = parseJson(run);
  assert.strictEqual(doc.ok, true);
  assert.strictEqual(doc.action, 'outcome');
  assert.strictEqual(doc.writePolicy, 'propose-only');
  assert.strictEqual(doc.feedback.schema, 'task-feedback/v1');
  assert.strictEqual(doc.feedback.unusedIsNotUseless, true);
  assert.strictEqual(doc.proposal.schema, 'maintenance-proposal/v1');
  assert.ok(doc.proposal.id.startsWith('mp:'));
  assert.strictEqual(doc.proposal.approvalId, 'approval:' + doc.proposal.id);
  assert.ok(Array.isArray(doc.proposal.actions) && doc.proposal.actions.length > 0);
  const actionNames = doc.proposal.actions.map((entry) => entry.action);
  for (const expected of ['distill', 'supersede', 'add-relation', 'mark-conflict', 'mark-stale', 'keep-open']) {
    assert.ok(actionNames.indexOf(expected) !== -1, 'proposal must include ' + expected + ': ' + actionNames.join(','));
  }
  assert.strictEqual(typeof doc.converted, 'boolean');
  if (doc.converted) {
    assert.strictEqual(doc.changeSet.schema, 'memory-changeset/1');
    assert.ok(doc.changeSet.changes.length > 0);
  } else {
    assert.strictEqual(doc.conversionCode, 'NO_APPLICABLE_ACTIONS');
  }
  assert.deepStrictEqual(markdownHashes(pocketDir), before, 'outcome mode is propose-only and must not write');

  // tool-observed 没有显式观察 → OBSERVATION_UNVERIFIED，退出码 1
  const fake = Object.assign({}, outcome, {
    observedBy: undefined,
    tests: [{ id: 'unit', reportedExit: 0, sourceKind: 'tool-observed', evidence: 'out/test.log' }],
  });
  const fakeFile = path.join(projectDir, 'outcome-fake.json');
  fs.writeFileSync(fakeFile, JSON.stringify(fake), 'utf8');
  const rejected = runCli(['memory-diagnostics', '--outcome', fakeFile, '--capsule-file', capsuleFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(rejected.code, 1);
  assert.strictEqual(parseJson(rejected).code, 'OBSERVATION_UNVERIFIED');
});

test('3.10 mcp: graph 3.10 actions and overlay scenario behave like the CLI', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('mcp310');
  addRedLine(pocketDir);

  const belief = callMcp(projectDir, 'context_pocket_graph', { action: 'belief' });
  assert.strictEqual(belief.isError, false);
  assert.strictEqual(belief.payload.schema, 'belief/v1');
  assert.strictEqual(belief.payload.readOnly, true);

  const drift = callMcp(projectDir, 'context_pocket_graph', { action: 'drift', asOf: '2026-12-19' });
  assert.strictEqual(drift.isError, false);
  assert.strictEqual(drift.payload.schema, 'memory-lifecycle/v1');

  const dedupe = callMcp(projectDir, 'context_pocket_graph', { action: 'dedupe' });
  assert.strictEqual(dedupe.isError, false);
  assert.strictEqual(dedupe.payload.schema, 'graph-dedupe/v1');

  const check = callMcp(projectDir, 'context_pocket_graph', { action: 'check', core: true });
  assert.strictEqual(check.isError, false);
  assert.strictEqual(check.payload.schema, 'invariant-check/v1');
  assert.strictEqual(check.payload.satisfied, true);

  const whyNot = callMcp(projectDir, 'context_pocket_graph', { action: 'why-not', claim: belief.payload.claims[0].id, targetVerdict: 'disputed' });
  assert.strictEqual(whyNot.isError, false);
  assert.strictEqual(whyNot.payload.schema, 'why-not/v1');

  const badAction = callMcp(projectDir, 'context_pocket_graph', { action: 'why-not' });
  assert.strictEqual(badAction.isError, true);
  assert.strictEqual(badAction.payload.code, 'USAGE');

  const scenario = callMcp(projectDir, 'context_pocket_scenario', {
    task: '倒排索引',
    overlay: { id: 'mcp-o1', mutations: [{ op: 'setField', id: belief.payload.claims.find((c) => c.label === '图扩展保留倒排').id, field: 'evidenceStrength', value: 'weak' }] },
  });
  assert.strictEqual(scenario.isError, false);
  assert.strictEqual(scenario.payload.schema, 'scenario-overlay-result/v1');
  assert.strictEqual(scenario.payload.branches.length, 1);
  assert.strictEqual(scenario.payload.branches[0].diff.schema, 'capsule-diff/v1');
  assert.ok(scenario.payload.branches[0].beliefDelta, 'overlay branches must include a belief delta');

  const badOverlay = callMcp(projectDir, 'context_pocket_scenario', {
    task: '倒排索引',
    overlay: { id: 'bad', mutations: [{ op: 'setField', id: 'claim:x', field: 'closed', value: true }] },
  });
  assert.strictEqual(badOverlay.isError, true);
  assert.strictEqual(badOverlay.payload.code, 'FIELD_NOT_ALLOWED');
});

function makeYuanPocket(root, name, templatePocketDir) {
  const projectDir = path.join(root, name);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n', 'utf-8');
  const result = bootstrap(projectDir, {});
  if (templatePocketDir) {
    for (const file of fs.readdirSync(templatePocketDir)) {
      if (!file.endsWith('.md')) continue;
      fs.copyFileSync(path.join(templatePocketDir, file), path.join(result.pocketDir, file));
    }
  } else {
    addRedLine(result.pocketDir);
  }
  return { projectDir, pocketDir: result.pocketDir };
}

test('3.10 what-changed attributes capsule, lifecycle and document differences without writes', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli310-whatchanged');
  addRedLine(pocketDir);
  const capsuleFile = path.join(projectDir, 'base-capsule.json');
  const packed = runCli(['pack', '倒排索引', '--capsule', '--out', capsuleFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(packed.code, 0, packed.stderr);
  const overlayFile = path.join(projectDir, 'overlay.json');
  fs.writeFileSync(overlayFile, JSON.stringify({ id: 'o-wc', mutations: [{ op: 'retractClaim', id: 'claim:b7b2348073d58b2615a8' }] }), 'utf8');
  const scenario = parseJson(runCli(['scenario', '--task', '倒排索引', '--mutate', overlayFile, '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(scenario.branches.length, 1);
  assert.strictEqual('whatChanged' in scenario, false, 'scenario overlay must not carry a placeholder whatChanged flag');
  const candidateFile = path.join(projectDir, 'candidate-capsule.json');
  fs.writeFileSync(candidateFile, JSON.stringify(scenario.branches[0].capsule), 'utf8');

  const wc = parseJson(runCli(['graph', 'what-changed', '--before', capsuleFile, '--after', candidateFile, '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(wc.ok, true);
  assert.strictEqual(wc.schema, 'what-changed/v1');
  assert.strictEqual(wc.kind, 'capsule');
  assert.strictEqual(wc.changed, true);
  assert.strictEqual(wc.readOnly, true);
  assert.ok(wc.changes.some((entry) => entry.category === 'evidence-changed' && entry.change === 'removed'));
  assert.ok(wc.summary.categories['evidence-changed'] >= 1);

  // 生命周期：同快照在有/无 relation-stale 输入下的差异可解释
  const claimId = 'claim:b7b2348073d58b2615a8';
  const relationsFile = path.join(projectDir, 'relations.json');
  fs.writeFileSync(relationsFile, JSON.stringify([{ status: 'retracted', from: claimId, to: null, reason: 'simulated retract' }]), 'utf8');
  const lifecycleA = path.join(projectDir, 'lifecycle-a.json');
  const lifecycleB = path.join(projectDir, 'lifecycle-b.json');
  fs.writeFileSync(lifecycleA, runCli(['graph', 'drift', '--json', '--dir', projectDir], projectDir).stdout.trim(), 'utf8');
  fs.writeFileSync(lifecycleB, runCli(['graph', 'drift', '--relations', relationsFile, '--json', '--dir', projectDir], projectDir).stdout.trim(), 'utf8');
  const viewB = JSON.parse(fs.readFileSync(lifecycleB, 'utf8'));
  const drifted = viewB.items.find((item) => item.id === claimId);
  assert.ok(drifted && drifted.drift.some((entry) => entry.code === 'relation-stale'), 'CLI drift --relations must report relation-stale');
  const lifecycleWc = parseJson(runCli(['graph', 'what-changed', '--before', lifecycleA, '--after', lifecycleB, '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(lifecycleWc.kind, 'lifecycle');
  assert.ok(lifecycleWc.summary.categories['drift:relation-stale'] >= 1);

  // 通用契约文档：已知字段归类，归不上的进 unexplained
  const docA = path.join(projectDir, 'doc-a.json');
  const docB = path.join(projectDir, 'doc-b.json');
  fs.writeFileSync(docA, JSON.stringify({ schema: 'demo/v1', budget: { bytes: 10 }, mystery: 'a' }), 'utf8');
  fs.writeFileSync(docB, JSON.stringify({ schema: 'demo/v1', budget: { bytes: 20 }, mystery: 'b' }), 'utf8');
  const docWc = parseJson(runCli(['graph', 'what-changed', '--before', docA, '--after', docB, '--json', '--dir', projectDir], projectDir));
  assert.strictEqual(docWc.kind, 'document');
  assert.strictEqual(docWc.summary.categories.budget, 1);
  assert.strictEqual(docWc.unexplained.length, 1);
  assert.strictEqual(docWc.unexplained[0].path, 'mystery');

  const frameA = path.join(projectDir, 'frame-a.json');
  const frameB = path.join(projectDir, 'frame-b.json');
  fs.writeFileSync(frameA, JSON.stringify({
    schema: 'context-frame/v1',
    pages: [{ pageId: 'pg-one', contentHash: 'sha256:one', tokens: 10 }],
    obligations: [],
    exposed: { anchors: ['state:next#1'] },
  }), 'utf8');
  fs.writeFileSync(frameB, JSON.stringify({
    schema: 'context-frame/v1',
    pages: [
      { pageId: 'pg-one', contentHash: 'sha256:two', tokens: 12 },
      { pageId: 'pg-two', contentHash: 'sha256:three', tokens: 4 },
    ],
    obligations: [],
    exposed: { anchors: ['state:next#1', 'state:next#2'] },
  }), 'utf8');
  const frameWc = parseJson(runCli([
    'graph', 'what-changed', '--before', frameA, '--after', frameB, '--json', '--dir', projectDir,
  ], projectDir));
  assert.strictEqual(frameWc.kind, 'frame');
  assert.ok(frameWc.changes.some((entry) => entry.path === 'pages.pg-two' && entry.change === 'added'));
  assert.ok(frameWc.changes.some((entry) => entry.path === 'exposed.anchors[1]'));
  const frameMcp = callMcp(projectDir, 'context_pocket_graph', {
    action: 'what-changed',
    whatChangedBefore: JSON.parse(fs.readFileSync(frameA, 'utf8')),
    whatChangedAfter: JSON.parse(fs.readFileSync(frameB, 'utf8')),
  });
  assert.strictEqual(frameMcp.isError, false);
  assert.strictEqual(frameMcp.payload.kind, 'frame');

  const usage = runCli(['graph', 'what-changed', '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(usage.code, 1);
  assert.strictEqual(parseJson(usage).code, 'USAGE');

  const mcpWc = callMcp(projectDir, 'context_pocket_graph', {
    action: 'what-changed',
    whatChangedBefore: JSON.parse(fs.readFileSync(docA, 'utf8')),
    whatChangedAfter: JSON.parse(fs.readFileSync(docB, 'utf8')),
  });
  assert.strictEqual(mcpWc.isError, false);
  assert.strictEqual(mcpWc.payload.schema, 'what-changed/v1');
  assert.strictEqual(mcpWc.payload.unexplained.length, 1);
});

test('3.10 cli: baseline capsule dependencies become capsule-evidence-revoked drift when withdrawn', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('cli310-capsuledrift');
  addRedLine(pocketDir);
  const capsuleFile = path.join(projectDir, 'baseline-capsule.json');
  const packed = runCli(['pack', '倒排索引', '--capsule', '--out', capsuleFile, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(packed.code, 0, packed.stderr);
  const view = parseJson(runCli(['graph', 'drift', '--baseline', capsuleFile, '--json', '--dir', projectDir], projectDir));
  const capsule = JSON.parse(fs.readFileSync(capsuleFile, 'utf8'));
  const decisionText = capsule.decisions && capsule.decisions[0] && capsule.decisions[0].text;
  assert.ok(decisionText, 'capsule must contain at least one decision');
  // 用 Overlay 图里的同文本 Claim 已被撤回的情况做只读派生（不写真实口袋）
  const snapshot = require(path.join(ROOT, 'lib', 'memory-snapshot')).createSnapshot(pocketDir);
  const claim = snapshot.nodeGraph.nodes.find((node) => node.label === decisionText);
  assert.ok(claim, 'decision text must map to a graph claim');
  const overlayGraph = JSON.parse(JSON.stringify(snapshot.nodeGraph));
  overlayGraph.nodes.find((node) => node.id === claim.id).status = 'retracted';
  const lifecycle = require(path.join(ROOT, 'lib', 'memory-lifecycle'));
  const derived = lifecycle.lifecycleViewFromSnapshot(snapshot, { baseline: capsule, graph: overlayGraph });
  const item = derived.items.find((entry) => entry.id === claim.id);
  assert.ok(item && item.drift.some((entry) => entry.code === 'capsule-evidence-revoked'), JSON.stringify(item));
  assert.ok(view.schema === 'memory-lifecycle/v1');
});

test('3.10 yuan: workspace overlay supports per-pocket mutations and simulated cross-pocket relations', () => {
  const template = makeLinkedPocket('yuan310-template');
  addRedLine(template.pocketDir);
  const workspace = tmpProject('yuan310-ws');
  const api = makeYuanPocket(workspace, 'api', template.pocketDir);
  const web = makeYuanPocket(workspace, 'web', template.pocketDir);
  const runYuan = (args) => {
    const result = spawnSync(process.execPath, [YUAN_CLI].concat(args), { cwd: workspace, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
  };
  parseJson(runYuan(['workspace', 'init', '--name', 'y310ws', '--json']));
  parseJson(runYuan(['workspace', 'add', 'api', api.projectDir, '--json']));
  parseJson(runYuan(['workspace', 'add', 'web', web.projectDir, '--json']));
  const apiBefore = markdownHashes(api.pocketDir);
  const webBefore = markdownHashes(web.pocketDir);

  const claimId = 'claim:b7b2348073d58b2615a8';
  const workspaceOverlay = path.join(workspace, 'workspace-overlay.json');
  fs.writeFileSync(workspaceOverlay, JSON.stringify({
    schema: 'workspace-overlay/v1',
    pockets: {
      api: { id: 'api-o1', mutations: [{ op: 'retractClaim', id: claimId }] },
      web: { id: 'web-o1', mutations: [{ op: 'setField', id: claimId, field: 'evidenceStrength', value: 'weak' }] },
    },
    relations: [{ id: 'rel-sim', from: 'api:' + claimId, to: 'web:' + claimId, status: 'retracted', reason: 'simulated cross-pocket retraction' }],
  }), 'utf8');

  const result = runYuan(['scenario', '--task', '倒排索引', '--mutate', workspaceOverlay, '--json']);
  assert.strictEqual(result.code, 0, result.stderr + result.stdout.slice(0, 500));
  const doc = parseJson(result);
  assert.strictEqual(doc.ok, true);
  assert.strictEqual(doc.schema, 'workspace-scenario-overlay/v1');
  assert.strictEqual(doc.relations.length, 1);
  assert.strictEqual(doc.relations[0].status, 'retracted');
  assert.strictEqual(doc.pockets.length, 2);
  const apiEntry = doc.pockets.find((entry) => entry.pocket === 'api');
  const webEntry = doc.pockets.find((entry) => entry.pocket === 'web');
  assert.ok(apiEntry && webEntry);
  for (const entry of [apiEntry, webEntry]) {
    assert.strictEqual(entry.ok, true);
    assert.strictEqual(entry.realGraph.unchanged, true, entry.pocket + ' real graph root must stay unchanged');
    assert.strictEqual(entry.relationEffects.simulated, 1);
    assert.ok(entry.relationEffects.drifted.some((item) => item.id === claimId), entry.pocket + ' must report simulated relation-stale');
  }
  assert.strictEqual(apiEntry.result.branches[0].id, 'api-o1');
  assert.strictEqual(webEntry.result.branches[0].id, 'web-o1');
  assert.strictEqual(apiEntry.result.branches[0].diff.removed.length > 0, true);
  assert.deepStrictEqual(markdownHashes(api.pocketDir), apiBefore, 'workspace overlay must not write api Markdown');
  assert.deepStrictEqual(markdownHashes(web.pocketDir), webBefore, 'workspace overlay must not write web Markdown');
});

test('3.10 yuan: audit --drift/--conflicts and scenario --workspace stay domain-isolated', () => {
  const workspace = tmpProject('yuan310');
  const api = makeYuanPocket(workspace, 'api');
  const web = makeYuanPocket(workspace, 'web');
  const runYuan = (args) => {
    const result = spawnSync(process.execPath, [YUAN_CLI].concat(args), { cwd: workspace, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
  };
  parseJson(runYuan(['workspace', 'init', '--name', 'y310', '--json']));
  parseJson(runYuan(['workspace', 'add', 'api', api.projectDir, '--json']));
  parseJson(runYuan(['workspace', 'add', 'web', web.projectDir, '--json']));

  const auditRun = runYuan(['audit', '--drift', '--conflicts', '--json']);
  assert.strictEqual(auditRun.code, 0, auditRun.stderr + auditRun.stdout.slice(0, 400));
  const audit = parseJson(auditRun);
  assert.ok(audit.memory, 'audit must include the 3.10 memory section');
  assert.strictEqual(audit.memory.domainIsolated, true);
  assert.strictEqual(audit.memory.pockets.length, 2);
  for (const bucket of audit.memory.pockets) {
    assert.ok(bucket.drift && bucket.drift.summary, bucket.pocket + ' must carry a drift summary');
    assert.ok(bucket.conflicts && Array.isArray(bucket.conflicts.disputed), bucket.pocket + ' must carry conflict list');
  }

  const overlayFile = path.join(workspace, 'overlay-empty.json');
  fs.writeFileSync(overlayFile, JSON.stringify({ id: 'ws-o1', mutations: [] }), 'utf8');
  const scenarioRun = runYuan(['scenario', '--task', '倒排索引', '--mutate', overlayFile, '--json']);
  assert.strictEqual(scenarioRun.code, 0, scenarioRun.stderr + scenarioRun.stdout.slice(0, 400));
  const scenario = parseJson(scenarioRun);
  assert.strictEqual(scenario.ok, true);
  assert.strictEqual(scenario.schema, 'workspace-scenario-overlay/v1');
  assert.strictEqual(scenario.domainIsolated, true);
  assert.strictEqual(scenario.readOnly, true);
  assert.strictEqual(scenario.pockets.length, 2);
  for (const entry of scenario.pockets) {
    assert.strictEqual(entry.ok, true, entry.pocket + ' failed: ' + JSON.stringify(entry.result).slice(0, 300));
    assert.strictEqual(entry.result.branches.length, 1);
    assert.strictEqual(entry.result.branches[0].diff.schema, 'capsule-diff/v1');
    assert.strictEqual(entry.result.branches[0].diff.removed.length, 0);
  }
});

test('4.0 m2: session checkpoint/resume is available in Quan CLI, MCP and Yuan MCP', () => {
  const { projectDir, pocketDir } = makePocket('session-cli-mcp');
  const goal = 'Check task continuity across a resume';
  const logPath = path.join(pocketDir, 'log.md');
  const originalLog = fs.readFileSync(logPath, 'utf8');

  const preview = runCli([
    'session', 'checkpoint', '--goal', goal, '--next-action', 'Continue from the recorded next action',
    '--json', '--dir', projectDir,
  ], projectDir);
  assert.strictEqual(preview.code, 0, preview.stderr);
  assert.strictEqual(parseJson(preview).wouldOpenTask, true);
  assert.strictEqual(fs.readFileSync(logPath, 'utf8'), originalLog, 'checkpoint preview must not write');

  const checkpointRun = runCli([
    'session', 'checkpoint', '--goal', goal, '--next-action', 'Continue from the recorded next action',
    '--record', '--json', '--dir', projectDir,
  ], projectDir);
  assert.strictEqual(checkpointRun.code, 0, checkpointRun.stderr);
  const checkpoint = parseJson(checkpointRun);
  assert.strictEqual(checkpoint.recorded, true);

  const resumeRun = runCli([
    'session', 'resume', '--task-id', checkpoint.taskId, '--json', '--dir', projectDir,
  ], projectDir);
  assert.strictEqual(resumeRun.code, 0, resumeRun.stderr);
  const resumed = parseJson(resumeRun);
  assert.strictEqual(resumed.frame.taskId, checkpoint.taskId);
  assert.strictEqual(resumed.taskState.lifecycle.state, 'checkpointed');

  const verify = callMcp(projectDir, 'context_pocket_session', {
    action: 'verify',
    taskId: checkpoint.taskId,
  });
  assert.strictEqual(verify.isError, false);
  assert.strictEqual(verify.payload.ok, true);

  const recordedResume = parseJson(runCli([
    'session', 'resume', '--task-id', checkpoint.taskId, '--record', '--json', '--dir', projectDir,
  ], projectDir));
  const epistemicArgs = {
    taskId: checkpoint.taskId,
    at: 'T' + recordedResume.resumeEvent.tId,
    subject: 'state:next#1',
  };
  const epistemicCli = runCli([
    'session', 'epistemic', '--task-id', epistemicArgs.taskId,
    '--at', epistemicArgs.at, '--subject', epistemicArgs.subject, '--json', '--dir', projectDir,
  ], projectDir);
  assert.strictEqual(epistemicCli.code, 0, epistemicCli.stderr + epistemicCli.stdout);
  const epistemicResult = parseJson(epistemicCli);
  assert.strictEqual(epistemicResult.status, 'known@t', JSON.stringify(epistemicResult));
  const epistemicMcp = callMcp(projectDir, 'context_pocket_session', Object.assign({
    action: 'epistemic',
  }, epistemicArgs));
  assert.strictEqual(epistemicMcp.isError, false);
  assert.strictEqual(epistemicMcp.payload.status, 'known@t');
  const preflightCli = runCli([
    'session', 'preflight', '--task-id', checkpoint.taskId, '--json', '--dir', projectDir,
  ], projectDir);
  assert.strictEqual(preflightCli.code, 1);
  assert.strictEqual(parseJson(preflightCli).status, 'blocked');
  const preflightMcp = callMcp(projectDir, 'context_pocket_session', {
    action: 'preflight',
    taskId: checkpoint.taskId,
  });
  assert.strictEqual(preflightMcp.isError, true);
  assert.strictEqual(preflightMcp.payload.status, 'blocked');

  const workspace = tmpProject('session-yuan-mcp');
  const api = makeYuanPocket(workspace, 'api');
  const runYuan = (args) => {
    const result = spawnSync(process.execPath, [YUAN_CLI].concat(args), {
      cwd: workspace,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
  };
  parseJson(runYuan(['workspace', 'init', '--name', 'session-ws', '--json']));
  parseJson(runYuan(['workspace', 'add', 'api', api.projectDir, '--json']));
  const yuanCliRun = runYuan([
    'pocket', 'api', 'session', 'checkpoint',
    '--goal', 'Checkpoint from Yuan CLI',
    '--record', '--json',
  ]);
  assert.strictEqual(yuanCliRun.code, 0, yuanCliRun.stderr);
  const yuanCheckpoint = parseJson(yuanCliRun);
  assert.strictEqual(yuanCheckpoint.recorded, true);
  const yuanResumeRun = runYuan([
    'pocket', 'api', 'session', 'resume', '--task-id', yuanCheckpoint.taskId, '--record', '--json',
  ]);
  assert.strictEqual(yuanResumeRun.code, 0, yuanResumeRun.stderr);
  const yuanResume = parseJson(yuanResumeRun);
  const yuanEpistemicRun = runYuan([
    'pocket', 'api', 'session', 'epistemic',
    '--task-id', yuanCheckpoint.taskId,
    '--at', 'T' + yuanResume.resumeEvent.tId,
    '--subject', 'state:next#1',
    '--json',
  ]);
  assert.strictEqual(yuanEpistemicRun.code, 0, yuanEpistemicRun.stderr);
  const yuanEpistemic = parseJson(yuanEpistemicRun);
  assert.strictEqual(yuanEpistemic.status, 'known@t', JSON.stringify(yuanEpistemic));
  const yuan = callMcp(workspace, 'context_pocket_session', {
    action: 'checkpoint',
    pocket: 'api',
    goal: 'Checkpoint from Yuan MCP',
    record: true,
  }, YUAN_MCP);
  assert.strictEqual(yuan.isError, false);
  assert.strictEqual(yuan.payload.recorded, true);
  const yuanPreflight = callMcp(workspace, 'context_pocket_session', {
    action: 'preflight',
    pocket: 'api',
    taskId: yuan.payload.taskId,
  }, YUAN_MCP);
  assert.strictEqual(yuanPreflight.isError, true);
  assert.strictEqual(yuanPreflight.payload.status, 'blocked');
  const yuanMcpResume = callMcp(workspace, 'context_pocket_session', {
    action: 'resume',
    pocket: 'api',
    taskId: yuan.payload.taskId,
    record: true,
  }, YUAN_MCP);
  assert.strictEqual(yuanMcpResume.isError, false);
  const yuanMcpEpistemic = callMcp(workspace, 'context_pocket_session', {
    action: 'epistemic',
    pocket: 'api',
    taskId: yuan.payload.taskId,
    at: 'T' + yuanMcpResume.payload.resumeEvent.tId,
    subject: 'state:next#1',
  }, YUAN_MCP);
  assert.strictEqual(yuanMcpEpistemic.isError, false);
  assert.strictEqual(yuanMcpEpistemic.payload.status, 'known@t');
});