'use strict';

/**
 * 3.9 M3 · Distill Candidate（distill-candidate/v1）
 *
 * 退出条件的三条都在这里钉着：
 *   1. 未批准候选不落盘 —— 候选生成、ChangeSet 提案都只读，只有显式
 *      `review --changeset --apply --approve` 才写 knowledge.md；
 *   2. 知识层默认不创建 —— knowledge.md 不存在时返回 KNOWLEDGE_LAYER_MISSING，
 *      任何入口都不许顺手建出 knowledge.md；
 *   3. 审批路径有测试 —— 预览 → 审批写回 → 反向 ChangeSet 回滚 → 漂移拒绝。
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { assert, test, makePocket, tmpProject, writePocketFile, readPocketFile, ROOT } = require('./harness');

const {
  CANDIDATE_FIELDS,
  validateCandidate,
  buildDistillCandidates,
  prepareCandidateChangeSet,
  prepareCandidateChangeSets,
  buildRollbackChangeSet,
} = require(path.join(ROOT, 'lib', 'distill-candidate'));
const { applyChangeSet } = require(path.join(ROOT, 'lib', 'memory-changeset'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const SERVER = path.join(ROOT, 'mcp-server.js');

const SEED_KNOWLEDGE = [
  '# Knowledge · K1',
  '',
  '## K1 · Verified note',
  '- Topic: test/verified',
  '- Kind: concept',
  '- Status: active',
  '- Confidence: inferred',
  '- Sources: T1',
  '- Updated: 2026-11-03',
  '',
  '### Facts',
  '- Evidence-backed statement.',
  '',
].join('\n');

function makeCandidatePocket(tag) {
  const { projectDir, pocketDir } = makePocket(tag);
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '--- SESSION: 2026-11-01 ---', '',
    '## T1 · 建倒排索引 · [架构]',
    '--- WHEN: 2026-11-01 ---', '',
    '### User', '- 用户原话：建索引',
    '### Action', '- 新增 src/index.js — 建倒排索引',
    '### Decisions & Constraints', '- 用倒排索引',
    '### Pitfalls', '- 窗口边界要闭区间', '',
    '--- SESSION: 2026-11-02 ---', '',
    '## T2 · 复查索引 · [架构]',
    '--- WHEN: 2026-11-02 ---', '',
    '### User', '- 用户原话：复查',
    '### Action', '- 修改 src/index.js — 复查边界',
    '### Decisions & Constraints', '- 用倒排索引',
    '### Pitfalls', '- 窗口边界要闭区间', '',
  ].join('\n'));
  writePocketFile(pocketDir, 'decisions.md', [
    '# Decisions · T2', '',
    '## ADR-1 · 用倒排索引 · T1',
    '- Context: 检索需求',
    '- Options: 倒排 / 向量',
    '- Decision: 倒排，零依赖',
    '- Consequences: 多跳暂时答不了',
    '- Supersedes: none', '',
    '## ADR-2 · 改成混合检索 · T2',
    '- Context: 需要多跳',
    '- Options: 图 / 社区摘要',
    '- Decision: 图扩展保留倒排',
    '- Consequences: 复杂度上升',
    '- Supersedes: ADR-1', '',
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
          child.kill();
          const result = msg.result;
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

function candidateDoc(overrides) {
  return Object.assign({
    schema: 'distill-candidate/v1',
    kind: 'decision',
    title: '无来源候选',
    summary: '无来源候选',
    sources: [],
    supports: [],
    refutes: [],
    files: [],
    validity: { from: null, to: null },
    supersedes: [],
    conflicts: [],
    proposedStatus: 'active',
    baseMemoryDigest: 'sha256:' + '0'.repeat(64),
  }, overrides);
}

test('distill candidates: deterministic previews, no sources means draft, nothing written', () => {
  const { pocketDir } = makeCandidatePocket('distill-candidates');
  const before = listFiles(pocketDir);

  const built = buildDistillCandidates(pocketDir);
  const again = buildDistillCandidates(pocketDir);
  assert.deepStrictEqual(built, again, 'candidate derivation must be deterministic');
  assert.deepStrictEqual(listFiles(pocketDir), before, 'building candidates must not write into the pocket');
  assert.strictEqual(built.knowledgeLayerPresent, false);
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'knowledge.md')), false);
  assert.match(built.baseMemoryDigest, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(built.candidates.length, 4);

  for (const candidate of built.candidates) {
    assert.deepStrictEqual(validateCandidate(candidate), []);
    assert.deepStrictEqual(Object.keys(candidate), CANDIDATE_FIELDS);
    if (candidate.sources.length === 0) {
      assert.strictEqual(candidate.proposedStatus, 'draft', 'a candidate without sources can only be draft');
    }
  }

  // 信号 1：同一决策 / 坑点在两个独立事件里重复确认
  const repeated = built.candidates.find((c) => c.kind === 'decision' && c.supports.join(',') === 'T1,T2');
  assert.ok(repeated, 'repeated decision should produce a candidate');
  assert.strictEqual(repeated.title, '用倒排索引');
  assert.strictEqual(repeated.proposedStatus, 'active');
  assert.strictEqual(repeated.sources.length, 2);
  assert.deepStrictEqual(repeated.files, ['src/index.js']);
  assert.deepStrictEqual(repeated.validity, { from: '2026-11-01', to: null });

  const pitfall = built.candidates.find((c) => c.kind === 'pitfall');
  assert.ok(pitfall, 'repeated pitfall should produce a candidate');
  assert.strictEqual(pitfall.title, '窗口边界要闭区间');
  assert.strictEqual(pitfall.sources.length, 2);
  assert.strictEqual(pitfall.proposedStatus, 'active');

  // 信号 2：ADR Supersedes 谱系
  const lineage = built.candidates.find((c) => (c.supersedes || []).includes('ADR-1'));
  assert.ok(lineage, 'ADR-2 superseding ADR-1 should produce a candidate');
  assert.deepStrictEqual(lineage.supports, ['ADR-2', 'ADR-1']);
  assert.deepStrictEqual(lineage.supersedes, ['ADR-1']);
  assert.strictEqual(lineage.proposedStatus, 'active');

  // 信号 3：ADR 与它被决定的那一轮 T-block 形成来源链
  const chained = built.candidates.find((c) => c.supports.join(',') === 'ADR-1,T1');
  assert.ok(chained, 'ADR with a deciding turn should produce a candidate');
  assert.strictEqual(chained.kind, 'decision');
  assert.strictEqual(chained.proposedStatus, 'active');

  // kinds / limit 过滤
  const onlyPitfalls = buildDistillCandidates(pocketDir, { kinds: ['pitfall'] });
  assert.strictEqual(onlyPitfalls.candidates.length, 1);
  assert.strictEqual(onlyPitfalls.candidates[0].kind, 'pitfall');
  assert.strictEqual(buildDistillCandidates(pocketDir, { limit: 1 }).candidates.length, 1);
});

test('distill candidates: contract rejects active-without-source and malformed fields', () => {
  const codes = validateCandidate(candidateDoc({})).map((e) => e.code);
  assert.ok(codes.includes('ACTIVE_WITHOUT_SOURCE'));
  assert.deepStrictEqual(validateCandidate(candidateDoc({ proposedStatus: 'draft' })), []);

  const badSource = validateCandidate(candidateDoc({ proposedStatus: 'draft', sources: [{ file: 'log.md' }] })).map((e) => e.code);
  assert.ok(badSource.includes('INVALID_SOURCE'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', extra: true })).some((e) => e.code === 'UNKNOWN_FIELD'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', kind: 'fact' })).some((e) => e.code === 'UNKNOWN_KIND'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', schema: 'distill-candidate/v0' })).some((e) => e.code === 'SCHEMA_MISMATCH'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', baseMemoryDigest: 'md5:abc' })).some((e) => e.code === 'INVALID_DIGEST'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', validity: { from: '2026-11-05', to: '2026-11-01' } }))
    .some((e) => e.code === 'INVALID_VALIDITY'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', files: ['../outside.js'] })).some((e) => e.code === 'INVALID_FILE_PATH'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', files: ['src\\win.js'] })).some((e) => e.code === 'INVALID_FILE_PATH'));
  assert.ok(validateCandidate(candidateDoc({ proposedStatus: 'draft', title: '  ' })).some((e) => e.code === 'MISSING_FIELD'));
});

test('distill approval: missing knowledge layer is refused and never auto-created', () => {
  const { projectDir, pocketDir } = makeCandidatePocket('distill-missing');
  const built = buildDistillCandidates(pocketDir);
  assert.strictEqual(built.knowledgeLayerPresent, false);

  const single = prepareCandidateChangeSet(pocketDir, built.candidates[0]);
  assert.strictEqual(single.ok, false);
  assert.strictEqual(single.code, 'KNOWLEDGE_LAYER_MISSING');
  assert.strictEqual(single.changeSet, null);
  assert.strictEqual(single.preview, null);

  const all = prepareCandidateChangeSets(pocketDir, built.candidates);
  assert.strictEqual(all.ok, false);
  assert.strictEqual(all.code, 'KNOWLEDGE_LAYER_MISSING');
  assert.deepStrictEqual(all.proposals, []);
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'knowledge.md')), false, 'knowledge.md must never be created automatically');

  const cli = runCli(['distill', '--candidates', '--propose', '--json', '--dir', projectDir]);
  assert.strictEqual(cli.status, 1);
  const payload = JSON.parse(cli.stdout.trim());
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.code, 'KNOWLEDGE_LAYER_MISSING');
  assert.strictEqual(payload.knowledgeLayerPresent, false);
  assert.strictEqual(payload.baseMemoryDigest, built.baseMemoryDigest);
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'knowledge.md')), false, 'CLI propose must not create knowledge.md');
});

test('distill approval: approved ChangeSet writes knowledge.md and rollback restores it', () => {
  const { projectDir, pocketDir } = makeCandidatePocket('distill-apply');
  writePocketFile(pocketDir, 'knowledge.md', SEED_KNOWLEDGE);

  const built = buildDistillCandidates(pocketDir);
  assert.strictEqual(built.knowledgeLayerPresent, true);
  const index = built.candidates.findIndex((c) => c.supports.join(',') === 'T1,T2') + 1;
  assert.ok(index >= 1, 'fixture should have a repeated decision candidate');
  const candidate = built.candidates[index - 1];

  // 预览只读：知识层文件一字未动
  const prepared = prepareCandidateChangeSet(pocketDir, candidate, { changeId: 'candidate-' + index });
  assert.strictEqual(prepared.ok, true);
  assert.strictEqual(prepared.preview.ready, true);
  assert.strictEqual(prepared.changeSet.changes.length, 1);
  assert.strictEqual(prepared.changeSet.changes[0].file, 'knowledge.md');
  assert.strictEqual(prepared.changeSet.changes[0].id, 'candidate-' + index);
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md'), SEED_KNOWLEDGE, 'preview must not write');

  // CLI 提案并落盘 ChangeSet JSON（仍未写 knowledge.md）
  const outDir = tmpProject('distill-out');
  const changeSetPath = path.join(outDir, 'candidate.json');
  const proposed = runCli(['distill', '--candidates', '--propose', '--candidate', String(index), '--out', changeSetPath, '--json', '--dir', projectDir]);
  assert.strictEqual(proposed.status, 0, proposed.stdout);
  const proposal = JSON.parse(proposed.stdout.trim());
  assert.strictEqual(proposal.ok, true);
  assert.strictEqual(proposal.action, 'distill-propose');
  assert.strictEqual(proposal.candidateIndex, index);
  assert.strictEqual(proposal.knowledgeLayerPresent, true);
  assert.strictEqual(proposal.out, changeSetPath);
  assert.strictEqual(fs.existsSync(changeSetPath), true);
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md'), SEED_KNOWLEDGE, 'propose is preview-only');

  const changeSetId = proposal.changeSet.changes[0].id;
  assert.strictEqual(changeSetId, 'candidate-' + index);

  // 未批准不得写回：缺 --approve 时 review 不会 apply
  const unapproved = runCli(['review', '--changeset', changeSetPath, '--apply', '--json', '--dir', projectDir]);
  assert.strictEqual(unapproved.status, 1, 'apply without approve ids must fail');
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md'), SEED_KNOWLEDGE);

  // 显式审批后写回
  const applied = runCli(['review', '--changeset', changeSetPath, '--apply', '--approve', changeSetId, '--json', '--dir', projectDir]);
  assert.strictEqual(applied.status, 0, applied.stdout);
  const appliedJson = JSON.parse(applied.stdout.trim());
  assert.strictEqual(appliedJson.ok, true);
  assert.deepStrictEqual(appliedJson.applied.appliedIds, [changeSetId]);

  const afterApply = readPocketFile(pocketDir, 'knowledge.md');
  assert.match(afterApply, /^# Knowledge · K2/m);
  assert.ok(afterApply.includes('## K2 · 用倒排索引'));
  assert.ok(afterApply.includes('- Sources: T1, T2'));
  assert.ok(afterApply.includes('## K1 · Verified note'), 'existing notes must be preserved');
  const ledger = readPocketFile(pocketDir, 'review-ledger.jsonl').trim().split('\n').map((line) => JSON.parse(line));
  assert.strictEqual(ledger.length, 1);
  assert.strictEqual(ledger[0].files[0].file, 'knowledge.md');

  // 回滚：反向 ChangeSet 同样走 review 审批，应用后恢复原文
  const rollbackPath = path.join(outDir, 'rollback.json');
  const rolled = runCli(['distill', '--rollback', changeSetPath, '--out', rollbackPath, '--json', '--dir', projectDir]);
  assert.strictEqual(rolled.status, 0, rolled.stdout);
  const rolledJson = JSON.parse(rolled.stdout.trim());
  assert.strictEqual(rolledJson.ok, true);
  assert.strictEqual(rolledJson.action, 'distill-rollback');
  assert.strictEqual(rolledJson.sourceChangeSetId, proposal.changeSet.id);
  assert.strictEqual(rolledJson.changeSet.changes[0].id, 'rollback-' + changeSetId);
  assert.strictEqual(rolledJson.changeSet.changes[0].before, proposal.changeSet.changes[0].after);
  assert.strictEqual(rolledJson.changeSet.changes[0].after, proposal.changeSet.changes[0].before);
  assert.strictEqual(rolledJson.preview.ready, true);
  assert.strictEqual(rolledJson.out, rollbackPath);
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md'), afterApply, 'rollback preview must not write');

  const appliedRollback = runCli(['review', '--changeset', rollbackPath, '--apply', '--approve', 'rollback-' + changeSetId, '--json', '--dir', projectDir]);
  assert.strictEqual(appliedRollback.status, 0, appliedRollback.stdout);
  assert.strictEqual(readPocketFile(pocketDir, 'knowledge.md').replace(/\r\n/g, '\n'), SEED_KNOWLEDGE.replace(/\r\n/g, '\n'));
  const ledgerAfter = readPocketFile(pocketDir, 'review-ledger.jsonl').trim().split('\n');
  assert.strictEqual(ledgerAfter.length, 2, 'rollback approval is recorded in the hash-chained ledger too');
});

test('distill rollback: drifted knowledge.md blocks rollback instead of guessing', () => {
  const { pocketDir } = makeCandidatePocket('distill-rollback-blocked');
  writePocketFile(pocketDir, 'knowledge.md', SEED_KNOWLEDGE);
  const built = buildDistillCandidates(pocketDir);
  const candidate = built.candidates.find((c) => c.supports.join(',') === 'T1,T2');
  assert.ok(candidate);

  const prepared = prepareCandidateChangeSet(pocketDir, candidate);
  assert.strictEqual(prepared.ok, true);
  const changeId = prepared.changeSet.changes[0].id;
  const applied = applyChangeSet(pocketDir, prepared.changeSet, [changeId]);
  assert.deepStrictEqual(applied.appliedIds, [changeId]);

  // 外部又改过 knowledge.md：已应用的 after 文本不再匹配 → 拒绝回滚
  const drifted = readPocketFile(pocketDir, 'knowledge.md').replace('## K2 · 用倒排索引', '## K2 · 被外部改写');
  assert.notStrictEqual(drifted, readPocketFile(pocketDir, 'knowledge.md'), 'drift edit should apply');
  writePocketFile(pocketDir, 'knowledge.md', drifted);
  assert.throws(() => buildRollbackChangeSet(pocketDir, prepared.changeSet), (error) => error.code === 'ROLLBACK_BLOCKED');
  assert.throws(() => buildRollbackChangeSet(pocketDir, { changes: [] }), (error) => error.code === 'INVALID_CHANGESET');
});

test('distill candidates: CLI and MCP preview the same candidates and refuse missing knowledge layer', async () => {
  const { projectDir, pocketDir } = makeCandidatePocket('distill-parity');
  const direct = buildDistillCandidates(pocketDir);

  const cli = runCli(['distill', '--candidates', '--json', '--dir', projectDir]);
  assert.strictEqual(cli.status, 0, cli.stdout);
  const cliJson = JSON.parse(cli.stdout.trim());
  assert.strictEqual(cliJson.ok, true);
  assert.strictEqual(cliJson.action, 'distill-candidates');
  assert.strictEqual(cliJson.baseMemoryDigest, direct.baseMemoryDigest);
  assert.strictEqual(cliJson.knowledgeLayerPresent, false);
  assert.deepStrictEqual(cliJson.candidates, direct.candidates);

  const mcp = await mcpCall(projectDir, 'context_pocket_distill', { candidates: true });
  assert.strictEqual(mcp.isError, false);
  const mcpJson = JSON.parse(mcp.text);
  assert.strictEqual(mcpJson.ok, true);
  assert.strictEqual(mcpJson.action, 'distill-candidates');
  assert.deepStrictEqual(mcpJson.candidates, direct.candidates);

  // MCP 提案缺知识层：拒绝且不建文件
  const mcpPropose = await mcpCall(projectDir, 'context_pocket_distill', { candidates: true, propose: true });
  assert.strictEqual(mcpPropose.isError, true);
  const mcpProposeJson = JSON.parse(mcpPropose.text);
  assert.strictEqual(mcpProposeJson.ok, false);
  assert.strictEqual(mcpProposeJson.code, 'KNOWLEDGE_LAYER_MISSING');
  assert.strictEqual(fs.existsSync(path.join(pocketDir, 'knowledge.md')), false);

  // --out 配 --propose 但没 --candidate：每个候选独立 ChangeSet，必须指明
  const outDir = tmpProject('distill-parity-out');
  const cliRequired = runCli(['distill', '--candidates', '--propose', '--out', path.join(outDir, 'x.json'), '--json', '--dir', projectDir]);
  assert.strictEqual(cliRequired.status, 1);
  assert.strictEqual(JSON.parse(cliRequired.stdout.trim()).code, 'CANDIDATE_REQUIRED');

  // 建好知识层后，CLI 与 MCP 的单候选提案逐字一致
  writePocketFile(pocketDir, 'knowledge.md', SEED_KNOWLEDGE);
  const index = direct.candidates.findIndex((c) => c.supports.join(',') === 'T1,T2') + 1;
  const mcpPrepared = await mcpCall(projectDir, 'context_pocket_distill', { propose: true, candidate: index });
  assert.strictEqual(mcpPrepared.isError, false);
  const mcpPreparedJson = JSON.parse(mcpPrepared.text);
  assert.strictEqual(mcpPreparedJson.ok, true);
  assert.strictEqual(mcpPreparedJson.action, 'distill-propose');
  assert.strictEqual(mcpPreparedJson.candidateIndex, index);
  assert.strictEqual(mcpPreparedJson.knowledgeLayerPresent, true);
  assert.strictEqual(mcpPreparedJson.changeSet.changes[0].id, 'candidate-' + index);
  assert.strictEqual(mcpPreparedJson.preview.ready, true);

  const cliPrepared = JSON.parse(runCli(['distill', '--candidates', '--propose', '--candidate', String(index), '--json', '--dir', projectDir]).stdout.trim());
  assert.strictEqual(cliPrepared.ok, true);
  const withoutTimestamp = (changeSet) => {
    const copy = Object.assign({}, changeSet);
    delete copy.createdAt; // 提案时间戳是唯一允许不同的字段，其余必须逐字一致
    return copy;
  };
  assert.deepStrictEqual(withoutTimestamp(mcpPreparedJson.changeSet), withoutTimestamp(cliPrepared.changeSet));
  assert.strictEqual(mcpPreparedJson.preview.ready, cliPrepared.preview.ready);
  assert.deepStrictEqual(
    mcpPreparedJson.preview.statuses.map((s) => [s.id, s.file, s.status]),
    cliPrepared.preview.statuses.map((s) => [s.id, s.file, s.status])
  );

  // 未应用前回滚：after 文本不在文件里 → MCP 稳定报 ROLLBACK_BLOCKED
  const changeSetPath = path.join(outDir, 'candidate.json');
  fs.writeFileSync(changeSetPath, JSON.stringify(cliPrepared.changeSet, null, 2), 'utf8');
  const mcpRollback = await mcpCall(projectDir, 'context_pocket_distill', { rollback: changeSetPath });
  assert.strictEqual(mcpRollback.isError, true);
  const mcpRollbackJson = JSON.parse(mcpRollback.text);
  assert.strictEqual(mcpRollbackJson.ok, false);
  assert.strictEqual(mcpRollbackJson.code, 'ROLLBACK_BLOCKED');
});
