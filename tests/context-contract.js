'use strict';

/**
 * 3.6 Context Contract：双车道预算、判定、回执、作用域与 CLI/MCP 对称。
 *
 * 这份套件对着交接单的 14 条硬约束写：每条约束至少有一个用例盯着它。
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const {
  assert, test, makePocket, makeLinkedPocket, writePocketFile, readPocketFile, tmpProject, ROOT,
} = require('./harness');
const { buildContextPack, buildContract } = require(path.join(ROOT, 'lib', 'context-pack'));
const {
  compileContract, verifyCtxpack, parseCtxpack, REASON,
} = require(path.join(ROOT, 'lib', 'context-contract'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildPreflight } = require(path.join(ROOT, 'lib', 'preflight'));
const sessionKernel = require(path.join(ROOT, 'lib', 'session-kernel'));
const taskState = require(path.join(ROOT, 'lib', 'task-state'));
const { verifyReceiptV2 } = require(path.join(ROOT, 'lib', 'graph-receipt'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const MCP = path.join(ROOT, 'mcp-server.js');

function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
}

function gitCommit(dir, message) {
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir, stdio: 'ignore' });
}

function append(pocketDir, gist, tags, action, user) {
  return writer.appendLogBlock(pocketDir, {
    gist,
    tags: tags || [],
    user: [user || '用户要求'],
    action: [action || '修改 src/a.js — 完成'],
    conflictCheck: false,
  });
}

function runCli(args, cwd) {
  const result = require('child_process').spawnSync(process.execPath, [CLI].concat(args), {
    cwd, env: process.env, encoding: 'utf8',
  });
  return result;
}

function cliJson(args, cwd) {
  const result = runCli(args, cwd);
  const line = (result.stdout || '').trim().split('\n').filter(Boolean).pop();
  return { status: result.status, data: JSON.parse(line) };
}

/** 起一个真实的 MCP 子进程，调一次工具，取回 structuredContent。 */
function mcpCall(projectDir, name, args) {
  return new Promise((resolve, reject) => {
    const child = require('child_process').spawn(process.execPath, [MCP], {
      cwd: projectDir, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('MCP call timed out: ' + name));
    }, 20000);
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch (e) { continue; }
        if (message.id === 2) {
          clearTimeout(timer);
          child.kill();
          if (message.error) reject(new Error(JSON.stringify(message.error)));
          else resolve(message.result);
          return;
        }
      }
    });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tests', version: '0' } },
    }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args },
    }) + '\n');
  });
}

test('context contract: default pack is untouched when --contract is absent', () => {
  const { pocketDir } = makeLinkedPocket('contract-default-pack');
  const pack = buildContextPack(pocketDir, '初版索引', { useIndex: false });
  // 3.5 的返回 schema 一个字段都不能少：契约是新增入口，不是替换。
  for (const key of ['task', 'ranking', 'budget', 'totalMatches', 'retrieval', 'included',
    'changedFileItems', 'relatedIncluded', 'workingTree', 'omitted', 'audit', 'items', 'related', 'graph', 'text']) {
    assert.ok(Object.prototype.hasOwnProperty.call(pack, key), '默认 pack 缺字段 ' + key);
  }
  assert.strictEqual(pack.ranking, 'bm25');
  assert.strictEqual(pack.audit, null);

  const cli = cliJson(['pack', '初版索引', '--json', '--dir', pocketDir], pocketDir);
  assert.strictEqual(cli.status, 0);
  assert.strictEqual(cli.data.verdict, undefined, '不带 --contract 时不应出现契约字段');
  assert.strictEqual(cli.data.ranking, 'bm25');
});

test('context contract: the same snapshot and policy produce a byte-identical receipt', () => {
  const { pocketDir } = makeLinkedPocket('contract-stable');
  const first = buildContract(pocketDir, '初版索引', {});
  const second = buildContract(pocketDir, '初版索引', {});
  assert.strictEqual(first.text, second.text);
  assert.strictEqual(JSON.stringify(first.receipt), JSON.stringify(second.receipt));
  assert.strictEqual(first.receipt.bodySha256, second.receipt.bodySha256);
  assert.strictEqual(first.verdict, second.verdict);
});

test('context contract: the embedded receipt carries a verifiable graph identity', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('contract-receipt-v2');
  append(pocketDir, '禁止把密钥写进日志', ['veto'], '修改 src/a.js — 脱敏');
  const contract = buildContract(pocketDir, '初版索引', {});
  const receipt = contract.receipt;

  assert.strictEqual(receipt.v, 2, '3.8 起内嵌回执必须是 v2');
  assert.strictEqual(receipt.kernel, 'v2');
  assert.match(receipt.graphRoot, /^sha256:[0-9a-f]{64}$/);
  assert.ok(receipt.leafCount > 0, '叶子数不能是 0：' + receipt.leafCount);
  assert.strictEqual(receipt.verification.level, 'constructed', '图是本次进程派生的');
  assert.strictEqual(receipt.prevReceiptHash, null, '没有回执账本就不许造链');

  // 追加式：v1 的字段一个都不能丢，否则 3.6 的验证方会读不到东西。
  for (const key of ['schema', 'snapshotId', 'projection', 'git', 'memoryDigest',
    'constraints', 'omittedConstraintIds', 'scope', 'verdict', 'reasonCodes', 'bodySha256']) {
    assert.ok(key in receipt, 'v1 字段丢了：' + key);
  }

  // 证明只针对硬约束对应的**图节点**：有序、有上限、是包含证明、且不含正文。
  const ids = receipt.proofs.map((proof) => proof.nodeId);
  assert.ok(ids.length > 0, '硬约束存在时至少有一条证明');
  assert.ok(ids.length <= 8, '证明必须截断到 8 条：' + ids.length);
  assert.deepStrictEqual(ids, ids.slice().sort(), '证明顺序必须与输入顺序无关');
  for (const proof of receipt.proofs) {
    assert.strictEqual(proof.kind, 'inclusion',
      '拿 legacy id 去建证明会退化成 exclusion，那不是「这个节点在不在」：' + JSON.stringify(proof).slice(0, 200));
  }
  assert.ok(!JSON.stringify(receipt.proofs).includes('禁止把密钥写进日志'),
    '证明里不许出现正文');

  const offline = verifyReceiptV2(receipt, {
    graphRoot: receipt.graphRoot,
    leafCount: receipt.leafCount,
    proofNodeIds: ids,
  });
  assert.strictEqual(offline.ok, true, '离线验证必须通过：' + JSON.stringify(offline));

  // 落盘必须落在口袋**外面**：口袋里的每个 Markdown 都算记忆，写进去会让摘要变。
  const file = path.join(projectDir, 'v2.ctxpack.md');
  fs.writeFileSync(file, contract.text, 'utf8');
  const verified = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(verified.valid, true, 'v2 回执不能破坏 verifyCtxpack：' + JSON.stringify(verified));
});

test('context contract: a v1 receipt written before 3.8 still verifies', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('contract-receipt-v1-compat');
  const contract = buildContract(pocketDir, '初版索引', {});

  // 把回执降级成 3.6 的形状：只去掉 v2 追加的字段，正文一个字节都不动。
  const legacy = Object.assign({}, contract.receipt);
  for (const key of ['v', 'kernel', 'canonicalization', 'projectionVersion', 'graphSchema',
    'graphRoot', 'leafCount', 'proofs', 'prevReceiptHash', 'verification']) {
    delete legacy[key];
  }
  const text = contract.body + '<!-- contextpocket-receipt/v1\n'
    + JSON.stringify(legacy, null, 2) + '\n-->\n';

  const parsed = parseCtxpack(text);
  assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
  assert.strictEqual(parsed.receipt.v, undefined, '这份夹具必须真的是 v1');

  const file = path.join(projectDir, 'legacy.ctxpack.md');
  fs.writeFileSync(file, text, 'utf8');
  const verified = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(verified.valid, true, '3.6 写出的回执在 3.8 上必须继续有效：' + JSON.stringify(verified));
});

test('context contract: hard constraints are never crowded out by background', () => {
  const { pocketDir } = makePocket('contract-lanes');
  // 先写足量背景（能被任务命中的普通轮次），再写红线。
  for (let i = 0; i < 8; i++) {
    append(pocketDir, '缓存实现细节 ' + i, ['arch'], '修改 src/cache.js — 细节 ' + i);
  }
  append(pocketDir, '禁止把密钥写进日志', ['veto'], '修改 src/cache.js — 脱敏');

  const contract = buildContract(pocketDir, '缓存实现细节', { maxChars: 1200 });
  assert.ok(contract.background.length > 0, '背景车道应该有内容，才谈得上"挤出"');
  assert.ok(contract.hardConstraints.some((item) => item.kind === 'veto'),
    '红线必须留在产物里：' + JSON.stringify(contract.hardConstraints));
  assert.ok(contract.body.includes('禁止把密钥写进日志'));
  assert.ok(contract.budget.hardUsed <= contract.budget.hardCap);
  assert.strictEqual(contract.omittedConstraintIds.length, 0);
});

test('context contract: over-budget hard constraints stop the contract and list every omission', () => {
  const { pocketDir } = makePocket('contract-over-budget');
  const total = 12;
  for (let i = 0; i < total; i++) {
    append(pocketDir, '红线 ' + i + ' 号禁止事项', ['veto'], '修改 src/a.js — 规则 ' + i);
  }
  const contract = buildContract(pocketDir, '红线', { maxChars: 600 });

  assert.strictEqual(contract.verdict, 'STOP');
  assert.ok(contract.reasonCodes.includes(REASON.HARD_CONSTRAINT_OVER_BUDGET));
  assert.ok(contract.reasonCodes.includes(REASON.HARD_CONSTRAINT_OMITTED));
  assert.ok(contract.omittedConstraintIds.length > 0, '超预算必须列出省略项');
  // 完整性不变量：收录 + 省略 = 全部硬约束，一条都不许凭空消失。
  assert.strictEqual(contract.hardConstraints.length + contract.omittedConstraintIds.length, total);
  const ids = new Set(contract.hardConstraints.map((item) => item.claimId)
    .concat(contract.omittedConstraintIds));
  assert.strictEqual(ids.size, total);
  // 省略项必须写进正文，消费方看得见。
  for (const id of contract.omittedConstraintIds) assert.ok(contract.body.includes(id));
});

test('context contract: editing a referenced source invalidates the old receipt', () => {
  const { pocketDir, projectDir } = makePocket('contract-drift');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/a.js — 脱敏');
  const contract = buildContract(pocketDir, '密钥', {});
  const file = path.join(projectDir, 'p.ctxpack.md');
  fs.writeFileSync(file, contract.text, 'utf-8');

  const fresh = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(fresh.ok, true, JSON.stringify(fresh.reasonCodes));

  const log = readPocketFile(pocketDir, 'log.md');
  writePocketFile(pocketDir, 'log.md', log.replace('禁止记录密钥', '允许记录密钥'));
  const stale = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(stale.ok, false);
  assert.strictEqual(stale.verdict, 'STOP');
  assert.ok(stale.reasonCodes.includes(REASON.STALE_SNAPSHOT));
  assert.strictEqual(stale.drift.memory, true);
});

test('context contract: unrelated working-tree changes follow the explicit scope rule', () => {
  const { pocketDir, projectDir } = makePocket('contract-scope');
  gitInit(projectDir);
  fs.writeFileSync(path.join(projectDir, 'unrelated.txt'), 'v1\n');
  gitCommit(projectDir, 'init');

  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  const contract = buildContract(pocketDir, '密钥', {});
  const file = path.join(projectDir, 'p.ctxpack.md');
  fs.writeFileSync(file, contract.text, 'utf-8');

  // 作用域外：无关文件变化只报告，不判定失效（规则明确，不靠文件名猜）。
  fs.writeFileSync(path.join(projectDir, 'unrelated.txt'), 'v2\n');
  const outOfScope = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(outOfScope.ok, true, JSON.stringify(outOfScope.reasonCodes));
  assert.deepStrictEqual(outOfScope.drift.outOfScope, ['unrelated.txt']);

  // 作用域内：被契约约束直接 affect 的文件变了，回执必须失效。
  const inScope = contract.scope.files.map((item) => item.path);
  assert.deepStrictEqual(inScope, ['src/auth.js'], 'affects 边决定作用域，不是文件名');
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'auth.js'), 'changed\n');
  const scoped = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(scoped.ok, false);
  assert.ok(scoped.reasonCodes.includes(REASON.STALE_EVIDENCE));
});

test('context contract: tampered body or receipt is INVALID_RECEIPT, not a guess', () => {
  const { pocketDir, projectDir } = makePocket('contract-tamper');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/a.js — 脱敏');
  const contract = buildContract(pocketDir, '密钥', {});
  const file = path.join(projectDir, 'p.ctxpack.md');

  fs.writeFileSync(file, contract.text.replace('禁止记录密钥', '允许记录密钥'), 'utf-8');
  const tampered = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(tampered.ok, false);
  assert.ok(tampered.reasonCodes.includes(REASON.INVALID_RECEIPT));

  fs.writeFileSync(file, contract.body, 'utf-8');
  const noReceipt = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(noReceipt.ok, false);
  assert.ok(noReceipt.reasonCodes.includes(REASON.INVALID_RECEIPT));
});

test('context contract: a blocking review finding stops preflight', () => {
  const { pocketDir } = makePocket('contract-blocker');
  append(pocketDir, '写了一个坏引用', ['docs'], '修改 src/a.js — 引用 T999');
  // 知识条目引用不存在的来源：这是显式的 reference-integrity 阻塞项。
  writePocketFile(pocketDir, 'knowledge.md', [
    '# Knowledge',
    '',
    '## K1 · 坏来源 · [docs]',
    '- Sources: T999',
    '- Status: active',
    '',
    '### Facts',
    '- 这条笔记指向不存在的轮次',
    '',
  ].join('\n'));

  const report = buildPreflight(pocketDir, '坏来源', {});
  assert.strictEqual(report.quality.ok, false, '阻塞质量项必须让 quality.ok=false');
  assert.ok(report.quality.blockers.length > 0);
  assert.strictEqual(report.verdict, 'STOP');
  assert.ok(report.reasonCodes.includes(REASON.QUALITY_BLOCKER));
  assert.ok(report.contract.hardConstraints.some((item) => item.kind === 'quality-blocker'));
});

test('context contract: [failure] / [veto] / [open-question] reach the safety lane', () => {
  const { pocketDir } = makePocket('contract-tags');
  append(pocketDir, '刷新并发会重复', ['failure'], '修改 src/auth.js — 复现');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  append(pocketDir, '要不要改成异步', ['open-question'], '修改 src/auth.js — 记录疑问');

  const contract = buildContract(pocketDir, 'auth', {});
  const kinds = contract.hardConstraints.map((item) => item.kind);
  assert.ok(kinds.includes('failure'), JSON.stringify(contract.hardConstraints));
  assert.ok(kinds.includes('veto'));
  assert.ok(contract.openQuestions.some((item) => item.kind === 'open-question'));
  assert.strictEqual(contract.verdict, 'ASK');
  assert.ok(contract.reasonCodes.includes(REASON.MISSING_EVIDENCE));
});

test('context contract: correction / supersedes closes an old failure or veto', () => {
  const { pocketDir } = makePocket('contract-close');
  append(pocketDir, '刷新并发会重复', ['failure'], '修改 src/auth.js — 复现');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');

  const open = buildContract(pocketDir, 'auth', {});
  assert.strictEqual(open.hardConstraints.length, 2);

  append(pocketDir, '修好了并发', ['correction'], 'Corrects T1: 加锁');
  append(pocketDir, '密钥策略撤回', ['correction'], 'Corrects T2: 改由环境变量注入');

  const closed = buildContract(pocketDir, 'auth', {});
  assert.strictEqual(closed.hardConstraints.length, 0,
    '被更正的红线与失败不能再当红线：' + JSON.stringify(closed.hardConstraints));
  assert.strictEqual(closed.closedConstraints.length, 2);
  assert.ok(closed.closedConstraints.every((item) => item.state === 'closed'));
});

test('context contract: weak evidence alone cannot support GO', () => {
  const { pocketDir } = makePocket('contract-weak');
  // 一条被声明为不确定的约束：它在产物里，但只能算弱证据。
  append(pocketDir, '不确定是否要禁用缓存', ['veto'], '修改 src/cache.js — 待定');
  const log = readPocketFile(pocketDir, 'log.md').replace(
    '### Action',
    '### Uncertain\n- 是否真的禁用还没定\n\n### Action'
  );
  writePocketFile(pocketDir, 'log.md', log);

  const contract = buildContract(pocketDir, '缓存', {});
  assert.ok(contract.openQuestions.some((item) => item.kind === 'weak-evidence' || item.kind === 'uncertain'),
    JSON.stringify(contract.openQuestions));
  assert.notStrictEqual(contract.verdict, 'GO');
});

test('context contract: empty memory cannot produce GO', () => {
  const { pocketDir } = makePocket('contract-empty');
  const contract = buildContract(pocketDir, '任何任务', {});
  assert.strictEqual(contract.verdict, 'ASK');
  assert.ok(contract.reasonCodes.includes(REASON.MISSING_EVIDENCE));
  // ASK 必须给出理由，否则消费方只看到"去问人"却不知道该问什么。
  assert.ok(contract.openQuestions.some((item) => item.kind === 'no-memory'));
});

test('context contract: GO stays reachable on a clean, claim-bearing pocket', () => {
  const { pocketDir } = makePocket('contract-go');
  writer.appendLogBlock(pocketDir, {
    gist: '缓存策略定稿',
    tags: ['arch'],
    user: ['定缓存策略'],
    action: ['修改 src/cache.js — 进程内缓存'],
    decisions: ['进程内缓存，不做分布式'],
    conflictCheck: false,
  });
  const contract = buildContract(pocketDir, '缓存', {});
  assert.strictEqual(contract.verdict, 'GO', JSON.stringify(contract.reasonCodes));
  assert.deepStrictEqual(contract.reasonCodes, []);
  assert.strictEqual(contract.hardConstraints.length, 0);
  assert.strictEqual(contract.openQuestions.length, 0);
});

test('context contract: contract mode writes no index or graph cache', () => {
  const { pocketDir } = makePocket('contract-readonly');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  const assets = path.join(pocketDir, 'assets');
  const before = fs.existsSync(assets) ? fs.readdirSync(assets).sort() : [];

  buildContract(pocketDir, '密钥', {});
  buildPreflight(pocketDir, '密钥', {});

  const after = fs.existsSync(assets) ? fs.readdirSync(assets).sort() : [];
  assert.deepStrictEqual(after, before, '契约模式不得新增或刷新任何派生缓存');
  assert.strictEqual(fs.existsSync(path.join(assets, 'search-index.json')), false);
  assert.strictEqual(fs.existsSync(path.join(assets, 'graph.jsonl')), false);
});

test('context contract: CLI and MCP return the same verdict and reason codes', () => {
  const { pocketDir, projectDir } = makePocket('contract-parity');
  append(pocketDir, '刷新并发会重复', ['failure'], '修改 src/auth.js — 复现');
  append(pocketDir, '要不要改成异步', ['open-question'], '修改 src/auth.js — 疑问');

  const cli = cliJson(['pack', 'auth', '--contract', '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(cli.status, 0);
  assert.strictEqual(cli.data.verdict, 'ASK');

  const preflight = cliJson(['preflight', 'auth', '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(preflight.data.verdict, cli.data.verdict);
  assert.deepStrictEqual(preflight.data.reasonCodes, cli.data.reasonCodes);

  // MCP 走同一底层函数：这里走真实的 stdio 传输，比"读一眼源码"更有说服力。
  return mcpCall(projectDir, 'context_pocket_pack', { task: 'auth', contract: true }).then((mcp) => {
    assert.strictEqual(mcp.structuredContent.verdict, cli.data.verdict);
    assert.deepStrictEqual(mcp.structuredContent.reasonCodes, cli.data.reasonCodes);
    assert.strictEqual(mcp.structuredContent.receipt.snapshotId, cli.data.receipt.snapshotId);
    return mcpCall(projectDir, 'context_pocket_preflight', { task: 'auth' }).then((mcpPre) => {
      assert.strictEqual(mcpPre.structuredContent.verdict, cli.data.verdict);
      assert.deepStrictEqual(mcpPre.structuredContent.reasonCodes, cli.data.reasonCodes);
    });
  });
});

test('context contract: preflight reports working tree, quality and contract from one snapshot', () => {
  const { pocketDir } = makePocket('contract-preflight');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  const report = buildPreflight(pocketDir, '密钥', {});

  assert.strictEqual(report.schema, 'context-preflight/v1');
  assert.ok(report.workingTree, 'preflight 必须包含工作树');
  assert.ok(report.quality, 'preflight 必须包含质量门禁');
  assert.ok(report.contract, 'preflight 必须包含契约');
  // 同一快照：三个结论的 snapshotId 必须一致，否则它们描述的不是同一时刻。
  assert.strictEqual(report.quality.snapshotId, report.snapshotId);
  assert.strictEqual(report.contract.snapshotId, report.snapshotId);
});

test('context contract: preflight folds in current session gates without changing no-session output', () => {
  const plain = makePocket('contract-preflight-no-session');
  const plainReport = buildPreflight(plain.pocketDir, 'task', { projectDir: plain.projectDir });
  assert.strictEqual(plainReport.session, undefined);
  assert.strictEqual(plainReport.verdict, plainReport.contract.verdict);
  assert.deepStrictEqual(plainReport.reasonCodes, plainReport.contract.reasonCodes);

  const stale = makePocket('contract-preflight-stale-session');
  const staleCheckpoint = sessionKernel.checkpoint(stale.pocketDir, {
    projectDir: stale.projectDir,
    goal: 'Keep session preflight current',
    record: true,
  });
  fs.appendFileSync(path.join(stale.pocketDir, 'state.md'), '\n\n## Drift\nchanged\n', 'utf8');
  const staleReport = buildPreflight(stale.pocketDir, 'task', { projectDir: stale.projectDir });
  assert.strictEqual(staleReport.session.taskId, staleCheckpoint.taskId);
  assert.strictEqual(staleReport.verdict, 'ASK');
  assert.ok(staleReport.reasonCodes.includes('SESSION_STALE'));

  const pinned = makePocket('contract-preflight-pinned-session');
  const pinnedCheckpoint = sessionKernel.checkpoint(pinned.pocketDir, {
    projectDir: pinned.projectDir,
    goal: 'Keep pinned obligations stable',
    record: true,
  });
  writer.addAbsoluteEntry(pinned.pocketDir, {
    text: 'Never expose customer credentials.',
    gist: 'Protect credentials',
  });
  const pinnedReport = buildPreflight(pinned.pocketDir, 'task', { projectDir: pinned.projectDir });
  assert.strictEqual(pinnedReport.session.taskId, pinnedCheckpoint.taskId);
  assert.strictEqual(pinnedReport.session.verdict, 'STOP');
  assert.ok(pinnedReport.reasonCodes.includes('SESSION_PINNED_STALE'));

  const gap = makePocket('contract-preflight-session-gap');
  const gapTask = taskState.createTask(gap.pocketDir, {
    goal: 'Require a gap decision',
    gaps: [{
      id: 'G1',
      kind: 'missing-evidence',
      text: 'Source unavailable.',
      accepted: false,
      anchor: 'state:next#2',
    }],
  });
  sessionKernel.checkpoint(gap.pocketDir, {
    projectDir: gap.projectDir,
    taskId: gapTask.taskId,
    record: true,
  });
  const gapReport = buildPreflight(gap.pocketDir, 'task', { projectDir: gap.projectDir });
  assert.strictEqual(gapReport.verdict, 'STOP');
  assert.ok(gapReport.reasonCodes.includes('SESSION_BLOCKING_GAP'));

  const advisoryGap = makePocket('contract-preflight-session-advisory-gap');
  const advisoryTask = taskState.createTask(advisoryGap.pocketDir, {
    goal: 'Ask before proceeding with a nonblocking gap',
    gaps: [{
      id: 'G2',
      kind: 'missing-evidence',
      text: 'Optional source unavailable.',
      accepted: false,
      blocking: false,
      anchor: 'state:next#2',
    }],
  });
  sessionKernel.checkpoint(advisoryGap.pocketDir, {
    projectDir: advisoryGap.projectDir,
    taskId: advisoryTask.taskId,
    record: true,
  });
  const advisoryReport = buildPreflight(advisoryGap.pocketDir, 'task', {
    projectDir: advisoryGap.projectDir,
  });
  assert.strictEqual(advisoryReport.verdict, 'ASK');
  assert.ok(advisoryReport.reasonCodes.includes('SESSION_NONBLOCKING_GAP'));

  const question = makePocket('contract-preflight-session-question');
  const questionTask = taskState.createTask(question.pocketDir, {
    goal: 'Require a control answer',
    openQuestions: [{
      id: 'Q1',
      blocking: true,
      text: 'Which path is approved?',
      anchor: 'state:next#2',
    }],
  });
  sessionKernel.checkpoint(question.pocketDir, {
    projectDir: question.projectDir,
    taskId: questionTask.taskId,
    record: true,
  });
  const questionReport = buildPreflight(question.pocketDir, 'task', { projectDir: question.projectDir });
  assert.strictEqual(questionReport.verdict, 'ASK');
  assert.ok(questionReport.reasonCodes.includes('SESSION_CONTROL_QUESTIONS'));
});

test('context contract: v2 pocket stays readable and contract-compatible', () => {
  const { pocketDir } = makeLinkedPocket('contract-v2');
  const snapshot = createSnapshot(pocketDir);
  const contract = buildContract(pocketDir, '初版索引', { snapshot });
  assert.strictEqual(snapshot.ir.schema, 'memory-ir/2');
  assert.strictEqual(contract.projection.ir, 'memory-ir/2');
  // v2 的 log.md 一个字节都不该被契约改写。
  const before = readPocketFile(pocketDir, 'log.md');
  buildContract(pocketDir, '初版索引', {});
  assert.strictEqual(readPocketFile(pocketDir, 'log.md'), before);
});

test('context contract: ctxpack round-trips through parse and keeps the body intact', () => {
  const { pocketDir } = makePocket('contract-roundtrip');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  const contract = buildContract(pocketDir, '密钥', {});
  const parsed = parseCtxpack(contract.text);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.body, contract.body);
  assert.strictEqual(parsed.receipt.schema, 'contextpocket-receipt/v1');
  assert.strictEqual(parsed.receipt.snapshotId, contract.snapshotId);
  assert.deepStrictEqual(parsed.receipt.omittedConstraintIds, []);
});

test('context contract: contract verify CLI exits 1 on a stale receipt and 0 on a fresh one', () => {
  const { pocketDir, projectDir } = makePocket('contract-cli-verify');
  append(pocketDir, '禁止记录密钥', ['veto'], '修改 src/auth.js — 脱敏');
  const out = path.join(projectDir, 'p.ctxpack.md');

  const pack = runCli(['pack', '密钥', '--contract', '--out', out, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(pack.status, 0, pack.stderr);
  assert.strictEqual(JSON.parse(pack.stdout.trim()).out, out);

  const ok = runCli(['contract', 'verify', out, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(ok.status, 0, ok.stderr);

  fs.appendFileSync(path.join(pocketDir, 'log.md'), '\n## T99 · 无关记录 · [docs]\n');
  const stale = runCli(['contract', 'verify', out, '--json', '--dir', projectDir], projectDir);
  assert.strictEqual(stale.status, 1);
  assert.strictEqual(JSON.parse(stale.stdout.trim()).ok, false);
});

test('context contract: node syntax and APIs stay within Node 14', () => {
  const files = [
    'shared/memory-snapshot.js', 'shared/node-graph.js', 'shared/context-contract.js',
    'lib/preflight.js', 'lib/context-pack.js', 'lib/working-tree.js',
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
    // Node 14 没有这些：用上就说明开发环境把兼容底线悄悄抬高了。
    for (const banned of ['fs.rmSync', '.at(', 'structuredClone', 'AbortSignal.timeout', '??=', '||=']) {
      assert.ok(!text.includes(banned), `${rel} 用了 Node 14 不支持的 ${banned}`);
    }
    // 语法检查用当前进程，但至少保证文件能被解析。
    assert.doesNotThrow(() => new Function(text), rel + ' 语法错误');
  }
});
